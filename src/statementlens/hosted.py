"""The hosted page's Python side: the whole pipeline behind a few calls a browser worker makes.

On the web there is no server. A Web Worker loads Python (Pyodide), this package and the visitor's
dropped PDFs, and calls Host. Host is the ordinary App with the pure-Python PDF reader swapped in, so
parsing, duplicate protection, categories, the SQLite store and the dataset are the desktop code,
unchanged. Nothing here touches a network: the files and the unlock details arrive as arguments and the
store is a file in the browser's own storage.
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from .adapters.crypto.pure_pdf import PurePdfReader
from .adapters.web import api
from .app import App


class _OneFile:
    """A StatementSource holding the one dropped file being read."""

    def __init__(self, name: str, data: bytes):
        # the same id a folder import gives a file: a hash of its bytes, so one statement dropped
        # twice (or under two names) is recognised
        self._raw = type("Raw", (), {"source_id": hashlib.sha256(data).hexdigest()[:16],
                                     "source_name": name, "data": data})()

    def fetch(self, limit: int = 100):
        return [self._raw]


class _OneMessage:
    """Gmail's read API with its search answered by one known message id; everything else passes through."""

    def __init__(self, service, message_id: str):
        self._service, self._id = service, message_id

    def users(self):
        return self

    def messages(self):
        return self

    def list(self, **_):
        return type("Listed", (), {"execute": lambda _self, **_k: {"messages": [{"id": self._id}]}})()

    def get(self, **kw):
        return self._service.users().messages().get(**kw)

    def attachments(self):
        return self._service.users().messages().attachments()


_NUMBER = r"\s*(?:no\.?|number|num\.?)?\s*[:\-]?\s*"
_MASK = r"[\dXx*•#]"
#: "Card Number : 5268 73XX XXXX 4321" (four groups, or one run) and "Account Number : XXXXXXXX1234"
_PRINTED = re.compile(rf"(?i)\b(?:(?P<card>card){_NUMBER}(?P<c>(?:{_MASK}{{4}}[ -]?){{4}}|{_MASK}{{12,19}})"
                      rf"|(?:account|a/c){_NUMBER}(?P<a>{_MASK}{{6,20}}))")


def _unrecognised(text: str) -> str:
    """A name for a statement whose bank is not recognised, from the number printed on it: "Card ••4321",
    "Account ••1234". A desktop user names such a statement with --account; a visitor cannot, and one
    shared name would add a bank account and a credit card together as a single account. With no number
    on the first page it stays plain "Account", as before."""
    for m in _PRINTED.finditer(text[:2000]):
        tail = re.sub(r"[ -]", "", m.group("c") or m.group("a"))[-4:]
        if tail.isdigit():
            return f"{'Card' if m.group('card') else 'Account'} ••{tail}"
    return "Account"


def _refused(r: Dict[str, Any]) -> str:
    """Why an email's PDF was not opened, in words a visitor can act on (they cannot edit a sender list)."""
    sender = r.get("sender") or "an unknown sender"
    if r.get("detail") == "not on the trusted list":
        return (f"not opened: it was sent from {sender}, which is not a bank this page recognises yet. "
                "If it is genuine, download the PDF from that email and drop it here.")
    return f"not opened: it says it is from {sender}, but failed the check that the bank really sent it."


def _prefs_path(db_path: str) -> Path:
    db = Path(db_path)
    return db.with_name(f"{db.stem}.prefs.json")


class Host:
    def __init__(self, db_path: str):
        self.db_path = db_path
        self._open()

    def _open(self) -> None:
        try:
            names = json.loads(_prefs_path(self.db_path).read_text(encoding="utf-8")).get("own_names") or []
        except (OSError, ValueError):
            names = []
        self.app = App(db_path=self.db_path, own_names=names)
        self.app.decryptor = self.app.extractor = PurePdfReader()

    # ---- who this is -------------------------------------------------------------------------
    def set_name(self, name: str) -> None:
        """Remember the holder's name: it labels the page and marks transfers to themself, which are
        neither income nor spending. Kept beside the store; it is not a secret."""
        name = (name or "").strip()
        if not name:
            return
        prefs = self.app.prefs()
        prefs["own_names"], prefs["owner"] = [name], name.split()[0]
        _prefs_path(self.db_path).write_text(json.dumps(prefs), encoding="utf-8")
        self._open()

    # ---- reading files -----------------------------------------------------------------------
    def ingest_file(self, name: str, data: bytes, hints: Dict[str, Any]) -> Dict[str, Any]:
        """Read one dropped PDF. Always answers what happened to it; nothing is dropped silently.

        status: read | position | duplicate | skipped | failed
        """
        return self._ingest(name, _OneFile(name, bytes(data)), hints)

    def _ingest(self, name: str, source, hints: Dict[str, Any]) -> Dict[str, Any]:
        self.app._source = source
        try:
            r = self.app.ingest(account=_unrecognised, hints=hints or {}, limit=1)
        except Exception as e:                                  # one bad file must not end the batch
            return {"name": name, "status": "failed", "rows": 0, "reason": f"{type(e).__name__}: {e}"}
        accounts = sorted(r.accounts)
        if r.inserted:
            return {"name": name, "status": "read", "rows": r.inserted, "accounts": accounts, "reason": ""}
        if r.positions:
            return {"name": name, "status": "position", "rows": 0, "reason": "a loan, deposit or pension statement"}
        if r.failed:
            why = r.errors[0].split(": ", 1)[-1] if r.errors else "could not be read"
            if "could not decrypt" in why:
                why = "locked: none of the passwords built from your details opened it"
            return {"name": name, "status": "failed", "rows": 0, "reason": why}
        if r.skipped:
            return {"name": name, "status": "skipped", "rows": 0, "reason": r.skipped[0].get("message", "not a statement")}
        if r.duplicate:
            return {"name": name, "status": "duplicate", "rows": 0, "reason": "already imported"}
        return {"name": name, "status": "skipped", "rows": 0, "reason": "no transactions found in it"}

    # ---- reading mail ------------------------------------------------------------------------
    def mail_list(self, service, limit: int = 1000) -> Dict[str, Any]:
        """The ids of the emails that look like statements, newest first. `service` is Gmail's read
        API (BrowserGmail in the page). Nothing is downloaded yet, so the page can count before it reads."""
        from .adapters.sources.gmail_source import DEFAULT_QUERY
        # ponytail: an email imported on an earlier visit is fetched again and answered "already
        # imported"; leave the store's known message ids out of `ids` when reconnecting gets slow
        self._gmail, ids, token = service, [], None
        while True:
            page = service.users().messages().list(userId="me", q=DEFAULT_QUERY, maxResults=min(500, limit - len(ids)),
                                                   pageToken=token).execute()
            ids += [m["id"] for m in page.get("messages", [])]
            token = page.get("nextPageToken")
            if not token or len(ids) >= limit:
                return {"ids": ids, "truncated": bool(token)}

    def mail_read(self, message_id: str, hints: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Read one email's PDFs: one answer per attachment. It is the desktop source's own fetch (MIME
        walk, sender check) pointed at a single message, so the page has something to show per email."""
        from .adapters.sources.gmail_source import GmailStatementSource
        src = GmailStatementSource(service=_OneMessage(self._gmail, message_id))
        docs = src.fetch()
        out = [{"name": r["source"], "status": "skipped", "rows": 0, "reason": _refused(r)} for r in src.refused]
        for doc in docs:
            out.append(self._ingest(doc.filename, type("One", (), {"fetch": lambda self, limit=100, d=doc: [d]})(), hints))
        return out or [{"name": "an email", "status": "skipped", "rows": 0, "reason": "no PDF attached"}]

    # ---- the dashboard -----------------------------------------------------------------------
    def accounts(self) -> List[Dict[str, Any]]:
        return self.app.accounts()

    def has_data(self) -> bool:
        return bool(self.app.stats().get("transactions", 0))

    def default_account(self) -> Optional[str]:
        """The busiest bank account, else the busiest account: what the page opens on."""
        accs = self.accounts()
        return next((a["account"] for a in accs if not a.get("is_card")), accs[0]["account"] if accs else None)

    def dataset_json(self, account: Optional[str] = None) -> str:
        known = {a["account"] for a in self.accounts()}
        account = account if account in known else self.default_account()
        if account is None:
            raise ValueError("nothing imported yet")
        # the same escaping the desktop renderer applies before the JSON goes into a <script> tag
        return json.dumps(self.app.dataset(account), separators=(",", ":"), ensure_ascii=False).replace("</", "<\\/")

    def api(self, route: str, body: Dict[str, Any], account: Optional[str] = None) -> Dict[str, Any]:
        """The dashboard's corrections, answered here instead of by a local server."""
        try:
            if route == "/api/similar":
                payload, _ = api.similar(self.app, account or self.default_account(), (body or {}).get("ref", ""))
                return payload
            reply = api.handle_post(self.app, route, body or {})
        except ValueError as e:
            return {"error": str(e)}
        if reply is None:
            return {"error": f"unknown route {route}"}
        return reply[0]

    def wipe(self) -> None:
        """Delete everything held for this visitor: the store and every file beside it.

        Nothing is recreated. Opening a store again would write an empty database back, and "delete my
        data" must leave no file at all; this Host is finished, and the page starts a new one.
        """
        self.app.repo._conn.close()
        folder, stem = Path(self.db_path).parent, Path(self.db_path).stem
        for f in folder.iterdir():
            if f.name.startswith(stem + "."):
                f.unlink()
        self.app = None
