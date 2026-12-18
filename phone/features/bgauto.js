/* 2.2: "Stay connected in the background" turns on by itself once this phone is paired with something (a PC, or
 * another phone), so a device that sends here is heard with Flick closed: an Accept or Decline notification, links,
 * the clipboard. Once only (pref bgAuto): someone who turns it off in Settings keeps it off. A phone paired before 2.2
 * gets it the first time this version opens. Android shows its quiet "Flick is connected" note meanwhile. */
(window.FlickFeatures = window.FlickFeatures || []).push(function (A, X) {
  'use strict';
  function check(paired) {
    if (!A.has('features') || !A.has('setFeature')) return;
    if (A.pref.get('bgAuto', '') === '1' || !paired) return;
    A.pref.set('bgAuto', '1');
    const f = A.njson('features') || {};
    if (f.bg) return;
    A.nc('setFeature', 'bg', '1');
    A.toast('Flick now stays connected in the background. Turn it off in Settings.', 3200);
  }
  const peersPaired = (s) => !!(s && Array.isArray(s.devices) && s.devices.some((d) => d && d.paired));
  setTimeout(() => check(!!A.st.trusted || peersPaired(A.njson('peerState'))), 4000);
  A.on('paired', () => check(true));
  A.on('native', (e) => {
    if (e.t === 'peer-qr-paired') check(true);
    else if (e.t === 'peers') check(peersPaired(e.state));
  });
});
