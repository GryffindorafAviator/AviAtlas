"""A stdio MCP server with Notion's tool names, for tests. State is kept in the JSON file named by
FAKE_NOTION_STATE so the test can inspect what was written; `fail_append` makes the next append fail
the way the real server reports API errors (an ordinary result with status "error")."""
import json
import os
import time
import uuid
from pathlib import Path

from mcp.server import MCPServer

STATE = Path(os.environ["FAKE_NOTION_STATE"])
server = MCPServer("fake-notion")


def load() -> dict:
    return json.loads(STATE.read_text()) if STATE.exists() else {"pages": {}, "fail_append": 0}


def store(state: dict) -> None:
    STATE.write_text(json.dumps(state))


@server.tool(name="API-get-self", structured_output=False)
def get_self() -> str:
    if os.environ.get("NOTION_TOKEN") != "secret-token":
        return json.dumps({"status": "error", "object": "error", "code": "unauthorized", "message": "API token is invalid."})
    return json.dumps({"object": "user", "name": "AviAtlas test", "bot": {"workspace_name": "Test"}})


@server.tool(name="API-post-search", structured_output=False)
def post_search(query: str = "", filter: dict | None = None, page_size: int = 20) -> str:
    pages = [{"object": "page", "id": "1c2f0e3a4b5c4d6e8f9a0b1c2d3e4f5a", "url": "https://www.notion.so/Reading-1c2f",
              "properties": {"title": {"type": "title", "title": [{"plain_text": "Reading notes"}]}}},
             {"object": "page", "id": "not-an-id", "properties": {}},
             {"object": "page", "id": "2c2f0e3a4b5c4d6e8f9a0b1c2d3e4f5a", "archived": True, "properties": {}}]
    return json.dumps({"object": "list", "results": [p for p in pages if query.lower() in json.dumps(p).lower()]})


@server.tool(name="API-post-page", structured_output=False)
def post_page(parent: dict, properties: dict, children: list | None = None) -> str:
    state = load()
    page = str(uuid.uuid4())
    state["pages"][page] = {"parent": parent, "properties": properties, "children": children or []}
    store(state)
    return json.dumps({"object": "page", "id": page, "url": f"https://www.notion.so/{page.replace('-', '')}"})


@server.tool(name="API-patch-block-children", structured_output=False)
def patch_block_children(block_id: str, children: list) -> str:
    state = load()
    if state.get("fail_append"):
        state["fail_append"] -= 1
        store(state)
        return json.dumps({"status": "error", "object": "error", "code": "rate_limited", "message": "Slow down."})
    state["pages"][block_id]["children"] += children
    store(state)
    return json.dumps({"object": "list", "results": []})


@server.tool(name="API-delete-a-block", structured_output=False)
def delete_block(block_id: str) -> str:
    return json.dumps({"deleted": block_id})


@server.tool(name="slow", structured_output=False)
def slow(seconds: float = 5) -> str:
    time.sleep(seconds)
    return "done"


if __name__ == "__main__":
    server.run("stdio")
