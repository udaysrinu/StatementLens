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


def mailbox_of(mails) -> dict:
    """mails: [(message id, attachment name, (From, Authentication-Results), PDF bytes)], newest first."""
    box = {"/messages": {"messages": [{"id": m[0]} for m in mails]}}
    for mid, filename, sender, pdf in mails:
        box[f"/messages/{mid}"] = _message(filename, sender)
        box[f"/messages/{mid}/attachments/a1"] = {"data": base64.urlsafe_b64encode(pdf).decode()}
    return box


def mailbox(june: bytes, july: bytes, fake: bytes) -> dict:
    return mailbox_of([("m-july", "july.pdf", GENUINE, july), ("m-fake", "fake.pdf", LOOKALIKE, fake),
                       ("m-june", "june.pdf", GENUINE, june)])
