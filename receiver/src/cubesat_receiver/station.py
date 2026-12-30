"""The station: what was heard, what was asked, and who is watching.

One object between the radio, the database and the page. Every event reaches
the page through :meth:`Station.listen`.
"""

from __future__ import annotations

import logging
import queue
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from cubesat_receiver import beacon, commands
from cubesat_receiver.radio import Link, LinkStatus, Message, RadioError
from cubesat_receiver.store import RESUME_WITHIN_SEC, Store

logger = logging.getLogger(__name__)

Event = tuple[str, dict[str, Any]]

#: How long an answer is still matched to its command, which is also how long the
#: page waits for it. In SAFE one takes up to two minutes; a later one belongs to
#: a newer command with the same word.
ANSWER_WITHIN_SEC = 180.0
BACKLOG = 100
#: Lines the state is rebuilt from after a restart.
REPLAYED = 5000
#: A page this far behind is a tab that stopped reading.
MAX_QUEUED_EVENTS = 1000


@dataclass(frozen=True)
class Pending:
    request_id: str
    line: str
    at: float

    @property
    def verb(self) -> str:
        return self.line.split()[0]


class Station:
    def __init__(self, link: Link, store: Store, clock: Callable[[], float] = time.time) -> None:
        self._link = link
        self._store = store
        self._clock = clock
        self._lock = threading.RLock()
        self._listeners: set[queue.Queue[Event]] = set()
        self._pending: deque[Pending] = deque()
        self._requests = 0
        #: The satellite confirmed `beacon off`, so its silence means nothing.
        self._beacon_off = False
        self._state = beacon.State()
        self._heard: dict[str, Any] | None = None
        self.link_status = LinkStatus(error="The receiver is opening the Meshtastic node")
        for event in store.radio(clock() - RESUME_WITHIN_SEC, REPLAYED):
            if event["direction"] == "rx":
                fields = beacon.parse(event["text"] or "")
                if fields is not None:
                    self._remember(fields, event)

    def start(self) -> None:
        self._link.start(self._on_message, self._on_link)

    def close(self) -> None:
        self._link.close()
        self._store.close()

    # -- the page ------------------------------------------------------------

    def state(self) -> dict[str, Any]:
        return {**self._state.blocks, "heard": self._heard, "beacon_off": self._beacon_off}

    def telemetry(self, limit: int) -> list[dict[str, Any]]:
        return self._store.telemetry(limit)

    def listen(self) -> queue.Queue[Event]:
        """A new listener, already holding everything known so far."""
        with self._lock:
            events: queue.Queue[Event] = queue.Queue(MAX_QUEUED_EVENTS)
            events.put(("link", self.link_status.as_dict()))
            events.put(("state", self.state()))
            for event in self._store.radio(self._clock() - RESUME_WITHIN_SEC, BACKLOG):
                events.put(("radio", event))
            self._listeners.add(events)
            return events

    def forget(self, events: queue.Queue[Event]) -> None:
        with self._lock:
            self._listeners.discard(events)

    def is_listening(self, events: queue.Queue[Event]) -> bool:
        """False once a listener fell too far behind and was dropped."""
        return events in self._listeners

    def _publish(self, name: str, data: dict[str, Any]) -> None:
        for events in list(self._listeners):
            try:
                events.put_nowait((name, data))
            except queue.Full:
                self._listeners.discard(events)

    # -- commands ------------------------------------------------------------

    def command(self, line: str) -> str:
        """Transmit one allowed line. Raises RefusedError or RadioError."""
        line = commands.check(line)
        # The `!` declares a command, so the satellite answers even a line it
        # does not understand.
        text = f"!{line}"
        with self._lock:
            now = self._clock()
            self._requests += 1
            request_id = f"radio-{int(now)}-{self._requests}"
            pending = Pending(request_id, line, now)
            self._pending.append(pending)
        # Outside the lock: a node that is busy or just unplugged can hold this
        # for a long time, and the receiver must go on listening meanwhile.
        failure: RadioError | None = None
        try:
            self._link.send(text)
        except RadioError as exc:
            failure = exc
        with self._lock:
            self._record(
                {
                    "timestamp": now,
                    "direction": "tx",
                    "kind": "command",
                    "text": text,
                    "bytes": len(text.encode()),
                    "sent": failure is None,
                }
            )
            if failure is not None:
                if pending in self._pending:
                    self._pending.remove(pending)
                raise failure
            self._publish("command", {"timestamp": now, "line": line, "request_id": request_id})
            if line == "restart comms":
                # COMMS is what answers, and the restart takes its answer with it.
                self._pending.remove(pending)
                self._result(pending, "accepted", "sent; COMMS restarts, so no answer comes", now)
        return request_id

    def _settle(self, fields: dict[str, str], at: float) -> None:
        verb = fields.get("re")
        if verb is None:
            return
        while self._pending and at - self._pending[0].at > ANSWER_WITHIN_SEC:
            self._pending.popleft()
        # `?` is the answer to a line the satellite could not read, whichever.
        matches = [p for p in self._pending if verb in (p.verb, "?")]
        if not matches:
            return
        # `re=` names the word alone, so of two profiles the answer's own decides.
        shown = [p for p in matches if p.line == f"profile {fields.get('pr', '').lower()}"]
        match = (shown or matches)[0]
        if verb in commands.QUERIES:
            # The satellite answers only the newest of several questions, so the
            # ones before it are over. One asked after it is still to come.
            match = matches[-1]
            asked = list(self._pending)
            for older in asked[: asked.index(match)]:
                if older.verb == verb:
                    self._pending.remove(older)
                    self._result(older, *commands.outcome(older.line, fields), at)
                elif older.verb in commands.QUERIES:
                    self._pending.remove(older)
                    self._result(older, "failed", "replaced by a newer question", at)
        self._pending.remove(match)
        status, message = commands.outcome(match.line, fields)
        if match.verb == "beacon" and status in ("done", "accepted"):
            self._beacon_off = match.line == "beacon off"
        self._result(match, status, message, at)

    def _result(self, pending: Pending, status: str, message: str, at: float) -> None:
        self._publish(
            "result",
            {
                "timestamp": at,
                "request_id": pending.request_id,
                "command": pending.line,
                "service": "comms",
                "status": status,
                "message": message,
            },
        )

    # -- the radio -----------------------------------------------------------

    def _on_link(self, status: LinkStatus) -> None:
        with self._lock:
            self.link_status = status
            self._publish("link", status.as_dict())

    def _on_message(self, message: Message) -> None:
        fields = beacon.parse(message.text)
        with self._lock:
            if fields is not None and self._store.heard_before(message.text, message.at):
                return
            event = {
                "timestamp": message.at,
                "direction": "rx",
                "kind": None if fields is None else _kind(fields),
                "text": message.text,
                "bytes": len(message.text.encode()),
                "sender": message.sender,
                "snr": message.snr,
                "rssi": message.rssi,
                "hops": message.hops,
                "sent": None,
            }
            self._record(event, fields)
            if fields is not None:
                self._remember(fields, event)
                self._settle(fields, message.at)
                self._publish("state", self.state())

    def _record(self, event: dict[str, Any], fields: dict[str, str] | None = None) -> None:
        self._publish("radio", {**event, "id": self._store.add_radio(event, fields)})

    def _remember(self, fields: dict[str, str], event: dict[str, Any]) -> None:
        before = self._state.blocks.get("obc", {}).get("profile")
        if "re" not in fields or fields.get("pr", before) != before:
            # A scheduled beacon, or a profile, which starts with its own setting.
            self._beacon_off = False
        self._state.apply(fields, event["timestamp"])
        self._heard = {
            "at": event["timestamp"],
            **{key: event.get(key) for key in ("sender", "snr", "rssi", "hops")},
        }


def _kind(fields: dict[str, str]) -> str:
    return "down" if fields.get("down") == "1" else "ack" if "re" in fields else "beacon"
