'use strict';
// "Ask first" or "Save as they come", a setting per paired device (store.acceptMode: device -> 'always' for Save as
// they come; anything else is Ask first, the way since 2.2.0, for devices paired before too). With Ask first, a file or
// batch from that device waits for Accept in the PC window (and a notification) before it is saved: a fling or Send (main.js holds the transfer at finalize), and a file
// sent without the gesture (auto-send, a tile, the widget: features.js holds the quiet upload). Decline, or no answer
// within 2 minutes, and the phone is told why. Files the PC asked for itself (Browse phone) and synced folders don't
// ask: the user set those up on this PC.
const { EventEmitter } = require('events');
const crypto = require('crypto');

const ASK_MS = 120000;
const MAX_WAITING = 20;          // more than that at once (a phone gone wild): the newest are declined at once

class AcceptGate extends EventEmitter {
  /** o: { store, saveStore(), log(), ms } ('change' is emitted when the list of questions changes) */
  constructor(o) {
    super();
    this.store = o.store;
    this.saveStore = o.saveStore || (() => {});
    this.log = o.log || (() => {});
    this.ms = o.ms || ASK_MS;
    this.asks = [];              // waiting for an answer, oldest first
  }

  mode(device) {
    const m = this.store.acceptMode;
    return device && m && typeof m === 'object' && m[device] === 'always' ? 'always' : 'ask';
  }

  setMode(device, mode) {
    if (typeof device !== 'string' || !device) return false;
    const m = this.store.acceptMode && typeof this.store.acceptMode === 'object' ? this.store.acceptMode : (this.store.acceptMode = {});
    if (mode === 'always') m[device] = 'always'; else delete m[device];
    this.saveStore();
    return true;
  }

  /** The phone's pairing was removed: its setting goes, and what it was waiting for is declined. */
  forget(device) {
    if (this.store.acceptMode && this.store.acceptMode[device]) { delete this.store.acceptMode[device]; this.saveStore(); }
    this.withdraw((a) => a.device === device, 'gone');
  }

  /**
   * Asks the user. info: { device, deviceName, name, count, size, names[], kind: 'fling' | 'quiet', tid }.
   * Resolves { yes: true } or { yes: false, why: 'declined' | 'timeout' | 'busy' | 'gone' | 'canceled' }.
   */
  ask(info) {
    return new Promise((resolve) => {
      if (this.asks.length >= MAX_WAITING) { resolve({ yes: false, why: 'busy' }); return; }
      const now = Date.now();
      const a = {
        id: crypto.randomBytes(6).toString('hex'), device: String(info.device || ''), deviceName: String(info.deviceName || 'Your phone').slice(0, 60),
        name: String(info.name || 'a file').slice(0, 200), count: Math.max(1, Math.floor(+info.count || 1)), size: Math.max(0, +info.size || 0),
        names: Array.isArray(info.names) ? info.names.slice(0, 50).map((x) => String(x).slice(0, 200)) : [],
        kind: info.kind === 'quiet' ? 'quiet' : 'fling', tid: info.tid ? String(info.tid) : '', at: now, until: now + this.ms,
      };
      a.done = (r) => { clearTimeout(a.timer); const i = this.asks.indexOf(a); if (i >= 0) this.asks.splice(i, 1); this.emit('change'); resolve(r); };
      a.timer = setTimeout(() => { this.log('nobody answered for', a.name, 'from', a.deviceName); a.done({ yes: false, why: 'timeout' }); }, this.ms);
      this.asks.push(a);
      this.log('asking about', a.count === 1 ? a.name : a.count + ' items', 'from', a.deviceName);
      this.emit('change', a);
    });
  }

  /** The user's answer (Accept / Decline in the window). */
  answer(id, yes) {
    const a = this.asks.find((x) => x.id === id);
    if (!a) return false;
    // (with what the question showed when the user said yes: what's saved must be that, see main.js askedFor)
    a.done(yes ? { yes: true, shown: { name: a.name, count: a.count, names: a.names.slice() } } : { yes: false, why: 'declined' });
    return true;
  }

  /** More is known about a transfer that is being asked about (a batch's list arrived): the question shows it. */
  update(tid, info) {
    const a = tid && this.asks.find((x) => x.tid === tid);
    if (!a) return;
    if (info.count) a.count = Math.max(1, Math.floor(+info.count));
    if (info.size) a.size = Math.max(0, +info.size);
    if (Array.isArray(info.names) && info.names.length) a.names = info.names.slice(0, 50).map((x) => String(x).slice(0, 200));
    this.emit('change');
  }

  /** Questions that no longer need an answer (the phone canceled, the transfer failed): answered "no" quietly. */
  withdraw(match, why) {
    for (const a of this.asks.filter(match)) a.done({ yes: false, why: why || 'canceled' });
  }

  /** What the window shows: the oldest question first. */
  list() {
    return this.asks.map((a) => ({ id: a.id, device: a.device, deviceName: a.deviceName, name: a.name, count: a.count, size: a.size, names: a.names, kind: a.kind, until: a.until }));
  }

  stop() { this.withdraw(() => true, 'gone'); }
}

module.exports = { AcceptGate, ASK_MS };
