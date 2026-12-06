// A small driver for a real, headless Chrome over its DevTools protocol, and a static file server.
// No dependencies: Node's own http, child_process and WebSocket (Node 22+).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Serve a directory on 127.0.0.1 at a free port, adding `headers` ({ name: value }) to every response. */
export function serve(dir, headers = {}) {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(dir, rel.endsWith('/') ? rel + 'index.html' : rel);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store', ...headers });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () =>
    ok({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) })));
}

/** One headless Chrome with its own empty profile. `tab()` opens a page; every tab shares the profile. */
export async function chrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-e2e-'));
  const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore' });
  let port = 0;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    try { port = +fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { /* not written yet */ }
  }
  if (!port) { proc.kill(); throw new Error('Chrome did not start (set CHROME_BIN to its path)'); }
  const base = `http://127.0.0.1:${port}`;

  /** `intercept: { patterns, handler }` answers matching requests (the page's and its workers') from the
   *  test instead of the network: handler({ url, method, headers }) returns { status, headers, body } or
   *  nothing to let the request through. */
  async function tab(url, { intercept } = {}) {
    const target = await (await fetch(`${base}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error('could not attach to the tab')); });
    const pending = new Map(), requests = [], errors = [];
    let seq = 0;
    const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
      const id = ++seq;
      pending.set(id, { ok, fail, method });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    const fetchOn = (sessionId) => (intercept
      ? send('Fetch.enable', { patterns: intercept.patterns.map((urlPattern) => ({ urlPattern })) }, sessionId).catch(() => {}) : null);
    const answer = async (p, sessionId) => {
      const r = await intercept.handler({ url: p.request.url, method: p.request.method, headers: p.request.headers });
      if (!r) return send('Fetch.continueRequest', { requestId: p.requestId }, sessionId);
      return send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: r.status || 200,
        responseHeaders: Object.entries(r.headers || {}).map(([name, value]) => ({ name, value })),
        body: Buffer.from(r.body || '').toString('base64') }, sessionId);
    };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (p) (m.error ? p.fail(new Error(`${p.method}: ${m.error.message}`)) : p.ok(m.result));
      } else if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
      else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      // a worker started by the page: watch its network too, or its requests would go unseen
      else if (m.method === 'Fetch.requestPaused') answer(m.params, m.sessionId).catch((e) => errors.push(`intercept: ${e.message}`));
      else if (m.method === 'Target.attachedToTarget') {
        fetchOn(m.params.sessionId);
        send('Network.enable', {}, m.params.sessionId).catch(() => {});
        send('Runtime.runIfWaitingForDebugger', {}, m.params.sessionId).catch(() => {});
      }
    };
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    await fetchOn();
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });

    /** Evaluate an expression in the page; promises are awaited; the value comes back by JSON. */
    const run = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`page threw: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
      return r.result.value;
    };
    const page = {
      requests, errors, run, send,
      goto: (u) => send('Page.navigate', { url: u }),
      async waitFor(expression, label, ms = 90000) {
        const end = Date.now() + ms;
        for (;;) {
          let v;
          try { v = await run(expression); } catch { v = false; }       // mid-navigation: try again
          if (v) return v;
          if (Date.now() > end) {
            const seen = await run(`JSON.stringify({phase:document.documentElement.dataset.phase,text:document.body.innerText.slice(0,400)})`).catch(() => '?');
            throw new Error(`timed out waiting for ${label}; page shows ${seen}; errors: ${errors.slice(-3).join(' | ') || 'none'}`);
          }
          await sleep(150);
        }
      },
      phase: (p, ms) => page.waitFor(`document.documentElement.dataset.phase === ${JSON.stringify(p)}`, `phase "${p}"`, ms),
      async setFiles(selector, files) {
        const { root } = await send('DOM.getDocument');
        const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
        if (!nodeId) throw new Error(`no element matches ${selector}`);
        await send('DOM.setFileInputFiles', { files, nodeId });
      },
      /** Type into a React-controlled input: set the value the way the browser would, then say so. */
      fill: (selector, value) => run(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) throw new Error('no field ${selector}');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
      click: (selector) => run(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) throw new Error('nothing to click at ${selector}'); el.click(); return true; })()`),
      /** Click the first element of `selector` whose text contains `text`. */
      clickText: (selector, text) => run(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((e) => e.textContent.trim().toLowerCase().includes(${JSON.stringify(text.toLowerCase())}));
        if (!el) throw new Error('no ${selector} with text "${text}"'); el.click(); return true; })()`),
      close: async () => { ws.close(); await fetch(`${base}/json/close/${target.id}`).catch(() => {}); },
    };
    if (url) await page.goto(url);
    return page;
  }

  return { tab, close: async () => { proc.kill(); await sleep(200); fs.rmSync(profile, { recursive: true, force: true }); } };
}
