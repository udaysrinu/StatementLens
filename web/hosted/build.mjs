#!/usr/bin/env node
// Build the hosted site into web/hosted-dist. Node only: no Python is needed to build, so it runs on
// Vercel as it does locally.
//
//   node hosted/build.mjs                 build
//   node hosted/build.mjs --update-lock   re-pin the PyPI wheels and inboxkit sources (network)
//
// The site is static files:
//   index.html, assets/      the onboarding and the dashboard (Vite)
//   worker.js                runs Python in a Web Worker
//   pyodide/                 Python compiled to WebAssembly, and the packages it loads
//   py/                      pure-Python wheels, and the statementlens + inboxkit sources
//   fonts/, fonts.css        the two typefaces
//
// Everything downloaded is checked against a SHA-256 before it is used: Pyodide's packages against
// pyodide-lock.json (which npm verified), the wheels and inboxkit against hosted/runtime.lock.json.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, '..'), REPO = path.resolve(WEB, '..');
const OUT = path.join(WEB, 'hosted-dist'), CACHE = path.join(WEB, '.runtime-cache');
const LOCK = path.join(HERE, 'runtime.lock.json');
const PYODIDE = path.join(WEB, 'node_modules', 'pyodide');
const FONTS = path.join(REPO, 'src', 'statementlens', 'adapters', 'render', 'fonts');

// From Pyodide's own distribution: SQLite for the store, cryptography for AES-locked PDFs, Pillow
// because pdfplumber imports it, charset-normalizer for pdfminer.
const PYODIDE_PACKAGES = ['sqlite3', 'cryptography', 'pillow', 'charset-normalizer'];
// Pure-Python wheels Pyodide does not ship. pdfplumber pins this exact pdfminer.six.
const PYPI = [['pdfminer.six', '20251230'], ['pdfplumber', '0.11.9']];
const INBOXKIT_TAG = 'v0.3.7';                       // the tag pyproject.toml pins

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const log = (...a) => console.log('[hosted]', ...a);

async function download(url) {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} fetching ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

/** A file whose SHA-256 is known in advance: from the cache, else downloaded. A mismatch stops the build. */
async function verified(url, want, name) {
  fs.mkdirSync(CACHE, { recursive: true });
  const cached = path.join(CACHE, `${want.slice(0, 16)}-${name}`);
  if (fs.existsSync(cached)) {
    const buf = fs.readFileSync(cached);
    if (sha256(buf) === want) return buf;
  }
  const buf = await download(url);
  const got = sha256(buf);
  if (got !== want) throw new Error(`SHA-256 mismatch for ${name}: expected ${want}, got ${got}`);
  fs.writeFileSync(cached, buf);
  return buf;
}

/** The regular files of a .tar.gz, as { path: Buffer }. */
function untar(gz) {
  const tar = zlib.gunzipSync(gz), files = {};
  for (let off = 0; off + 512 <= tar.length;) {
    const head = tar.subarray(off, off + 512);
    if (head.every((b) => b === 0)) break;
    const str = (a, b) => head.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 136).trim() || '0', 8), type = String.fromCharCode(head[156] || 48);
    const name = (str(345, 500) ? str(345, 500) + '/' : '') + str(0, 100);
    if (type === '0') files[name] = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const inboxkitUrl = (tag) => `https://github.com/udaysrinu/inboxkit/archive/refs/tags/${tag}.tar.gz`;

/** inboxkit's .py files from its tagged GitHub archive, keyed "inboxkit/<file>.py". */
async function inboxkitSources(tag) {
  const out = {};
  for (const [name, buf] of Object.entries(untar(await download(inboxkitUrl(tag))))) {
    const m = name.match(/^[^/]+\/src\/(inboxkit\/[^/]+\.py)$/);
    if (m) out[m[1]] = buf;
  }
  if (!out['inboxkit/__init__.py']) throw new Error(`no inboxkit sources in the ${tag} archive`);
  return out;
}

async function updateLock() {
  const pypi = [];
  for (const [name, version] of PYPI) {
    const meta = JSON.parse((await download(`https://pypi.org/pypi/${name}/${version}/json`)).toString('utf8'));
    const wheel = meta.urls.find((u) => u.packagetype === 'bdist_wheel' && /-py3-none-any\.whl$/.test(u.filename));
    if (!wheel) throw new Error(`${name} ${version} has no pure-Python wheel`);
    pypi.push({ name, version, file: wheel.filename, url: wheel.url, sha256: wheel.digests.sha256 });
  }
  const files = {};
  for (const [p, buf] of Object.entries(await inboxkitSources(INBOXKIT_TAG))) files[p] = sha256(buf);
  const lock = { note: 'Pinned by `node hosted/build.mjs --update-lock`. The build refuses anything that does not match.',
    pypi, inboxkit: { tag: INBOXKIT_TAG, url: inboxkitUrl(INBOXKIT_TAG), files } };
  fs.writeFileSync(LOCK, JSON.stringify(lock, null, 2) + '\n');
  log('wrote', path.relative(WEB, LOCK));
}

function walkPy(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__pycache__' && e.name !== 'web_dist' && e.name !== 'fonts') walkPy(full, base, out); }
    else if (e.name.endsWith('.py')) out[path.relative(base, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8');
  }
  return out;
}

async function build() {
  const lock = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
  const pyLock = JSON.parse(fs.readFileSync(path.join(PYODIDE, 'pyodide-lock.json'), 'utf8'));
  const version = pyLock.info.version;

  // 1. the page itself
  execFileSync(process.execPath, [path.join(WEB, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', 'vite.hosted.config.js'],
    { cwd: WEB, stdio: 'inherit' });

  // 2. Python for the browser: the core from the npm package, its packages from the pinned release
  const pyDir = path.join(OUT, 'pyodide');
  fs.mkdirSync(pyDir, { recursive: true });
  for (const f of ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'])
    fs.copyFileSync(path.join(PYODIDE, f), path.join(pyDir, f));
  const need = new Set(), visit = (n) => { if (need.has(n)) return; const p = pyLock.packages[n];
    if (!p) throw new Error(`Pyodide ${version} has no package "${n}"`); need.add(n); p.depends.forEach(visit); };
  PYODIDE_PACKAGES.forEach(visit);
  for (const n of need) {
    const p = pyLock.packages[n];
    fs.writeFileSync(path.join(pyDir, p.file_name),
      await verified(`https://cdn.jsdelivr.net/pyodide/v${version}/full/${p.file_name}`, p.sha256, p.file_name));
  }

  // 3. pure-Python wheels, and the application's own sources
  const appDir = path.join(OUT, 'py');
  fs.mkdirSync(appDir, { recursive: true });
  for (const w of lock.pypi) fs.writeFileSync(path.join(appDir, w.file), await verified(w.url, w.sha256, w.file));
  const files = walkPy(path.join(REPO, 'src', 'statementlens'), path.join(REPO, 'src'));
  const kit = await inboxkitSources(lock.inboxkit.tag);
  for (const [p, want] of Object.entries(lock.inboxkit.files)) {
    if (!kit[p] || sha256(kit[p]) !== want) throw new Error(`inboxkit ${lock.inboxkit.tag}: ${p} does not match the lock`);
    files[p] = kit[p].toString('utf8');
  }
  const extra = Object.keys(kit).filter((p) => !(p in lock.inboxkit.files));
  if (extra.length) throw new Error(`inboxkit ${lock.inboxkit.tag} has files the lock does not list: ${extra.join(', ')}`);
  const app = JSON.stringify({ files });
  fs.writeFileSync(path.join(appDir, 'app.json'), app);
  fs.writeFileSync(path.join(appDir, 'runtime.json'), JSON.stringify({
    pyodide: version, packages: PYODIDE_PACKAGES, wheels: lock.pypi.map((w) => w.file), app: 'app.json',
    build: sha256(app).slice(0, 12) }));

  // 4. the two typefaces, as files on this site (the desktop page inlines them; here they are cached)
  const ranges = JSON.parse(fs.readFileSync(path.join(FONTS, 'ranges.json'), 'utf8')), rules = [];
  fs.mkdirSync(path.join(OUT, 'fonts'), { recursive: true });
  for (const [family, key, weight] of [['Gloock', 'gloock', '400'], ['Figtree', 'figtree', '400 700']]) {
    for (const subset of ['latin-ext', 'latin']) {                // the rupee sign lives in latin-ext
      const f = `${key}-${subset}.woff2`;
      fs.copyFileSync(path.join(FONTS, f), path.join(OUT, 'fonts', f));
      rules.push(`@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:swap;` +
        `src:url(/fonts/${f}) format('woff2');unicode-range:${ranges[`${key}-${subset}`]}}`);
    }
  }
  fs.writeFileSync(path.join(OUT, 'fonts.css'), rules.join('\n') + '\n');

  // 5. what the page may be told at build time. The OAuth client id is public by nature (it is in the
  //    address of Google's sign-in page); without one the page offers dropped files only.
  fs.writeFileSync(path.join(OUT, 'config.json'), JSON.stringify({ googleClientId: process.env.SL_GOOGLE_CLIENT_ID || '' }));

  const bytes = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((s, e) =>
    s + (e.isDirectory() ? bytes(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
  log(`built ${path.relative(REPO, OUT)}: ${(bytes(OUT) / 1e6).toFixed(1)} MB, ${need.size} Pyodide packages, ` +
    `${lock.pypi.length} wheels, ${Object.keys(files).length} Python files`);
}

try {
  await (process.argv.includes('--update-lock') ? updateLock() : build());
} catch (e) {
  console.error('[hosted] build failed:', e.message);
  process.exit(1);
}
