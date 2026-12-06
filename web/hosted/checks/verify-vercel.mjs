#!/usr/bin/env node
// The Vercel configuration has to name the same build the checks verify. Prints
// "vercel config verification passed" only if it does. This reads files; it does not deploy, and it
// cannot prove Vercel's own build machine behaves the same.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fail = (msg) => { console.error('vercel config verification FAILED:', msg); process.exit(1); };
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(REPO, f), 'utf8')); } catch (e) { fail(`${f}: ${e.message}`); } };

const v = read('vercel.json'), pkg = read('web/package.json');
// the build command must run the script the build check runs, in web/
const m = /^npm run (\S+) --prefix (\S+)$/.exec(v.buildCommand || '');
if (!m) fail(`buildCommand is not "npm run <script> --prefix <dir>": ${v.buildCommand}`);
if (m[2] !== 'web') fail(`the build runs in "${m[2]}", not web`);
if (pkg.scripts[m[1]] !== 'node hosted/build.mjs') fail(`web/package.json "${m[1]}" is "${pkg.scripts[m[1]]}", not the verified build`);
if (v.installCommand !== 'npm ci --prefix web') fail(`installCommand is "${v.installCommand}"`);
if (!fs.existsSync(path.join(REPO, 'web', 'package-lock.json'))) fail('web/package-lock.json is missing, so `npm ci` would fail');
if (!read('web/package-lock.json').packages['node_modules/pyodide']) fail('the lock file does not pin pyodide');
// the output directory must be where the build writes, and hold a built page
const build = fs.readFileSync(path.join(REPO, 'web', 'hosted', 'build.mjs'), 'utf8');
const out = /const OUT = path\.join\(WEB, '([^']+)'\)/.exec(build);
if (!out) fail('could not read the output directory from web/hosted/build.mjs');
if (v.outputDirectory !== `web/${out[1]}`) fail(`outputDirectory is "${v.outputDirectory}" but the build writes web/${out[1]}`);
if (!fs.existsSync(path.join(REPO, v.outputDirectory, 'index.html'))) fail(`${v.outputDirectory}/index.html does not exist: build first`);
if (v.framework !== null) fail('framework must be null: this is a plain static build');
// the content-security policy must allow what the page does and nothing from other hosts
const csp = (v.headers || []).flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy');
if (!csp) fail('no Content-Security-Policy header');
if (!/wasm-unsafe-eval/.test(csp.value)) fail('the policy would block WebAssembly, which Python in the browser needs');
// one other host, for one purpose: the page may call Gmail's API (after the visitor connects Gmail).
// It may not load script, style, fonts or images from anywhere else.
if (!/connect-src 'self' https:\/\/gmail\.googleapis\.com;/.test(csp.value)) fail("connect-src is not exactly 'self' and Gmail's API");
if (/https?:|\*/.test(csp.value.replace("connect-src 'self' https://gmail.googleapis.com;", ''))) fail(`the policy allows another host: ${csp.value}`);
const scriptSrc = /script-src ([^;]+)/.exec(csp.value);
if (!scriptSrc || /unsafe-inline|unsafe-eval'/.test(scriptSrc[1].replace("'wasm-unsafe-eval'", ''))) fail(`script-src allows inline or eval'd script: ${scriptSrc && scriptSrc[1]}`);
// that policy refuses inline scripts, so the built page must not have any
const html = fs.readFileSync(path.join(REPO, v.outputDirectory, 'index.html'), 'utf8');
if (/<script(?![^>]*\bsrc=)[^>]*>/.test(html)) fail('the built index.html has an inline script, which its own policy would block');
console.log('vercel config verification passed');
