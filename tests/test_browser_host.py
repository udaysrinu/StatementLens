"""The browser build's Python side: a PDF reader with no native code, and the Host a worker calls.

Everything is compared with the desktop pipeline on the same made-up, password-locked statements,
because the hosted page is only worth having if it reads a statement exactly as the desktop app does.
"""
import json
import tempfile
from pathlib import Path

from inboxkit.passwords import candidates
from inboxkit.pdf import PdfDecryptError, PdfDecryptor, PdfTextExtractor

from statementlens.adapters.crypto.pure_pdf import PurePdfReader
from statementlens.app import App
from statementlens.hosted import Host
from tests.pdf_fixture import HINTS, STATEMENT, locked_pdf, plain_pdf

PW = candidates(HINTS)[4]          # not the first guess: the search over derived passwords has to work


def _desktop_text(data):
    return PdfTextExtractor().extract(PdfDecryptor().decrypt(data, HINTS))


def test_the_pure_reader_extracts_the_same_text_as_the_desktop_reader():
    for label, data in (("aes-256", locked_pdf(STATEMENT, PW, 6)), ("aes-128", locked_pdf(STATEMENT, PW, 4)),
                        ("rc4-128", locked_pdf(STATEMENT, PW, 3)), ("unlocked", plain_pdf(STATEMENT))):
        r = PurePdfReader()
        got = r.extract(r.decrypt(data, HINTS))
        assert got == _desktop_text(data), label
        assert "LANDLORD" in got and "578685.00" in got, label


def test_a_password_the_details_cannot_derive_is_an_error_not_an_empty_statement():
    data = locked_pdf(STATEMENT, "nobody-would-derive-this")
    try:
        PurePdfReader().decrypt(data, HINTS)
    except PdfDecryptError as e:
        assert "could not decrypt" in str(e)
        return
    raise AssertionError("a file that was never opened must not pass as read")


def _desktop_rows(data, own_names=()):
    with tempfile.TemporaryDirectory() as tmp:
        raw = type("R", (), {"source_id": "x", "source_name": "june.pdf", "data": data})()
        app = App(db_path=str(Path(tmp) / "d.db"), own_names=list(own_names),
                  source=type("S", (), {"fetch": lambda self, limit=100: [raw]})())
        r = app.ingest(account="Account", hints=HINTS)
        return [(t["d"], t["a"], t["f"], t.get("m", ""), t.get("c", "")) for t in app.dataset(next(iter(r.accounts)))["txns"]]


def test_the_host_reads_a_locked_statement_into_the_same_rows_as_the_desktop_app():
    data = locked_pdf(STATEMENT, PW)
    with tempfile.TemporaryDirectory() as tmp:
        h = Host(str(Path(tmp) / "h.db"))
        assert not h.has_data()
        got = h.ingest_file("june.pdf", data, HINTS)
        assert got["status"] == "read" and got["rows"] == 6, got
        ds = json.loads(h.dataset_json().replace("<\\/", "</"))
        rows = [(t["d"], t["a"], t["f"], t.get("m", ""), t.get("c", "")) for t in ds["txns"]]
        assert rows == _desktop_rows(data) and len(rows) == 6
        assert h.has_data() and h.default_account() == ds["meta"]["account"]


def test_every_dropped_file_is_answered_for():
    with tempfile.TemporaryDirectory() as tmp:
        h = Host(str(Path(tmp) / "h.db"))
        data = locked_pdf(STATEMENT, PW)
        assert h.ingest_file("june.pdf", data, HINTS)["status"] == "read"
        again = h.ingest_file("june-copy.pdf", data, HINTS)          # the same statement under another name
        assert again["status"] == "duplicate" and again["rows"] == 0, again
        locked = h.ingest_file("locked.pdf", locked_pdf(STATEMENT, "nobody-would-derive-this"), HINTS)
        assert locked["status"] == "failed" and "locked" in locked["reason"], locked
        note = h.ingest_file("letter.pdf", plain_pdf(["Dear customer,", "Your cheque book has been dispatched."]), HINTS)
        assert note["status"] in ("skipped", "failed") and note["rows"] == 0 and note["reason"], note
        junk = h.ingest_file("junk.pdf", b"this is not a pdf at all", HINTS)
        assert junk["status"] == "failed" and junk["reason"], junk
        assert len(json.loads(h.dataset_json().replace("<\\/", "</"))["txns"]) == 6     # nothing else got in


def test_the_holders_name_is_remembered_and_excludes_transfers_to_themself():
    data = locked_pdf(STATEMENT, PW)
    with tempfile.TemporaryDirectory() as tmp:
        db = str(Path(tmp) / "h.db")
        h = Host(db)
        h.set_name("Asha Rao")
        h.ingest_file("june.pdf", data, HINTS)
        flow = lambda host: {t["m"]: t["f"] for t in json.loads(host.dataset_json().replace("<\\/", "</"))["txns"]}
        assert flow(h)["ASHA RAO"] == "x" and flow(h)["LANDLORD"] == "s"
        reopened = Host(db)                                           # a later visit: the name comes from the store's prefs
        assert flow(reopened)["ASHA RAO"] == "x"
        assert json.loads(reopened.dataset_json().replace("<\\/", "</"))["meta"]["owner"] == "Asha"
        assert [r for r in _desktop_rows(data, ["Asha Rao"])] == [
            (t["d"], t["a"], t["f"], t.get("m", ""), t.get("c", "")) for t in json.loads(reopened.dataset_json().replace("<\\/", "</"))["txns"]]


def test_corrections_go_through_the_same_api_and_survive_reopening():
    with tempfile.TemporaryDirectory() as tmp:
        db = str(Path(tmp) / "h.db")
        h = Host(db)
        h.ingest_file("june.pdf", locked_pdf(STATEMENT, PW), HINTS)
        rows = json.loads(h.dataset_json().replace("<\\/", "</"))["txns"]
        netflix = next(t for t in rows if t["m"] == "NETFLIX")
        assert h.api("/api/tag", {"tag": "bills", "merchant": "NETFLIX"}) == {"ok": True}
        assert h.api("/api/note", {"content_hash": netflix["ref"], "note": "shared plan"}) == {"ok": True}
        assert h.api("/api/split", {"content_hash": netflix["ref"], "mine_minor": 20000}) == {"ok": True, "split": 20000}
        assert "error" in h.api("/api/split", {"content_hash": netflix["ref"], "mine_minor": 10_000_000})   # more than billed
        assert "error" in h.api("/api/tag", {}) and "unknown route" in h.api("/api/nope", {})["error"]
        t = next(t for t in json.loads(Host(db).dataset_json().replace("<\\/", "</"))["txns"] if t["m"] == "NETFLIX")
        assert (t["c"], t.get("note"), t.get("mine")) == ("bills", "shared plan", 20000)


def test_wipe_leaves_nothing_behind():
    with tempfile.TemporaryDirectory() as tmp:
        db = str(Path(tmp) / "h.db")
        h = Host(db)
        h.set_name("Asha Rao")
        h.ingest_file("june.pdf", locked_pdf(STATEMENT, PW), HINTS)
        assert len(list(Path(tmp).iterdir())) >= 2           # the store and the holder's name are on disk
        h.wipe()
        assert list(Path(tmp).iterdir()) == [], "delete must leave no file, not even an empty store"
        fresh = Host(db)                                      # the next visit starts from nothing
        assert not fresh.has_data() and fresh.default_account() is None
        assert fresh.app.prefs() == {}                       # the name went with the rest
        try:
            fresh.dataset_json()
        except ValueError:
            return
        raise AssertionError("an empty store must not produce a dashboard")


def test_mail_is_read_through_the_browser_service_and_a_lookalike_sender_is_refused():
    from statementlens.adapters.sources.browser_gmail import BrowserGmail
    from tests.gmail_fixture import mailbox
    other = [STATEMENT[0], STATEMENT[1], STATEMENT[2], "09-06-26 UPI/DR/99/FORGED/HDFC/f@upi/x - 0 999.00 1.00"]
    box, asked = mailbox(locked_pdf(STATEMENT, PW), plain_pdf(STATEMENT), plain_pdf(other)), []

    def get(path, params):
        asked.append((path, params))
        return box[path]

    with tempfile.TemporaryDirectory() as tmp:
        host = Host(str(Path(tmp) / "s.db"))
        found = host.mail_list(BrowserGmail(get=get))
        assert found == {"ids": ["m-july", "m-fake", "m-june"], "truncated": False}
        assert "has:attachment" in asked[0][1]["q"]              # the desktop app's own statement query
        got = {mid: host.mail_read(mid, HINTS) for mid in found["ids"]}
        assert got["m-july"][0]["status"] == "read" and got["m-july"][0]["rows"] == 6      # newest first
        assert got["m-june"][0]["status"] == "duplicate"          # the same statement, locked: counted once
        fake = got["m-fake"][0]
        assert fake["status"] == "skipped" and "sbi-statements.co" in fake["reason"] and "drop it here" in fake["reason"]
        assert host.app.stats()["transactions"] == 6              # none of the lookalike's rows
        # control: that PDF IS readable, so only the sender check kept it out
        assert host.ingest_file("fake.pdf", plain_pdf(other), HINTS)["status"] == "read"


def test_each_credit_cards_last_four_is_tried():
    # an issuer locks its statement with ITS card's digits: here the second card's, plus the birth day and month
    data = locked_pdf(STATEMENT, "56780101")
    r = PurePdfReader()
    assert "LANDLORD" in r.extract(r.decrypt(data, {**HINTS, "card_last4": "1234", "cards": ["1234", "5678"]}))
    try:
        r.decrypt(data, {**HINTS, "card_last4": "1234", "cards": ["1234"]})
    except PdfDecryptError:
        return
    raise AssertionError("the first card's digits alone must not open it")


def test_the_host_keeps_a_credit_card_statement_apart_from_the_bank_account():
    card = ["DEMO BANK CREDIT CARD STATEMENT", "Card Number : 5268 73XX XXXX 4321",
            "11/07/2026  RAZ*SWIGGY BANGALORE  1,508.00", "14/07/2026  SAMPLE BOOKSHOP DELHI  899.00",
            "15/07/2026  PAYMENT RECEIVED  5,000.00 Cr"]
    with tempfile.TemporaryDirectory() as tmp:
        host = Host(str(Path(tmp) / "s.db"))
        bank = host.ingest_file("june.pdf", plain_pdf(STATEMENT), HINTS)
        got = host.ingest_file("card.pdf", locked_pdf(card, "43210101"), {**HINTS, "cards": ["9999", "4321"]})
        assert bank["status"] == "read" and got["status"] == "read" and got["rows"] == 3, got
        accounts = {a["account"]: a for a in host.accounts()}
        assert len(accounts) == 2 and got["accounts"] != bank["accounts"], accounts      # two accounts, not one merged
        assert [a["is_card"] for a in accounts.values()].count(True) == 1, accounts
        assert not accounts[host.default_account()]["is_card"]                    # the page opens on the bank account
        assert set(accounts) == {"Account ••1234", "Card ••4321"}, accounts          # named from the number printed on each


def test_an_unrecognised_statement_is_named_from_its_printed_number_or_left_alone():
    from statementlens.hosted import _unrecognised
    assert _unrecognised("X BANK\nAccount Number : XXXXXXXX1234   Period : 01-06-26 to 30-06-26") == "Account ••1234"
    assert _unrecognised("Card No: 526873XXXXXX4321 01/07/2026") == "Card ••4321"
    assert _unrecognised("A/c 00123456789 statement") == "Account ••6789"
    assert _unrecognised("DEMO BANK  -  Account Statement\nDear customer") == "Account"       # no number: not guessed
    assert _unrecognised("Account Number : XXXXXXXXXXXX") == "Account"                          # fully masked: no tail

