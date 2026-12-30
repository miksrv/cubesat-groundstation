"""The Meshtastic node on this computer's USB port.

Meshtastic does the framing, the retries and the encryption. This file opens the
node, finds the satellite's channel, hands over what arrives on it and sends
what it is given. It reopens a node that was unplugged for as long as the
receiver runs.

**The channel is found by its name, never by a number.** Channel numbers are
local to a node: the satellite's private channel is 1 on the satellite and may
be 2 here, and a command sent on the wrong number goes out in public. A node
without the channel is not used at all.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass
from typing import Any, Protocol

logger = logging.getLogger(__name__)

DEFAULT_CHANNEL = "CubeSat"
#: What a Meshtastic text message carries.
MAX_MESSAGE_BYTES = 240
RETRY_SEC = 5.0
#: How long a message waits for the one before it to leave.
BUSY_SEC = 5.0
OPEN_TIMEOUT_SEC = 60
#: A node may stamp a message with its own clock. One further off than this is a
#: node that has not been told the time.
MAX_QUEUED_SEC = 86400
BROADCAST = 0xFFFFFFFF


class RadioError(RuntimeError):
    """Nothing was transmitted. The message is for the operator."""


@dataclass(frozen=True)
class Message:
    text: str
    at: float
    sender: str | None = None
    snr: float | None = None
    rssi: float | None = None
    hops: int | None = None


@dataclass(frozen=True)
class LinkStatus:
    """This station's own end of the link. Says nothing about the satellite."""

    connected: bool = False
    node: str | None = None
    region: str | None = None
    channel: str | None = None
    error: str | None = None
    simulated: bool = False

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


OnMessage = Callable[[Message], None]
OnLink = Callable[[LinkStatus], None]


class Link(Protocol):
    def start(self, on_message: OnMessage, on_link: OnLink) -> None: ...

    def send(self, text: str) -> None: ...

    def close(self) -> None: ...


class MeshtasticLink:
    def __init__(self, port: str | None = None, channel: str = DEFAULT_CHANNEL) -> None:
        self._port = port
        self._channel = channel
        self._index: int | None = None
        self._interface: Any = None
        self._sending = threading.Lock()
        self._closing = threading.Event()
        self._thread: threading.Thread | None = None
        self._on_message: OnMessage = lambda message: None
        self._on_link: OnLink = lambda status: None

    def start(self, on_message: OnMessage, on_link: OnLink) -> None:
        from pubsub import pub

        self._on_message, self._on_link = on_message, on_link
        # Before the node is open: it hands over what it heard meanwhile at once.
        pub.subscribe(self._received, "meshtastic.receive.text")
        self._thread = threading.Thread(target=self._run, name="radio", daemon=True)
        self._thread.start()

    def send(self, text: str) -> None:
        interface, index = self._interface, self._index
        if interface is None or index is None:
            raise RadioError("the Meshtastic node is not connected; nothing was sent")
        if len(text.encode()) > MAX_MESSAGE_BYTES:
            raise RadioError(f"longer than {MAX_MESSAGE_BYTES} bytes; nothing was sent")
        sending = self._sending
        if not sending.acquire(timeout=BUSY_SEC):
            raise RadioError("the Meshtastic node is still busy with the last message")
        try:
            interface.sendText(text, channelIndex=index)
        except Exception as exc:
            raise RadioError(f"the Meshtastic node did not take the message: {exc}") from exc
        finally:
            sending.release()

    def close(self) -> None:
        self._closing.set()
        if self._thread is not None:
            self._thread.join(timeout=5)

    # -- the connection ------------------------------------------------------

    def _run(self) -> None:
        last_error: str | None = None
        while not self._closing.is_set():
            try:
                self._open()
                last_error = None
                while self._interface.isConnected.is_set() and not self._closing.wait(1):
                    pass
                error = "the Meshtastic node was disconnected"
            except Exception as exc:
                error = str(exc) or type(exc).__name__
            self._drop()
            if self._closing.is_set():
                return
            if error != last_error:
                logger.warning("%s; trying again every %.0f s", error, RETRY_SEC)
                last_error = error
            self._on_link(LinkStatus(channel=self._channel, error=error))
            self._closing.wait(RETRY_SEC)

    def _open(self) -> None:
        from meshtastic.serial_interface import SerialInterface

        interface = SerialInterface(self._port or _only_port(), timeout=OPEN_TIMEOUT_SEC)
        self._interface = interface
        # A new one: a message stuck in an unplugged node keeps the old one.
        self._sending = threading.Lock()
        index = channel_index(interface, self._channel)
        if index is None:
            raise RadioError(f"the node has no channel named {self._channel!r}; add it by its URL")
        # Set last: until it is known, nothing is taken for the satellite's.
        self._index = index
        status = LinkStatus(True, _node_id(interface), _region(interface), self._channel)
        logger.info("node %s is open, channel %r is number %d", status.node, self._channel, index)
        self._on_link(status)

    def _drop(self) -> None:
        interface, self._interface, self._index = self._interface, None, None
        if interface is not None:
            try:
                interface.close()
            except Exception:
                logger.debug("closing the node failed", exc_info=True)

    def _received(self, packet: Any = None, interface: Any = None) -> None:
        """On the library's thread, which must survive anything in a packet."""
        try:
            # The key is absent on the primary channel: protobuf omits a zero.
            index = self._index
            if index is None:
                index = channel_index(interface, self._channel)
            # A direct message presents as channel 0, whatever channel that is
            # here, so only what was said to everybody is taken.
            if index is None or packet.get("channel", 0) != index or packet.get("to") != BROADCAST:
                return
            message = to_message(packet, time.time())
            if message is not None:
                self._on_message(message)
        except Exception:
            logger.exception("unreadable packet")


def to_message(packet: dict[str, Any], now: float) -> Message | None:
    text = (packet.get("decoded") or {}).get("text")
    if not isinstance(text, str):
        return None
    received = packet.get("rxTime")
    queued = isinstance(received, (int, float)) and now - MAX_QUEUED_SEC < received <= now
    # An absent limit is a zero, which protobuf omits: the last relay was used.
    start, limit = packet.get("hopStart"), packet.get("hopLimit", 0)
    hops = start - limit if isinstance(start, int) and isinstance(limit, int) else None
    return Message(
        text=text,
        at=float(received) if queued and received is not None else now,
        sender=packet.get("fromId"),
        snr=packet.get("rxSnr"),
        rssi=packet.get("rxRssi"),
        hops=hops if hops is not None and 0 <= hops <= 7 else None,
    )


def channel_index(interface: Any, name: str) -> int | None:
    for channel in interface.localNode.channels or []:
        # Role 0 is DISABLED: a deleted channel keeps its slot.
        if channel.role and channel.settings.name == name:
            return int(channel.index)
    return None


def _only_port() -> str:
    """The library would end the whole process where there are two."""
    from meshtastic.util import findPorts

    ports = findPorts(True)
    if len(ports) == 1:
        return str(ports[0])
    if not ports:
        raise RadioError("no Meshtastic node found on USB")
    raise RadioError(f"several serial devices found, choose one with --port: {', '.join(ports)}")


def _node_id(interface: Any) -> str | None:
    try:
        return str(interface.getMyNodeInfo()["user"]["id"])
    except (KeyError, TypeError):
        return None


def _region(interface: Any) -> str | None:
    try:
        lora = interface.localNode.localConfig.lora
        field = lora.DESCRIPTOR.fields_by_name["region"]
        return str(field.enum_type.values_by_number[lora.region].name)
    except (AttributeError, KeyError):
        return None
