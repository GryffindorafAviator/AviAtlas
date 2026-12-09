"""MCP server registrations, read from server-side configuration only.

Servers are started as local processes, so they can only be registered in configuration on
the server, never through the API. Credentials stay in the environment (backend/.env):
a registration names the variables it passes (`"env": {"NOTION_TOKEN": "${NOTION_TOKEN}"}`)
and literal values are rejected. The child process receives these variables plus a safe
default set (PATH, HOME…), not the backend's other secrets.

Notion is built in and enabled when NOTION_TOKEN is set. More servers can be added with a JSON
file named by AVIATLAS_MCP_CONFIG:

    {"servers": {"name": {"label": "…", "command": "npx", "args": […], "env": {"KEY": "${VAR}"},
                          "allowed_tools": […], "write_tools": […], "timeout_seconds": 30}}}

Only `allowed_tools` can be called; `write_tools` change external data and need confirmation.
"""
from __future__ import annotations
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re

NOTION_PACKAGE = "@notionhq/notion-mcp-server@2.6.1"  # pinned: an update is a reviewed change
NOTION_READ = ("API-get-self", "API-post-search", "API-retrieve-a-page")
NOTION_WRITE = ("API-post-page", "API-patch-block-children")
_REFERENCE = re.compile(r"\$\{([A-Z][A-Z0-9_]*)\}")
_NAME = re.compile(r"[a-z][a-z0-9_-]{0,31}")


@dataclass(frozen=True)
class ServerConfig:
    name: str
    label: str
    command: str
    args: tuple[str, ...] = ()
    env_refs: dict[str, str] = field(default_factory=dict)  # child variable -> backend variable
    allowed_tools: frozenset[str] = frozenset()
    write_tools: frozenset[str] = frozenset()
    timeout_seconds: float = 30.0

    def env(self) -> dict[str, str]:
        return {key: os.environ.get(var, "") for key, var in self.env_refs.items()}

    def missing(self) -> list[str]:
        """Backend variables the server needs that are not set."""
        return [var for var in self.env_refs.values() if not os.environ.get(var)]


def notion() -> ServerConfig:
    return ServerConfig(
        name="notion", label="Notion", command="npx", args=("-y", NOTION_PACKAGE),
        env_refs={"NOTION_TOKEN": "NOTION_TOKEN"},
        allowed_tools=frozenset(NOTION_READ + NOTION_WRITE), write_tools=frozenset(NOTION_WRITE),
        timeout_seconds=float(os.getenv("NOTION_TIMEOUT_SECONDS") or 30))


def _parse(name: str, raw: dict) -> ServerConfig:
    if not _NAME.fullmatch(name):
        raise ValueError(f"MCP server name {name!r}: use lowercase letters, digits, '-' or '_'.")
    env_refs = {}
    for key, value in (raw.get("env") or {}).items():
        match = _REFERENCE.fullmatch(str(value))
        if not match:
            raise ValueError(f"MCP server {name!r}: env values must be ${{VARIABLE}} references, not literal values.")
        env_refs[key] = match.group(1)
    allowed = frozenset(raw.get("allowed_tools") or ())
    writes = frozenset(raw.get("write_tools") or ())
    if not writes <= allowed:
        raise ValueError(f"MCP server {name!r}: write_tools must also be in allowed_tools.")
    if not isinstance(raw.get("command"), str) or not raw["command"]:
        raise ValueError(f"MCP server {name!r}: command is required.")
    return ServerConfig(name=name, label=str(raw.get("label") or name), command=raw["command"],
                        args=tuple(str(a) for a in raw.get("args") or ()), env_refs=env_refs,
                        allowed_tools=allowed, write_tools=writes,
                        timeout_seconds=float(raw.get("timeout_seconds") or 30))


def load_servers(path: str | Path | None = None) -> dict[str, ServerConfig]:
    """Built-in Notion (always listed, so the UI can say it needs a token) plus configured servers."""
    servers = {"notion": notion()}
    path = path or os.getenv("AVIATLAS_MCP_CONFIG")
    if path:
        data = json.loads(Path(path).read_text())
        for name, raw in (data.get("servers") or {}).items():
            servers[name] = _parse(name, raw)
    return servers
