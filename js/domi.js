// Domi Buddy (3.1.11): the round D button that opens Domi, the Dominares AI, in a panel over the app.
// The button and its panel are the shared kit (js/domi-buddy.js + css/domi-buddy.css, byte for byte the kit's files, loaded by index.html); nothing
// of Domi's is asked for until the button is tapped. This module owns no markup: it only says when the button may show.
//
// - Never while driving: with GPS or the demo drive on, the button is off the screen (an open panel closes with it);
//   it comes back when the trip ends.
// - It steps aside for the app's own things that use the same corner or the whole screen: a sheet (Settings, a place,
//   Share, Feedback, a ride, a mission), Where to? and its route screen, the spoken-line caption with its Repeat and
//   Stop buttons, a toast, a game's win sign, a game on the Play tab, and the whole Map tab
//   (the map and a game keep their own buttons in the bottom corners).
// - While it shows, body.domi-room gives the page 64 px more room at the bottom (app.css), so the last row of any tab
//   can be scrolled out from under it.
// - The iPhone app never shows it (the app in the store is the one Apple reviewed).
// Tests load the app inside a frame, where the kit does nothing; tools/test-domi.html hands this module a stand-in.

const BUSY = "#view-map:not([hidden]), #sheetBack:not([hidden]), #caption:not([hidden]), #toast:not([hidden]), .nav-consent:not([hidden]), .pl-win";
const BUSY_BODY = ["nav-open", "captioned"];

let api = null, buddy = null, watcher = null, queued = false;

/** True when the button has no business on the screen right now. */
export function inTheWay() {
  if (api.S.mode !== "off") return true;
  if (BUSY_BODY.some(c => document.body.classList.contains(c))) return true;
  if (document.querySelector(BUSY)) return true;
  // a game is open when its "All games" button is on the screen
  for (const b of document.querySelectorAll("#view-play:not([hidden]) .pl-back")) if (b.offsetParent) return true;
  return false;
}

function update() {
  queued = false;
  if (!buddy) return;
  const away = inTheWay();
  if (away) buddy.hide(); else buddy.show();
  document.body.classList.toggle("domi-room", !away);
}
// many changes at once (a tab drawing itself) ask once; a timer, not a frame: frames stop in a tab nobody looks at
function later() { if (!queued) { queued = true; setTimeout(update, 0); } }

// The page is watched only while no trip runs: a drive redraws the screen constantly and the answer is already "hidden".
function watch(on) {
  if (!window.MutationObserver) return;
  if (!watcher) watcher = new MutationObserver(later);
  watcher.disconnect();
  if (on) watcher.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "class"] });
}

export function init(a) {
  api = a;
  buddy = window.DomiBuddy || null;
  if (!buddy || typeof buddy.hide !== "function" || typeof buddy.show !== "function") { buddy = null; return; }
  if (api.native.NATIVE) { buddy.hide(); buddy = null; return; }
  api.bus.on("mode", mode => { watch(mode === "off"); update(); });
  watch(api.S.mode === "off");
  update();
}
