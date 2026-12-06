"""Unlock and read a password-protected PDF with no native code, for the browser build.

The desktop app unlocks with pikepdf (qpdf, a C++ library) and then reads the text with pdfplumber.
A browser cannot load qpdf. pdfplumber's own engine, pdfminer, is pure Python and decrypts RC4 and AES
itself, so here one library does both steps. The text that comes out is the same text, because
pdfplumber extracts it in both builds; the parsers downstream cannot tell the difference.
"""
from __future__ import annotations

import io
from typing import Any, Dict, List

from inboxkit.passwords import candidates
from inboxkit.pdf import PdfDecryptError


class _Unlocked(bytes):
    """The file's bytes, carrying the password that opened it from decrypt() to extract()."""
    password: str = ""


def _open(data: bytes, password: str):
    import pdfplumber
    return pdfplumber.open(io.BytesIO(data), password=password)


def _is_wrong_password(e: BaseException) -> bool:
    # pdfminer raises PDFPasswordIncorrect; pdfplumber wraps it in its own PdfminerException
    seen, cur = set(), e
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        if type(cur).__name__ == "PDFPasswordIncorrect":
            return True
        inner = cur.args[0] if cur.args and isinstance(cur.args[0], BaseException) else None
        cur = inner or cur.__cause__ or cur.__context__
    return False


def _guesses(hints: Dict[str, Any]) -> list:
    """Every password to try, best first. `cards` holds the last four digits of EACH credit card the
    visitor has: an issuer builds its password from its own card, and inboxkit takes one card at a time."""
    out = [""]
    for card in hints.get("cards") or [hints.get("card_last4")]:
        out += [pw for pw in candidates({**hints, "card_last4": card}) if pw not in out]
    return out


class PurePdfReader:
    """Stands in for both PdfDecryptor and PdfTextExtractor (the Decryptor / TextExtractor ports)."""

    def decrypt(self, data: bytes, hints: Dict[str, Any]) -> bytes:
        # the empty password first: it opens an unlocked file, and a locked one with no user password
        for pw in _guesses(hints):
            try:
                with _open(data, pw) as pdf:
                    len(pdf.pages)
            except Exception as e:
                if _is_wrong_password(e):
                    continue
                raise PdfDecryptError(f"could not open the PDF: {type(e).__name__}: {e}") from e
            out = _Unlocked(data)
            out.password = pw
            return out
        raise PdfDecryptError(
            "could not decrypt the PDF with any derived password; "
            "provide better hints (name/dob/mobile/card_last4/pan) or an explicit 'custom' password")

    def extract(self, data: bytes) -> str:
        parts: List[str] = []
        with _open(data, getattr(data, "password", "")) as pdf:
            for page in pdf.pages:
                parts.append(page.extract_text() or "")
        return "\n".join(parts)
