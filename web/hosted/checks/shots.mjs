#!/usr/bin/env node
// Screenshots of the hosted page's screens, for a human to review:
//   node web/hosted/checks/shots.mjs <out-dir>
// Made-up data only. Phone (390px) and desktop (1440px), light and dark.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chrome, serve } from './cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] || 'hosted-shots');
fs.mkdirSync(out, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-fx-'));
const fx = JSON.parse(execFileSync('python3', [path.join(HERE, 'fixtures.py'), tmp], { encoding: 'utf8' }));
const server = await serve(path.resolve(HERE, '..', '..', 'hosted-dist'));

async function session(width, theme, steps) {
  const browser = await chrome();
  // the page as it ships with Gmail configured: the client id is the only thing answered by this script
  const page = await browser.tab(undefined, { intercept: { patterns: ['*/config.json'],
    handler: () => ({ headers: { 'content-type': 'application/json' }, body: JSON.stringify({ googleClientId: 'shots' }) }) } });
  const height = width < 600 ? 844 : 900;
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 });
  await page.goto(`${server.url}/?theme=${theme}`);
  const snap = async (name) => {
    await new Promise((r) => setTimeout(r, 350));
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(out, `${name}-${width}-${theme}.png`), Buffer.from(data, 'base64'));
  };
  const fill = async () => { await page.fill('#ob-name', fx.details.name); await page.fill('#ob-dob', fx.details.dob); await page.fill('#ob-mobile', fx.details.mobile); };
  await steps({ page, snap, fill });
  await browser.close();
}

for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1440, 'light'], [1440, 'dark']]) {
  await session(width, theme, async ({ page, snap, fill }) => {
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
}
await server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log('wrote', fs.readdirSync(out).length, 'screenshots to', out);
