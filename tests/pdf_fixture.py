"""Made-up statement PDFs for tests: plain or password-locked. Not a test module."""
import io

import pikepdf

STATEMENT = [
    "DEMO BANK  -  Account Statement",
    "Account Number : XXXXXXXX1234   Period : 01-06-26 to 30-06-26",
    "Date Transaction Reference Credit Debit Balance",
    "01-06-26 UPI/DR/1/LANDLORD/HDFC/ll@upi/rent - 0 32000.00 468000.00",
    "02-06-26 UPI/DR/2/SWIGGY/YESB/swiggy@ybl/order - 0 563.00 467437.00",
    "03-06-26 UPI/DR/4/ASHA RAO/SBIN/asha@upi/self - 0 40000.00 427437.00",
    "05-06-26 INTEREST CREDIT - 1897.00 0 429334.00",
    "07-06-26 UPI/DR/3/NETFLIX/HDFC/netflix@razorpay/sub - 0 649.00 428685.00",
    "30-06-26 NEFT*SALARY*SAMPLE EMPLOYER - 150000.00 0 578685.00",
]
HINTS = {"name": "Asha Rao", "dob": "01011990", "mobile": "9990054321"}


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


def locked_pdf(lines, password: str, revision: int = 6) -> bytes:
    """revision 6 = AES-256, 4 = AES-128, 3 = RC4-128."""
    buf = io.BytesIO()
    with pikepdf.open(io.BytesIO(plain_pdf(lines))) as pdf:
        # RC4 (revision 3) can encrypt neither with AES nor the metadata stream
        pdf.save(buf, encryption=pikepdf.Encryption(user=password, owner=password + "-owner", R=revision,
                                                    aes=revision >= 4, metadata=revision >= 4))
    return buf.getvalue()
