#!/usr/bin/env node
'use strict';
// Sends a signed release on to Homebrew and winget, so a release needs nothing done by hand for them:
//
//   node packaging/submit.js <version> [--dry-run]
//
// It runs packaging/update.js (which checks the release's signature and fills in the cask and the winget manifests),
// then, with gh as it is signed in on this computer:
// - Homebrew: puts packaging/homebrew/flick.rb in the tap (Maniw1234/homebrew-flick, Casks/flick.rb) when it differs;
// - winget: Microsoft's repository takes a version only as a pull request from a fork. While a pull request of Flick's
//   is still open there, its branch is given this version instead of the one it had (one waiting request, not a queue
//   of them); otherwise the fork is brought up to date, a branch is made with this version's folder and a pull request
//   opened. Microsoft's checks and moderators then decide when it goes live.
// signing/sign_release.js runs this once a release is signed. Nothing here needs the release key.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const core = require('../pc/updatecore');

const ME = 'Maniw1234';
const TAP = ME + '/homebrew-flick';
const FORK = ME + '/winget-pkgs';
const UPSTREAM = 'microsoft/winget-pkgs';
const ID = 'Maniw1234.Flick';
const DIR = 'manifests/m/Maniw1234/Flick';
function die(msg) { console.error('submit: ' + msg); process.exit(1); }

const args = process.argv.slice(2);
const version = String(args[0] || '').replace(/^v/, '');
const dry = args.includes('--dry-run');
if (!core.parseVersion(version) || args.slice(1).some((a) => a !== '--dry-run')) die('usage: node packaging/submit.js <version> [--dry-run]');

// gh's REST API: JSON in (on stdin), JSON out
function api(method, url, body) {
  const a = ['api', '-X', method, url];
  if (body) a.push('--input', '-');
  const out = execFileSync('gh', a, { input: body ? JSON.stringify(body) : undefined, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['pipe', 'pipe', 'pipe'] });
  return out.trim() ? JSON.parse(out) : null;
}
function tryApi(method, url, body) { try { return api(method, url, body); } catch (e) { return null; } }
// commits go by the account's GitHub address, never a personal one
function who() { const u = api('GET', 'user'); return { name: u.login, email: u.id + '+' + u.login + '@users.noreply.github.com' }; }

function homebrew(me) {
  const local = fs.readFileSync(path.join(__dirname, 'homebrew', 'flick.rb'));
  if (!new RegExp('^\\s*version "' + version.replace(/\./g, '\\.') + '"', 'm').test(local.toString('utf8'))) { console.log('homebrew: the cask is not at ' + version + ' (a release without Mac disk images): left as it is'); return; }
  const has = tryApi('GET', `repos/${TAP}/contents/Casks/flick.rb`);
  if (has && Buffer.from(has.content, 'base64').equals(local)) { console.log('homebrew: the tap has ' + version + ' already'); return; }
  if (dry) { console.log('homebrew: would put flick.rb ' + version + ' in ' + TAP); return; }
  api('PUT', `repos/${TAP}/contents/Casks/flick.rb`, { message: 'Flick ' + version, content: local.toString('base64'), sha: has ? has.sha : undefined, committer: me, author: me });
  console.log('homebrew: ' + TAP + ' has flick.rb ' + version);
}

function winget(me) {
  const folder = path.join(__dirname, 'winget', 'manifests', 'm', 'Maniw1234', 'Flick', version);
  const files = fs.readdirSync(folder).filter((f) => f.endsWith('.yaml')).sort();
  if (files.length !== 3) die('winget: expected three manifests in ' + folder);
  if (tryApi('GET', `repos/${UPSTREAM}/contents/${DIR}/${version}`)) { console.log('winget: ' + version + ' is in ' + UPSTREAM + ' already'); return; }
  const known = !!tryApi('GET', `repos/${UPSTREAM}/contents/${DIR}`);
  const title = (known ? 'New version: ' : 'New package: ') + ID + ' version ' + version;
  const body = [
    '## 📖 Description',
    `${known ? 'New version' : 'New package'}: **Flick ${version}** (\`${ID}\`). Flick sends files between an Android phone and a PC. The installer is \`Flick-Setup.exe\` (NSIS, x64, machine scope) from the release https://github.com/Maniw1234/flick/releases/tag/v${version}`,
    '',
    'Validation: the three manifests are written by a script from the release\'s signed `SHA256SUMS`, so `InstallerSha256` is the published installer\'s. `winget validate` and a local `winget install --manifest` were not run.',
    '',
    '- [x] Checked that there aren\'t other open pull requests for the same manifest update/change',
    '- [x] This PR only modifies one (1) manifest',
    '- [x] Manifest conforms to the 1.12 schema',
  ].join('\n');
  const found = api('GET', `search/issues?q=${encodeURIComponent(`repo:${UPSTREAM} is:pr is:open author:${ME} ${ID} in:title`)}`).items || [];
  const open = found.filter((p) => p.title.includes(ID)).map((p) => api('GET', `repos/${UPSTREAM}/pulls/${p.number}`)).filter((p) => p.head.repo && p.head.repo.full_name === FORK);
  // the new tree: this version's three files, and (in a waiting request's branch) no other version of Flick
  const commit = (branch, parentSha) => {
    const parent = api('GET', `repos/${FORK}/git/commits/${parentSha}`);
    const tree = files.map((f) => ({ path: `${DIR}/${version}/${f}`, mode: '100644', type: 'blob', content: fs.readFileSync(path.join(folder, f), 'utf8') }));
    const old = tryApi('GET', `repos/${FORK}/contents/${DIR}?ref=${encodeURIComponent(branch)}`) || [];
    for (const d of old) {
      if (d.type !== 'dir' || d.name === version) continue;
      for (const f of api('GET', `repos/${FORK}/contents/${DIR}/${d.name}?ref=${encodeURIComponent(branch)}`)) tree.push({ path: f.path, mode: '100644', type: 'blob', sha: null });
    }
    const t = api('POST', `repos/${FORK}/git/trees`, { base_tree: parent.tree.sha, tree });
    if (t.sha === parent.tree.sha) return null;
    return api('POST', `repos/${FORK}/git/commits`, { message: title, tree: t.sha, parents: [parentSha], author: me, committer: me }).sha;
  };
  if (open.length) {
    const pr = open[0], branch = pr.head.ref;
    if (dry) { console.log(`winget: would give pull request #${pr.number} (${branch}) version ${version}`); return; }
    const sha = commit(branch, pr.head.sha);
    if (sha) api('PATCH', `repos/${FORK}/git/refs/heads/${branch}`, { sha });
    if (pr.title !== title || sha) api('PATCH', `repos/${UPSTREAM}/pulls/${pr.number}`, { title, body });
    console.log(`winget: pull request #${pr.number} ${sha ? 'now carries' : 'already carried'} ${version}: ${pr.html_url}`);
    return;
  }
  if (dry) { console.log('winget: would open a pull request for ' + version); return; }
  const base = api('GET', `repos/${UPSTREAM}`).default_branch;
  // the branch starts from the fork's default branch, synced first if gh may: syncing (or pointing a branch at upstream's
  // newer commits) is refused when upstream changed its workflows and gh has no "workflow" scope. An older start is
  // fine: the pull request still holds only Flick's manifests.
  tryApi('POST', `repos/${FORK}/merge-upstream`, { branch: base });
  const head = api('GET', `repos/${FORK}/git/ref/heads/${base}`).object.sha;
  const branch = ID + '-' + version;
  if (!tryApi('GET', `repos/${FORK}/git/ref/heads/${branch}`)) api('POST', `repos/${FORK}/git/refs`, { ref: 'refs/heads/' + branch, sha: head });
  const sha = commit(branch, api('GET', `repos/${FORK}/git/ref/heads/${branch}`).object.sha);
  if (sha) api('PATCH', `repos/${FORK}/git/refs/heads/${branch}`, { sha });
  const pr = api('POST', `repos/${UPSTREAM}/pulls`, { title, body, head: ME + ':' + branch, base });
  console.log('winget: pull request opened: ' + pr.html_url);
}

execFileSync(process.execPath, [path.join(__dirname, 'update.js'), version], { stdio: 'inherit' });
const me = who();
let failed = false;
for (const [name, run] of [['homebrew', homebrew], ['winget', winget]]) {
  try { run(me); } catch (e) { failed = true; console.error(`submit: ${name} failed: ${String(e.stderr || e.message).trim().split('\n').slice(-3).join(' | ')}`); }
}
process.exit(failed ? 1 : 0);
