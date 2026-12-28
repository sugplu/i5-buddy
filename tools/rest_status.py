#!/usr/bin/env python3
"""Rest-area closures on I-5 from Caltrans QuickMap, for tools/rest-status.json (read by tools/build.py).

Caltrans publishes the status of every safety roadside rest area in https://quickmap.dot.ca.gov/data/srra.kml
("Status: Open", "Closed due to Rest Area Work Expected to re-open 11/23/2026 11:59 PM", ...). This script reads it,
keeps the I-5 rest areas, matches each to a row of data/i5.js REST (same direction, within half a mile) and writes the
ones that are not open as overrides, with the Caltrans link, the date it was read and the reopening date when Caltrans
gives one. build.py ignores an override older than REST_STATUS_DAYS or past its reopening date, so run this right
before a release (python3 tools/rest_status.py, then python3 tools/build.py). No model and no key: public files only.

That file can leave a rest area out altogether (2026-12-18: no row for Tejon Pass Rest Area - Southbound, while its
northbound twin is listed as closed and Caltrans' lane-closure list had both closed since May). So a rest area the file
has no row for is also looked up in Caltrans' lane-closure list (the CWWP lcsStatusDnn.json files of the districts I-5
runs through; its "Rest Area" closures carry the reason and end date that QuickMap's file shows for the rest areas it
lists as closed): a current Full closure of the facility "Rest Area" on I-5, on the same side and within half a mile,
counts as closed. "Current" = between its start and end (an open-ended one ends 2999-12-31) and not ended (code 1098) or
cancelled (code 1022). A lane-closure file that cannot be read stops the run and the previous file stays, the same as a
broken QuickMap file.

A rest area that file calls open can still be shut: on 2026-12-28 it had both Tejon Pass rest areas "Open" (closed for
construction into 2027) and Maxwell Rest Area - Northbound too (closed 2026-12-14 for about a year), while the
lane-closure list had the exit ramp to each of the three fully closed for months. Nobody can drive in then, so a current
Full closure of a rest area's own exit ramp (facility "Off Ramp", "Rest Area" in the name of where it leads) that lasts a
day or more counts as closed, whatever the QuickMap row says. Night work of a few hours, lane closures and entrance ramps
are not read. In every other case a QuickMap row, open or not, decides.
  --kml FILE   read a saved copy of the QuickMap file instead of downloading it
"""
import datetime, html, http.client, json, math, os, re, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
URL = "https://quickmap.dot.ca.gov/data/srra.kml"
LCS = "https://cwwp2.dot.ca.gov/data/d{d}/lcs/lcsStatusD{d:02d}.json"
LCS_DISTRICTS = (2, 3, 6, 7, 10, 11, 12)  # the Caltrans districts I-5 runs through (district 7's file is about 13 MB)
UA = "I5Buddy-build/1.0 (rest area status for an offline road guide)"
OUT = os.path.join(HERE, "rest-status.json")


def parse(kml):
    rows = []
    for p in re.findall(r"<Placemark.*?</Placemark>", kml, re.S):
        d = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html.unescape(p)))
        name = re.search(r"Safety Roadside Rest Area (.*?) SRRA No", d)
        route = re.search(r"Route: (\S+)", d)
        status = re.search(r"Status: (.*?)(?: Amenities:| Information courtesy)", d)
        coord = re.search(r"<coordinates>\s*([-\d.]+),([-\d.]+)", p)
        if not (name and route and status and coord) or route.group(1) not in ("5", "I-5"):
            continue
        n = name.group(1).strip()
        side = 0 if re.search(r"Northbound & Southbound", n, re.I) else 1 if re.search(r"Northbound", n, re.I) else -1 if re.search(r"Southbound", n, re.I) else 0
        st = status.group(1).strip()
        kind = "open" if re.match(r"open\b", st, re.I) else "truck_only" if re.search(r"truck", st, re.I) else "partial" if re.search(r"partial|limited", st, re.I) else "closed" if re.match(r"closed", st, re.I) else "unknown"
        until = re.search(r"re-?open (\d{1,2})/(\d{1,2})/(\d{4})", st, re.I)
        pet = re.search(r'<input\b([^>]+)>\s*<div\b[^>]*>\s*Pet Area\s*</div>', p, re.I)
        rows.append({"pet": bool(pet and re.search(r"\bchecked\s*=", pet[1], re.I)), "name": n, "side": side, "status": kind, "text": st, "lat": float(coord.group(2)), "lon": float(coord.group(1)),
                     "until": f"{until.group(3)}-{int(until.group(1)):02d}-{int(until.group(2)):02d}" if until else ""})
    return rows


def near_rest(rest, lat, lon, side):
    """The rows of data/i5.js REST within half a mile of a point, on its side (1 northbound, -1 southbound, 0 either)."""
    return [r for r in rest if math.hypot((r["lat"] - lat) * 69, (r["lon"] - lon) * 57) < 0.5 and (side == 0 or r["side"] in (side, 0))]


def read_lcs(district):
    """One district's lane-closure file (CWWP lcsStatusDnn.json), parsed. Three tries, then the run stops: the previous
    rest-status.json stays rather than a file that quietly lost a closure."""
    err = ""
    for attempt in range(3):
        try:
            req = urllib.request.Request(LCS.format(d=district), headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                feed = json.loads(r.read().decode("utf-8"))
            if isinstance(feed, dict) and isinstance(feed.get("data"), list):
                return feed
            err = "no list of closures in it"
        except (OSError, ValueError, http.client.HTTPException) as e:  # no network, a timeout, a cut-off or garbled file
            err = str(e) or type(e).__name__
        if attempt < 2:
            time.sleep(5 * (attempt + 1))
    raise SystemExit(f"Caltrans lane-closure file for district {district} could not be read ({err}); retaining the previous file.")


def lane_closures(feed, now, ramps=False):
    """The current full closures of a rest area on I-5 in one parsed lane-closure file: facility "Rest Area", type Full,
    route I-5, `now` (Unix seconds) between its start and end, and neither ended (code 1098) nor cancelled (code 1022).
    ramps=True: those of a rest area's exit ramp instead (facility "Off Ramp", leading to a "Rest Area") that last a day
    or more. A record missing a field it needs is skipped. Each: side (1 north, -1 south, 0 unknown), lat, lon, name,
    work, until (its last day as YYYY-MM-DD, or "" when Caltrans gives no end)."""
    out = []
    for rec in feed.get("data") or []:
        try:
            l = rec["lcs"]
            c, loc = l["closure"], l["location"]
            b, e, t = loc["begin"], loc.get("end") or {}, c["closureTimestamp"]
            if c["facility"] != ("Off Ramp" if ramps else "Rest Area") or c["typeOfClosure"] != "Full" or b["beginRoute"] != "I-5":
                continue
            if ramps and ("rest area" not in str(e.get("endLocationName")).lower() or int(t["closureEndEpoch"]) - int(t["closureStartEpoch"]) < 86400):
                continue
            if any(str((c.get(k) or {}).get(f)).lower() == "true" for k, f in (("code1098", "isCode1098"), ("code1022", "isCode1022"))):
                continue
            if not int(t["closureStartEpoch"]) <= now <= int(t["closureEndEpoch"]):
                continue
            flow = str(loc.get("travelFlowDirection", "")).strip().lower()
            end = str(t.get("closureEndDate", ""))
            out.append({"side": 1 if flow == "north" else -1 if flow == "south" else 0, "lat": float(b["beginLatitude"]), "lon": float(b["beginLongitude"]),
                        "name": e.get("endLocationName") or b.get("beginLocationName") or "rest area", "work": str(c.get("typeOfWork", "")),
                        "until": "" if str(t.get("isClosureEndIndefinite")).lower() == "true" or not re.fullmatch(r"\d{4}-\d\d-\d\d", end) else end})
        except (KeyError, TypeError, ValueError):
            continue
    return out


def lcs_overrides(rest, feeds, covered, now, today, ramps=False):
    """Overrides for the rest areas the QuickMap file has no row for (not in `covered`: keys of REST rows it matched, open
    or not) that a current lane-closure record closes. feeds = [(district, parsed file)]. A rest area with several records
    gets the latest end date, or none when any of them has no end. ramps=True: the ones whose exit ramp is closed;
    `covered` is then the keys already listed as not open, because a closed ramp outweighs an "Open" row."""
    hits = {}
    for district, feed in feeds:
        for lc in lane_closures(feed, now, ramps):
            for r in near_rest(rest, lc["lat"], lc["lon"], lc["side"]):
                key = (r["name"], r["side"], r["m"])
                if key not in covered:
                    hits.setdefault(key, (r, district, []))[2].append(lc)
    over = []
    for key in sorted(hits):
        r, district, lcs = hits[key]
        until = "" if "" in [x["until"] for x in lcs] else max(x["until"] for x in lcs)
        why = f"{'Exit ramp closed' if ramps else 'Closed'} due to {lcs[0]['work']}. " + (f"Expected to re-open {until}." if until else "No estimate for when facility will re-open.")
        over.append({"m": r["m"], "side": r["side"], "name": r["name"], "status": "closed", "since": "", "until": until, "src": LCS.format(d=district),
                     "checked": today, "note": f"Caltrans lane closures (district {district}): {lcs[0]['name']}: {why}"[:200]})
    return over


def main():
    if "--kml" in sys.argv:
        kml = open(sys.argv[sys.argv.index("--kml") + 1], encoding="utf-8").read()
    else:
        req = urllib.request.Request(URL, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            kml = r.read().decode("utf-8")
    cal = parse(kml)
    s = open(os.path.join(ROOT, "data", "i5.js"), encoding="utf-8").read()
    rest = [r for r in json.loads(s[s.index("=") + 1: s.rstrip().rindex(";")])["rest"] if r["kind"] == "rest_area" and "lat" in r]
    today = datetime.date.today().isoformat()
    over, seen, pets, both, covered = [], set(), set(), set(), set()
    for c in cal:
        near = near_rest(rest, c["lat"], c["lon"], c["side"])
        if not near:
            print("no I-5 Buddy rest area near", c["name"], file=sys.stderr)
        for r in near:
            key = (r["name"], r["side"], r["m"])
            covered.add(key)
            if c["pet"]:
                pets.add((r["lat"], r["lon"]))
            if c["side"] == 0 and "Northbound & Southbound" in c["name"]:
                both.add(r["m"])
            if c["status"] == "open" or key in seen:
                continue
            seen.add(key)
            over.append({"m": r["m"], "side": r["side"], "name": r["name"], "status": c["status"], "since": "", "until": c["until"],
                         "src": URL, "checked": today, "note": f"Caltrans QuickMap: {c['name']}: {c['text']}"[:200]})
    if not pets or not cal:
        raise SystemExit("Missing I-5 pet amenities or facilities in the Caltrans feed; retaining the previous file.")
    # a rest area the QuickMap file has no row for (Tejon Pass Rest Area - Southbound, 2026-12-18) is not thereby open
    feeds, now = [(d, read_lcs(d)) for d in LCS_DISTRICTS], time.time()
    over += lcs_overrides(rest, feeds, covered, now, today)
    # nor is one that the file calls open while the exit ramp to it is closed for months (Tejon Pass, Maxwell, 2026-12-28)
    over += lcs_overrides(rest, feeds, {(o["name"], o["side"], o["m"]) for o in over}, now, today, ramps=True)
    out = {"pet_area_points": sorted(pets), "both_directions_miles": sorted(both), "_note": "Rest-area status overrides read by tools/build.py (REST[].status, .src, .until). Written by tools/rest_status.py "
                    "from Caltrans QuickMap's rest area file and, for a rest area that file has no row for or whose exit ramp is closed, Caltrans' lane-closure list; only rest areas that are not open are listed. build.py ignores an "
                    "entry older than REST_STATUS_DAYS or past its reopening date: run tools/rest_status.py right before a release.",
           "checked": today, "source": URL, "i5_rest_areas_in_feed": len(cal),
           "overrides": sorted(over, key=lambda o: (o["m"], o["side"]))}
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    print(f"{len(cal)} I-5 rest areas in the Caltrans file, {len(over)} not open -> tools/rest-status.json")
    for o in out["overrides"]:
        print(f"  {o['status']:<9} {o['name']} (mile {o['m']}, {'N' if o['side'] == 1 else 'S' if o['side'] == -1 else 'both'}){' until ' + o['until'] if o['until'] else ''}{'' if o['src'] == URL else ' [lane-closure list]'}")


if __name__ == "__main__":
    main()
