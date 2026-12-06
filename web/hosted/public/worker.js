/* StatementLens in the browser: Python (Pyodide) and the statementlens package, in a Web Worker so the
   page stays responsive while statements are read. The page sends { id, method, args } and gets
   { id, result } or { id, error } back. The runtime and the Python sources are fetched from this site once and the visitor's files arrive as
   bytes. The only other host ever contacted is Gmail's API, and only after the visitor connects Gmail. */
importScripts('/pyodide/pyodide.js');

const DB = '/data/store.db';
let py = null, ready = null;

/* /data is IndexedDB-backed: load it once at start, write it back after every change */
const sync = (load) => new Promise((ok, fail) => py.FS.syncfs(load, (e) => (e ? fail(e) : ok())));

async function boot() {
  const rt = await (await fetch('/py/runtime.json')).json();
  py = await loadPyodide({ indexURL: '/pyodide/' });
  await py.loadPackage(rt.packages);
  for (const w of rt.wheels) py.unpackArchive(await (await fetch('/py/' + w)).arrayBuffer(), 'wheel');
  const app = await (await fetch('/py/' + rt.app)).json();
  for (const [p, text] of Object.entries(app.files)) {
    py.FS.mkdirTree('/app/' + p.slice(0, p.lastIndexOf('/')));
    py.FS.writeFile('/app/' + p, text);
  }
  py.FS.mkdirTree('/data');
  py.FS.mount(py.FS.filesystems.IDBFS, {}, '/data');
  await sync(true);
  py.runPython(`
import json, sys, types
sys.path.insert(0, "/app")
# pdfplumber imports pypdfium2 (a native library) only to draw page images, which this never does
sys.modules.setdefault("pypdfium2", types.ModuleType("pypdfium2"))
from statementlens.hosted import Host

host = Host("${DB}")

def _state():
    return json.dumps({"hasData": host.has_data(), "account": host.default_account(),
                       "accounts": [{"account": a["account"], "is_card": a["is_card"], "count": a["count"]} for a in host.accounts()]})

def _ingest(name, data, hints):
    return json.dumps(host.ingest_file(name, data.to_bytes(), hints.to_py()))

def _mail_list(token):
    from statementlens.adapters.sources.browser_gmail import BrowserGmail
    return json.dumps(host.mail_list(BrowserGmail(token)))

def _mail_read(message_id, hints):
    return json.dumps(host.mail_read(message_id, hints.to_py()))

def _api(route, body, account):
    return json.dumps(host.api(route, body.to_py() if body is not None else {}, account))
`);
}

const call = (name, ...args) => py.globals.get(name)(...args);

const methods = {
  async init() { return JSON.parse(call('_state')); },
  async setName({ name }) { py.globals.get('host').set_name(name); await sync(false); return true; },
  async ingest({ name, bytes, hints }) {
    const r = JSON.parse(call('_ingest', name, new Uint8Array(bytes), hints || {}));
    await sync(false);
    return r;
  },
  // Gmail: the visitor's read-only token goes from the page to Python and on to Google. It is not stored.
  async mailList({ token }) { return JSON.parse(call('_mail_list', token)); },
  async mailRead({ id, hints }) {
    const r = JSON.parse(call('_mail_read', id, hints || {}));
    await sync(false);
    return r;
  },
  async state() { return JSON.parse(call('_state')); },
  async dataset({ account }) { return py.globals.get('host').dataset_json(account || undefined); },
  async api({ route, body, account }) {
    const r = JSON.parse(call('_api', route, body || {}, account || undefined));
    if (route !== '/api/similar') await sync(false);
    return r;
  },
  async wipe() { py.globals.get('host').wipe(); await sync(false); return true; },
};

self.onmessage = async (e) => {
  const { id, method, args } = e.data;
  try {
    if (!ready) ready = boot();
    await ready;
    if (!methods[method]) throw new Error('unknown method ' + method);
    self.postMessage({ id, result: await methods[method](args || {}) });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err).slice(-600) });
  }
};
