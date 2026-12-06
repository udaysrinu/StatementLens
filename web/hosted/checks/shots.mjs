#!/usr/bin/env node
// Screenshots of the hosted page, for looking at: node web/hosted/checks/shots.mjs <out-dir>
//
// Made-up data only. Phone (390px) and desktop (1440px), light and dark. Two visits each:
//   files  welcome -> details -> reading -> dashboard -> "add more" (dropped PDFs, two of them unreadable)
//   mail   connect Gmail -> details -> reading in progress -> done -> dashboard (a made-up mailbox of 15)
// Google's sign-in page and Gmail's API are answered here; the page's own code runs unchanged.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chrome, serve } from './cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'sl-hosted-shots'));
fs.mkdirSync(out, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-fx-'));
const fx = JSON.parse(execFileSync('python3', [path.join(HERE, 'fixtures.py'), tmp, '--many'], { encoding: 'utf8', maxBuffer: 64 << 20 }));
const server = await serve(path.resolve(HERE, '..', '..', 'hosted-dist'));
const json = (body, extra = {}) => ({ headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization' };

async function session(width, theme, steps) {
  const browser = await chrome();
  // a made-up mailbox; reading pauses after `holdAt` emails until release(), so a screenshot can catch it mid-way
  let opened = 0, release = () => {};
  const hold = { at: 0, wait: null, list: null };
  const handler = async ({ url, method }) => {
    const u = new URL(url);
    if (u.pathname === '/config.json') return json({ googleClientId: 'shots' });
    if (u.hostname === 'accounts.google.com') return { status: 302, headers: { location: `${server.url}/?theme=${theme}#access_token=shots&state=${u.searchParams.get('state')}` } };
    if (u.hostname !== 'gmail.googleapis.com') return null;
    if (method === 'OPTIONS') return { status: 204, headers: cors };
    const key = u.pathname.replace('/gmail/v1/users/me', '');
    if (key === '/messages' && hold.list) await hold.list;
    if (/^\/messages\/[^/]+$/.test(key) && ++opened === hold.at) await hold.wait;
    return fx.gmail_many[key] ? json(fx.gmail_many[key], cors) : { status: 404, headers: cors, body: '{}' };
  };
  const page = await browser.tab(undefined, { intercept: { patterns: ['*/config.json', 'https://accounts.google.com/*', 'https://gmail.googleapis.com/*'], handler } });
  const height = width < 600 ? 844 : 900;
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 });
  await page.goto(`${server.url}/?theme=${theme}`);
  const snap = async (name) => {
    await new Promise((r) => setTimeout(r, 450));
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, `${name}-${width}-${theme}.png`), Buffer.from(data, 'base64'));
  };
  const fill = async () => { await page.fill('#ob-name', fx.details.name); await page.fill('#ob-dob', fx.details.dob); await page.fill('#ob-mobile', fx.details.mobile); };
  const holdAt = (n) => { hold.at = opened + n; hold.wait = new Promise((r) => { release = r; }); };
  let listed = () => {};
  const holdList = () => { hold.list = new Promise((r) => { listed = r; }); };
  // always close the browser: one left running after a failed step keeps answering AppleScript as "Google Chrome"
  try { await steps({ page, snap, fill, holdAt, holdList, release: () => release(), listed: () => listed() }); }
  finally { await browser.close(); }
}

for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1440, 'light'], [1440, 'dark']]) {
  await session(width, theme, async ({ page, snap, fill }) => {
    await page.waitFor(`!!document.querySelector('.obbar.busy')`, 'the starting screen'); await snap('0-starting');
    await page.phase('welcome'); await snap('1-welcome');
    await page.setFiles('#ob-files', [fx.files.june, fx.files.locked, fx.files.letter]);
    await page.phase('details'); await fill(); await snap('2-details');
    await page.click('.obform button');
    await page.waitFor(`!!document.querySelector('[data-ob=open]')`, 'reading to finish'); await snap('3-reading');
    await page.click('[data-ob=open]'); await page.phase('dashboard');
    await page.waitFor(`!!document.querySelector('.bhero .v')`, 'the dashboard'); await snap('4-dashboard');
    await page.clickText('.fresh button', 'add statements'); await page.phase('welcome');
    await page.click('[data-ob=wipe]'); await snap('5-returning');
  });
  await session(width, theme, async ({ page, snap, fill, holdAt, holdList, release, listed }) => {
    await page.phase('welcome');
    holdList();
    await page.click('[data-ob=gmail]');
    await page.phase('mail'); await snap('6a-mail-finding');
    listed();
    await page.phase('details'); await fill(); await snap('6-mail-details');
    holdAt(10);
    await page.click('.obform button');
    await page.waitFor(`/^9 of/.test((document.querySelector('[data-ob=count]') || {}).textContent || '')`, 'nine emails read');
    await snap('7-mail-reading');
    release();
    await page.waitFor(`!!document.querySelector('[data-ob=open]')`, 'the mailbox to finish'); await snap('8-mail-done');
    await page.click('[data-ob=open]'); await page.phase('dashboard');
    await page.waitFor(`!!document.querySelector('.bhero .v')`, 'the dashboard'); await snap('9-mail-dashboard');
  });
}
await server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log('wrote', fs.readdirSync(out).length, 'screenshots to', out);
