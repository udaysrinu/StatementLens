// The hosted page's entry. It starts the Python worker, shows onboarding until there is something to
// show, and then hands over to the same dashboard the desktop app serves.
//
// The dashboard (../src/main.jsx) reads its data from <script id="data"> when its module loads, so it is
// imported only after that tag exists. Nothing here imports ../src/core.js or ../src/ui.jsx directly.
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from '@cred/neopop-web/lib/components';
import '../src/tokens.css';
import '../src/app.css';
import './hosted.css';

/* ---- the Python worker, as promises ---- */
const worker = new Worker('/worker.js');
const waiting = new Map();
let seq = 0;
worker.onmessage = (e) => {
  const { id, result, error } = e.data, w = waiting.get(id);
  if (!w) return;
  waiting.delete(id);
  if (error) w.fail(new Error(error)); else w.ok(result);
};
worker.onerror = (e) => { waiting.forEach((w) => w.fail(new Error(e.message || 'the reader stopped'))); waiting.clear(); };
const call = (method, args, transfer) => new Promise((ok, fail) => {
  const id = ++seq;
  waiting.set(id, { ok, fail });
  worker.postMessage({ id, method, args }, transfer || []);
});

/* ---- Gmail, read-only ----
   Google's sign-in is a plain redirect: no script of theirs is loaded here. They send the visitor back
   with a short-lived token in the address's fragment (which browsers never send to a server). It is
   taken into memory and the address is cleaned at once; the token is never stored. */
let gmailToken = '', gmailNote = '';
(() => {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.get('access_token') && !h.get('error')) return;
  let sent = '';
  try { sent = sessionStorage.getItem('sl-oauth') || ''; sessionStorage.removeItem('sl-oauth'); } catch (_) { /* no storage: refuse below */ }
  history.replaceState(null, '', location.pathname);
  // only an answer to the request THIS tab made counts: a link someone else crafted has no matching state
  if (h.get('access_token') && sent && h.get('state') === sent) gmailToken = h.get('access_token');
  else gmailNote = 'Google sign-in did not finish, so no mail was read.';
})();
const connectGmail = (clientId) => {
  const state = crypto.randomUUID();
  sessionStorage.setItem('sl-oauth', state);
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: clientId, redirect_uri: location.origin + '/', response_type: 'token',
    scope: 'https://www.googleapis.com/auth/gmail.readonly', state }));
};

/* what is being read: dropped files or emails. Each answers with one line per PDF. */
const fileItems = (files) => files.map((f) => ({ name: f.name, named: true, run: async (hints) => {
  const bytes = await f.arrayBuffer();
  return [await call('ingest', { name: f.name, bytes, hints }, [bytes])];
} }));
const mailItems = (ids) => ids.map((id, i) => ({ name: `email ${i + 1}`, run: (hints) => call('mailRead', { id, hints }) }));

const home = () => location.replace(location.pathname);          // back to this page with no query
let mounted = false;                                              // has the dashboard module been loaded

/** Put the dataset where the dashboard expects it, give it the worker in place of a server, load it. */
async function openDashboard(account, addMore) {
  const tag = document.createElement('script');
  tag.type = 'application/json';
  tag.id = 'data';
  tag.textContent = await call('dataset', { account });
  document.body.appendChild(tag);
  window.SL_HOST = {
    post: (route, body) => call('api', { route, body, account }),
    similar: (ref) => call('api', { route: '/api/similar', body: { ref }, account }),
    addMore,
  };
  await import('../src/main.jsx');
  mounted = true;
}

const dark = () => document.documentElement.dataset.theme === 'dark';
const Act = ({ children, lesser, size = 'big', ...rest }) => (
  <Button variant={lesser ? 'primary' : 'secondary'} kind="elevated" size={size} colorMode={dark() ? 'dark' : 'light'} {...rest}>{children}</Button>
);
const Frame = ({ lead, children }) => (
  <div className="ob">
    <header className="band obband">
      <div className="obmark">StatementLens</div>
      <p className="obhero">{lead}</p>
    </header>
    <main className="sheet">{children}</main>
  </div>
);
/* a bar that fills (value of max) or, given no max, keeps moving: work is under way, its length unknown */
const Bar = ({ value, max, label }) => (
  <div className={`obbar ${max ? '' : 'busy'}`} role="progressbar" aria-label={label}
    {...(max ? { 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': value } : {})}>
    <i style={max ? { width: `${Math.round((value / max) * 100)}%` } : undefined} />
  </div>
);
const Busy = ({ lead, head, children }) => (
  <Frame lead={lead}>
    <div><h1 className="h1">{head}</h1><Bar label={head} /></div>
    <p className="sub" role="status">{children}</p>
  </Frame>
);
const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
const num = (n) => n.toLocaleString('en-IN');
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;

/* ---- 1. choose files ---- */
function Welcome({ returning, clientId, said, onFiles, onBack }) {
  const [over, setOver] = useState(false), [sure, setSure] = useState(false), [note, setNote] = useState(said || '');
  const input = useRef(null);
  const take = (list) => {
    const pdfs = [...list].filter(isPdf);
    if (pdfs.length) onFiles(pdfs); else setNote('those are not PDF files. statements arrive as PDFs.');
  };
  return (
    <Frame lead="your money, read from the statements you already have">
      <div><h1 className="h1">{returning ? 'add more statements' : 'add your statements'}</h1>
        <p className="sub obgap">{clientId
          ? 'Connect Gmail and the statements your bank and card issuers email you are found for you, or drop the PDFs yourself. Either way they are opened and read on this device. Nothing is uploaded.'
          : 'Drop the statement PDFs your bank and card issuers email you. They are opened and read on this device. Nothing is uploaded.'}</p></div>
      {clientId && <div className="obgmail">
        <Act data-ob="gmail" onClick={() => connectGmail(clientId)}>connect Gmail</Act>
        <p className="sub">Read-only. Your mail goes from Google straight to this browser; it does not pass through our servers, and the sign-in is not kept.</p>
      </div>}
      <div className={`obdrop ${over ? 'over' : ''}`} data-ob="drop"
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); }}>
        <span className="t">{clientId ? 'or drop PDFs here' : 'drop PDFs here'}</span>
        <Act size="medium" lesser={!!clientId} onClick={() => input.current.click()}>choose files</Act>
        <input ref={input} id="ob-files" type="file" multiple accept=".pdf,application/pdf" aria-label="statement PDFs"
          onChange={(e) => { take(e.target.files); e.target.value = ''; }} />
      </div>
      {note && <p className="pnote" role="status">{note}</p>}
      <ul className="oblist">
        <li>Password-locked PDFs are fine. The next step asks for the details banks build those passwords from.</li>
        <li>Bank accounts and credit cards, for as many months as you have.</li>
        <li>What is read stays in this browser until you delete it.</li>
      </ul>
      {!clientId && <p className="sub">Connecting Gmail directly is coming next. Until then, download the PDFs from your mail and drop them here.</p>}
      {returning && <div className="obacts">
        <button type="button" className="obtext" data-ob="back" onClick={onBack}>back to the dashboard</button>
        {sure
          ? <><span className="sub">delete everything stored in this browser?</span>
            <button type="button" className="obtext" data-ob="wipe-yes" onClick={() => call('wipe').then(home)}>yes, delete</button>
            <button type="button" className="obtext" onClick={() => setSure(false)}>keep it</button></>
          : <button type="button" className="obtext" data-ob="wipe" onClick={() => setSure(true)}>delete my data</button>}
      </div>}
    </Frame>);
}

/* ---- 2. the details banks build PDF passwords from ---- */
// A date of birth is typed, not picked: a calendar opens on today and takes dozens of taps to reach a
// birth year. Digits become DD/MM/YYYY as they are typed; a browser's autofill (YYYY-MM-DD) is accepted too.
const dobText = (raw) => {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  const d = iso ? iso[3] + iso[2] + iso[1] : raw.replace(/\D/g, '').slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('/');
};
/** ["DD", "MM", "YYYY"] if the text is a real date that has already happened, else null. */
const dobParts = (text) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (!m) return null;
  const [d, mo, y] = [+m[1], +m[2], +m[3]], on = new Date(y, mo - 1, d);
  return y >= 1900 && on <= new Date() && on.getFullYear() === y && on.getMonth() === mo - 1 && on.getDate() === d ? m.slice(1) : null;
};
function Details({ count, noun, onBack, onRead }) {
  const [v, setV] = useState({ name: '', dob: '', mobile: '', card: '', pw: '' }), [badDob, setBadDob] = useState(false);
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const read = (e) => {
    e.preventDefault();
    const hints = {}, digits = (s) => s.replace(/\D/g, '');
    if (v.name.trim()) hints.name = v.name.trim();
    if (v.dob) {
      const parts = dobParts(v.dob);
      if (!parts) { setBadDob(true); document.getElementById('ob-dob').focus(); return; }   // a wrong date would only build wrong passwords
      hints.dob = parts.join('');                                                          // banks write it day first
    }
    if (digits(v.mobile)) hints.mobile = digits(v.mobile);
    const cards = v.card.match(/\d{4}/g) || [];                          // one group of four per credit card
    if (cards.length) { hints.card_last4 = cards[0]; hints.cards = cards; }
    if (v.pw) hints.custom = [v.pw];
    onRead(hints, v.name.trim());
  };
  return (
    <Frame lead="banks lock statements with a password made from your details">
      <button type="button" className="back" onClick={onBack} aria-label="back to the start"><span aria-hidden="true">←</span><span>start</span></button>
      <div><h1 className="h1">unlock details</h1>
        <p className="sub obgap">A statement's password is usually a mix of these: the first four letters of your name, your date of birth, the last five digits of your mobile. They open the PDFs in your {plural(count, noun)} here, in your browser, and are not stored or sent anywhere. Fill in what you can; unlocked PDFs need none of it.</p></div>
      <form className="obform" onSubmit={read}>
        <div className="obf"><label htmlFor="ob-name">name on the account</label>
          <input id="ob-name" autoComplete="name" value={v.name} onChange={set('name')} />
          <small>also keeps transfers between your own accounts out of your spending</small></div>
        <div className="obgrid">
          <div className="obf"><label htmlFor="ob-dob">date of birth</label>
            <input id="ob-dob" inputMode="numeric" autoComplete="bday" placeholder="DD/MM/YYYY" maxLength={10} value={v.dob}
              aria-invalid={badDob} aria-describedby="ob-dob-help"
              onChange={(e) => { setBadDob(false); setV({ ...v, dob: dobText(e.target.value) }); }} />
            <small id="ob-dob-help" className={badDob ? 'bad' : ''}>{badDob ? 'not a date. Day, month, year: 15/08/1990' : 'day, month, year'}</small></div>
          <div className="obf"><label htmlFor="ob-mobile">mobile number</label>
            <input id="ob-mobile" inputMode="numeric" autoComplete="tel-national" value={v.mobile} onChange={set('mobile')} /></div>
        </div>
        <div className="obgrid">
          <div className="obf"><label htmlFor="ob-card">credit card last 4</label>
            <input id="ob-card" inputMode="numeric" autoComplete="off" value={v.card} onChange={set('card')} />
            <small>credit card statements only. Several cards: each one's last four, with a space between</small></div>
          <div className="obf"><label htmlFor="ob-pw">exact password</label>
            <input id="ob-pw" type="password" autoComplete="off" value={v.pw} onChange={set('pw')} />
            <small>if a bank uses something else, such as a customer ID or your PAN</small></div>
        </div>
        <div><Act type="submit" data-ob="read">read {plural(count, noun)}</Act></div>
      </form>
    </Frame>);
}

/* ---- 3. reading ---- */
const said = (r) => (r.status === 'read' ? plural(r.rows, 'transaction')
  : r.status === 'position' ? 'a loan, deposit or pension statement, kept apart from spending'
    : r.status === 'duplicate' ? 'already imported' : r.reason || 'not read');

const isBad = (r) => ['failed', 'skipped'].includes(r.status);
const left = (ms) => (ms < 55000 ? 'under a minute left' : `about ${Math.round(ms / 60000)} min left`);
const Row = ({ r }) => (
  <div className="obrow" data-status={r.status}>
    <span className="n" title={r.name}>{r.name}</span>
    <span className="s">{r.status === 'waiting' ? 'waiting' : r.status === 'reading' ? 'reading…' : said(r)}</span>
  </div>);

function Reading({ items, noun, hints, name, hadData, onRetry, onChoose, onOpen }) {
  // per item: null until it is answered, then one answer per PDF (an email can carry more than one)
  const [rows, setRows] = useState(items.map(() => null));
  const [at, setAt] = useState(0), [all, setAll] = useState(false), began = useRef(0);
  const [done, setDone] = useState(false), [state, setState] = useState(null), [crash, setCrash] = useState('');
  useEffect(() => {
    let live = true;
    (async () => {
      if (name) await call('setName', { name });
      for (let i = 0; i < items.length; i++) {
        setAt(i);
        let res;
        try { res = await items[i].run(hints); }
        catch (e) { res = [{ name: items[i].name, status: 'failed', rows: 0, reason: String(e.message || e) }]; }
        if (!live) return;
        if (i === 0) began.current = Date.now();              // the first one also starts the reader: not typical
        setRows((rs) => rs.map((r, j) => (j === i ? res : r)));
      }
      const st = await call('state');
      if (!live) return;
      setState(st);
      setDone(true);
    })().catch((e) => live && setCrash(String(e.message || e)));
    return () => { live = false; };
  }, []);
  const answered = rows.filter(Boolean).length, flat = rows.flatMap((rs) => rs || []);
  const bad = items.filter((_, i) => (rows[i] || []).some(isBad));
  const problems = flat.filter(isBad), fine = flat.filter((r) => !isBad(r));
  const total = flat.reduce((s, r) => s + (r.rows || 0), 0), dups = flat.filter((r) => r.status === 'duplicate').length;
  // time left, from how long the answered ones took (measured, and only once there are a few to go by)
  const eta = !done && answered >= 3 && answered < items.length
    ? left(((Date.now() - began.current) / (answered - 1)) * (items.length - answered)) : '';
  const now = items[at] && (items[at].named ? items[at].name : `${noun} ${at + 1}`);
  // a handful of files: one line each, in order, waiting ones included. A mailbox: what could not be
  // read stays in view, and of the rest only the latest few, so the screen does not become a long scroll.
  const many = items.length > 8;
  const lines = many
    ? [...problems, ...(all ? fine : done ? fine.slice(0, 5) : fine.slice(-5).reverse())]     // reading: the latest first
    : items.flatMap((it, i) => rows[i] || (it.named ? [{ name: it.name, status: i === at && !done ? 'reading' : 'waiting' }] : []));
  const hidden = many && !all ? fine.length - Math.min(fine.length, 5) : 0;
  // every item answered for and nothing needs a decision: go straight to the dashboard
  useEffect(() => { if (done && !bad.length && state && state.hasData) onOpen(state.account); }, [done]);
  return (
    <Frame lead="reading your statements, on this device">
      <div><h1 className="h1">{done ? 'done reading' : noun === 'email' ? 'reading your mail' : 'reading your statements'}</h1>
        <p className="obcount" data-ob="count">{num(answered)} of {num(items.length)}<span className="obunit">{noun}s</span></p>
        <Bar value={answered} max={items.length} label={`${noun}s read`} />
        {/* while reading: what is being read and how long is left. Afterwards only what the totals below do not say. */}
        <p className={`sub obnow ${done || crash ? '' : 'going'}`} role="status">{crash ? `the reader stopped: ${crash}`
          : done ? (total ? (dups ? `${num(dups)} already imported` : '') : 'nothing new was added')
            : [`reading ${now}`, eta || (answered ? '' : 'the first one takes longer while the reader starts')].filter(Boolean).join(' · ')}</p></div>
      <dl className="obtally" data-ob="tally">
        <div><dt>statements</dt><dd className={fine.length - dups ? '' : 'zero'}>{num(fine.length - dups)}</dd></div>
        <div><dt>transactions</dt><dd className={total ? '' : 'zero'}>{num(total)}</dd></div>
        <div><dt>not read</dt><dd className={problems.length ? 'warn' : 'zero'}>{num(problems.length)}</dd></div>
      </dl>
      {lines.length > 0 && <div className="oblistrows" data-ob="rows">{lines.map((r, i) => <Row key={i} r={r} />)}
        {hidden > 0 && <div className="obmore"><span className="sub">and {plural(hidden, 'more statement')} read</span>
          <button type="button" className="obtext" onClick={() => setAll(true)}>show all</button></div>}</div>}
      {(done || crash) && <div className="obacts">
        {state && state.hasData && <Act data-ob="open" onClick={() => onOpen(state.account)}>open the dashboard</Act>}
        {bad.length > 0 && <Act lesser data-ob="retry" onClick={() => onRetry(bad)}>try other details</Act>}
        <button type="button" className="obtext" data-ob="choose" onClick={onChoose}>start again</button>
      </div>}
      {done && state && !state.hasData && !hadData &&
        <p className="pnote" role="status">None of these could be read, so there is nothing to show yet. A locked PDF needs the details its bank uses; a letter or notice has no transactions.</p>}
    </Frame>);
}

/* ---- the page ---- */
function Boot() {
  const [phase, setPhase] = useState('starting');   // starting | welcome | mail | details | reading | dashboard | failed
  const [items, setItems] = useState([]), [noun, setNoun] = useState('file'), [job, setJob] = useState(null);
  const [hadData, setHadData] = useState(false), [err, setErr] = useState(''), [clientId, setClientId] = useState('');
  const [note, setNote] = useState(gmailNote), start = useRef(null);
  useEffect(() => { document.documentElement.dataset.phase = phase; }, [phase]);

  const addMore = () => { document.getElementById('root').hidden = true; setHadData(true); setNote(''); setPhase('welcome'); };
  const open = async (account) => {
    if (mounted) return home();                    // the dashboard read its data at load: start over to show the new rows
    setPhase('starting');
    try { await openDashboard(account, addMore); setPhase('dashboard'); } catch (e) { setErr(String(e.message || e)); setPhase('failed'); }
  };
  // back from Google with a token: find the statement emails, then ask for the unlock details
  const findMail = async () => {
    setPhase('mail');
    try {
      const found = await call('mailList', { token: gmailToken });
      if (!found.ids.length) { setNote('No statement emails were found in that mailbox. You can still drop PDFs here.'); return setPhase('welcome'); }
      setItems(mailItems(found.ids)); setNoun('email'); setPhase('details');
    } catch (e) { setNote(`Gmail could not be read: ${String(e.message || e)}`); setPhase('welcome'); }
  };
  useEffect(() => {
    const config = fetch('/config.json').then((r) => r.json()).catch(() => ({}));
    Promise.all([call('init'), config]).then(([s, cfg]) => {
      setClientId(cfg.googleClientId || '');
      start.current = s;
      if (gmailToken) { setHadData(s.hasData); return findMail(); }
      if (!s.hasData) return setPhase('welcome');
      const want = new URLSearchParams(location.search).get('a');
      return open(s.accounts.some((a) => a.account === want) ? want : s.account);
    }).catch((e) => { setErr(String(e.message || e)); setPhase('failed'); });
  }, []);

  if (phase === 'dashboard') return null;
  if (phase === 'starting') return <Busy lead="your money, read from the statements you already have" head="starting the reader">
    The first visit takes the longest: the reader (about 17 MB) is downloaded once and kept by this browser.</Busy>;
  if (phase === 'mail') return <Busy lead="finding the statements in your mail" head="asking Gmail">
    Looking for emails from banks and card issuers that carry a PDF. Nothing is downloaded yet.</Busy>;
  if (phase === 'failed') return (
    <Frame lead="this browser could not start the reader">
      <p className="sub">StatementLens reads statements with code that runs in your browser, and it did not start here.</p>
      <p className="pnote" role="alert">{err}</p>
      <div><Act size="medium" onClick={() => location.reload()}>try again</Act></div>
    </Frame>);
  if (phase === 'details') return <Details count={items.length} noun={noun} onBack={() => setPhase('welcome')}
    onRead={(hints, name) => { setJob({ hints, name, key: Date.now() }); setPhase('reading'); }} />;
  if (phase === 'reading') return <Reading key={job.key} items={items} noun={noun} hints={job.hints} name={job.name} hadData={hadData}
    onRetry={(again) => { setItems(again); setPhase('details'); }} onChoose={() => setPhase('welcome')} onOpen={open} />;
  return <Welcome returning={hadData} clientId={clientId} said={note}
    onFiles={(f) => { setItems(fileItems(f)); setNoun('file'); setPhase('details'); }}
    // the dashboard may not be loaded yet (a visit that came straight back from Google)
    onBack={() => (mounted ? (document.getElementById('root').hidden = false, setPhase('dashboard')) : open(start.current.account))} />;
}

createRoot(document.getElementById('boot')).render(<Boot />);
