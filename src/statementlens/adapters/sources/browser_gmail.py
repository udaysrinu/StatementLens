"""Gmail's read API for a browser worker: the three calls inboxkit makes, in google-api-client's shape.

The desktop app talks to Gmail through google-api-python-client, which cannot run in a browser. In a
Web Worker the browser's own XMLHttpRequest can, synchronously, with the visitor's access token. So
`BrowserGmail(token)` is passed as GmailStatementSource's `service`, and the query, paging, MIME walk
and sender check stay the desktop code. The token is held in memory for this object's life only.
"""
from __future__ import annotations

import json
from typing import Any, Callable, Dict, Optional
from urllib.parse import quote, urlencode

BASE = "https://gmail.googleapis.com/gmail/v1/users/me"
Get = Callable[[str, Dict[str, Any]], dict]


def _xhr(token: str) -> Get:
    from js import XMLHttpRequest                     # only exists inside Pyodide

    def get(path: str, params: Dict[str, Any]) -> dict:
        query = urlencode({k: v for k, v in params.items() if v is not None})
        x = XMLHttpRequest.new()
        x.open("GET", BASE + path + ("?" + query if query else ""), False)     # False: wait for the answer
        x.setRequestHeader("Authorization", "Bearer " + token)
        x.send()
        if x.status == 401:
            raise PermissionError("the Google sign-in has expired: connect Gmail again")
        if x.status != 200:
            raise OSError(f"Gmail answered {x.status}")
        return json.loads(x.responseText)
    return get


class _Call:
    def __init__(self, get: Get, path: str, params: Dict[str, Any]):
        self._get, self._path, self._params = get, path, params

    def execute(self, num_retries: int = 0) -> dict:
        return self._get(self._path, self._params)


class BrowserGmail:
    """`service.users().messages().list/get(...)` and `.attachments().get(...)`, each `.execute()`d."""

    def __init__(self, token: str = "", get: Optional[Get] = None):
        self._get = get or _xhr(token)

    def users(self):
        return self

    def messages(self):
        return self

    def attachments(self):
        return _Attachments(self._get)

    def list(self, userId: str, q: str, maxResults: int, pageToken: Optional[str] = None) -> _Call:
        return _Call(self._get, "/messages", {"q": q, "maxResults": maxResults, "pageToken": pageToken})

    def get(self, userId: str, id: str, format: str = "full") -> _Call:
        return _Call(self._get, "/messages/" + quote(id, safe=""), {"format": format})


class _Attachments:
    def __init__(self, get: Get):
        self._get = get

    def get(self, userId: str, messageId: str, id: str) -> _Call:
        return _Call(self._get, f"/messages/{quote(messageId, safe='')}/attachments/{quote(id, safe='')}", {})
