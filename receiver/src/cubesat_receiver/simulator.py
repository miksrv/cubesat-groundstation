"""A pretend satellite on the radio, for trying the field dashboard at a desk.

`cubesat-receiver --simulate` walks it around the project's stand-in location,
beacons every 10 s instead of every 60, and answers commands. Its recording is
kept in memory, so it never mixes with a real one.
"""

from __future__ import annotations

import math
import threading
import time

from cubesat_receiver.radio import LinkStatus, Message, OnLink, OnMessage

BEACON_SEC = 10.0
ANSWER_SEC = 3.0
START = (51.7727, 55.0988)


class SimulatedLink:
    def __init__(self, beacon_sec: float = BEACON_SEC, answer_sec: float = ANSWER_SEC) -> None:
        self._beacon_sec = beacon_sec
        self._answer_sec = answer_sec
        self._stop = threading.Event()
        self._started = time.time()
        self._state, self._profile, self._beacon = "NOMINAL", "FLIGHT", True
        self._on_message: OnMessage = lambda message: None

    def start(self, on_message: OnMessage, on_link: OnLink) -> None:
        self._on_message = on_message
        on_link(LinkStatus(True, "!51a7e000", None, "CubeSat", simulated=True))
        threading.Thread(target=self._run, name="simulator", daemon=True).start()

    def close(self) -> None:
        self._stop.set()

    def send(self, text: str) -> None:
        verb, _, argument = text.removeprefix("!").partition(" ")
        answer = threading.Timer(self._answer_sec, self._obey, (verb, argument))
        answer.daemon = True
        answer.start()

    def _run(self) -> None:
        while not self._stop.is_set():
            if self._beacon:
                self._say("")
            self._stop.wait(self._beacon_sec)

    def _obey(self, verb: str, argument: str) -> None:
        extra = ""
        if verb == "safe":
            self._state = "SAFE"
        elif verb == "recover":
            self._state = "NOMINAL"
        elif verb == "profile":
            self._profile = argument.upper()
            self._beacon = self._profile == "FLIGHT"
        elif verb == "beacon":
            self._beacon = argument == "on"
        elif verb == "photo":
            extra = " ok=1 kb=485 seq=7"
        elif verb == "sys":
            up = (time.time() - self._started) / 3600
            extra = f" cpu=12 ram=31 disk=44 up={up + 1.5:.1f}h tc=48.3 wifi=off"
        elif verb == "env":
            extra = " age=4 tc=21.6 rh=43 hpa=1004 lux=310"
        elif verb == "pos":
            latitude, longitude = self._position()
            extra = f" lat={latitude:.4f} lon={longitude:.4f} fix=1 age=1 alt=112 sat=14"
        self._say(f" re={verb}{extra}")

    def _position(self) -> tuple[float, float]:
        angle = (time.time() - self._started) / 90
        return START[0] + 0.004 * math.sin(angle), START[1] + 0.009 * math.sin(angle / 2)

    def _say(self, reply: str) -> None:
        now = time.time()
        volts = 4.05 - (now - self._started) / 3600 * 0.197
        line = f"CSAT t={now:.0f} st={self._state}{reply} pr={self._profile}"
        line += f" b={max(0.0, (volts - 3.45) / 0.0075):.1f} v={volts:.2f} ep=0"
        if " lat=" not in line:
            latitude, longitude = self._position()
            line += f" lat={latitude:.4f} lon={longitude:.4f} alt=112 sat=14"
        if self._profile == "FLIGHT":
            line += " m=42"
        swing = math.sin(now / 40)
        self._on_message(
            Message(line, now, "!c0be5a70", round(6 + 4 * swing, 2), -78 - 9 * swing, 0)
        )
