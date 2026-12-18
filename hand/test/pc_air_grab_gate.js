// PC Air grab: with files selected and a phone ready to catch, a fist only picks them up after an open hand held a
// moment, and only once the fist itself has held in place. Made-up frames at 30 a second through the real stream
// (phone/hand/stream.js, mirrored as the PC camera window runs it) into pc/air.js, with stand-ins for Electron.
// usage: node pc_air_grab_gate.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { EventEmitter } = require('events');
let fails = 0;
const ok = (c, what) => { console.log((c ? '  ok   ' : '  FAIL ') + what); if (!c) fails++; };
let clock = 1e6;
Date.now = () => clock;
const Stream = require(path.join(__dirname, '../../phone/hand/stream.js'));
// Electron stand-ins: a camera window that loads at once and does nothing
class Win extends EventEmitter {
  constructor() { super(); const wc = new EventEmitter(); wc.send = () => {}; wc.isDestroyed = () => false; this.webContents = wc; }
  setMenu() {} isDestroyed() { return false; } destroy() {} close() {}
  loadFile() { setImmediate(() => this.webContents.emit('did-finish-load')); }
}
const electron = { BrowserWindow: Win, ipcMain: new EventEmitter(), session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } }, systemPreferences: null };
electron.ipcMain.handle = () => {};
class Sel extends EventEmitter { start() {} stop() {} get running() { return false; } }
const sel = new Sel();
const file = path.join(os.tmpdir(), 'flick-air-gate.txt');
fs.writeFileSync(file, 'x');
let picks = 0;
const air = require(path.join(__dirname, '../../pc/air.js')).attach({
  electron, store: {}, log: (...a) => { if (a.join(' ').includes('picked up')) picks++; }, fx() {}, server: { pushToPhone() {} },
  preload: '', appDir: path.join(__dirname, '../../pc'), isMac: false, overlaySize: () => ({ width: 1920, height: 1080 }),
  side: () => 'right', phoneScreen: () => ({ w: 400, h: 800 }), land() {}, expire() {}, sendPaths() {}, kindOf: () => 'doc', changed() {}, selwatch: sel,
});
air.phoneReady('phone1', true);
const stream = new Stream({ mirror: true, onEvent: (type, e) => air.testHand({ type, pose: e.pose, raw: e.raw, pos: e.pos, aim: e.aim, size: e.size, edge: e.edge }) });
const g = (pose, x, y) => ({ center: [x, y], size: 0.2, open: pose === 'open', fist: pose === 'fist', pinch: false, pinchGap: 1 });
const tick = () => new Promise((r) => setImmediate(r));
async function run(frames) {
  // a fresh start: the hand leaves, the phone catches what was picked up, time passes; then files are selected anew
  for (let i = 0; i < 12; i++) { clock += 33; stream.push({ hand: null, t: clock }); }
  air.catchFiles('phone1');
  clock += 200000;
  air.testSelect([], false); await tick();
  sel.emit('change', { kind: 'folder', paths: [file], first: false }); await tick();
  const before = picks;
  for (const [pose, x, y] of frames) { clock += 33; stream.push({ hand: {}, g: g(pose, x, y), t: clock }); await tick(); }
  return picks - before;
}
const rep = (k, pose, x, y, dx = 0, dy = 0) => Array.from({ length: k }, (_, i) => [pose, x + dx * i, y + dy * i]);
(async () => {
  await tick(); await tick();
  ok(await run([...rep(20, 'open', 0.5, 0.5), ...rep(15, 'fist', 0.5, 0.5)]) === 1, 'open still ~0.6 s, then a fist held ~0.5 s: picks up');
  ok(await run([...rep(6, 'open', 0.5, 0.5), ...rep(15, 'fist', 0.5, 0.5)]) === 0, 'open only 0.2 s before the fist: nothing');
  ok(await run([...rep(20, 'open', 0.1, 0.5, 0.04), ...rep(15, 'fist', 0.9, 0.5)]) === 0, 'an open hand sweeping across, then a fist: nothing');
  ok(await run([...rep(20, 'open', 0.5, 0.5), ...rep(5, 'fist', 0.5, 0.5), ...rep(10, 'open', 0.5, 0.5)]) === 0, 'a fist for only ~0.15 s: nothing');
  ok(await run([...rep(20, 'open', 0.5, 0.5), ...rep(15, 'fist', 0.5, 0.5, 0.03)]) === 0, 'closing while moving away: nothing');
  ok(await run([...rep(20, 'open', 0.5, 0.5, 0.002), ...rep(15, 'fist', 0.54, 0.5, 0.002)]) === 1, 'small drift while open and closed: still picks up');
  fs.unlinkSync(file);
  console.log(fails ? fails + ' failed' : 'all passed');
  process.exit(fails ? 1 : 0);
})();
