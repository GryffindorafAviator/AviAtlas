"""Controlled tool execution: every external tool call goes through `ToolRunner.call`.

Checks, in order: the server is registered and configured, the tool is allowed, a write is
confirmed, the server provides the tool, and the arguments match the tool's input schema.
Then the call runs with the server's timeout and is written to the audit log (tool, outcome,
duration, argument digest; not the content).

Tool descriptions and results come from outside and are treated as data: they are shown or
parsed, never passed to a model as instructions. Tools are only invoked by explicit user
actions; there is no model-directed tool selection yet.
"""
from __future__ import annotations
import hashlib
import json
from dataclasses import dataclass
from time import perf_counter

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError

from aviatlas.integrations.config import ServerConfig
from aviatlas.integrations.mcp_client import MCPClient, MCPError, MCPTimeout
from aviatlas.services.errors import (
    ConfirmationRequired, IntegrationFailed, IntegrationNotFound, IntegrationTimeout, IntegrationUnavailable,
    InvalidInput, ToolNotAllowed,
)

ERROR_LENGTH = 300


@dataclass
class ServerStatus:
    name: str
    label: str
    configured: bool
    state: str
    error: str | None
    missing: list[str]
    tool_count: int
    server_name: str | None = None


def digest(arguments: dict) -> str:
    return hashlib.sha256(json.dumps(arguments, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()


def result_text(result) -> str:
    return "\n".join(getattr(c, "text", "") for c in (result.content or []) if getattr(c, "type", "") == "text")


def result_data(result):
    """Structured content, else the text content parsed as JSON, else the text."""
    if getattr(result, "structured_content", None) is not None:
        return result.structured_content
    text = result_text(result)
    try:
        return json.loads(text)
    except ValueError:
        return text


class ToolRunner:
    def __init__(self, servers: dict[str, ServerConfig], audit, client_factory=MCPClient):
        self.servers, self.audit = servers, audit
        self.clients = {name: client_factory(config) for name, config in servers.items()}

    def _config(self, server: str) -> ServerConfig:
        if server not in self.servers:
            raise IntegrationNotFound("Integration not found.")
        return self.servers[server]

    def status(self, server: str) -> ServerStatus:
        config, client = self._config(server), self.clients[server]
        missing = config.missing()
        return ServerStatus(config.name, config.label, not missing, client.state if not missing else "not_configured",
                            client.error, missing, len(client.tools), client.server_name)

    def statuses(self) -> list[ServerStatus]:
        return [self.status(name) for name in self.servers]

    def _connect(self, server: str) -> MCPClient:
        config, client = self._config(server), self.clients[server]
        if config.missing():
            raise IntegrationUnavailable(f"{config.label} is not set up: add {', '.join(config.missing())} to backend/.env.")
        try:
            client.connect()
        except MCPTimeout as exc:
            raise IntegrationTimeout(str(exc)) from exc
        except MCPError as exc:
            raise IntegrationUnavailable(str(exc)) from exc
        return client

    def check(self, server: str) -> ServerStatus:
        """Start the server if needed and list its tools."""
        self._connect(server)
        return self.status(server)

    def tools(self, server: str) -> list[dict]:
        config, client = self._config(server), self._connect(server)
        return [{"name": t.name, "description": t.description[:500], "allowed": t.name in config.allowed_tools,
                 "write": t.name in config.write_tools} for t in client.tools.values()]

    def call(self, server: str, tool: str, arguments: dict, *, confirmed: bool = False):
        config = self._config(server)
        write = tool in config.write_tools
        args_digest = digest(arguments)

        def record(status: str, started: float | None = None, error: str | None = None):
            duration = round((perf_counter() - started) * 1000) if started is not None else None
            self.audit.record_event(server, tool, write, status, duration, args_digest, error and error[:ERROR_LENGTH])

        if tool not in config.allowed_tools:
            record("denied", error="tool not allowed")
            raise ToolNotAllowed(f"{tool} is not allowed for {config.label}.")
        if write and not confirmed:
            record("denied", error="confirmation required")
            raise ConfirmationRequired(f"{tool} changes data in {config.label} and needs confirmation.")
        try:
            client = self._connect(server)
        except (IntegrationUnavailable, IntegrationTimeout) as exc:
            record("unavailable", error=str(exc))
            raise
        info = client.tools.get(tool)
        if info is None:
            record("unavailable", error="tool not provided")
            raise IntegrationUnavailable(f"{config.label} does not provide {tool}.")
        try:
            errors = sorted(Draft202012Validator(info.input_schema).iter_errors(arguments), key=lambda e: list(e.path))
        except SchemaError:
            errors = []  # an invalid schema from the server cannot be checked; the server validates
        if errors:
            where = ".".join(str(p) for p in errors[0].path) or "arguments"
            record("invalid", error=f"{where}: {errors[0].message}")
            raise InvalidInput(f"Invalid arguments for {tool}: {where}: {errors[0].message[:200]}")
        started = perf_counter()
        try:
            result = client.call(tool, arguments)
        except MCPTimeout as exc:
            record("timeout", started, str(exc))
            raise IntegrationTimeout(str(exc)) from exc
        except MCPError as exc:
            record("error", started, str(exc))
            raise IntegrationFailed(f"{config.label}: {exc}") from exc
        if getattr(result, "is_error", False):
            message = result_text(result)[:ERROR_LENGTH] or "the call failed"
            record("error", started, message)
            raise IntegrationFailed(f"{config.label}: {message}")
        record("ok", started)
        return result_data(result)

    def close(self) -> None:
        for client in self.clients.values():
            client.close()
