/* 2.2: on different Wi-Fi networks, the phone moves to its PC's own Wi-Fi by itself. Connected over Bluetooth (slow;
 * Settings › Bluetooth, BtLink.java), it asks the PC to turn on its network (POST /api/hotspot: Windows and Linux),
 * joins it (HotJoin.java; Android asks "Connect to <name>?" itself) and the link moves there, so files go at Wi-Fi
 * speed. Once Flick is in the background and nothing has moved for a minute, it lets go: the phone is back on its own
 * Wi-Fi, and the PC's network goes 2 minutes after (main.js hotWatch). A Mac can't make a network: the phone says to
 * join the Mac's Wi-Fi. Once per Bluetooth link: a "no" in Android's question isn't asked again until the next one. */
(window.FlickFeatures = window.FlickFeatures || []).push(function (A, X) {
  'use strict';
  let tried = '', busy = false, quietSince = 0;

  async function go() {
    const st = A.st;
    if (busy || !st.connected || !st.trusted || !st.pc || st.pc.via !== 'bluetooth' || !A.has('hotJoin')) return;
    if (tried === st.pc.id) return;
    tried = st.pc.id;
    busy = true;
    try {
      const pc = st.pc;
      const r = await A.apiPost('/api/hotspot', {});
      if (!r) return;
      if (r.error === 'mac') { A.toast('For faster sending, join the same Wi-Fi as your Mac', 3600); return; }
      if (!r.ok || !r.ssid) return;
      A.toast('Moving to ' + (X.clean(pc.name || '') || 'your PC') + '’s Wi-Fi…', 2400);
      const j = await A.nreqT(35000, 'hotJoin', r.ssid, r.pass);
      if (!j || !j.ok) { A.toast('Staying on Bluetooth', 2000); return; }
      quietSince = Date.now();
      if (!r.ip) return;                               // (discovery finds it on the new network)
      // (files moving over Bluetooth finish there first)
      for (let i = 0; i < 120 && A.busyMoving(); i++) await new Promise((ok) => setTimeout(ok, 1000));
      const wifi = Object.assign({}, pc, { ip: r.ip, port: r.port || pc.port, via: '', tls: true });
      A.closeLink();
      A.choosePc(wifi);
    } finally { busy = false; }
  }
  setInterval(go, 3000);

  // back to the phone's own Wi-Fi: Flick in the background, nothing moving for a minute
  setInterval(() => {
    if (!A.nc('hotJoined')) return;
    if (!document.hidden || A.busyMoving()) { quietSince = Date.now(); return; }
    if (Date.now() - quietSince > 60000) { A.nc('hotLeave'); tried = ''; }
  }, 10000);
  A.on('native', (e) => { if (e.t === 'hot-join' && e.on === false) tried = ''; });
});
