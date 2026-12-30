"""Reading the satellite's radio lines.

The format belongs to the satellite: `cubesat-sim/src/cubesat/comms/beacon.py`
for the line and `comms/service.py` for the fields each answer carries. A line
is ``CSAT key=value key=value``; a key this reader does not know is ignored,
and a missing key means "not said", never zero.

Two keys mean different things in different answers, which is why every reading
goes through :func:`readings`: ``tc`` is the processor in ``re=sys`` and the air
in ``re=env``.
"""

from __future__ import annotations

import math
from typing import Any

PREFIX = "CSAT"

#: A reading older than this when it was sent is a past one. It stays in the
#: recorded line and out of the charts and the track.
MAX_AGE_SEC = 300.0


def parse(text: str) -> dict[str, str] | None:
    """The fields of a satellite line, or None for any other mesh message."""
    words = text.split()
    if not words or words[0] != PREFIX:
        return None
    fields: dict[str, str] = {}
    for word in words[1:]:
        key, separator, value = word.partition("=")
        if separator and key and value:
            fields.setdefault(key, value)
    # Without its timestamp it is somebody writing the word CSAT in the chat.
    return fields if "t" in fields else None


def number(fields: dict[str, str], key: str) -> float | None:
    try:
        value = float(fields[key])
    except (KeyError, ValueError):
        return None
    return value if math.isfinite(value) else None


def integer(fields: dict[str, str], key: str) -> int | None:
    value = number(fields, key)
    return None if value is None else int(value)


def _uptime_seconds(fields: dict[str, str]) -> float | None:
    hours = number({"up": fields.get("up", "").removesuffix("h")}, "up")
    return None if hours is None else hours * 3600


def readings(fields: dict[str, str]) -> dict[str, Any]:
    """One line as the columns of the satellite's ``telemetry`` table.

    Only what the line says. A caller that finds a key here may store it.
    """
    found: dict[str, Any] = {
        "obc_state": fields.get("st"),
        "profile": fields.get("pr"),
        "battery": number(fields, "b"),
        "voltage": number(fields, "v"),
        "external_power": integer(fields, "ep"),
    }
    age = number(fields, "age")
    latitude, longitude = number(fields, "lat"), number(fields, "lon")
    if latitude is not None and longitude is not None:
        # The scheduled beacon carries a position only from a live fix, so one
        # without `fix=` is a fix. `pos` answers with a stale one too, and says so.
        live = fields.get("fix", "1") == "1" and (age is None or age <= MAX_AGE_SEC)
        found |= {
            "lat": latitude,
            "lon": longitude,
            "alt": number(fields, "alt"),
            "satellites": integer(fields, "sat"),
            "fix": int(live),
        }
    answer = fields.get("re")
    if answer == "sys":
        found |= {
            "cpu_percent": number(fields, "cpu"),
            "ram_percent": number(fields, "ram"),
            "disk_percent": number(fields, "disk"),
            "uptime_seconds": _uptime_seconds(fields),
            "cpu_temperature": number(fields, "tc"),
        }
    elif answer == "env" and (age is None or age <= MAX_AGE_SEC):
        found |= {
            "temperature": number(fields, "tc"),
            "humidity": number(fields, "rh"),
            "pressure": number(fields, "hpa"),
            "light": number(fields, "lux"),
        }
    return {key: value for key, value in found.items() if value is not None}


class State:
    """What the satellite last said about each thing, and when it said it.

    A fold over the lines and nothing else, so replaying the recorded lines
    after a restart gives the same state. Each block keeps its own time: a
    position from an hour ago must not look as fresh as the battery beside it.
    The blocks are spelled like the satellite's MQTT payloads, because the page
    reads them with the same decoders.
    """

    def __init__(self) -> None:
        self.blocks: dict[str, Any] = {}

    def apply(self, fields: dict[str, str], at: float) -> None:
        found = readings(fields)
        before = self.blocks.get("obc", {}).get("profile")
        if "obc_state" in found or "profile" in found:
            previous = self.blocks.get("obc", {})
            self.blocks["obc"] = {
                "timestamp": at,
                "status": found.get("obc_state", previous.get("status")),
                "profile": found.get("profile", previous.get("profile")),
            }
        if "battery" in found or "voltage" in found:
            external = found.get("external_power")
            self.blocks["eps"] = {
                "timestamp": at,
                "voltage": found.get("voltage"),
                "battery_percent": found.get("battery"),
                "external_power": None if external is None else bool(external),
            }
        self._position(fields, found, at)
        if fields.get("re") == "sys" and "cpu_percent" in found:
            keys = ("cpu_percent", "ram_percent", "disk_percent", "uptime_seconds")
            self.blocks["system"] = {
                "timestamp": at,
                **{key: found.get(key) for key in (*keys, "cpu_temperature")},
            }
            self._network(fields)
        if "temperature" in found:
            self.blocks["science"] = {
                "timestamp": at - (number(fields, "age") or 0),
                **{key: found.get(key) for key in ("temperature", "humidity", "pressure", "light")},
            }
        self._mission(fields, before)
        self.blocks["down"] = fields.get("down") == "1"

    def _mission(self, fields: dict[str, str], profile_before: str | None) -> None:
        mission = integer(fields, "m")
        # An answer may have no room for the id, so its absence there says
        # nothing. A scheduled beacon always has room; `mission` answers
        # "nodata" when none is open; and a mission never outlives its profile.
        none_open = (
            "re" not in fields
            or (fields["re"] == "mission" and fields.get("err") == "nodata")
            or fields.get("pr", profile_before) != profile_before
        )
        if mission is not None or none_open:
            self.blocks["mission_id"] = mission

    def _position(self, fields: dict[str, str], found: dict[str, Any], at: float) -> None:
        if "lat" in found:
            gnss = {key: found.get(key) for key in ("lat", "lon", "alt", "satellites")}
            fixed_at: float | None = at - (number(fields, "age") or 0)
            if fields.get("fix") == "0":
                # `age=` is how long ago the satellite repeated this position, not
                # when it was fixed. That is known only if it was heard live.
                last = self.blocks.get("adcs", {"timestamp": None, "gnss": {}})
                same = all(last["gnss"].get(key) == gnss[key] for key in ("lat", "lon"))
                fixed_at = last["timestamp"] if same else None
            self.blocks["adcs"] = {
                "timestamp": fixed_at,
                "gnss": {**gnss, "fix": bool(found["fix"])},
            }
        elif "adcs" in self.blocks:
            # No position in the line means no live fix. The last one stays, with
            # its own time: it is where to go and look.
            known = self.blocks["adcs"]
            self.blocks["adcs"] = {**known, "gnss": {**known["gnss"], "fix": False}}

    def _network(self, fields: dict[str, str]) -> None:
        mode = fields.get("wifi")
        # Shown with the age of this answer, so one from an earlier answer goes.
        self.blocks["network"] = mode and {
            "mode": mode.removesuffix("-fb"),
            "fallback": mode.endswith("-fb"),
            "ssid": fields.get("ssid"),
            "address": fields.get("ip"),
        }
