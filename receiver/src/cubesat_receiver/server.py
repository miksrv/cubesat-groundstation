"""The page and its three addresses, on the standard library.

* ``GET /api/events`` - everything as it happens, as server-sent events
* ``GET /api/telemetry?limit=`` - the recorded rows, newest first
* ``POST /api/command`` - ``{"line": "safe"}``: transmit one allowed command

Any page in the operator's browser can reach a server on localhost, so the
transmitter takes a command only as JSON (which a foreign page may not send
without asking first) and only under a host name this server is known by.
"""

from __future__ import annotations

import json
import logging
import mimetypes
import queue
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

from cubesat_receiver.commands import RefusedError
from cubesat_receiver.radio import RadioError
from cubesat_receiver.station import Station

logger = logging.getLogger(__name__)

KEEPALIVE_SEC = 15
MAX_BODY = 1000
MAX_ROWS = 1000
LOCAL_NAMES = frozenset({"localhost", "127.0.0.1", "[::1]"})


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address: tuple[str, int], station: Station, web: Path) -> None:
        super().__init__(address, Handler)
        self.station = station
        self.web = web.resolve()
        self.local_only = address[0] in LOCAL_NAMES


class Handler(BaseHTTPRequestHandler):
    server: Server

    def do_GET(self) -> None:
        url = urlsplit(self.path)
        if not self._host_is_ours():
            return self._json(403, {"error": "unknown host name"})
        if url.path == "/api/events":
            return self._events()
        if url.path == "/api/telemetry":
            asked = parse_qs(url.query).get("limit", ["200"])[0]
            limit = min(int(asked), MAX_ROWS) if asked.isdigit() else 200
            return self._json(200, {"records": self.server.station.telemetry(limit)})
        if url.path.startswith("/api/"):
            return self._json(404, {"error": "no such address"})
        return self._file(url.path)

    def do_POST(self) -> None:
        if not self._host_is_ours():
            return self._json(403, {"error": "unknown host name"})
        if urlsplit(self.path).path != "/api/command":
            return self._json(404, {"error": "no such address"})
        if self.headers.get_content_type() != "application/json":
            return self._json(415, {"error": "a command is sent as JSON"})
        length = self.headers.get("Content-Length", "")
        if not length.isdigit() or int(length) > MAX_BODY:
            return self._json(400, {"error": "not a command"})
        try:
            line = json.loads(self.rfile.read(int(length)))["line"]
            if not isinstance(line, str):
                raise TypeError
        except (ValueError, KeyError, TypeError):
            return self._json(400, {"error": "not a command"})
        try:
            return self._json(200, {"request_id": self.server.station.command(line)})
        except RefusedError as exc:
            return self._json(403, {"error": str(exc)})
        except RadioError as exc:
            return self._json(503, {"error": str(exc)})

    def _host_is_ours(self) -> bool:
        """Against a foreign name pointed at this address (DNS rebinding)."""
        host = self.headers.get("Host", "")
        name = host.rsplit(":", 1)[0] if not host.endswith("]") else host
        return not self.server.local_only or name in LOCAL_NAMES

    def _events(self) -> None:
        events = self.server.station.listen()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            # A page dropped for falling behind reconnects and gets everything anew.
            while self.server.station.is_listening(events):
                try:
                    name, data = events.get(timeout=KEEPALIVE_SEC)
                    chunk = f"event: {name}\ndata: {json.dumps(data)}\n\n"
                except queue.Empty:
                    chunk = ": still here\n\n"
                self.wfile.write(chunk.encode())
        except OSError:
            pass
        finally:
            self.server.station.forget(events)

    def _file(self, path: str) -> None:
        file = (self.server.web / path.lstrip("/")).resolve()
        if not file.is_relative_to(self.server.web):
            return self._json(404, {"error": "no such file"})
        if file == self.server.web:
            file /= "index.html"
        if not file.is_file():
            return self._json(404, {"error": "no such file; is the page built? yarn build:radio"})
        self._body(
            200, mimetypes.guess_type(file.name)[0] or "application/octet-stream", file.read_bytes()
        )

    def _json(self, status: int, body: dict[str, Any]) -> None:
        self._body(status, "application/json", json.dumps(body).encode())

    def _body(self, status: int, kind: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: Any) -> None:
        logger.debug(format, *args)
