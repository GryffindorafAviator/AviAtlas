"""MCP client over stdio, usable from the synchronous services.

Each server gets one background event loop and one long-lived session: the process starts on
first use (or a health check), is reused for later calls, and is restarted on the next call
after it exits. Calls wait at most the server's timeout; a timed-out call is cancelled.
A failed call is never retried automatically, so a write is not repeated.
"""
from __future__ import annotations
import asyncio
from dataclasses import dataclass
import logging
import threading

from aviatlas.integrations.config import ServerConfig

logger = logging.getLogger(__name__)
CONNECT_TIMEOUT = 60.0  # first start may download the server package


class MCPError(RuntimeError):
    pass


class MCPTimeout(MCPError):
    pass


@dataclass(frozen=True)
class ToolInfo:
    name: str
    description: str
    input_schema: dict


def _leaf(exc: BaseException) -> BaseException:
    while isinstance(exc, BaseExceptionGroup) and exc.exceptions:
        exc = exc.exceptions[0]
    return exc


class MCPClient:
    def __init__(self, config: ServerConfig):
        self.config = config
        self.state = "disconnected"  # connecting, connected, failed
        self.error: str | None = None
        self.tools: dict[str, ToolInfo] = {}
        self.server_name: str | None = None
        self._lock = threading.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._session = None
        self._stop: asyncio.Event | None = None
        self._task: asyncio.Task | None = None

    # -- lifecycle -----------------------------------------------------------------------
    def _ensure_loop(self) -> asyncio.AbstractEventLoop:
        if self._loop is None:
            self._loop = asyncio.new_event_loop()
            threading.Thread(target=self._loop.run_forever, name=f"mcp-{self.config.name}", daemon=True).start()
        return self._loop

    def connect(self, timeout: float = CONNECT_TIMEOUT) -> None:
        with self._lock:
            if self._session is not None and self._task is not None and not self._task.done():
                return
            self.state, self.error = "connecting", None
            future = asyncio.run_coroutine_threadsafe(self._open(), self._ensure_loop())
            try:
                future.result(timeout)
            except TimeoutError as exc:
                future.cancel()
                self._fail("The server did not start in time.")
                raise MCPTimeout(self.error) from exc
            except Exception as exc:  # noqa: BLE001 - startup failures are reported, not raised raw
                self._fail(f"Could not start the server: {_leaf(exc)}")
                raise MCPError(self.error) from exc
            self.state = "connected"

    def _fail(self, message: str) -> None:
        self.state, self.error, self._session = "failed", message[:300], None

    async def _open(self) -> None:
        ready = asyncio.get_running_loop().create_future()
        self._stop = asyncio.Event()
        self._task = asyncio.create_task(self._serve(ready))
        await ready

    async def _serve(self, ready: asyncio.Future) -> None:
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client
        params = StdioServerParameters(command=self.config.command, args=list(self.config.args), env=self.config.env())
        try:
            async with stdio_client(params) as (read, write):
                async with ClientSession(read, write) as session:
                    init = await session.initialize()
                    tools, cursor = [], None
                    while True:
                        page = await session.list_tools(cursor=cursor) if cursor else await session.list_tools()
                        tools.extend(page.tools)
                        cursor = getattr(page, "next_cursor", None)
                        if not cursor:
                            break
                    self.server_name = getattr(init.server_info, "name", None)
                    self.tools = {t.name: ToolInfo(t.name, t.description or "", dict(t.input_schema or {})) for t in tools}
                    self._session = session
                    ready.set_result(None)
                    await self._stop.wait()
        except BaseException as exc:  # noqa: BLE001
            if not ready.done():
                ready.set_exception(_leaf(exc) if isinstance(exc, Exception) else exc)
            elif not isinstance(exc, asyncio.CancelledError):
                logger.warning("MCP server %s stopped: %s", self.config.name, _leaf(exc))
                self._fail(f"The server stopped: {_leaf(exc)}")
            if isinstance(exc, asyncio.CancelledError):
                raise
        finally:
            self._session = None
            if self.state == "connected":
                self.state = "disconnected"

    def close(self, timeout: float = 5.0) -> None:
        with self._lock:
            loop, stop, task = self._loop, self._stop, self._task
            if loop is None:
                return
            if stop is not None and task is not None and not task.done():
                loop.call_soon_threadsafe(stop.set)
                try:
                    asyncio.run_coroutine_threadsafe(asyncio.wait_for(asyncio.shield(task), timeout), loop).result(timeout + 1)
                except Exception:  # noqa: BLE001 - shutting down
                    task.cancel()
            loop.call_soon_threadsafe(loop.stop)
            self._loop, self._session, self._task = None, None, None
            self.state = "disconnected"

    # -- calls ---------------------------------------------------------------------------
    def call(self, tool: str, arguments: dict, timeout: float | None = None):
        """The tool's result object (`content`, `structured_content`, `is_error`)."""
        timeout = timeout or self.config.timeout_seconds
        self.connect()
        session = self._session
        if session is None:
            raise MCPError(self.error or "The server is not connected.")
        future = asyncio.run_coroutine_threadsafe(
            session.call_tool(tool, arguments, read_timeout_seconds=timeout), self._loop)
        try:
            return future.result(timeout + 1)
        except TimeoutError as exc:
            future.cancel()
            raise MCPTimeout(f"{tool} did not finish within {timeout:g} s.") from exc
        except Exception as exc:  # noqa: BLE001
            leaf = _leaf(exc)
            if "timed out" in str(leaf).lower():
                raise MCPTimeout(f"{tool} did not finish within {timeout:g} s.") from exc
            raise MCPError(str(leaf)[:300] or type(leaf).__name__) from exc
