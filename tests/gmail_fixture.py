"""A made-up mailbox in the Gmail API's own JSON, keyed by the path under /gmail/v1/users/me.

Three emails: two genuine statements (a proven bank sender) and one lookalike. The lookalike's PDF is a
real, readable statement, so if the sender check were skipped its rows WOULD be counted.
"""
import base64

GENUINE = ("DEMO <statements@alerts.sbi.co.in>",
           "mx.google.com; dkim=pass header.i=@alerts.sbi.co.in header.s=nc header.b=abc; spf=pass "
           "(google.com: domain of x@alerts.sbi.co.in designates 192.0.2.1 as permitted sender) "
           "smtp.mailfrom=x@alerts.sbi.co.in; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=sbi.co.in")
LOOKALIKE = ("SBI <statements@sbi-statements.co>",
             "mx.google.com; dkim=pass header.i=@sbi-statements.co header.s=s1 header.b=abc; "
             "dmarc=pass (p=NONE) header.from=sbi-statements.co")


def _message(filename, sender):
    frm, auth = sender
    return {"labelIds": ["INBOX"], "payload": {
        "headers": [{"name": "Authentication-Results", "value": auth}, {"name": "From", "value": frm},
                    {"name": "Date", "value": "Mon, 2 Nov 2026 10:00:00 +0530"},
                    {"name": "Subject", "value": "Your e-statement"}],
        "parts": [{"filename": filename, "body": {"attachmentId": "a1"}}]}}


def mailbox(june: bytes, july: bytes, fake: bytes) -> dict:
    data = lambda b: {"data": base64.urlsafe_b64encode(b).decode()}
    return {
        "/messages": {"messages": [{"id": "m-july"}, {"id": "m-fake"}, {"id": "m-june"}]},
        "/messages/m-june": _message("june.pdf", GENUINE),
        "/messages/m-june/attachments/a1": data(june),
        "/messages/m-july": _message("july.pdf", GENUINE),
        "/messages/m-july/attachments/a1": data(july),
        "/messages/m-fake": _message("fake.pdf", LOOKALIKE),
        "/messages/m-fake/attachments/a1": data(fake),
    }
