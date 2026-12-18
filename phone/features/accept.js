/* A PC set to "Ask first" for this phone: what it sends waits there until someone accepts it ({t:'asking'}). A no,
 * or no answer within 2 minutes, comes back as 'failed' with why declined | timeout (app.js says so).
 * 2.2: the other way too. Files the PC wants to send come as an offer ({t:'offer', oid, from, what, count, size}) and
 * go only after Accept here. Asked with a sheet when Flick is in front, in a notification otherwise (Offers.java; with
 * Flick closed the background link hears the offer and the notification answers the PC itself). A PC set to "Save as
 * they come" here (Settings, pref offerSave:<pc id>) is answered yes at once. No answer within 2 minutes: the PC
 * counts it as no. */
(window.FlickFeatures = window.FlickFeatures || []).push(function (A, X) {
  'use strict';
  const h = X.h;
  const OFFER_MS = 120000;
  let saidAt = 0;
  let open = null;                                   // { oid, timer } of the offer asked about in the sheet
  const pcId = () => (A.st.pc && A.st.pc.id) || '';
  const saveAll = () => !!pcId() && A.pref.get('offerSave:' + pcId(), '') === '1';

  function answer(oid, yes) {
    if (!oid) return;
    A.wsSend({ t: 'offer-answer', oid, yes: !!yes });
    if (open && open.oid === oid) { clearTimeout(open.timer); open = null; A.closeSheet(); }
    if (yes) A.toast('Accepted. ' + X.pcName() + ' is sending…', 2000);
  }

  function offer(m) {
    const oid = String(m.oid || '').slice(0, 24);
    if (!oid) return;
    if (saveAll()) { answer(oid, true); return; }
    const from = X.clean(m.from || '') || X.pcName();
    const what = X.clean(m.what || '') || 'files';
    const title = from + ' wants to send ' + what + (+m.size > 0 ? ' (' + A.fmtSize(+m.size) + ')' : '');
    // not seen here (Flick behind other apps, the screen off): a notification asks, and its answer comes back here
    if (!A.nc('inFront')) A.nc('offerNote', pcId(), JSON.stringify({ oid, from, what, size: +m.size || 0 }));
    if (open) { clearTimeout(open.timer); }
    open = { oid, timer: setTimeout(() => { if (open && open.oid === oid) { open = null; A.closeSheet(); } }, OFFER_MS) };
    A.haptic('confirm');
    A.openSheet(title, [
      { label: 'Accept', icon: 'check', run: () => answer(oid, true) },
      { label: 'Decline', icon: 'trash', run: () => answer(oid, false) },
    ]);
  }

  A.on('ws', (m) => {
    if (!A.linkTrusted()) return;
    if (m.t === 'offer') { offer(m); return; }
    if (m.t !== 'asking') return;
    if (Date.now() - saidAt < 3000) return;                // a stack asks once
    saidAt = Date.now();
    A.toast('Waiting for ' + X.pcName() + ' to accept', 2600);
  });
  // Accept or Decline in the notification
  A.on('native', (e) => { if (e.t === 'offer-answer') answer(String(e.oid || ''), e.yes === true); });

  // Settings: files from the PC asked about first (the default), or saved as they come
  A.on('settings', (body) => {
    if (!pcId()) return;
    const g = h('section', 'sgroup');
    g.appendChild(h('h3', '', 'Files from ' + X.pcName()));
    const card = h('div', 'scard');
    const row = h('div', 'srow');
    const lab = h('div', 'sl');
    lab.appendChild(h('b', '', 'Save as they come'));
    lab.appendChild(h('small', '', saveAll() ? 'Files from ' + X.pcName() + ' are saved without asking.' : 'Off: you’re asked to Accept or Decline before anything is saved.'));
    row.appendChild(lab);
    const l = h('label', 'stog');
    const i = h('input');
    i.type = 'checkbox'; i.checked = saveAll();
    i.setAttribute('aria-label', 'Save files from ' + X.pcName() + ' as they come');
    i.onchange = () => { A.haptic('tick'); A.pref.set('offerSave:' + pcId(), i.checked ? '1' : ''); X.redrawSettings(); };
    l.append(i, h('span'));
    row.appendChild(l);
    card.appendChild(row);
    g.appendChild(card);
    body.appendChild(g);
  });
});
