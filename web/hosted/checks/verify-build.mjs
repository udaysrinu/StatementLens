#!/usr/bin/env node
// Build the hosted site from nothing and verify what came out. Prints "build verification passed"
// only if every check holds.
//
//  1. `node hosted/build.mjs` succeeds with web/hosted-dist removed first
//  2. every file the page needs exists and is not empty
//  3. each runtime file, re-hashed here, matches its pinned SHA-256 (Pyodide's lock for its packages,
//     hosted/runtime.lock.json for the wheels and the inboxkit sources)
//  4. nothing in the built page loads from another host; the same scanner must flag planted examples
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(WEB, 'hosted-dist');
const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const fail = (msg) => { console.error('build verification FAILED:', msg); process.exit(1); };

fs.rmSync(OUT, { recursive: true, force: true });
try { execFileSync(process.execPath, ['hosted/build.mjs'], { cwd: WEB, stdio: ['ignore', 'ignore', 'pipe'] }); }
catch (e) { fail(`the build exited ${e.status}: ${String(e.stderr || '').slice(-400)}`); }

// 2. the files the page asks for
const rt = JSON.parse(fs.readFileSync(path.join(OUT, 'py', 'runtime.json'), 'utf8'));
const need = ['index.html', 'worker.js', 'fonts.css', 'icon.svg', 'py/runtime.json', `py/${rt.app}`,
  ...rt.wheels.map((w) => `py/${w}`),
  ...['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'].map((f) => `pyodide/${f}`),
  ...['gloock-latin', 'gloock-latin-ext', 'figtree-latin', 'figtree-latin-ext'].map((f) => `fonts/${f}.woff2`)];
for (const f of need) {
  const p = path.join(OUT, f);
  if (!fs.existsSync(p) || fs.statSync(p).size === 0) fail(`${f} is missing or empty`);
}
const assets = fs.readdirSync(path.join(OUT, 'assets'));
if (!assets.some((f) => f.endsWith('.js')) || !assets.some((f) => f.endsWith('.css'))) fail('the page bundle has no script or no stylesheet');

// 3. hashes, measured from the built files
const pyLock = JSON.parse(fs.readFileSync(path.join(OUT, 'pyodide', 'pyodide-lock.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(WEB, 'hosted', 'runtime.lock.json'), 'utf8'));
const closure = new Set(), visit = (n) => { if (!closure.has(n)) { closure.add(n); pyLock.packages[n].depends.forEach(visit); } };
rt.packages.forEach(visit);
let hashed = 0;
for (const n of closure) {
  const p = pyLock.packages[n], f = path.join(OUT, 'pyodide', p.file_name);
  if (!fs.existsSync(f)) fail(`Pyodide package ${n} (${p.file_name}) is not in the build`);
  if (sha(f) !== p.sha256) fail(`${p.file_name} does not match Pyodide's lock`);
  hashed++;
}
for (const w of lock.pypi) {
  if (sha(path.join(OUT, 'py', w.file)) !== w.sha256) fail(`${w.file} does not match hosted/runtime.lock.json`);
  hashed++;
}
const app = JSON.parse(fs.readFileSync(path.join(OUT, 'py', rt.app), 'utf8')).files;
for (const [p, want] of Object.entries(lock.inboxkit.files)) {
  if (!(p in app) || createHash('sha256').update(app[p]).digest('hex') !== want) fail(`${p} does not match the inboxkit lock`);
  hashed++;
}
for (const must of ['statementlens/hosted.py', 'statementlens/app.py', 'statementlens/adapters/crypto/pure_pdf.py', 'inboxkit/passwords.py'])
  if (!(must in app)) fail(`${must} is not in the Python sources`);
if (Object.keys(app).some((p) => !p.endsWith('.py'))) fail('the Python sources contain a non-Python file');

// 4. nothing loads from another host
const LOADS = [
  /(?:src|href)\s*=\s*["']\s*(?:https?:)?\/\/[^"']+/gi,                 // <script src>, <link href>, <img src>
  /url\(\s*["']?\s*(?:https?:)?\/\/[^)"']+/gi,                          // CSS url()
  /@import\s+(?:url\()?\s*["']?\s*(?:https?:)?\/\/[^"')\s]+/gi,         // CSS @import
  /(?:importScripts|fetch|import|sendBeacon)\(\s*["'`]\s*(?:https?:)?\/\/[^"'`]+/gi,   // script loads and requests
  /new\s+(?:Worker|SharedWorker|WebSocket|EventSource)\(\s*["'`]\s*(?:https?|wss?):\/\/[^"'`]+/gi,
];
const scan = (text) => LOADS.flatMap((re) => text.match(re) || []);
const planted = ['<script src="https://cdn.example.com/x.js"></script>', '<link rel=stylesheet href=\'//fonts.example.com/a.css\'>',
  'a{background:url(https://img.example.com/a.png)}', '@import "https://fonts.example.com/b.css";',
  'importScripts("https://cdn.example.com/y.js")', 'fetch(`https://api.example.com/t`)', 'new WebSocket("wss://ws.example.com/")'];
for (const sample of planted) if (scan(sample).length !== 1) fail(`the scanner missed a planted load: ${sample}`);
const texts = ['index.html', 'worker.js', 'fonts.css', ...assets.filter((f) => /\.(js|css)$/.test(f)).map((f) => `assets/${f}`)];
for (const f of texts) {
  const hits = scan(fs.readFileSync(path.join(OUT, f), 'utf8'));
  if (hits.length) fail(`${f} loads from another host: ${hits.slice(0, 3).join(' | ')}`);
}

console.log(`checked ${need.length} required files, ${hashed} pinned hashes, ${texts.length} page files for outside loads`);
console.log('build verification passed');
