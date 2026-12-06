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
from statementlens.hosted import _unrecognised  # noqa: E402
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
        r = app.ingest(account=_unrecognised, hints=HINTS)          # the page's own name for an unrecognised bank
        accounts = app.accounts()
        acct = next((a["account"] for a in accounts if not a["is_card"]), accounts[0]["account"])
        ds = app.dataset(acct)
        return {"inserted": r.inserted, "account": acct, "rows": rows_of(ds),
                "balance_paise": next(a["balance"] for a in accounts if a["account"] == acct)}


def year_before_june():
    """Eleven made-up monthly statements, Jul 2025 to May 2026, whose balances run on into STATEMENT's
    June: enough history for the progress screen and the dashboard's charts to have something to show."""
    months = [(7, 25), (8, 25), (9, 25), (10, 25), (11, 25), (12, 25), (1, 26), (2, 26), (3, 26), (4, 26), (5, 26)]
    last = {1: 31, 2: 28, 3: 31, 4: 30, 5: 31, 7: 31, 8: 31, 9: 30, 10: 31, 11: 30, 12: 31}
    plan = lambda i: [(1, "LANDLORD/HDFC/ll@upi/rent", 0, 3200000), (3, "GROWW/AXIS/groww@axis/sip", 0, 6000000),
                      (5, "HOME LOAN EMI/SBIN/emi@sbi/emi", 0, 3000000), (8, "BIGBASKET/HDFC/bb@hdfc/order", 0, 210000 + 23700 * (i % 5)),
                      (11, "SWIGGY/YESB/swiggy@ybl/order", 0, 41000 + 6300 * (i % 4)), (14, "BESCOM/HDFC/bescom@hdfc/bill", 0, 124000 + 11100 * (i % 6)),
                      (15, "NETFLIX/HDFC/netflix@razorpay/sub", 0, 64900), (21, "UBER/HDFC/uber@axis/ride", 0, 25500 + 4900 * (i % 3)),
                      (0, "NEFT*SALARY*SAMPLE EMPLOYER", 15000000, 0)]
    net = sum(c - d for i in range(len(months)) for _, _, c, d in plan(i))
    bal = 50000000 - net                      # June opens at 5,00,000.00, so this year must close there
    rupees = lambda p: f"{p // 100}.{p % 100:02d}"
    out = []
    for i, (m, y) in enumerate(months):
        lines = ["DEMO BANK  -  Account Statement",
                 f"Account Number : XXXXXXXX1234   Period : 01-{m:02d}-{y} to {last[m]}-{m:02d}-{y}",
                 "Date Transaction Reference Credit Debit Balance"]
        for n, (day, what, credit, debit) in enumerate(plan(i)):
            bal += credit - debit
            ref = what if credit else f"UPI/DR/{i * 10 + n + 100}/{what}"
            lines.append(f"{day or last[m]:02d}-{m:02d}-{y} {ref} - {rupees(credit) if credit else 0} {rupees(debit) if debit else 0} {rupees(bal)}")
        out.append((f"statement-{y}-{m:02d}.pdf", lines))
    assert bal == 50000000, bal
    return out


if __name__ == "__main__":
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    pw = candidates(HINTS)[4]                    # not the first guess: the search has to work
    made = {"june": ("june.pdf", locked_pdf(STATEMENT, pw, 6)),          # AES-256
            "july": ("july.pdf", locked_pdf(JULY, pw, 4)),               # AES-128
            "locked": ("locked-other.pdf", locked_pdf(STATEMENT, "nobody-would-derive-this", 6)),
            "letter": ("letter.pdf", plain_pdf(["Dear customer,", "Your cheque book has been dispatched."]))}
    for name, data in made.values():
        (out / name).write_bytes(data)
    extra = {}
    if "--many" in sys.argv:                     # a fuller mailbox, for the screenshots only
        from tests.gmail_fixture import GENUINE, LOOKALIKE, mailbox_of
        year = [(f"m{i:02d}", name, GENUINE, locked_pdf(lines, pw, 6)) for i, (name, lines) in enumerate(year_before_june())]
        mails = [("m-july", "july.pdf", GENUINE, made["july"][1]), ("m-june", "june.pdf", GENUINE, made["june"][1]),
                 ("m-fake", "fake.pdf", LOOKALIKE, made["letter"][1])] + year[::-1][:6] + [
                 ("m-locked", "card-statement.pdf", GENUINE, made["locked"][1])] + year[::-1][6:]
        extra["gmail_many"] = mailbox_of(mails)
    print(json.dumps({**extra, 
        "files": {k: str(out / v[0]) for k, v in made.items()},
        "details": {"name": NAME, "dob": "1990-01-01", "mobile": HINTS["mobile"]},
        # two genuine statement emails and one lookalike, in the Gmail API's own JSON
        "gmail": mailbox(made["june"][1], made["july"][1], plain_pdf(JULY[:3] + ["09-07-26 UPI/DR/99/FORGED/HDFC/f@upi/x - 0 999.00 1.00"])),
        "expected": {"june+july": desktop([made["june"], made["july"]]), "june": desktop([made["june"]])},
    }))
