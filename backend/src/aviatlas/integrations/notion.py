"""Notion through its MCP server (pages only; the integration must be shared with the page).

Search results are external data: only ids, titles and URLs are taken from them.
The server reports API errors as an ordinary result `{"status": "error", ...}`; they are raised here.
"""
from __future__ import annotations
from uuid import UUID

from aviatlas.integrations.document import Block, Span
from aviatlas.services.errors import IntegrationFailed, InvalidInput

SERVER = "notion"
TEXT_LIMIT = 2000      # characters per rich-text object
CHILDREN_LIMIT = 100   # blocks per request
_WRAPPERS = (("[", "]"), ("{", "}"), ('"', '"'))


def page_id(value: str) -> str:
    """A Notion id (with or without dashes) as a dashed UUID; anything else is rejected."""
    try:
        return str(UUID(value.strip()))
    except (ValueError, AttributeError) as exc:
        raise InvalidInput("Choose a Notion page as the destination.") from exc


def _literal(text: str) -> str:
    # The server decodes string arguments that look like JSON ("[1]" would become a list),
    # so text that is wrapped like JSON gets a zero-width space, which is not trimmed.
    stripped = text.strip()
    if any(stripped.startswith(a) and stripped.endswith(b) for a, b in _WRAPPERS):
        return text + "​"
    return text


def rich_text(spans: tuple[Span, ...]) -> list[dict]:
    out = []
    for span in spans:
        for start in range(0, len(span.text), TEXT_LIMIT):
            text = {"content": _literal(span.text[start:start + TEXT_LIMIT])}
            if span.link:
                text["link"] = {"url": span.link}
            out.append({"type": "text", "text": text})
    return out[:100]


def notion_block(block: Block) -> dict:
    if block.kind == "divider":
        return {"object": "block", "type": "divider", "divider": {}}
    return {"object": "block", "type": block.kind, block.kind: {"rich_text": rich_text(block.spans)}}


def _checked(data):
    if isinstance(data, dict) and (data.get("status") == "error" or data.get("object") == "error"):
        message = str(data.get("message") or data.get("code") or "request failed")[:300]
        if data.get("code") == "object_not_found":
            message += " Share the page with your Notion integration (page menu → Connections)."
        raise IntegrationFailed(f"Notion: {message}")
    if not isinstance(data, dict):
        raise IntegrationFailed("Notion returned an unexpected response.")
    return data


def _title(page: dict) -> str:
    for prop in (page.get("properties") or {}).values():
        if isinstance(prop, dict) and prop.get("type") == "title":
            return "".join(t.get("plain_text", "") for t in prop.get("title") or [])[:200] or "Untitled"
    return "Untitled"


class Notion:
    def __init__(self, runner):
        self.runner = runner

    def call(self, tool: str, arguments: dict, *, confirmed: bool = False) -> dict:
        return _checked(self.runner.call(SERVER, tool, arguments, confirmed=confirmed))

    def whoami(self) -> str | None:
        data = self.call("API-get-self", {})
        return data.get("name") or (data.get("bot") or {}).get("workspace_name")

    def search_pages(self, query: str = "") -> list[dict]:
        arguments = {"filter": {"property": "object", "value": "page"}, "page_size": 20}
        if query.strip():
            arguments["query"] = query.strip()[:200]
        data = self.call("API-post-search", arguments)
        pages = []
        for item in data.get("results") or []:
            if not isinstance(item, dict) or item.get("object") != "page" or item.get("archived") or item.get("in_trash"):
                continue
            try:
                pages.append({"id": page_id(str(item.get("id"))), "title": _title(item),
                              "url": item.get("url") if str(item.get("url", "")).startswith("https://") else None})
            except InvalidInput:
                continue
        return pages

    def create_page(self, parent_id: str, title: str, blocks: list[Block]) -> dict:
        """Creates the page with the first blocks; returns `{id, url}`."""
        data = self.call("API-post-page", {
            "parent": {"page_id": parent_id},
            "properties": {"title": [{"type": "text", "text": {"content": _literal(title[:TEXT_LIMIT])}}]},
            "children": [notion_block(b) for b in blocks[:CHILDREN_LIMIT]],
        }, confirmed=True)
        return {"id": page_id(str(data.get("id"))), "url": data.get("url")}

    def append(self, block_id: str, blocks: list[Block]) -> None:
        self.call("API-patch-block-children", {"block_id": block_id, "children": [notion_block(b) for b in blocks]},
                  confirmed=True)
