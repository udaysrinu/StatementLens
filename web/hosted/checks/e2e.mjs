#!/usr/bin/env node
// End-to-end checks of the built hosted site in a real Chrome.
//
//   node web/hosted/checks/e2e.mjs <import|persist|correct|network|failures|wipe|gmail>
//
// Each mode starts from an empty browser profile, serves web/hosted-dist, and prints
// "e2e <mode> passed" only after every assertion in it holds. What the page shows is compared with
// what the desktop pipeline reads from the same made-up PDFs (fixtures.py), not with fixed numbers.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chrome, serve } from './cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(HERE, '..', '..', 'hosted-dist');
// the headers Vercel is configured to send on every response, so the page is tested under its real
// Content-Security-Policy and not a laxer local one
const VERCEL = JSON.parse(fs.readFileSync(path.resolve(HERE, '..', '..', '..', 'vercel.json'), 'utf8'));
const SITE_HEADERS = Object.fromEntries(VERCEL.headers.find((h) => h.source === '/(.*)').headers.map((h) => [h.key, h.value]));
const mode = process.argv[2];

function check(cond, what) { if (!cond) throw new Error(`assertion failed: ${what}`); }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const rowsOf = `JSON.parse(document.getElementById('data').textContent).txns.map((t) => [t.d, t.a, t.f, t.m || '', t.c || ''])`;
const meta = `JSON.parse(document.getElementById('data').textContent).meta`;

/** welcome -> choose files -> details -> read. Leaves the page on whatever follows. */
async function importFiles(page, files, details) {
  await page.phase('welcome');
  await page.setFiles('#ob-files', files);
  await page.phase('details');
  if (details) {
    await page.fill('#ob-name', details.name);
    await page.fill('#ob-dob', details.dob);
    await page.fill('#ob-mobile', details.mobile);
  }
  await page.click('.obform button');
}

const modes = {
  // G4: the dashboard after an import equals the desktop pipeline's result
  async import({ site, browser, fx }) {
    const page = await browser.tab(site);
    await importFiles(page, [fx.files.june, fx.files.july], fx.details);
    await page.phase('dashboard');
    const want = fx.expected['june+july'];
    check(want.rows.length === 10 && want.rows.some((r) => r[2] === 'x'), 'the desktop expectation itself has 10 rows and a self-transfer');
    const got = await page.run(rowsOf);
    check(same(got, want.rows), `rows equal the desktop pipeline's (${got.length} vs ${want.rows.length})`);
    const m = await page.run(meta);
    check(m.account === want.account, `account is ${want.account}`);
    check(m.owner === fx.details.name.split(' ')[0], 'the page is labelled with the holder\'s first name');
    // and the figure a person reads: the hero balance, digit for digit
    const hero = await page.waitFor(`document.querySelector('.bhero .v') && document.querySelector('.bhero .v').textContent`, 'the hero balance');
    check(hero.replace(/\D/g, '') === String(want.balance_paise), `hero shows the desktop balance (${hero})`);
    const shown = await page.run(`document.querySelectorAll('#sec-txns .rlist .row').length`);
    check(shown === Math.min(8, want.rows.length), `the transactions section lists ${Math.min(8, want.rows.length)} rows`);
    check(page.errors.length === 0, `no script errors (${page.errors[0] || ''})`);
  },

  // G5: a later visit shows the same dashboard from the browser's storage, with no import
  async persist({ site, browser, fx }) {
    const first = await browser.tab(site);
    await importFiles(first, [fx.files.june, fx.files.july], fx.details);
    await first.phase('dashboard');
    const before = await first.run(rowsOf);
    await first.close();
    const later = await browser.tab(site);                    // a new tab in the same profile: a later visit
    await later.phase('dashboard');
    check(await later.run(`!document.querySelector('.ob')`), 'no onboarding on the later visit');
    const after = await later.run(rowsOf);
    check(after.length === 10 && same(after, before), 'the same rows without importing again');
    check(same(after, fx.expected['june+july'].rows), 'and they still equal the desktop pipeline\'s');
    check((await later.run(meta)).owner === 'Asha', 'the holder\'s name was kept');
  },

  // G6: a category changed in the dashboard survives a reload
  async correct({ site, browser, fx }) {
    const page = await browser.tab(site);
    await importFiles(page, [fx.files.june], fx.details);
    await page.phase('dashboard');
    const was = (await page.run(rowsOf)).find((r) => r[3] === 'NETFLIX')[4];
    check(was && was !== 'bills', `NETFLIX starts in another category (${was})`);
    // count the worker's answers, so the check waits for the write instead of guessing a delay
    await page.run(`(() => { const h = window.SL_HOST, post = h.post; window.__saved = 0;
      h.post = (...a) => post(...a).then((r) => { if (r && r.ok) window.__saved++; return r; }); return true; })()`);
    await page.clickText('#sec-txns .rlist .row', 'NETFLIX');
    await page.waitFor(`document.querySelectorAll('.tagwrap .pillb').length > 5`, 'the category picker');
    await page.clickText('.tagwrap .pillb', 'bills');
    await page.clickText('.actbar button', 'Confirm');
    await page.waitFor('window.__saved >= 1', 'the worker to save the new category');
    await page.close();
    const later = await browser.tab(site);
    await later.phase('dashboard');
    const now = (await later.run(rowsOf)).find((r) => r[3] === 'NETFLIX')[4];
    check(now === 'bills', `NETFLIX is "bills" after a reload (got "${now}")`);
  },

  // G7: nothing but this site is contacted, and the detector does see a third-party request
  async network({ site, browser, fx }) {
    const page = await browser.tab(site);
    await importFiles(page, [fx.files.june, fx.files.july], fx.details);
    await page.phase('dashboard');
    const foreign = (urls) => [...new Set(urls.filter((u) => /^https?:/.test(u) && !u.startsWith(site + '/') && u !== site))];
    const seen = page.requests.slice();
    // the detector has to be able to see the worker's traffic, or a clean result would mean nothing
    for (const must of ['/worker.js', '/py/runtime.json', '/pyodide/pyodide.asm.wasm', '/py/app.json'])
      check(seen.some((u) => u.startsWith(site + must)), `the request log includes ${must}`);
    check(seen.length > 15, `a real page load was observed (${seen.length} requests)`);
    const out = foreign(seen);
    check(out.length === 0, `no host but the site was contacted (saw ${out.slice(0, 3).join(', ')})`);
    // the site's own policy refuses a request to another host before it leaves the browser
    check(/connect-src 'self'/.test(await page.run(`fetch(location.href).then((r) => r.headers.get('content-security-policy') || '')`)), 'the page is served with its Content-Security-Policy');
    const blocked = await page.run(`new Promise((ok) => { document.addEventListener('securitypolicyviolation', (e) => ok(e.blockedURI));
      fetch('https://example.com/refused-by-policy').catch(() => {}); setTimeout(() => ok(''), 2000); })`);
    check(blocked.includes('example.com'), `the policy blocks a request to another host (blocked: "${blocked}")`);
    check(!foreign(page.requests).length, 'and the blocked request was never sent');
    // controls: with the policy switched off, a planted third-party request from the page, and one from
    // a worker, must both be flagged. Otherwise "saw nothing" could mean "cannot see".
    await page.send('Page.setBypassCSP', { enabled: true });
    await page.send('Page.reload');
    await page.phase('dashboard');
    await page.run(`fetch('https://example.com/planted-by-page', { mode: 'no-cors' }).catch(() => {}).then(() => true)`);
    await page.run(`new Promise((ok) => { const w = new Worker(URL.createObjectURL(new Blob([
      "fetch('https://example.org/planted-by-worker',{mode:'no-cors'}).catch(()=>{}).then(()=>postMessage(1))"]))); w.onmessage = () => ok(true); })`);
    await new Promise((r) => setTimeout(r, 500));
    const flagged = foreign(page.requests);
    check(flagged.some((u) => u.includes('example.com/planted-by-page')), 'the detector flags a third-party request from the page');
    check(flagged.some((u) => u.includes('example.org/planted-by-worker')), 'the detector flags a third-party request from a worker');
  },

  // G8: files that cannot be read are listed with a reason, and nothing is shown as if it worked
  async failures({ site, browser, fx }) {
    const page = await browser.tab(site);
    await importFiles(page, [fx.files.locked, fx.files.letter], fx.details);
    await page.waitFor(`document.querySelectorAll('.obrow[data-status=failed], .obrow[data-status=skipped]').length === 2`, 'both files to be answered for');
    const rows = await page.run(`[...document.querySelectorAll('.obrow')].map((r) => [r.querySelector('.n').textContent, r.dataset.status, r.querySelector('.s').textContent])`);
    const locked = rows.find((r) => r[0] === 'locked-other.pdf'), letter = rows.find((r) => r[0] === 'letter.pdf');
    check(locked && locked[1] === 'failed' && /locked/.test(locked[2]), `the locked file says why (${locked && locked[2]})`);
    check(letter && ['skipped', 'failed'].includes(letter[1]) && letter[2].trim().length > 8, `the letter says why (${letter && letter[2]})`);
    check(await page.run(`document.documentElement.dataset.phase`) === 'reading', 'the page stays on the reading screen');
    check(await page.run(`!document.querySelector('[data-ob=open]') && !document.getElementById('data')`), 'no dashboard is offered or loaded');
    check(await page.run(`!!document.querySelector('.ob .pnote')`), 'it says nothing could be read');
    // one good file with one unreadable: the good one is kept, and the failure is still shown first
    await page.click('[data-ob=choose]');
    await importFiles(page, [fx.files.june, fx.files.locked], fx.details);     // the details are asked again, not remembered
    await page.waitFor(`!!document.querySelector('[data-ob=open]')`, 'the open-dashboard button beside a failure');
    check(await page.run(`document.querySelector('.obrow[data-status=failed] .s').textContent.includes('locked')`), 'the failure is listed beside the file that was read');
    await page.click('[data-ob=open]');
    await page.phase('dashboard');
    check(same(await page.run(rowsOf), fx.expected.june.rows), 'only the readable statement is in the dashboard');
  },

  // G9: "delete my data" empties the browser's store
  async wipe({ site, browser, fx }) {
    const page = await browser.tab(site);
    await importFiles(page, [fx.files.june], fx.details);
    await page.phase('dashboard');
    const stored = `new Promise((ok) => { const open = indexedDB.open('/data'); open.onerror = () => ok(-1);
      open.onsuccess = () => { const db = open.result; if (!db.objectStoreNames.contains('FILE_DATA')) return ok(0);
        const c = db.transaction('FILE_DATA').objectStore('FILE_DATA').getAllKeys(); c.onsuccess = () => ok(c.result.filter((k) => /store\\./.test(k)).length); }; })`;
    check(await page.run(stored) > 0, 'the store is in the browser\'s storage before deleting');
    await page.clickText('.fresh button', 'add statements');
    await page.phase('welcome');
    await page.click('[data-ob=wipe]');
    await page.click('[data-ob=wipe-yes]');
    // the page reloads after deleting. A first-time welcome has none of the returning visitor's controls:
    // not the delete button, not its confirmation, not "back to the dashboard"
    await page.waitFor(`document.documentElement.dataset.phase === 'welcome' && !document.querySelector('[data-ob=wipe], [data-ob=wipe-yes], [data-ob=back]')`, 'onboarding for a first-time visitor');
    check(await page.run(stored) === 0, 'no store file is left in the browser\'s storage');
    await page.close();
    const later = await browser.tab(site);
    await later.phase('welcome');
    check(await later.run(`!document.getElementById('data')`), 'a later visit has nothing to show');
  },

  // Gmail: connect, come back from Google, read the mailbox. Google's sign-in page and Gmail's API are
  // answered by this test (a made-up mailbox), so the page's own code runs unchanged under its real policy.
  async gmail({ site, browser, fx }) {
    const asked = [];
    let consent = null;
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization' };
    const json = (body, extra = {}) => ({ headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
    const handler = ({ url, method, headers }) => {
      const u = new URL(url);
      if (u.pathname === '/config.json') return json({ googleClientId: 'test-client.apps.googleusercontent.com' });
      if (u.hostname === 'accounts.google.com') {
        consent = u.searchParams;
        return { status: 302, headers: { location: `${site}/#access_token=test-token&token_type=Bearer&expires_in=3599&state=${u.searchParams.get('state')}` } };
      }
      if (u.hostname !== 'gmail.googleapis.com') return null;
      if (method === 'OPTIONS') return { status: 204, headers: cors };
      const key = u.pathname.replace('/gmail/v1/users/me', '');
      asked.push({ key, auth: headers.Authorization || headers.authorization || '', q: u.searchParams.get('q') || '' });
      return fx.gmail[key] ? json(fx.gmail[key], cors) : { status: 404, headers: cors, body: '{}' };
    };
    const intercept = { patterns: ['*/config.json', 'https://accounts.google.com/*', 'https://gmail.googleapis.com/*'], handler };
    const page = await browser.tab(site, { intercept });
    await page.phase('welcome');
    await page.click('[data-ob=gmail]');
    await page.phase('details');                               // to Google, back, mailbox listed
    check(consent && consent.get('client_id') === 'test-client.apps.googleusercontent.com', 'Google is asked with the configured client id');
    check(consent.get('scope') === 'https://www.googleapis.com/auth/gmail.readonly', `only read-only Gmail is requested (${consent.get('scope')})`);
    check(consent.get('response_type') === 'token' && consent.get('redirect_uri') === site + '/', 'the answer comes back to this page');
    check(await page.run(`location.hash === '' && !location.href.includes('test-token')`), 'the token is gone from the address');
    check(/3 emails/.test(await page.run(`document.querySelector('.ob').innerText`)), 'the page says how many emails it found');
    await page.fill('#ob-name', fx.details.name); await page.fill('#ob-dob', fx.details.dob); await page.fill('#ob-mobile', fx.details.mobile);
    await page.click('.obform button');
    await page.waitFor(`!!document.querySelector('[data-ob=open]')`, 'reading the mailbox to finish');
    const rows = await page.run(`[...document.querySelectorAll('.obrow')].map((r) => [r.querySelector('.n').textContent, r.dataset.status, r.querySelector('.s').textContent])`);
    const fake = rows.find((r) => r[0] === 'fake.pdf');
    check(fake && fake[1] === 'skipped' && /sbi-statements\.co/.test(fake[2]), `the lookalike sender is refused and named (${fake && fake[2]})`);
    check(rows.filter((r) => r[1] === 'read').length === 2, `both genuine statements were read (${JSON.stringify(rows.map((r) => r.slice(0, 2)))})`);
    check(asked.some((a) => a.key === '/messages/m-june/attachments/a1'), 'the log sees attachment downloads');
    check(asked.length >= 6 && asked.every((a) => a.auth === 'Bearer test-token'), 'every Gmail call carries the visitor\'s token');
    check(/has:attachment/.test(asked.find((a) => a.key === '/messages').q), 'the mailbox is searched with the statement query');
    await page.click('[data-ob=open]');
    await page.phase('dashboard');
    check(same(await page.run(rowsOf), fx.expected['june+july'].rows), 'the dashboard equals the desktop pipeline on the same two statements');
    check(!(await page.run(rowsOf)).some((r) => /FORGED/.test(r[3])), 'none of the lookalike\'s rows are in the dashboard');
    check(await page.run(`!JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]).includes('test-token')`), 'the token is not kept in the browser\'s storage');
    // a link someone else crafted carries a token but no state this tab issued: it must not be used
    const before = asked.length;
    const forged = await browser.tab(`${site}/#access_token=forged-token&state=guessed`, { intercept });
    await forged.phase('dashboard');
    check(asked.length === before && await forged.run(`location.hash === ''`), 'a token from a crafted link is dropped, and Gmail is not called with it');
    check(page.errors.length === 0 && forged.errors.length === 0, `no script errors (${page.errors[0] || forged.errors[0] || ''})`);
  },
};

if (!modes[mode]) { console.error(`usage: e2e.mjs <${Object.keys(modes).join('|')}>`); process.exit(2); }
if (!fs.existsSync(path.join(DIST, 'index.html'))) { console.error('web/hosted-dist is not built: run `npm run build:hosted` in web/'); process.exit(2); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-fx-'));
let server, browser, failed = null;
try {
  const fx = JSON.parse(execFileSync('python3', [path.join(HERE, 'fixtures.py'), tmp], { encoding: 'utf8' }));
  // SL_SITE=https://… runs the same checks against a deployed copy instead of the local build
  const live = (process.env.SL_SITE || '').replace(/\/$/, '');
  if (!live) server = await serve(DIST, SITE_HEADERS);
  browser = await chrome();
  await modes[mode]({ site: live || server.url, browser, fx });
} catch (e) { failed = e; }
if (browser) await browser.close();
if (server) await server.close();
fs.rmSync(tmp, { recursive: true, force: true });
if (failed) { console.error(`e2e ${mode} FAILED: ${failed.message}`); process.exit(1); }
console.log(`e2e ${mode} passed`);
