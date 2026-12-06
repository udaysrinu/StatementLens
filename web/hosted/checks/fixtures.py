"""Made-up statement PDFs for the browser checks, and what the DESKTOP pipeline reads from them.

    python3 fixtures.py <dir>      writes the PDFs into <dir>, prints JSON: paths, details, expectations

The expectations come from the desktop App with its native PDF reader (pikepdf), not from the code under
test, so a browser result is compared with an independent one.
"""
import json
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(REPO / "src"), str(REPO)]

from inboxkit.passwords import candidates  # noqa: E402
from statementlens.app import App  # noqa: E402
from tests.gmail_fixture import mailbox  # noqa: E402
from tests.pdf_fixture import HINTS, STATEMENT, locked_pdf, plain_pdf  # noqa: E402

JULY = [
    "DEMO BANK  -  Account Statement",
    "Account Number : XXXXXXXX1234   Period : 01-07-26 to 31-07-26",
    "Date Transaction Reference Credit Debit Balance",
    "01-07-26 UPI/DR/11/LANDLORD/HDFC/ll@upi/rent - 0 32000.00 546685.00",
    "04-07-26 UPI/DR/12/BLINKIT/YESB/blinkit@ybl/order - 0 710.00 545975.00",
    "09-07-26 UPI/DR/13/UBER/HDFC/uber@axis/ride - 0 295.00 545680.00",
    "31-07-26 NEFT*SALARY*SAMPLE EMPLOYER - 150000.00 0 695680.00",
]
NAME = HINTS["name"]


def rows_of(ds):
    return [[t["d"], t["a"], t["f"], t.get("m", ""), t.get("c", "")] for t in ds["txns"]]


def desktop(files):
    """What the desktop app reads from these files, with the holder's name known."""
    with tempfile.TemporaryDirectory() as tmp:
        raws = [type("R", (), {"source_id": n, "source_name": n, "data": d})() for n, d in files]
        app = App(db_path=str(Path(tmp) / "d.db"), own_names=[NAME],
                  source=type("S", (), {"fetch": lambda self, limit=100: raws})())
        r = app.ingest(account="Account", hints=HINTS)
        accounts = app.accounts()
        acct = next((a["account"] for a in accounts if not a["is_card"]), accounts[0]["account"])
        ds = app.dataset(acct)
        return {"inserted": r.inserted, "account": acct, "rows": rows_of(ds),
                "balance_paise": next(a["balance"] for a in accounts if a["account"] == acct)}


if __name__ == "__main__":
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    pw = candidates(HINTS)[4]                    # not the first guess: the search has to work
    made = {"june": ("june.pdf", locked_pdf(STATEMENT, pw, 6)),          # AES-256
            "july": ("july.pdf", locked_pdf(JULY, pw, 4)),               # AES-128
            "locked": ("locked-other.pdf", locked_pdf(STATEMENT, "nobody-would-derive-this", 6)),
            "letter": ("letter.pdf", plain_pdf(["Dear customer,", "Your cheque book has been dispatched."]))}
    for name, data in made.values():
        (out / name).write_bytes(data)
    print(json.dumps({
        "files": {k: str(out / v[0]) for k, v in made.items()},
        "details": {"name": NAME, "dob": "1990-01-01", "mobile": HINTS["mobile"]},
        # two genuine statement emails and one lookalike, in the Gmail API's own JSON
        "gmail": mailbox(made["june"][1], made["july"][1], plain_pdf(JULY[:3] + ["09-07-26 UPI/DR/99/FORGED/HDFC/f@upi/x - 0 999.00 1.00"])),
        "expected": {"june+july": desktop([made["june"], made["july"]]), "june": desktop([made["june"]])},
    }))
