"""The dashboard's correction API as plain functions: tag, tag-many, note, split, similar.

The local server answers these over HTTP; the hosted page has no server and calls them inside the
browser. Both go through here, so a correction behaves the same in either place.
"""
from __future__ import annotations

from typing import Any, Dict, Optional, Tuple

Reply = Tuple[Dict[str, Any], int]


def handle_post(app, route: str, body: Dict[str, Any]) -> Optional[Reply]:
    """(payload, HTTP status) for a correction route, or None when the route is not one of them.

    A ValueError from the store (a share outside the billed amount, an unknown transaction) is the
    caller's to turn into a 400, as the server already does.
    """
    if route == "/api/tag":
        tag = body.get("tag")
        if not tag:
            return {"error": "tag required"}, 400
        app.correct_tag(tag=tag, merchant=body.get("merchant"), content_hash=body.get("content_hash"))
        return {"ok": True}, 200
    if route == "/api/tag-many":
        tag, refs = body.get("tag"), body.get("refs") or []
        if not tag or not refs:
            return {"error": "tag and refs required"}, 400
        return {"ok": True, "tagged": app.correct_many(tag=tag, content_hashes=refs)}, 200
    if route == "/api/note":
        ref = body.get("content_hash")
        if not ref:
            return {"error": "content_hash required"}, 400
        app.set_note(ref, body.get("note", ""))
        return {"ok": True}, 200
    if route == "/api/split":
        # A shared charge: `mine_minor` is the user's own share of the billed amount. Omitting it (or
        # sending null) clears the split. The repo validates the range: this is a money path, so the
        # check belongs below the UI, not in it.
        ref = body.get("content_hash")
        if not ref:
            return {"error": "content_hash required"}, 400
        mine = body.get("mine_minor")
        if mine is None:
            app.clear_split(ref)
            return {"ok": True, "split": None}, 200
        app.set_split(ref, int(mine), body.get("with_whom", ""))
        return {"ok": True, "split": int(mine)}, 200
    return None


def similar(app, account: str, ref: str) -> Reply:
    """Transactions that look like the same merchant as `ref`, for bulk retagging."""
    if not ref:
        return {"error": "ref required"}, 400
    return app.similar_to(account, ref) or {"count": 0}, 200
