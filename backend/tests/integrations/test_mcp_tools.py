"""MCP configuration, the controlled tool runner and the stdio client, against a local fake server."""
import json
import sys
from pathlib import Path

import pytest

from aviatlas.integrations.config import ServerConfig, load_servers
from aviatlas.integrations.notion import Notion, notion_block, rich_text
from aviatlas.integrations.document import Block, Span
from aviatlas.integrations.tools import ToolRunner
from aviatlas.services.errors import (
    ConfirmationRequired, IntegrationFailed, IntegrationTimeout, IntegrationUnavailable, InvalidInput, ToolNotAllowed,
)
from aviatlas.storage.integration_repository import SQLiteIntegrationRepository
from aviatlas.storage.sqlite_repository import SQLiteDocumentRepository

SERVER = Path(__file__).with_name("fake_notion_server.py")


def fake_config(**overrides) -> ServerConfig:
    values = dict(name="notion", label="Notion", command=sys.executable, args=(str(SERVER),),
                  env_refs={"NOTION_TOKEN": "TEST_NOTION_TOKEN", "FAKE_NOTION_STATE": "FAKE_NOTION_STATE"},
                  allowed_tools=frozenset({"API-get-self", "API-post-search", "API-post-page",
                                           "API-patch-block-children", "slow"}),
                  write_tools=frozenset({"API-post-page", "API-patch-block-children"}), timeout_seconds=2)
    return ServerConfig(**{**values, **overrides})


@pytest.fixture
def runner(tmp_path, monkeypatch):
    monkeypatch.setenv("TEST_NOTION_TOKEN", "secret-token")
    monkeypatch.setenv("FAKE_NOTION_STATE", str(tmp_path / "notion.json"))
    audit = SQLiteIntegrationRepository(SQLiteDocumentRepository(tmp_path / "documents.sqlite3"))
    runner = ToolRunner({"notion": fake_config()}, audit)
    yield runner
    runner.close()


def test_configuration_keeps_secrets_in_the_environment(tmp_path, monkeypatch):
    monkeypatch.delenv("NOTION_TOKEN", raising=False)
    servers = load_servers(None)
    assert servers["notion"].missing() == ["NOTION_TOKEN"] and "@2.6.1" in servers["notion"].args[1]
    config = tmp_path / "mcp.json"
    config.write_text(json.dumps({"servers": {"zotero": {"command": "zotero-mcp", "env": {"KEY": "abc123"}}}}))
    with pytest.raises(ValueError, match="references"):
        load_servers(config)
    config.write_text(json.dumps({"servers": {"zotero": {"command": "zotero-mcp", "env": {"KEY": "${ZOTERO_KEY}"},
                                                         "allowed_tools": ["search"], "write_tools": ["add"]}}}))
    with pytest.raises(ValueError, match="write_tools"):
        load_servers(config)
    config.write_text(json.dumps({"servers": {"zotero": {"command": "zotero-mcp", "env": {"KEY": "${ZOTERO_KEY}"}}}}))
    monkeypatch.setenv("ZOTERO_KEY", "k")
    assert load_servers(config)["zotero"].env() == {"KEY": "k"}


def test_unconfigured_server_says_what_to_set(tmp_path, monkeypatch):
    monkeypatch.delenv("TEST_NOTION_TOKEN", raising=False)
    audit = SQLiteIntegrationRepository(SQLiteDocumentRepository(tmp_path / "documents.sqlite3"))
    runner = ToolRunner({"notion": fake_config()}, audit)
    assert runner.status("notion").state == "not_configured"
    with pytest.raises(IntegrationUnavailable, match="TEST_NOTION_TOKEN"):
        runner.call("notion", "API-get-self", {})
    assert audit.events()[0][0]["status"] == "unavailable"


def test_policy_validation_timeout_and_audit(runner):
    audit = runner.audit
    with pytest.raises(ToolNotAllowed):
        runner.call("notion", "API-delete-a-block", {"block_id": "x"})
    with pytest.raises(ConfirmationRequired):
        runner.call("notion", "API-post-page", {"parent": {}, "properties": {}})
    assert runner.status("notion").state == "disconnected"  # nothing was started for denied calls
    with pytest.raises(InvalidInput, match="page_size"):
        runner.call("notion", "API-post-search", {"page_size": "many"})
    assert runner.status("notion").state == "connected"
    tools = {t["name"]: t for t in runner.tools("notion")}
    assert tools["API-delete-a-block"] == {**tools["API-delete-a-block"], "allowed": False, "write": False}
    assert tools["API-post-page"]["write"] is True
    with pytest.raises(IntegrationTimeout):
        runner.call("notion", "slow", {"seconds": 5})
    assert runner.call("notion", "API-get-self", {})["name"] == "AviAtlas test"  # still usable
    events, total = audit.events()
    statuses = [e["status"] for e in reversed(events)]
    assert statuses == ["denied", "denied", "invalid", "timeout", "ok"] and total == 5
    assert all(len(e["arguments_sha256"]) == 64 for e in events)
    assert "secret" not in json.dumps(events)


def test_server_restarts_after_it_exits(runner):
    assert runner.call("notion", "API-get-self", {})["name"]
    runner.clients["notion"].close()
    assert runner.call("notion", "API-get-self", {})["name"]


def test_unstartable_server_is_reported(tmp_path, monkeypatch):
    monkeypatch.setenv("TEST_NOTION_TOKEN", "t")
    monkeypatch.setenv("FAKE_NOTION_STATE", str(tmp_path / "notion.json"))
    audit = SQLiteIntegrationRepository(SQLiteDocumentRepository(tmp_path / "documents.sqlite3"))
    runner = ToolRunner({"notion": fake_config(command=str(tmp_path / "missing-binary"))}, audit)
    with pytest.raises(IntegrationUnavailable, match="Could not start"):
        runner.check("notion")
    assert runner.status("notion").state == "failed"


def test_notion_adapter(runner, monkeypatch):
    notion = Notion(runner)
    assert notion.whoami() == "AviAtlas test"
    assert notion.search_pages("reading") == [{"id": "1c2f0e3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a", "title": "Reading notes",
                                               "url": "https://www.notion.so/Reading-1c2f"}]
    monkeypatch.setenv("TEST_NOTION_TOKEN", "wrong")
    runner.clients["notion"].close()
    with pytest.raises(IntegrationFailed, match="token is invalid"):
        notion.whoami()


def test_text_that_looks_like_json_is_sent_as_text():
    assert rich_text((Span("[1]"),))[0]["text"]["content"] == "[1]​"
    assert rich_text((Span("[1] Paper"),))[0]["text"]["content"] == "[1] Paper"
    long = rich_text((Span("x" * 4500, "https://example.org"),))
    assert [len(r["text"]["content"]) for r in long] == [2000, 2000, 500] and long[0]["text"]["link"]
    assert notion_block(Block("divider")) == {"object": "block", "type": "divider", "divider": {}}
