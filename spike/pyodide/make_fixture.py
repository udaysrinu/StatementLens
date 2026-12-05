"""Build a made-up, password-locked bank statement PDF and print what the desktop app reads from it.

The password is one the app would derive itself from the hints (name, date of birth, mobile), so the
browser run has to find it the same way. AES-256 (PDF revision 6), the strongest lock banks use.
"""
import io
import json
import sys
import tempfile
from pathlib import Path

import pikepdf

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
from inboxkit.passwords import candidates  # noqa: E402
from statementlens.app import App  # noqa: E402

HINTS = {"name": "Asha Rao", "dob": "01011990", "mobile": "9990054321"}
LINES = [
    "DEMO BANK  -  Account Statement",
    "Account Number : XXXXXXXX1234   Period : 01-06-26 to 30-06-26",
    "Date Transaction Reference Credit Debit Balance",
    "01-06-26 UPI/DR/1/LANDLORD/HDFC/ll@upi/rent - 0 32000.00 468000.00",
    "02-06-26 UPI/DR/2/SWIGGY/YESB/swiggy@ybl/order - 0 563.00 467437.00",
    "05-06-26 INTEREST CREDIT - 1897.00 0 469334.00",
    "07-06-26 UPI/DR/3/NETFLIX/HDFC/netflix@razorpay/sub - 0 649.00 468685.00",
    "30-06-26 NEFT*SALARY*SAMPLE EMPLOYER - 150000.00 0 618685.00",
]


def plain_pdf(lines) -> bytes:
    esc = lambda s: s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    content = "BT /F1 9 Tf 40 800 Td 14 TL\n" + "\n".join(f"({esc(l)}) Tj T*" for l in lines) + "\nET"
    objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            f"<< /Length {len(content)} >>\nstream\n{content}\nendstream",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offs = b"%PDF-1.7\n", []
    for i, o in enumerate(objs, 1):
        offs.append(len(out)); out += f"{i} 0 obj\n{o}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{o:010d} 00000 n \n".encode() for o in offs)
    return out + f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()


def summary(app, account):
    ds = app.dataset(account)
    rows = ds["txns"] if "txns" in ds else ds.get("rows", [])
    return {"rows": len(rows), "sum_paise": sum(r["a"] for r in rows),
            "first": [(r["d"], r["a"], r["f"], r.get("m", "")) for r in rows[:3]],
            "accounts": [a["account"] for a in ds["meta"]["accounts"]] if "meta" in ds else None}


if __name__ == "__main__":
    here = Path(__file__).resolve().parent
    cands = candidates(HINTS)
    pw = cands[min(4, len(cands) - 1)]                      # not the first guess: the search has to work
    for name, R in (("demo-aes256.pdf", 6), ("demo-aes128.pdf", 4)):
        with pikepdf.open(io.BytesIO(plain_pdf(LINES))) as pdf:
            pdf.save(here / name, encryption=pikepdf.Encryption(user=pw, owner=pw + "-owner", R=R))
    (here / "hints.json").write_text(json.dumps(HINTS))
    out = {}
    for name in ("demo-aes256.pdf", "demo-aes128.pdf"):
        with tempfile.TemporaryDirectory() as tmp:
            raw = type("R", (), {"source_id": name, "source_name": name, "data": (here / name).read_bytes()})()
            app = App(db_path=str(Path(tmp) / "t.db"), source=type("S", (), {"fetch": lambda self, limit=100: [raw]})())
            r = app.ingest(account="Demo Bank", hints=HINTS)
            acct = next(iter(r.accounts), "Demo Bank")
            out[name] = {"inserted": r.inserted, "failed": r.failed, "errors": r.errors, "account": acct, **summary(app, acct)}
    (here / "expected.json").write_text(json.dumps(out, indent=1))
    print(f"{len(cands)} password candidates; the lock uses candidate #{cands.index(pw) + 1}")
    print(json.dumps(out, indent=1))
