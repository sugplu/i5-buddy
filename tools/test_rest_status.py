#!/usr/bin/env python3
"""Checks for tools/rest_status.py: Caltrans' lane-closure list fills in a rest area that the QuickMap rest area file has no row for.

Run: python3 tools/test_rest_status.py
No network, browser or audio is needed. The records below are cut down from what Caltrans published on 2026-12-18: the
QuickMap file (quickmap.dot.ca.gov/data/srra.kml) listed only "TEJON PASS REST AREA - Northbound", closed, while the lane-closure
files (cwwp2.dot.ca.gov/data/d7/lcs/lcsStatusD07.json) had a full closure of "Tejon Pass Rest Area - Southbound" as well.
"""
import contextlib, datetime, io, json, os, sys, tempfile, unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rest_status as rs

NOW = 1797643000   # 2026-12-18 17:16 PST
NB = {"m": 206.14, "name": "Tejon Pass Rest Area - Northbound", "side": 1, "kind": "rest_area", "lat": 34.82577, "lon": -118.87023}
SB = {"m": 206.19, "name": "Tejon Pass Rest Area - Southbound", "side": -1, "kind": "rest_area", "lat": 34.82815, "lon": -118.87237}
ALISO = {"m": 59.4, "name": "Aliso Creek Rest Area (Northbound)", "side": 1, "kind": "rest_area", "lat": 33.269, "lon": -117.436}
REST = [NB, SB, ALISO]
key = lambda r: (r["name"], r["side"], r["m"])


def record(flow="South", lat=34.8286, lon=-118.8723, name="Tejon Pass Rest Area - Southbound", facility="Rest Area", closure="Full",
           work="Rest Area Maintenance", start=1778882460, end=32503708740, end_date="2999-12-31", indefinite="true",
           ended="false", cancelled="false", route="I-5"):
    """One record of a lane-closure file, with the fields rest_status.py reads (values as strings, as Caltrans writes them)."""
    return {"lcs": {"index": "T5PA-0001-2026-05-15-15:01:00",
                    "location": {"travelFlowDirection": flow,
                                 "begin": {"beginRoute": route, "beginLatitude": str(lat), "beginLongitude": str(lon), "beginLocationName": "Golden State Freeway, Route 5"},
                                 "end": {"endLocationName": name}},
                    "closure": {"facility": facility, "typeOfClosure": closure, "typeOfWork": work,
                                "closureTimestamp": {"closureStartEpoch": str(start), "closureEndEpoch": str(end), "closureEndDate": end_date, "isClosureEndIndefinite": indefinite},
                                "code1097": {"isCode1097": "false"}, "code1098": {"isCode1098": ended}, "code1022": {"isCode1022": cancelled}}}}


def feed(*records):
    return {"data": list(records)}


def placemark(title, lat, lon, status, pet=False):
    amenities = '<p><strong>Amenities:</strong> <div><input class="QMInfo" type="checkbox" checked="checked" disabled="disabled"><div>Pet Area</div></div></p>' if pet else ""
    return (f'<Placemark id="p"><name> </name><description><![CDATA[<div class="iw-header-left">Safety Roadside Rest Area</div><div class="iw-body"><h2 class="iw-title">{title}</h2>'
            f'<p class="iw-text"><strong>SRRA No.</strong>: 1</p><p class="iw-text"><strong>Route:</strong> 5 <br/><strong>Location:</strong> x</br><strong>City:</strong> y</p>'
            f'<p class="iw-text"><strong>Status:</strong> {status}</p>{amenities}<p class="iw-attribution"> Information courtesy of <strong>Caltrans</strong> </p></div>]]></description>'
            f'<Point><coordinates>{lon},{lat}</coordinates></Point></Placemark>')


class LaneClosureTest(unittest.TestCase):
    def test_the_southbound_rest_area_the_quickmap_file_leaves_out_is_closed(self):
        over = rs.lcs_overrides(REST, [(7, feed(record("North", 34.8257, -118.8700, "Tejon Pass Rest Area - Northbound"), record()))], {key(NB), key(ALISO)}, NOW, "2026-12-18")
        self.assertEqual(len(over), 1)
        o = over[0]
        self.assertEqual((o["name"], o["side"], o["m"], o["status"], o["until"], o["checked"]), (SB["name"], -1, 206.19, "closed", "", "2026-12-18"))
        self.assertEqual(o["src"], "https://cwwp2.dot.ca.gov/data/d7/lcs/lcsStatusD07.json")
        self.assertIn("Rest Area Maintenance", o["note"])

    def test_a_rest_area_the_quickmap_file_lists_is_not_second_guessed(self):
        # its QuickMap row (open or closed) decides, the lane-closure list is not asked
        self.assertEqual(rs.lcs_overrides(REST, [(7, feed(record()))], {key(NB), key(SB), key(ALISO)}, NOW, "2026-12-18"), [])

    def test_only_a_current_full_closure_of_the_rest_area_itself_on_i5_counts(self):
        for what, rec in {"ramp only": record(facility="Off Ramp"), "a lane": record(closure="Lane"), "mainline": record(facility="Mainline"), "another route": record(route="SR-299"),
                          "not started yet": record(start=NOW + 3600), "already over": record(end=NOW - 3600, indefinite="false", end_date="2026-12-18"),
                          "ended (code 1098)": record(ended="true"), "cancelled (code 1022)": record(cancelled="true"), "no closure section": {"lcs": {"location": {}}}, "not a record": {}}.items():
            with self.subTest(what):
                self.assertEqual(rs.lane_closures(feed(rec), NOW), [])
        self.assertEqual(len(rs.lane_closures(feed(record()), NOW)), 1)

    def test_a_closed_exit_ramp_closes_a_rest_area_that_quickmap_calls_open(self):
        # 2026-12-28: QuickMap had both Tejon Pass rest areas "Open", district 6 both exit ramps fully closed to 2027-04-21
        ramp = dict(facility="Off Ramp", work="Miscellaneous Work", start=1778482860, end=1808377140, end_date="2027-04-21", indefinite="false")
        feeds = [(6, feed(record("North", 34.825437, -118.873354, "Tejon Pass Rest Area - Northbound", **ramp), record("South", 34.829233, -118.871022, **ramp)))]
        over = rs.lcs_overrides(REST, feeds, set(), NOW, "2026-12-28", ramps=True)
        self.assertEqual([(o["name"], o["side"], o["status"], o["until"]) for o in over], [(NB["name"], 1, "closed", "2027-04-21"), (SB["name"], -1, "closed", "2027-04-21")])
        self.assertIn("Exit ramp closed due to Miscellaneous Work", over[0]["note"])
        self.assertEqual(over[0]["src"], "https://cwwp2.dot.ca.gov/data/d6/lcs/lcsStatusD06.json")
        # one that is listed as closed already is not listed twice
        self.assertEqual([o["side"] for o in rs.lcs_overrides(REST, feeds, {key(NB)}, NOW, "2026-12-28", ramps=True)], [-1])

    def test_only_a_long_full_closure_of_its_own_exit_ramp_counts(self):
        ramp = dict(facility="Off Ramp", start=NOW - 3600, end=NOW + 30 * 86400, indefinite="false", end_date="2027-01-17")
        self.assertEqual(len(rs.lane_closures(feed(record(**ramp)), NOW, ramps=True)), 1)
        for what, change in {"night work": {"end": NOW + 6 * 3600}, "the entrance ramp": {"facility": "On Ramp"}, "one lane of it": {"closure": "Lane"}, "a town's exit": {"name": "Lebec Road"},
                             "no name": {"name": None}, "another route": {"route": "SR-138"}, "not started yet": {"start": NOW + 60}, "already over": {"start": NOW - 9 * 86400, "end": NOW - 60},
                             "ended (code 1098)": {"ended": "true"}, "cancelled (code 1022)": {"cancelled": "true"}, "the rest area itself": {"facility": "Rest Area"}}.items():
            with self.subTest(what):
                self.assertEqual(rs.lane_closures(feed(record(**{**ramp, **change})), NOW, ramps=True), [])

    def test_the_closure_must_be_on_the_same_side(self):
        over = rs.lcs_overrides(REST, [(7, feed(record("North")))], set(), NOW, "2026-12-18")
        self.assertEqual([o["side"] for o in over], [1])   # a northbound record closes the northbound rest area only

    def test_an_end_date_is_the_reopening_date_unless_one_record_has_none(self):
        dated = record(end=1808377140, end_date="2027-04-21", indefinite="false")
        self.assertEqual([o["until"] for o in rs.lcs_overrides(REST, [(6, feed(dated))], {key(NB)}, NOW, "2026-12-18")], ["2027-04-21"])
        later = record(end=1820000000, end_date="2027-09-01", indefinite="false")
        self.assertEqual([o["until"] for o in rs.lcs_overrides(REST, [(6, feed(dated, later))], {key(NB)}, NOW, "2026-12-18")], ["2027-09-01"])
        self.assertEqual([o["until"] for o in rs.lcs_overrides(REST, [(6, feed(dated, record()))], {key(NB)}, NOW, "2026-12-18")], [""])


class FeedTest(unittest.TestCase):
    def read_with(self, urlopen):
        with mock.patch.object(rs.urllib.request, "urlopen", urlopen), mock.patch.object(rs, "time", mock.Mock(sleep=lambda s: None)):
            return rs.read_lcs(7)

    def test_a_file_that_cannot_be_read_stops_the_run(self):
        for what, urlopen in {"offline": mock.Mock(side_effect=OSError("offline")), "not json": mock.MagicMock(return_value=io.BytesIO(b"<html>"))}.items():
            with self.subTest(what), self.assertRaises(SystemExit) as stop:
                self.read_with(urlopen)
            self.assertIn("district 7", str(stop.exception))
            self.assertIn("retaining the previous file", str(stop.exception))

    def test_a_file_without_a_list_of_closures_stops_the_run(self):
        with self.assertRaises(SystemExit):
            self.read_with(mock.MagicMock(return_value=io.BytesIO(b'{"data": "no"}')))

    def test_a_good_file_is_returned(self):
        got = self.read_with(mock.MagicMock(return_value=io.BytesIO(json.dumps(feed(record())).encode())))
        self.assertEqual(len(got["data"]), 1)


class RunTest(unittest.TestCase):
    def test_the_whole_run_lists_the_quickmap_closure_and_the_one_it_missed(self):
        with tempfile.TemporaryDirectory() as folder:
            os.makedirs(os.path.join(folder, "data"))
            with open(os.path.join(folder, "data", "i5.js"), "w", encoding="utf-8") as f:
                f.write("window.I5DATA=" + json.dumps({"rest": REST}) + ";\n")
            kml = os.path.join(folder, "srra.kml")
            with open(kml, "w", encoding="utf-8") as f:
                f.write("<kml>" + placemark("TEJON PASS REST AREA - Northbound", 34.8257, -118.87, "Closed due to Rest Area Maintenance<br>No estimate for when facility will re-open.")
                        + placemark("ALISO CREEK REST AREA - Northbound", 33.269, -117.436, "Open", pet=True) + "</kml>")
            out = os.path.join(folder, "rest-status.json")
            lcs = {6: feed(), 7: feed(record("North", 34.8257, -118.8700, "Tejon Pass Rest Area - Northbound"), record())}
            with mock.patch.object(rs, "ROOT", folder), mock.patch.object(rs, "OUT", out), mock.patch.object(rs, "LCS_DISTRICTS", (6, 7)), \
                    mock.patch.object(rs, "read_lcs", lambda d: lcs[d]), mock.patch.object(rs, "time", mock.Mock(time=lambda: NOW)), \
                    mock.patch.object(sys, "argv", ["rest_status.py", "--kml", kml]), contextlib.redirect_stdout(io.StringIO()):
                rs.main()
            with open(out, encoding="utf-8") as f:
                got = json.load(f)
        self.assertEqual(got["i5_rest_areas_in_feed"], 2)
        self.assertEqual([(o["name"], o["status"], o["src"].split("/")[2]) for o in got["overrides"]],
                         [(NB["name"], "closed", "quickmap.dot.ca.gov"), (SB["name"], "closed", "cwwp2.dot.ca.gov")])
        self.assertTrue(all(o["checked"] == datetime.date.today().isoformat() for o in got["overrides"]))

    def test_the_whole_run_believes_a_closed_exit_ramp_over_an_open_row(self):
        with tempfile.TemporaryDirectory() as folder:
            os.makedirs(os.path.join(folder, "data"))
            with open(os.path.join(folder, "data", "i5.js"), "w", encoding="utf-8") as f:
                f.write("window.I5DATA=" + json.dumps({"rest": REST}) + ";\n")
            kml = os.path.join(folder, "srra.kml")
            with open(kml, "w", encoding="utf-8") as f:
                f.write("<kml>" + placemark("TEJON PASS REST AREA - Northbound", 34.8257, -118.87, "Open") + placemark("TEJON PASS REST AREA - Southbound", 34.8286, -118.8723, "Open")
                        + placemark("ALISO CREEK REST AREA - Northbound", 33.269, -117.436, "Open", pet=True) + "</kml>")
            out = os.path.join(folder, "rest-status.json")
            lcs = {6: feed(record("South", 34.829233, -118.871022, facility="Off Ramp", end=1808377140, end_date="2027-04-21", indefinite="false")), 7: feed()}
            with mock.patch.object(rs, "ROOT", folder), mock.patch.object(rs, "OUT", out), mock.patch.object(rs, "LCS_DISTRICTS", (6, 7)), \
                    mock.patch.object(rs, "read_lcs", lambda d: lcs[d]), mock.patch.object(rs, "time", mock.Mock(time=lambda: NOW)), \
                    mock.patch.object(sys, "argv", ["rest_status.py", "--kml", kml]), contextlib.redirect_stdout(io.StringIO()):
                rs.main()
            with open(out, encoding="utf-8") as f:
                got = json.load(f)
        self.assertEqual([(o["name"], o["status"], o["until"]) for o in got["overrides"]], [(SB["name"], "closed", "2027-04-21")])   # the northbound row stays open


if __name__ == "__main__":
    unittest.main()
