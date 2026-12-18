// Phone Air grab: a fist only grabs after an open hand held fairly still over the phone, and only once the fist itself
// has held in place for a moment. Made-up frames at 30 a second through the real stream (phone/hand/stream.js) into
// phone/features/air.js, with a stand-in page.
// usage: node air_grab_gate.js
const path = require('path');
let fails = 0;
const ok = (c, what) => { console.log((c ? '  ok   ' : '  FAIL ') + what); if (!c) fails++; };
const el = () => { const e = { hidden: false, style: {}, classList: { add() {}, remove() {}, toggle() {} }, append() {}, appendChild() {}, remove() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), isConnected: true, offsetWidth: 1, addEventListener() {} }; return e; };
let clock = 1000;
Date.now = () => clock;
global.performance = { now: () => clock };
global.window = global;
global.innerWidth = 400; global.innerHeight = 800;
global.document = { hidden: false, body: el(), createElement: el, getElementById: () => null, querySelector: () => null, addEventListener() {} };
global.addEventListener = () => {};
global.FlickHandStream = require(path.join(__dirname, '../../phone/hand/stream.js'));
let onState = null, onResult = null;
global.FlickHandCam = class { constructor(o) { onState = o.onState; onResult = o.onResult; } start() { onState('on'); } stop() { onState('off'); } close() {} };
global.Worker = class { terminate() {} };
global.fetch = async () => ({ ok: true, text: async () => '' });
global.URL.createObjectURL = () => 'blob:x';
global.Blob = class {};
require(path.join(__dirname, '../../phone/features/air.js'));
const hooks = {};
let lifts = 0;
const item = { id: 'f1', name: 'a.jpg' };
const A = {
  has: () => true, nc: (k) => (k === 'cameraState' ? 'granted' : null), pref: { get: (k, d) => (k === 'air' ? '1' : d), set() {} },
  st: { connected: true, pcProto: 99, screen: 'main', pending: new Set(), side: 'right' }, on: (n, f) => { (hooks[n] = hooks[n] || []).push(f); },
  toast() {}, haptic() {}, wsSend() {}, selecting: false, selected: () => [], itemAt: () => item, selectToggle() {}, cardRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
  airLift: () => { lifts++; A.st.pending.add('t' + lifts); return 't' + lifts; }, airGo() {}, airCancel() {}, nativeThumb() {}, openSheet() {}, sheetOpen: false,
};
const X = { h: () => el(), preview: null, pcName: () => 'PC', OLD_PC: 'old' };
for (const f of window.FlickFeatures) f(A, X);
const g = (pose, x, y) => ({ center: [x, y], size: 0.2, open: pose === 'open', fist: pose === 'fist', pinch: false, pinchGap: 1 });
const sleep = () => new Promise((r) => setImmediate(r));
async function run(name, frames) {
  // a fresh start: the hand leaves, time passes
  if (onResult) { for (let i = 0; i < 12; i++) { clock += 33; onResult({ hand: null, t: clock }); } clock += 3000; }
  const before = lifts;
  for (const [pose, x, y] of frames) { clock += 33; onResult({ hand: {}, g: g(pose, x, y), t: clock }); }
  return lifts - before;
}
const rep = (n, pose, x, y, dx = 0, dy = 0) => Array.from({ length: n }, (_, i) => [pose, x + dx * i, y + dy * i]);
(async () => {
  (hooks.conn || []).forEach((f) => f());
  for (let i = 0; i < 20 && !onResult; i++) await sleep();
  for (let i = 0; i < 20; i++) await sleep();
  if (!onResult) { console.log('  FAIL the camera never started'); process.exit(1); }
  ok(await run('deliberate', [...rep(20, 'open', 0.5, 0.5), ...rep(15, 'fist', 0.5, 0.5)]) === 1, 'open still ~0.6 s, then a fist held ~0.5 s: grabs');
  ok(await run('quick', [...rep(6, 'open', 0.5, 0.5), ...rep(15, 'fist', 0.5, 0.5)]) === 0, 'open only 0.2 s before the fist: no grab');
  ok(await run('sweep', [...rep(20, 'open', 0.1, 0.5, 0.04), ...rep(15, 'fist', 0.9, 0.5)]) === 0, 'an open hand sweeping across, then a fist: no grab');
  ok(await run('blip', [...rep(20, 'open', 0.5, 0.5), ...rep(5, 'fist', 0.5, 0.5), ...rep(10, 'open', 0.5, 0.5)]) === 0, 'a fist for only ~0.15 s: no grab');
  ok(await run('away', [...rep(20, 'open', 0.5, 0.5), ...rep(15, 'fist', 0.5, 0.5, 0.03)]) === 0, 'closing while moving away: no grab');
  ok(await run('drift', [...rep(20, 'open', 0.5, 0.5, 0.002), ...rep(15, 'fist', 0.54, 0.5, 0.002)]) === 1, 'small drift while open and closed: still grabs');
  ok(await run('slow', [...rep(20, 'open', 0.5, 0.5), ...rep(8, 'other', 0.5, 0.5), ...rep(15, 'fist', 0.5, 0.5)]) === 1, 'a slow close through a half-closed hand: grabs');
  ok(await run('relaxed', [...rep(20, 'open', 0.5, 0.5), ...rep(30, 'other', 0.5, 0.5), ...rep(15, 'fist', 0.5, 0.5)]) === 0, 'a hand left half open for a second, then a fist: no grab');
  console.log(fails ? fails + ' failed' : 'all passed');
  process.exit(fails ? 1 : 0);
})();
