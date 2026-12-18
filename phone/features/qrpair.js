/* Scan code: the camera reads a PC's pairing QR code (the PC shows it on Home until a phone is paired, and under
 * Connect after that), and the phone is paired with that PC at once: the code carries the PC's certificate and a
 * one-time secret, so there's nothing to compare and nothing to allow (app.js qrPair). The picture never leaves the
 * phone: each frame is read here (qrscan.js) and dropped. */
(window.FlickFeatures = window.FlickFeatures || []).push(function (A, X) {
  'use strict';
  if (!window.QRScan || !A.has('cameraState') || !A.has('hmacHex')) return;
  const h = X.h;

  const page = X.page({ id: 'qrPage', title: 'Scan code' });
  page.body.classList.add('qrbody');
  const view = h('div', 'qrview');
  const video = h('video', 'qrvideo');
  video.setAttribute('playsinline', ''); video.muted = true; video.setAttribute('aria-hidden', 'true');
  const frame = h('div', 'qrframe'); frame.setAttribute('aria-hidden', 'true');
  view.append(video, frame);
  const say = h('div', 'qrsay', '');
  say.setAttribute('role', 'status'); say.setAttribute('aria-live', 'polite');
  const how = h('div', 'qrhow', 'On your PC, open Flick. The code is on its Home page (or under Connect: Scan to pair a phone).');
  // this phone's own code, for another phone to scan (phone to phone)
  const mine = h('button', 'plink qrmine', 'Pairing with another phone? Show this phone’s code');
  mine.type = 'button';
  mine.onclick = () => { A.haptic('soft'); showMine(); };
  page.body.append(view, say, how, mine);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  let stream = null, timer = 0, busy = false, waitCam = false;
  function stop() {
    clearTimeout(timer); timer = 0;
    if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
    video.srcObject = null;
  }
  async function start() {
    stop();
    say.textContent = 'Point the camera at the code on your PC.';
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    } catch (e) { say.textContent = 'The camera didn’t start. Close other apps using it, then try again.'; return; }
    if (!page.isOpen()) { stop(); return; }
    video.srcObject = stream;
    try { await video.play(); } catch (e) { /* plays once it can */ }
    tick();
  }
  function tick() {
    timer = 0;
    if (!stream || !page.isOpen() || busy) return;
    const w = video.videoWidth, hh = video.videoHeight;
    if (w && hh) {
      const s = Math.min(1, 800 / Math.max(w, hh));
      canvas.width = Math.round(w * s); canvas.height = Math.round(hh * s);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      let text = null;
      try { text = window.QRScan.decode(ctx.getImageData(0, 0, canvas.width, canvas.height), 220); } catch (e) { text = null; }
      if (text != null) { found(text); return; }
    }
    timer = setTimeout(tick, 120);
  }
  async function found(text) {
    // another phone's code (its "Show my code"): paired over the phones' own link (Peers.pairQr); Other phones says how
    if (/^FLICK1P;/.test(text) && A.has('peerPairQr')) {
      if (A.nc('peerPairQr', text) === true) {
        A.haptic('confirm');
        stop(); page.close();
        A.toast('Pairing with the other phone…', 2400);
        if (X.openPhones) X.openPhones();
        return;
      }
    }
    if (!A.qrParse(text)) {
      say.textContent = /^https?:/i.test(text) ? 'That’s a web link, not a Flick code. Scan the code in the Flick window on your PC.' : 'That’s not a Flick code. Scan the code in the Flick window on your PC.';
      timer = setTimeout(tick, 1500);
      return;
    }
    busy = true;
    A.haptic('confirm');
    say.textContent = 'Connecting…';
    const name = await A.qrPair(text);
    busy = false;
    if (!page.isOpen()) return;
    if (name) { stop(); page.close(); A.showScreen('pair'); return; }
    say.textContent = 'Couldn’t reach that PC. Check that it’s on and on the same Wi-Fi as this phone, or plug the phone in with a USB cable.';
    timer = setTimeout(tick, 2500);
  }
  function open() {
    A.closeSheet();
    page.open();
    const cam = A.nc('cameraState');
    if (cam === 'granted') { start(); return; }
    if (cam === 'blocked') { say.textContent = 'Flick can’t use the camera. Allow it in Settings › Apps › Flick › Permissions.'; }
    else say.textContent = 'Flick needs the camera to scan the code. It only reads the code, on this phone.';
    waitCam = true;
    X.camFor = 'qr';                                     // (Air grab doesn't take this answer as its own: air.js)
    A.nc('askCamera');
  }
  X.scanCode = open;

  // Show my code: this phone's pairing QR code (PeerServer.qrText), drawn again every 30 s (a new one once it's spent)
  const minePage = X.page({ id: 'qrMinePage', title: 'My code' });
  minePage.body.classList.add('qrbody');
  const mineBox = h('div', 'qrmbox');
  mineBox.setAttribute('role', 'img');
  mineBox.setAttribute('aria-label', 'This phone’s pairing code. Scan it with Flick on the other phone: Scan code.');
  const mineSay = h('div', 'qrhow', 'On the other phone, open Flick and tap Scan code, then point it here. Both phones need Flick open, on the same Wi-Fi or nearby.');
  minePage.body.append(mineBox, mineSay);
  let mineT = 0;
  function drawMine() {
    clearTimeout(mineT);
    if (!minePage.isOpen()) return;
    if (A.has('peerReceive') && !A.nc('peerQr')) A.nc('peerReceive', true);       // (it takes requests only while receiving)
    const text = A.nc('peerQr') || '';
    mineBox.textContent = '';
    if (!text || !window.QRGen) { mineBox.appendChild(h('div', 'qrsay', 'Connect this phone to Wi-Fi to show its code.')); mineT = setTimeout(drawMine, 2000); return; }
    const qr = window.QRGen.svgPath(window.QRGen.encode(text, { ecl: 'M' }), 4);
    const NS = 'http://www.w3.org/2000/svg';
    const sv = document.createElementNS(NS, 'svg');
    sv.setAttribute('viewBox', '0 0 ' + qr.n + ' ' + qr.n);
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', qr.d);
    sv.appendChild(path);
    mineBox.appendChild(sv);
    mineT = setTimeout(drawMine, 30000);
  }
  function showMine() { stop(); page.close(); minePage.open(); drawMine(); }
  X.showMyCode = showMine;
  X.back(21, () => (minePage.isOpen() ? (minePage.close(), true) : false));
  A.on('native', (e) => {
    if (e.t === 'peer-qr-paired') {
      if (minePage.isOpen()) minePage.close();
      A.toast('Paired with ' + (X.clean(e.name || '') || 'the other phone'), 2400);
      return;
    }
    if (e.t === 'camera' && waitCam) {
      waitCam = false;
      setTimeout(() => { if (X.camFor === 'qr') X.camFor = ''; }, 0);
      if (page.isOpen() && A.nc('cameraState') === 'granted') start();
      else if (page.isOpen()) say.textContent = 'Flick can’t use the camera without your OK. Allow it in Settings › Apps › Flick › Permissions.';
    } else if (e.t === 'pause') stop();
    else if (e.t === 'resume' && page.isOpen() && !busy && A.nc('cameraState') === 'granted') start();
  });
  // Back, or the page closed any other way: the camera goes off
  const close0 = page.close;
  page.close = function () { stop(); waitCam = false; return close0.apply(page, arguments); };
  X.back(20, () => (page.isOpen() ? (page.close(), true) : false));

  // where it's found: on the Connect screen, first among its links, and in the ••• menu
  const b = document.getElementById('scanBtn');
  if (b) { b.hidden = false; b.onclick = () => { A.haptic('soft'); open(); }; }
  X.menu(4, () => ({ label: 'Scan code', icon: 'scan', run: open }));
  if (A.has('peerQr')) X.menu(6, () => ({ label: 'Show my code', icon: 'scan', run: () => { A.closeSheet(); showMine(); } }));
  A.icons.scan = '<svg viewBox="0 0 24 24"><path d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><rect x="8" y="8" width="3.2" height="3.2" rx=".6" fill="currentColor"/><rect x="12.8" y="8" width="3.2" height="3.2" rx=".6" fill="currentColor"/><rect x="8" y="12.8" width="3.2" height="3.2" rx=".6" fill="currentColor"/><path d="M13 13h3v3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
});
