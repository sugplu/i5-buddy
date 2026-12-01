// I-5 Buddy "Road ahead" (module). Owns #roadAhead on the Ahead tab (Drive until 3.0.2): an elevation profile of the road in front of you with
// the hills tinted by steepness, the highest point, the steepest climb and descent (grade %), forecast points and traffic.
//
//   The chart   data.ELEV (feet at every whole corridor mile), read in your direction of travel: the next 50 miles, or
//               everything to your destination (to the end of the road when there is none). Before a trip starts it shows
//               the whole road from the Mexico border to the Oregon line, with its big climbs named.
//   Numbers     Climb (feet gained), Top (highest point and how far), Steepest (grade: feet per mile / 5280, smoothed over
//               3 miles; its distance is where that run STARTS, in the tile, the summary line and the screen-reader text alike).
//               A visually hidden paragraph says the same for screen readers.
//   Along it    Your position (api.ride.svg() when the rides module has loaded, else a dot), forecasts from
//               api.live.weatherAlong() and incidents from the "traffic" bus event (tap one to read it).
// It redraws when you move half a mile, and when the settings, the traffic, the weather, the ride or the destination change.
// Nothing here uses the network. Colors come from the app.css tokens, so both themes work.

import { t, loc } from "./i18n.js";
import * as i18n from "./i18n.js";
const W = 360, H = 200;               // chart coordinates (the svg scales to the screen; text and markers are HTML on top)
const XL = 18, XR = 342;              // left and right edge of the plot
const AHEAD = 50;                     // miles in the short view
const FT_MI = 5280;
const GRADE_MIN = 3;                  // label a climb or descent only when it is at least this steep (%)
const MOVE_MI = 0.5;                  // redraw after moving this far
const MAX_PTS = 160;                  // points drawn
const BACK = 0.3;                     // an incident this far behind still counts
const TICK = 30e3;                    // look again for old traffic this often

let api = null, S = null, settings = null, bus = null, store = null, data = {}, ui = {};
let root = null, head = null, body = null, group = null, btnNear = null, btnTrip = null;
let mode = "near";                    // "near" (next 50 miles) | "trip" (to the destination or the end of the road)
// The tab the chart lives on (3.0.2: moved from Drive to Ahead). It draws only while that tab shows and catches up when
// it opens.
const HOME = "ahead";
let lastM = null, lastDir = null, lastSig = "", tab = "drive", dirty = true;
let traffic = [];                     // from the "traffic" bus event: corridor incidents with m
let sel = null;                       // the tapped marker: "tr:<first id>" | "wx:<m>"
let renders = 0, last = null;
let chartPx = 0;                      // the chart's width when it was last drawn (a redraw on resize only when it changed)

const SVGNS = "http://www.w3.org/2000/svg";
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function sv(tag, attrs, cls) {
  const e = document.createElementNS(SVGNS, tag);
  if (cls) e.setAttribute("class", cls);
  for (const k in attrs || {}) e.setAttribute(k, String(attrs[k]));
  return e;
}
/** A small warning triangle (decorative). */
function warnIcon() {
  const i = sv("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" }, "ra-warn");
  i.append(sv("path", { d: "M12 2.6 1.4 20.8h21.2L12 2.6Zm-1.1 6.6h2.2v6.1h-2.2V9.2Zm0 7.7h2.2v2.2h-2.2v-2.2Z", fill: "currentColor", "fill-rule": "evenodd" }));
  return i;
}
function warn(e) { try { console.warn("[roadahead]", (e && e.message) || e); } catch {} }
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ft = n => t("roadahead.n_ft", { n: Math.round(n).toLocaleString(loc("en-US")) });
const mi = d => (d < 0.5 ? t("roadahead.right_here") : d < 1.5 ? t("roadahead.1_mi") : t("roadahead.d_mi", { d: Math.round(d) }));
const miWords = d => (d < 0.5 ? t("roadahead.right_here") : d < 1.5 ? t("roadahead.about_a_mile") : t("roadahead.about_d_miles", { d: Math.round(d) }));

/* ---------- the road's shape ---------- */
const elevAt = m => (data.elevAt ? data.elevAt(m) : null);
function maxM() { return Number.isFinite(data.MAX_M) ? data.MAX_M : (data.ELEV ? data.ELEV.length - 1 : 797); }

/** Fine profile every mile: m0 is where it starts, sign +1 northbound / -1 southbound, L the length in miles.
    Returns {L, t[], e[] (feet), s[] (smoothed), g[] (grade %, 3-mile window, + = climbing)}. Pure given the data. */
function profile(m0, sign, L) {
  L = Math.max(1, L);
  const t = [], e = [];
  for (let x = 0; x < L; x++) t.push(x);
  t.push(L);
  for (const x of t) e.push(elevAt(clamp(m0 + sign * x, 0, maxM())));
  const s = e.map((v, i) => (i === 0 || i === e.length - 1 ? v : 0.25 * e[i - 1] + 0.5 * v + 0.25 * e[i + 1]));
  const g = t.map(x => {
    const a = Math.max(0, x - 1.5), b = Math.min(L, x + 1.5);
    const ea = elevAt(clamp(m0 + sign * a, 0, maxM())), eb = elevAt(clamp(m0 + sign * b, 0, maxM()));
    return b > a ? (eb - ea) / ((b - a) * FT_MI) * 100 : 0;
  });
  return { L, t, e, s, g };
}
/** A named spot near mile m: a pass, summit or peak in the places, else the landscape zone's name. */
function nameNear(m) {
  try {
    let best = null;
    for (const p of data.PLACES || []) {
      const d = Math.abs(p.m - m);
      if (d <= 2.5 && /\b(pass|summit|grade|peak|butte|mount|mountain|ridge|crags|hill)\b/i.test(p.name) && (!best || d < best.d)) best = { d, name: p.name };
    }
    if (best) return best.name;
    const z = data.zoneAt && data.zoneAt(m);
    return z ? z.label : null;
  } catch { return null; }
}
/** The run of miles around index i where the grade stays on the same side and at least `thr` steep. */
function runAround(g, i, sign, thr) {
  let a = i, b = i;
  while (a > 0 && g[a - 1] * sign >= thr) a--;
  while (b < g.length - 1 && g[b + 1] * sign >= thr) b++;
  return [a, b];
}
/** Feet climbed and descended, ignoring wiggles smaller than `thr` feet (the elevation data has a little noise at
    overpasses and cuts; adding up every small rise would inflate a flat road). */
function gain(e, thr) {
  let up = 0, down = 0, base = e[0], ext = e[0], trend = 0;
  for (let i = 1; i < e.length; i++) {
    const v = e[i];
    if (trend >= 0) {
      if (v > ext) ext = v;
      if (ext - v >= thr) { up += ext - base; trend = -1; base = ext; ext = v; }
    } else {
      if (v < ext) ext = v;
      if (v - ext >= thr) { down += base - ext; trend = 1; base = ext; ext = v; }
    }
  }
  if (trend >= 0) up += ext - base; else down += base - ext;
  return { up, down };
}
/** Facts about a profile: climb, top, steepest climb and descent. */
function analyse(pr, m0, sign) {
  const { e, s, g, t } = pr;
  const { up, down } = gain(s, pr.L > 80 ? 80 : 30);
  let topI = 0;
  for (let i = 1; i < e.length; i++) if (e[i] > e[topI]) topI = i;
  let ci = 0, di = 0;
  for (let i = 1; i < g.length; i++) { if (g[i] > g[ci]) ci = i; if (g[i] < g[di]) di = i; }
  const mk = (i, sg) => {
    const pct = Math.abs(g[i]);
    if (pct < GRADE_MIN - 0.5) return null;
    const [a, b] = runAround(g, i, sg, Math.max(2, pct * 0.6));
    return { pct, i, d: t[i], a: t[a], b: t[b], len: Math.max(3, t[b] - t[a] + 1), m: m0 + sign * t[i] };
  };
  const climb = mk(ci, 1), desc = mk(di, -1);
  const lo = Math.min(...e), hi = Math.max(...e);
  return {
    up, down, top: { ft: e[topI], d: t[topI], m: m0 + sign * t[topI], name: nameNear(m0 + sign * t[topI]) },
    climb, desc, lo, hi,
    steep: climb && (!desc || climb.pct >= desc.pct) ? { ...climb, kind: "climb" } : desc ? { ...desc, kind: "descent" } : null,
  };
}
/** The few biggest summits in a long view (the whole road, or all the way to a destination). Local highs that stand
    well above the land around them, highest first. */
function summits(pr, m0, sign, n = 3) {
  const { e, t } = pr, out = [];
  for (let i = 3; i < e.length - 3; i++) {
    let hi = true, lo = Infinity;
    for (let k = -12; k <= 12; k++) { const v = e[i + k]; if (v === undefined) continue; if (v > e[i]) { hi = false; break; } }
    if (!hi) continue;
    for (let k = -40; k <= 40; k++) { const v = e[i + k]; if (v !== undefined) lo = Math.min(lo, v); }
    if (e[i] - lo >= 900) out.push({ i, d: t[i], ft: e[i], m: m0 + sign * t[i], prom: e[i] - lo });
  }
  return out.sort((a, b) => b.prom - a.prom).slice(0, n).sort((a, b) => a.d - b.d).map(p => ({ ...p, name: nameNear(p.m) }));
}
const stepClass = pct => (pct < 2 ? 0 : pct < 4 ? 1 : pct < 6 ? 2 : 3);
const STEP_WORD = [t("roadahead.easy"), t("roadahead.moderate"), t("roadahead.steep"), t("roadahead.very_steep")];

/* ---------- what is shown ---------- */
function destAhead() {
  const d = S && S.dest;
  if (!d || S.m == null || !Number.isFinite(d.m)) return null;
  const x = dirAhead(d.m);
  return x > 2 ? { name: String(d.name || t("roadahead.your_destination")), d: x } : null;
}
const dirAhead = x => (S.dir === "N" ? x - S.m : S.m - x);
function endAhead() { return S.dir === "N" ? maxM() - S.m : S.m; }
const endName = () => {
  const E = data.ENDS && data.ENDS[S.dir === "N" ? "N" : "S"];
  return E ? E.short : t("roadahead.the_end_of_the_road");
};

/** What to draw right now: {pre, m0, sign, L, ...}. */
function plan() {
  if (!data.ELEV || !data.ELEV.length) return null;
  if (S.m == null) return { pre: true, m0: 0, sign: 1, L: maxM(), label: t("roadahead.the_whole_road") };
  const sign = S.dir === "N" ? 1 : -1;
  const rest = Math.max(1, endAhead());
  const dest = destAhead();
  const tripL = Math.min(rest, dest ? dest.d : rest);
  const canToggle = tripL > AHEAD + 2;
  const useTrip = canToggle && mode === "trip";
  const L = useTrip ? tripL : Math.min(AHEAD, rest);
  return { pre: false, m0: S.m, sign, L, trip: useTrip, canToggle, tripName: dest ? dest.name : endName(), tripL, rest,
    label: useTrip ? t("roadahead.to_x1", { x1: dest ? dest.name : endName() }) : t("roadahead.next_l_miles", { L: Math.round(L) }) };
}

function rideNode() {
  try {
    const r = api && api.ride;
    if (r && typeof r.svg === "function") {
      const v = r.svg({ size: 46, facing: "right", zz: false });   // rides.js: <svg> element, faces right like the chart runs
      if (v && v.nodeType === 1) return v.cloneNode(true);
      if (typeof v === "string" && /^\s*<svg/i.test(v)) {
        const tpl = document.createElement("template");
        tpl.innerHTML = v.trim();
        const n = tpl.content.firstElementChild;
        if (n) return n;
      }
    }
  } catch (e) { warn(e); }
  return null;
}
function weatherPoints(L, pre) {
  if (pre || settings.live !== true) return [];
  try {
    const f = api.live && api.live.weatherAlong;
    if (typeof f !== "function") return [];
    return (f() || []).map(w => ({ ...w, x: dirAhead(w.m) })).filter(w => w && Number.isFinite(w.x) && w.x >= 0 && w.x <= L + 0.5 && Number.isFinite(w.tempF));
  } catch (e) { warn(e); return []; }
}
const isRamp = it => /ramp/i.test(it.title || "");
/** live.js's traffic state ({old, updated, ...}), or null when that module is not there. */
function trafficInfo() {
  try { const f = api.live && api.live.trafficInfo; return typeof f === "function" ? (f() || null) : null; } catch { return null; }
}
/** "20 min ago", "1 h 5 min ago". */
function agoWords(t) {
  const m = Math.max(1, Math.round((Date.now() - t) / 60e3));
  if (m < 60) return i18n.t("roadahead.m_min_ago", { m });
  const h = Math.floor(m / 60), r = m % 60;
  return r ? i18n.t("roadahead.h_h_r_min_ago", { h, r }) : i18n.t("roadahead.h_h_ago", { h });
}
/** Incidents ahead in the driver's direction. Each says whether it is old (the whole traffic list is, or live.js kept it
    from an earlier answer while its source was not answering) and, then, when it was last confirmed. */
function trafficPoints(L, pre) {
  if (pre || settings.live !== true) return [];
  const info = trafficInfo(), allOld = !!(info && info.old);
  return traffic.filter(it => it && Number.isFinite(it.m) && !isRamp(it) && (!it.dir || it.dir === S.dir))
    .map(it => { const old = allOld || it.old === true; return { ...it, x: dirAhead(it.m), old, asOf: old ? (Number(it.asOf) || (info && Number(info.updated)) || null) : null }; })
    .filter(it => it.x >= -BACK && it.x <= L).sort((a, b) => a.x - b.x);
}
const isSevere = it => it.kind === "crash" || it.kind === "closure";
/** Group incidents that would sit on top of each other on the chart. */
function clusters(list, L) {
  const out = [];
  for (const it of list) {
    const x = XL + clamp(it.x, 0, L) / L * (XR - XL);
    const c = out[out.length - 1];
    if (c && x - c.x < 15) { c.items.push(it); c.severe = c.severe || isSevere(it); c.old = c.old && !!it.old; } else out.push({ x, items: [it], severe: isSevere(it), old: !!it.old });
  }
  return out;
}
function trWords(it) {
  return `${it.old ? t("roadahead.as_of_x1", { x1: it.asOf ? agoWords(it.asOf) : t("roadahead.a_while_ago") }) : ""}${it.title || t("roadahead.traffic")}, ${mi(Math.max(0, it.x))}${it.x < 0.5 ? "" : t("roadahead.ahead")}${it.detail ? `. ${it.detail}` : ""}${it.until ? t("roadahead.until_until", { until: it.until }) : ""}`;
}

/* ---------- drawing ---------- */
function smoothPath(pts, close, yBase) {
  // quadratic curve through the midpoints of the polyline: round, no overshoot
  if (pts.length < 2) return "";
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += `Q${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const l = pts[pts.length - 1];
  d += `L${l[0].toFixed(1)} ${l[1].toFixed(1)}`;
  if (close) d += `L${l[0].toFixed(1)} ${yBase}L${pts[0][0].toFixed(1)} ${yBase}Z`;
  return d;
}
function niceStep(range) {
  for (const s of [100, 200, 250, 500, 1000, 2000]) if (range / s <= 4) return s;
  return 2000;
}
function xTicks(L, pre, endLabel) {
  if (pre) {
    const ends = data.ENDS || {};
    return [[0, (ends.S && ends.S.short) || t("roadahead.start")], ...[200, 400, 600].filter(v => v < L - 60).map(v => [v, `${v}`]), [L, (ends.N && ends.N.short) || t("roadahead.end")]];
  }
  const step = L <= 60 ? 10 : L <= 150 ? 25 : L <= 320 ? 50 : 100;
  const out = [[0, t("roadahead.now")]];
  for (let v = step; v < L - Math.max(step * 0.45, L * 0.12); v += step) out.push([v, t("roadahead.v_mi", { v })]);
  out.push([L, endLabel || t("roadahead.l_mi", { L: Math.round(L) })]);
  return out;
}
/** The label's width in chart units, roughly (a monospace pill is about 7.7 units a character). */
const lw = (text, k = 5.6) => String(text).length * k + 14;
/** Put the flag pills on the chart, in pixels, after the chart is in the page. Biggest summit first: each pill goes in the first
    of the rows where it is clear of every pill already in that row, clamped inside the chart (never clipped at an edge); a pill
    that fits nowhere shows just its height ("1,745 ft"); one that still fits nowhere is left out (stem and dot too), so the
    lowest-prominence summit is the one that goes. Returns false when the chart has no size yet (its tab is hidden). */
function placeFlags(chart, svg, items, { top, rows }) {
  if (!items.length) return true;
  const cw = chart.getBoundingClientRect().width, laid = cw > 0;
  const px = laid ? cw : W, k = px / W, EDGE = 3, GAP = 6;
  for (const it of items) {
    // the width of both wordings, measured (or, with no layout, estimated at 7.7 units a character)
    it.pill.textContent = it.label; it.w = laid ? it.pill.getBoundingClientRect().width : lw(it.label, 7.7);
    it.pill.textContent = it.short; it.ws = laid ? it.pill.getBoundingClientRect().width : lw(it.short, 7.7);
    it.pill.textContent = it.label;
  }
  // two rows must not touch: step them by at least a pill's height (the chart is scaled down on a small screen, the pills are not)
  const rowStep = Math.max(22, ((laid ? Math.max(...items.map(it => it.pill.getBoundingClientRect().height)) : 20) + 3) / k);
  const rowsIn = Array.from({ length: Math.max(1, rows) }, () => []);
  for (const it of items.slice().sort((a, b) => b.prom - a.prom)) {
    for (const [text, w] of [[it.label, it.w], [it.short, it.ws]]) {
      if (it.placed) break;
      for (let r = 0; r < rowsIn.length && !it.placed; r++) {
        const c = clamp(it.x * k, EDGE + w / 2, px - EDGE - w / 2);
        if (rowsIn[r].every(q => Math.abs(c - q.c) >= (w + q.w) / 2 + GAP)) {
          rowsIn[r].push({ c, w });
          it.placed = { text, c, w, r };
        }
      }
    }
  }
  for (const it of items) {
    if (!it.placed) { it.pill.remove(); continue; }
    const { text, c, w, r } = it.placed, fy = top - 14 - r * rowStep;
    if (it.pill.textContent !== text) it.pill.textContent = text;
    it.pill.style.left = (c / px * 100).toFixed(2) + "%";
    it.pill.style.top = (fy / H * 100).toFixed(2) + "%";
    // the stem runs from the pill's underside down to the summit's dot (slanted a little when the pill was nudged sideways)
    const sx = clamp(it.x, (c - w / 2 + 10) / k, (c + w / 2 - 10) / k);
    svg.append(sv("line", { x1: sx.toFixed(1), x2: it.x.toFixed(1), y1: (fy + 8).toFixed(1), y2: (it.y - 1).toFixed(1) }, "ra-stem"),
      sv("circle", { cx: it.x.toFixed(1), cy: it.y.toFixed(1), r: 3.2 }, "ra-peak"));
  }
  return laid;
}

function render(force) {
  if (!root) return;
  const p = plan();
  if (!p) { root.hidden = true; return; }
  root.hidden = false;
  renders++;
  const sign = p.sign, m0 = p.m0, L = p.L;
  const pr = profile(m0, sign, L);
  const an = analyse(pr, m0, sign);
  const wx = weatherPoints(L, p.pre);
  const trf = clusters(trafficPoints(L, p.pre), L);
  const long = p.pre || p.L > 80;
  const flags = long ? summits(pr, m0, sign, 3) : (an.top.d >= 1.5 && an.top.ft - an.lo >= 250 && an.top.ft - pr.e[0] >= 120 ? [{ i: 0, d: an.top.d, ft: an.top.ft, m: an.top.m, name: an.top.name, prom: an.top.ft - an.lo }] : []);
  last = { pre: p.pre, mode: p.pre ? "pre" : p.trip ? "trip" : "near", L, m0, dir: S.dir, climb: Math.round(an.up), descent: Math.round(an.down), top: an.top, steep: an.steep, climbRun: an.climb, descRun: an.desc,
    flags: flags.map(f => ({ ft: f.ft, d: f.d, name: f.name })), weather: wx.length, traffic: trf.reduce((n, c) => n + c.items.length, 0), clusters: trf.length, renders };

  // y scale
  const lane = wx.length ? 38 : 0;
  const flagRows = flags.length ? (long && flags.length > 1 ? 2 : 1) : 0;
  const plotTop = lane + 26 + flagRows * 4 + (flags.length ? 22 : 0);
  const plotBot = H - 6;
  let lo = Math.min(...pr.s), hi = Math.max(...pr.s);
  if (hi - lo < 700) { const mid = (hi + lo) / 2; lo = mid - 350; hi = mid + 350; }
  if (lo < 0) { hi -= lo; lo = 0; }                      // nothing on I-5 is below sea level: no negative feet on the scale
  const yOf = v => plotBot - 16 - (v - lo) / (hi - lo) * (plotBot - 16 - plotTop);
  const xOf = x => XL + clamp(x, 0, L) / L * (XR - XL);
  const k = Math.max(1, Math.ceil(pr.L / MAX_PTS));
  const pts = [];
  for (let i = 0; i < pr.t.length; i += k) {
    let m = -Infinity, at = i;
    for (let j = i; j < Math.min(pr.t.length, i + k); j++) if (pr.s[j] > m) { m = pr.s[j]; at = j; }
    pts.push([xOf(pr.t[k === 1 ? i : at]), yOf(k === 1 ? pr.s[i] : m), i]);
  }
  if (pts[pts.length - 1][0] < XR - 0.5) pts.push([XR, yOf(pr.s[pr.s.length - 1]), pr.t.length - 1]);
  const lineD = smoothPath(pts, false), areaD = smoothPath(pts, true, H);

  // build the svg
  const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, class: "ra-svg", "aria-hidden": "true", focusable: "false" });
  const defs = sv("defs");
  const fade = sv("linearGradient", { id: "raFade", x1: 0, y1: 0, x2: 0, y2: 1 });
  fade.append(sv("stop", { offset: 0, style: "stop-color:var(--surface);stop-opacity:0" }), sv("stop", { offset: 0.5, style: "stop-color:var(--surface);stop-opacity:.72" }), sv("stop", { offset: 0.92, style: "stop-color:var(--surface);stop-opacity:1" }));
  const sheen = sv("linearGradient", { id: "raSheen", x1: 0, y1: 0, x2: 0, y2: 1 });
  sheen.append(sv("stop", { offset: 0, style: "stop-color:var(--fg);stop-opacity:.22" }), sv("stop", { offset: 0.35, style: "stop-color:var(--fg);stop-opacity:0" }));
  const clip = sv("clipPath", { id: "raClip" });
  clip.append(sv("path", { d: areaD }));
  defs.append(fade, sheen, clip);
  svg.append(defs);
  // grid: the dashed lines go under the profile; their labels are drawn on top of it (below), on the side where the line is out of the way
  const stepFt = niceStep(hi - lo);
  const gridLabels = [];
  for (let v = Math.ceil(lo / stepFt) * stepFt; v < hi; v += stepFt) {
    const y = yOf(v);
    if (y < plotTop + 12 || y > plotBot - 18) continue;
    svg.append(sv("line", { x1: XL, x2: XR, y1: y.toFixed(1), y2: y.toFixed(1) }, "ra-grid"));
    gridLabels.push([v, y]);
  }
  // tinted bands, clipped to the area
  const g = sv("g", { "clip-path": "url(#raClip)" });
  let run = null;
  const runs = [];
  const bandEnd = (x1, i1) => { if (run) { g.append(sv("rect", { x: run.x.toFixed(1), y: 0, width: Math.max(0.5, x1 - run.x + 0.6).toFixed(1), height: H }, "ra-b ra-b" + run.c)); runs.push({ c: run.c, i0: run.i, i1 }); run = null; } };
  for (let i = 0; i < pts.length - 1; i++) {
    const midI = Math.min(pr.g.length - 1, Math.round((pts[i][2] + pts[i + 1][2]) / 2));
    const c = stepClass(Math.abs(pr.g[midI]));
    if (!run || run.c !== c) { bandEnd(pts[i][0], i); run = { c, x: pts[i][0], i }; }
  }
  bandEnd(pts[pts.length - 1][0], pts.length - 1);
  g.append(sv("rect", { x: 0, y: 0, width: W, height: H, fill: "url(#raFade)" }), sv("rect", { x: 0, y: 0, width: W, height: H, fill: "url(#raSheen)" }));
  svg.append(g);
  svg.append(sv("path", { d: lineD }, "ra-glow"));
  for (const r of runs) svg.append(sv("path", { d: smoothPath(pts.slice(r.i0, Math.min(pts.length, r.i1 + 2))) }, "ra-seg ra-s" + r.c));
  svg.append(sv("path", { d: lineD }, "ra-line"));
  // the "2,000 ft" labels, above the profile with a halo; right side by default, left when the line runs through the right
  const crosses = (x0, x1, y0, y1) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (b[0] < x0 || a[0] > x1) continue;
      if (Math.max(a[1], b[1]) >= y0 && Math.min(a[1], b[1]) <= y1) return true;
    }
    return false;
  };
  for (const [v, y] of gridLabels) {
    const text = i18n.t("roadahead.v_ft", { v: v.toLocaleString(loc("en-US")) }), tw = text.length * 5.5 + 2;
    const left = crosses(XR - tw, XR, y - 12, y + 1) && !crosses(XL, XL + tw, y - 12, y + 1);
    const t = sv("text", { x: left ? XL + 2 : XR, y: (y - 3).toFixed(1), "text-anchor": left ? "start" : "end" }, "ra-gl");
    t.textContent = text;
    svg.append(t);
  }

  // markers (HTML on top of the svg, positioned in percent so they scale with it)
  const ov = el("div", "ra-ov");
  const pos = (node, x, y, extra) => { node.style.left = (x / W * 100).toFixed(2) + "%"; node.style.top = (y / H * 100).toFixed(2) + "%"; if (extra) node.style.cssText += extra; return node; };
  const lineY = x => { const i = clamp(Math.round(x / pr.L * (pr.t.length - 1)), 0, pr.s.length - 1); return yOf(pr.s[i]); };

  // grade labels sit low in the hill, with a thin leader up to the line
  const grades = [an.climb && { ...an.climb, kind: "up" }, an.desc && { ...an.desc, kind: "down" }].filter(Boolean).filter(r => !p.pre);
  if (long && !p.pre) { /* long views: still label the two steepest */ }
  let rowY = plotBot - 24, lastGx = -999;
  for (const r of grades.sort((a, b) => a.d - b.d)) {
    const text = i18n.t("roadahead.pct_grade_len_mi", { pct: Math.round(r.pct), len: Math.round(r.len) });
    const w = lw(text, 5.4), cx = clamp(xOf((r.a + r.b) / 2), XL + 22 + w / 2, XR - w / 2);
    const y = Math.abs(cx - lastGx) < w + 6 ? rowY - 26 : rowY;
    lastGx = cx;
    const ly = lineY((r.a + r.b) / 2);
    svg.append(sv("line", { x1: cx.toFixed(1), x2: cx.toFixed(1), y1: (ly + 3).toFixed(1), y2: (y - 2).toFixed(1) }, "ra-lead"));
    const pill = el("span", "ra-grade " + (r.kind === "up" ? "up" : "down"));
    pill.append(el("i", null, r.kind === "up" ? "▲" : "▼"), document.createTextNode(` ${text}`));
    pill.setAttribute("aria-hidden", "true");
    ov.append(pos(pill, cx, y + 10));
  }
  // flags: the highest points. Each pill is created here and placed by placeFlags() once the chart is on screen, when
  // the real width of every pill is known (the pills are in a monospace font and the chart scales with the screen).
  const flagItems = flags.map(f => {
    const nm = f.name && f.name.length > 17 ? f.name.slice(0, 16).replace(/\s+\S*$/, "") || f.name.slice(0, 16) : f.name;
    const label = long && nm ? `${nm} · ${ft(f.ft)}` : ft(f.ft);
    const pill = el("span", "ra-flag", label);
    pill.setAttribute("aria-hidden", "true");
    ov.append(pill);
    return { f, x: xOf(f.d), y: yOf(f.ft), label, short: ft(f.ft), prom: f.prom || 0, pill };
  });
  // weather chips (top lane), nudged apart
  if (wx.length) {
    const items = wx.map(w => ({ w, x: xOf(w.x) })).sort((a, b) => a.x - b.x);
    for (let i = 1; i < items.length; i++) items[i].x = Math.max(items[i].x, items[i - 1].x + 48);
    for (let i = items.length - 1; i >= 0; i--) { const lim = i === items.length - 1 ? XR - 20 : items[i + 1].x - 48; if (items[i].x > lim) items[i].x = lim; }
    for (const it of items) {
      const w = it.w, id = "wx:" + Math.round(w.m);
      const b = el("button", "ra-pt ra-wx");
      b.type = "button";
      b.setAttribute("aria-pressed", String(sel === id));
      b.setAttribute("aria-label", i18n.t("roadahead.forecast_x1_miwords_ahead_tempf", { x1: w.city ? i18n.t("roadahead.near_city", { city: w.city }) : "", miWords: miWords(Math.max(0, w.x)), tempF: Math.round(w.tempF), x2: w.short || i18n.t("roadahead.no_description") }));
      const v = el("span", "vis");
      v.append(el("i", null, w.emoji || w.icon || ""), el("b", null, `${Math.round(w.tempF)}°`));
      v.firstChild.setAttribute("aria-hidden", "true");
      b.append(v);
      b.addEventListener("click", () => select(id));
      ov.append(pos(b, it.x, 20));
      const sx = xOf(w.x);
      svg.append(sv("line", { x1: sx.toFixed(1), x2: sx.toFixed(1), y1: 38, y2: lineY(w.x).toFixed(1) }, "ra-tick"));
    }
  }
  // traffic
  for (const c of trf) {
    const first = c.items[0], id = "tr:" + first.id;
    const b = el("button", "ra-pt ra-tr" + (c.severe ? " severe" : "") + (c.old ? " old" : ""));
    b.type = "button";
    b.setAttribute("aria-pressed", String(sel === id));
    b.setAttribute("aria-label", c.items.length > 1 ? i18n.t("roadahead.length_traffic_incidents_first_first", { length: c.items.length, first: trWords(first) }) : trWords(first));
    const v = el("span", "vis");
    if (c.items.length > 1) v.textContent = String(c.items.length); else v.append(warnIcon());
    b.append(v);
    b.addEventListener("click", () => select(id));
    ov.append(pos(b, c.x, lineY(clamp(first.x, 0, L))));
  }
  // you (before a trip there is no "you" on the road: mile 0 would put the ride at the Mexico border)
  if (!p.pre) {
    const me = el("span", "ra-me");
    me.setAttribute("aria-hidden", "true");
    const ride = rideNode();
    if (ride) { me.classList.add("ride"); ride.classList.add("ra-ride"); me.append(ride); } else me.append(el("i"));
    ov.append(pos(me, xOf(0), lineY(0)));
  }

  const chart = el("div", "ra-chart");
  chart.append(svg, ov);
  // x axis
  const ax = el("div", "ra-axis");
  ax.setAttribute("aria-hidden", "true");
  for (const [x, label] of xTicks(L, p.pre, p.trip ? shortName(p.tripName, 11) : null)) {
    const s = el("span", null, label);
    const f = x / L;
    s.style.left = (xOf(x) / W * 100).toFixed(2) + "%";
    s.className = f < 0.04 ? "l" : f > 0.96 ? "r" : "";
    ax.append(s);
  }

  // numbers
  const stats = el("div", "ra-stats");
  const tile = (label, value, sub, cls, unit) => {
    const t = el("div", "ra-stat" + (cls ? " " + cls : ""));
    const b = el("b", unit || /%$/.test(value) ? null : "word", value);
    if (unit) b.append(el("em", null, unit));
    t.append(el("small", null, label), b, el("span", null, sub || ""));
    return t;
  };
  const num = n => Math.round(n).toLocaleString(loc("en-US"));
  const scope = p.pre ? i18n.t("roadahead.the_whole_road_2") : p.trip ? i18n.t("roadahead.to_tripname", { tripName: p.tripName }) : i18n.t("roadahead.next_l_mi", { L: Math.round(L) });
  // a name only for a real high point (a flag is drawn); on a gentle stretch the nearest landscape name would mislead
  const named = long || flags.length > 0;
  const topSub = p.pre ? (an.top.name || i18n.t("roadahead.mile_m", { m: Math.round(an.top.m) })) : an.top.d < 0.5 ? i18n.t("roadahead.right_here") : i18n.t("roadahead.in_d_x1", { d: mi(an.top.d), x1: named && an.top.name && an.top.d >= 1.5 ? " · " + shortName(an.top.name) : "" });
  stats.append(
    an.up < 60 && an.down >= 60 ? tile(i18n.t("roadahead.descent_cap"), num(an.down), scope, "", i18n.t("roadahead.ft"))   // all downhill: not "CLIMB Flat"
    : an.up < 60 ? tile(i18n.t("roadahead.climb"), i18n.t("roadahead.flat"), scope) : tile(i18n.t("roadahead.climb"), num(an.up), an.down >= 60 ? i18n.t("roadahead.down_down", { down: ft(an.down) }) : scope, "", i18n.t("roadahead.ft")),
    tile(i18n.t("roadahead.top"), num(an.top.ft), topSub, "", i18n.t("roadahead.ft")),
    an.steep ? tile(i18n.t("roadahead.steepest"), `${Math.round(an.steep.pct)}%`, p.pre ? i18n.t("roadahead.x1_len_mi", { x1: an.steep.kind === "climb" ? i18n.t("roadahead.climb_2") : i18n.t("roadahead.descent"), len: Math.round(an.steep.len) }) : steepWhere(an.steep), an.steep.kind) : tile(i18n.t("roadahead.steepest"), i18n.t("roadahead.gentle"), i18n.t("roadahead.no_hard_hills")),
  );
  // legend
  const leg = el("ul", "ra-legend");
  leg.setAttribute("aria-label", i18n.t("roadahead.steepness_colors"));
  [i18n.t("roadahead.easy_2"), i18n.t("roadahead.moderate_2"), i18n.t("roadahead.steep_2"), i18n.t("roadahead.very_steep_2")].forEach((w, i) => { const li = el("li", null, w); li.prepend(el("i", "ra-sw ra-b" + i)); leg.append(li); });
  // readout
  const read = el("p", "ra-read");
  read.setAttribute("aria-live", "off"); // 3.0.1: rewritten every half mile while driving; a screen reader reads it when visited
  const selText = selectedText(wx, trf);
  read.textContent = selText || summaryLine(p, an);
  read.classList.toggle("sel", !!selText);
  // screen-reader paragraph
  const sr = el("p", "ra-sr", srText(p, an, wx, trf, named));

  body.replaceChildren(stats, chart, ax, leg, read, sr);
  const measured = placeFlags(chart, svg, flagItems, { top: plotTop, rows: flagRows });
  chartPx = Math.round(chart.getBoundingClientRect().width);
  last.flags = flagItems.filter(it => it.placed).map(it => ({ ft: it.f.ft, d: it.f.d, name: it.f.name }));
  last.flagsDropped = flagItems.filter(it => !it.placed).length;
  // header bits
  head.querySelector(".ra-title").textContent = p.pre ? i18n.t("roadahead.the_whole_road") : i18n.t("roadahead.road_ahead");
  group.hidden = !p.canToggle;
  if (p.canToggle) {
    btnNear.textContent = i18n.t("roadahead.next_ahead_mi", { AHEAD });
    btnTrip.textContent = i18n.t("roadahead.to_tripname_2", { tripName: shortName(p.tripName, 14) });
    btnNear.setAttribute("aria-pressed", String(!p.trip));
    btnTrip.setAttribute("aria-pressed", String(!!p.trip));
  }
  lastM = S.m; lastDir = S.dir; lastSig = signature(); dirty = flagItems.length > 0 && !measured;   // not laid out (tab hidden): draw again when shown
}
const shortName = (s, n = 18) => (String(s).length > n ? String(s).slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : String(s));

/** "climb in 7 mi" / "descent right here": where the steepest run STARTS (the same distance the screen-reader text gives), not its steepest point. */
function steepWhere(st) {
  const word = st.kind === "climb" ? t("roadahead.climb_2") : t("roadahead.descent");
  return st.a < 0.5 ? t("roadahead.word_right_here", { word }) : t("roadahead.word_in_a", { word, a: mi(st.a) });
}
function summaryLine(p, an) {
  if (p.pre) return t("roadahead.tap_start_gps_or_a_demo_drive_to_see");
  const bits = [];
  bits.push(an.up < 60 && an.down < 60 ? t("roadahead.flat_road_ahead") : t("roadahead.up_up_down_down_over_x1", { up: ft(an.up), down: ft(an.down), x1: p.trip ? t("roadahead.the_way_to_tripname", { tripName: p.tripName }) : p.L === Math.round(p.L) ? t("roadahead.l_miles", { L: Math.round(p.L) }) : t("roadahead.the_next_miles") }));
  if (an.steep) bits.push(t("roadahead.steepest_pct_steep", { pct: Math.round(an.steep.pct), steep: steepWhere(an.steep) }));
  return bits.join(" ");
}
function selectedText(wx, trf) {
  if (!sel) return "";
  if (sel.startsWith("wx:")) {
    const w = wx.find(x => "wx:" + Math.round(x.m) === sel);
    return w ? t("roadahead.x1_miwords_ahead_tempf_string", { x1: w.city ? t("roadahead.near_city_2", { city: w.city }) : "", miWords: miWords(Math.max(0, w.x)), tempF: Math.round(w.tempF), String: String(w.short || "").toLowerCase() }).replace(/, \./, ".") : "";
  }
  const c = trf.find(x => "tr:" + x.items[0].id === sel);
  if (!c) return "";
  const lines = c.items.slice(0, 3).map(trWords);
  return lines.join(". ") + (c.items.length > 3 ? t("roadahead.and_x1_more", { x1: c.items.length - 3 }) : ".");
}
function select(id) {
  sel = sel === id ? null : id;
  render(true);
  const b = [...root.querySelectorAll(".ra-pt")].find(x => x.getAttribute("aria-pressed") === "true");
  if (b) { try { b.focus({ preventScroll: true }); } catch {} }
}
const startsWords = a => (a < 0.5 ? t("roadahead.starting_right_here") : t("roadahead.starting_a_ahead", { a: miWords(a) }));
function srText(p, an, wx, trf, named) {
  const s = [];
  if (p.pre) s.push(t("roadahead.the_whole_road_from_x1_to_x2", { x1: (data.ENDS && data.ENDS.S.long) || t("roadahead.the_start"), x2: (data.ENDS && data.ENDS.N.long) || t("roadahead.the_end") }));
  else s.push(t("roadahead.road_ahead_x1_x2", { x1: p.trip ? t("roadahead.to_tripname", { tripName: p.tripName }) : t("roadahead.the_next_l_miles", { L: Math.round(p.L) }), x2: S.dir === "N" ? t("roadahead.northbound") : t("roadahead.southbound") }));
  s.push(an.up < 60 ? t("roadahead.the_road_is_flat") : t("roadahead.you_climb_up_feet_and_descend_down", { up: Math.round(an.up).toLocaleString(loc("en-US")), down: Math.round(an.down).toLocaleString(loc("en-US")) }));
  s.push(t("roadahead.the_highest_point_is_ft_feet_x1_x2", { ft: Math.round(an.top.ft).toLocaleString(loc("en-US")), x1: p.pre ? "" : an.top.d < 0.5 ? t("roadahead.right_here_2") : t("roadahead.d_ahead", { d: miWords(an.top.d) }), x2: named && an.top.name ? t("roadahead.at_name", { name: an.top.name }) : "" }));
  if (an.climb) s.push(t("roadahead.the_steepest_climb_is_a_pct_percent", { pct: Math.round(an.climb.pct), len: Math.round(an.climb.len), x1: p.pre ? t("roadahead.near_mile_m", { m: Math.round(an.climb.m) }) : ", " + startsWords(an.climb.a) }));
  if (an.desc) s.push(t("roadahead.the_steepest_descent_is_a_pct_percent", { pct: Math.round(an.desc.pct), len: Math.round(an.desc.len), x1: p.pre ? t("roadahead.near_mile_m", { m: Math.round(an.desc.m) }) : ", " + startsWords(an.desc.a) }));
  if (!an.climb && !an.desc) s.push(t("roadahead.there_are_no_hard_hills"));
  for (const w of wx) s.push(t("roadahead.forecast_x1_miwords_ahead_tempf_2", { x1: w.city ? t("roadahead.near_city", { city: w.city }) : "", miWords: miWords(Math.max(0, w.x)), tempF: Math.round(w.tempF), String: String(w.short || "").toLowerCase() }));
  if (trf.length) s.push(t("roadahead.traffic_join", { join: trf.flatMap(c => c.items).slice(0, 4).map(trWords).join(". ") }));
  return s.join(" ");
}

/** Something that changes the picture, other than the mile: cheap to compare. */
function signature() {
  let w = "";
  try { const f = api.live && api.live.weatherAlong; if (settings.live === true && typeof f === "function") w = (f() || []).map(x => `${Math.round(x.m)}:${x.tempF}:${x.short}`).join(","); } catch {}
  const r = (() => { try { return api.ride && api.ride.get ? JSON.stringify(api.ride.get()) : ""; } catch { return ""; } })();
  // old traffic: the flag, and its age in whole minutes (the readout and labels say how old it is)
  const ti = settings.live === true ? trafficInfo() : null;
  const tOld = ti && ti.old ? `old${Math.floor((Date.now() - (Number(ti.updated) || 0)) / 60e3)}` : "";
  return [S.m == null ? "pre" : S.dir, settings.live === true ? "live" : "off", mode, S.dest ? `${S.dest.name}@${S.dest.m}` : "", traffic.map(t => t.id + (t.old ? "~" : "")).join(","), tOld, w, r, sel || ""].join("|");
}

/* ---------- events ---------- */
function onPos() {
  if (tab !== HOME) { dirty = true; return; }
  if (S.m == null) { if (lastM !== null || dirty) render(); return; }
  if (lastM == null || S.dir !== lastDir || Math.abs(S.m - lastM) >= MOVE_MI) render();
  else if (dirty || signature() !== lastSig) render();
}
function onTab(name) {
  tab = String(name || "");
  if (tab === HOME) { if (dirty || signature() !== lastSig || (S.m != null && (lastM == null || Math.abs(S.m - lastM) >= MOVE_MI))) render(); }
}
function refreshIfChanged() {
  if (tab !== HOME) { dirty = true; return; }
  if (signature() !== lastSig || dirty) render();
}
function setMode(m) {
  mode = m;
  store.set("roadahead:mode", m);
  render(true);
}

export function init(a) {
  try {
    api = a || {};
    S = api.S; settings = api.settings; bus = api.bus;
    store = api.store || { get: (k, f) => f, set() {}, del() {} };
    data = api.data || {}; ui = api.ui || {};
    root = document.getElementById("roadAhead");
    if (!root || !S || !settings || !bus) return;
    mode = store.get("roadahead:mode", "near") === "trip" ? "trip" : "near";
    root.classList.add("ra");
    head = el("div", "ra-head");
    const title = el("h2", "ra-title", t("roadahead.road_ahead"));
    group = el("div", "ra-seg");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", t("roadahead.how_far_to_show"));
    btnNear = el("button", null, t("roadahead.next_ahead_mi", { AHEAD })); btnNear.type = "button";
    btnTrip = el("button", null, t("roadahead.to_the_end")); btnTrip.type = "button";
    btnNear.addEventListener("click", () => setMode("near"));
    btnTrip.addEventListener("click", () => setMode("trip"));
    group.append(btnNear, btnTrip);
    head.append(title, group);
    body = el("div", "ra-body");
    root.replaceChildren(head, body);
    // traffic may have arrived before this module started
    try { const f = api.live && api.live.traffic; if (typeof f === "function") traffic = f() || []; } catch {}
    bus.on("pos", () => { try { onPos(); } catch (e) { warn(e); } });
    bus.on("tab", n => { try { onTab(n); } catch (e) { warn(e); } });
    bus.on("settings", () => { try { refreshIfChanged(); } catch (e) { warn(e); } });
    bus.on("ride", () => { try { dirty = true; refreshIfChanged(); } catch (e) { warn(e); } });
    bus.on("live:update", () => { try { refreshIfChanged(); } catch (e) { warn(e); } });
    bus.on("traffic", e => {
      try { traffic = (e && Array.isArray(e.incidents) ? e.incidents : []); dirty = true; refreshIfChanged(); } catch (err) { warn(err); }
    });
    bus.on("trip:end", () => { try { dirty = true; refreshIfChanged(); } catch (e) { warn(e); } });
    document.addEventListener("visibilitychange", () => { try { if (!document.hidden) refreshIfChanged(); } catch {} });
    // nothing is emitted while traffic simply ages (a parked car, no new answer): look again every 30 s, so the markers dim
    // when the data turns old and their "as of" minutes keep up
    setInterval(() => { try { if (!document.hidden) refreshIfChanged(); } catch {} }, TICK);
    // The flag pills are placed in pixels from their measured width, so draw again when that changes: a turned phone changes
    // the chart's width (but not iOS Safari's toolbar collapsing mid-scroll, which fires resize too: that would rebuild the chart
    // under a finger), and the pills' own font (Overpass Mono, font-display swap) may arrive after the first drawing.
    let rz = 0;
    const redraw = () => { try { if (tab === HOME) render(true); else dirty = true; } catch (e) { warn(e); } };
    window.addEventListener("resize", () => {
      clearTimeout(rz);
      rz = setTimeout(() => {
        try {
          const c = tab === HOME && root.querySelector(".ra-chart");
          if (c && Math.abs(Math.round(c.getBoundingClientRect().width) - chartPx) < 1) return;
          redraw();
        } catch (e) { warn(e); }
      }, 200);
    });
    try {
      const onFonts = () => { if (last && ((last.flags && last.flags.length) || last.flagsDropped)) redraw(); };
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(onFonts).catch(() => {});
      if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener("loadingdone", onFonts);
    } catch {}
    api.roadahead = { render: () => render(true), state: () => last, setMode, _profile: profile };
    render(true);
  } catch (e) { warn(e); }
}

export const _test = { gain, profile, analyse, summits, nameNear: n => nameNear(n), stepClass };
