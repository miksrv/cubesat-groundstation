"""The ground's own record of what was heard, in the satellite's schema.

The tables are the satellite's at schema version 8
(`cubesat-sim/src/cubesat/dhs/schema.py`), so whatever reads a mission from the
satellite can read one from here. `attitude` stays empty: orientation does not
fit on the radio.

A row in `missions` is what this station heard of one satellite mission, or one
stretch of listening while the satellite had none open. The ids are this
file's own; the satellite's id is in `notes`.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from cubesat_receiver import beacon

SCHEMA_VERSION = 8
UNKNOWN_PROFILE = "UNKNOWN"
#: After a restart, a session heard more recently than this is continued.
RESUME_WITHIN_SEC = 12 * 3600
NOTE_PREFIX = "satellite mission "

_SCHEMA = """
CREATE TABLE missions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT, profile TEXT NOT NULL,
    started_at TEXT NOT NULL, ended_at TEXT, end_reason TEXT, "rows" INTEGER,
    first_fix_at TEXT, distance_m REAL, notes TEXT, purged_at TEXT, start_reason TEXT
);
CREATE TABLE telemetry (
    id INTEGER PRIMARY KEY, timestamp TEXT NOT NULL,
    mission_id INTEGER NOT NULL REFERENCES missions(id), profile TEXT, obc_state TEXT,
    battery REAL, voltage REAL, external_power INTEGER,
    roll REAL, pitch REAL, yaw REAL, quat_w REAL, quat_x REAL, quat_y REAL, quat_z REAL,
    imu_temp REAL, accel_x REAL, accel_y REAL, accel_z REAL, gyro_x REAL, gyro_y REAL, gyro_z REAL,
    calib_status TEXT, lat REAL, lon REAL, alt REAL, speed REAL, fix INTEGER, satellites INTEGER,
    temperature REAL, humidity REAL, pressure REAL, light REAL, uv_index REAL,
    cpu_percent REAL, ram_percent REAL, swap_percent REAL, disk_percent REAL,
    uptime_seconds REAL, cpu_temperature REAL, raw_json TEXT,
    charge_rate REAL, voltage_rate REAL, gauge_percent REAL
);
CREATE TABLE attitude (
    id INTEGER PRIMARY KEY, mission_id INTEGER NOT NULL REFERENCES missions(id), t REAL NOT NULL,
    quat_w REAL, quat_x REAL, quat_y REAL, quat_z REAL, gyro_x REAL, gyro_y REAL, gyro_z REAL
);
CREATE TABLE radio_log (
    id INTEGER PRIMARY KEY, mission_id INTEGER NOT NULL REFERENCES missions(id), t REAL NOT NULL,
    direction TEXT NOT NULL, kind TEXT, text TEXT, bytes INTEGER, sender TEXT,
    snr REAL, rssi REAL, hops INTEGER, sent INTEGER
);
CREATE INDEX idx_telemetry_mission_time ON telemetry (mission_id, timestamp);
CREATE INDEX idx_telemetry_timestamp ON telemetry (timestamp);
CREATE INDEX idx_missions_started_at ON missions (started_at);
CREATE INDEX idx_attitude_mission_time ON attitude (mission_id, t);
CREATE INDEX idx_attitude_t ON attitude (t);
CREATE INDEX idx_radio_log_mission_time ON radio_log (mission_id, t);
CREATE INDEX idx_radio_log_t ON radio_log (t);
"""


def utc_iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _label(mission: int | None) -> str | None:
    return None if mission is None else f"Mission {mission}"


def _note(mission: int | None) -> str | None:
    return None if mission is None else f"{NOTE_PREFIX}{mission}"


class Store:
    """Every method takes the lock: the radio, the page and commands are threads."""

    def __init__(self, path: Path | str, now: float) -> None:
        if isinstance(path, Path):
            path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        version = int(self._db.execute("PRAGMA user_version").fetchone()[0])
        if version == 0:
            self._db.executescript(_SCHEMA + f"PRAGMA user_version = {SCHEMA_VERSION};")
        elif version != SCHEMA_VERSION:
            raise RuntimeError(f"{path} has schema version {version}, not {SCHEMA_VERSION}")
        self._db.execute("PRAGMA journal_mode = WAL")
        self._db.execute("PRAGMA foreign_keys = ON")
        row = self._db.execute(
            "SELECT m.id FROM missions m JOIN radio_log r ON r.mission_id = m.id "
            "WHERE m.ended_at IS NULL GROUP BY m.id HAVING MAX(r.t) > ? ORDER BY m.id DESC LIMIT 1",
            (now - RESUME_WITHIN_SEC,),
        ).fetchone()
        self.session: int | None = None
        resumed: int | None = row["id"] if row else None
        # Whatever else is still open ended while the receiver was not running.
        for orphan in self._db.execute(
            "SELECT id FROM missions WHERE ended_at IS NULL AND id IS NOT ?", (resumed,)
        ).fetchall():
            self.session = orphan["id"]
            self._end("interrupted")
        self._db.commit()
        self.session = resumed

    def close(self) -> None:
        with self._lock:
            self._db.close()

    # -- sessions ------------------------------------------------------------

    def _open(self, mission: int | None, profile: str | None, at: float) -> int:
        cursor = self._db.execute(
            "INSERT INTO missions (label, profile, started_at, notes) VALUES (?, ?, ?, ?)",
            (_label(mission), profile or UNKNOWN_PROFILE, utc_iso(at), _note(mission)),
        )
        self.session = int(cursor.lastrowid or 0)
        return self.session

    def _end(self, reason: str) -> None:
        self._db.execute(
            """UPDATE missions SET end_reason = :reason,
                 ended_at = COALESCE((SELECT MAX(timestamp) FROM telemetry WHERE mission_id = :id),
                                     started_at),
                 "rows" = (SELECT COUNT(*) FROM telemetry WHERE mission_id = :id),
                 first_fix_at = (SELECT MIN(timestamp) FROM telemetry
                                 WHERE mission_id = :id AND fix = 1)
               WHERE id = :id""",
            {"id": self.session, "reason": reason},
        )
        self.session = None

    def _session_for(self, mission: int | None, profile: str | None, at: float) -> int:
        """The session a satellite line belongs to, opening one where it changes."""
        if self.session is None:
            return self._open(mission, profile, at)
        row = self._db.execute(
            "SELECT profile, notes FROM missions WHERE id = ?", (self.session,)
        ).fetchone()
        note, known = _note(mission), row["profile"]
        same_profile = profile is None or known in (profile, UNKNOWN_PROFILE)
        # A line without a mission id says nothing about the mission: a long
        # answer drops it first. A changed profile does end it.
        continues = row["notes"] == note if mission is not None else same_profile
        opens_here = mission is not None and row["notes"] is None and same_profile
        if not continues and not opens_here:
            self._end("interrupted" if same_profile else "profile_change")
            return self._open(mission, profile, at)
        if opens_here:
            self._db.execute(
                "UPDATE missions SET label = ?, notes = ? WHERE id = ?",
                (_label(mission), note, self.session),
            )
        if known == UNKNOWN_PROFILE and profile is not None:
            self._db.execute(
                "UPDATE missions SET profile = ? WHERE id = ?", (profile, self.session)
            )
        return self.session

    # -- writing -------------------------------------------------------------

    def heard_before(self, text: str, at: float) -> bool:
        """The node may hand over a message twice. A satellite line carries its
        own second, so an identical one within a day is the same transmission."""
        with self._lock:
            return (
                self._db.execute(
                    "SELECT 1 FROM radio_log WHERE direction = 'rx' AND text = ? AND t > ? LIMIT 1",
                    (text, at - 86400),
                ).fetchone()
                is not None
            )

    def add_radio(self, event: dict[str, Any], fields: dict[str, str] | None = None) -> int:
        """Record one transmission, and the telemetry in it if the satellite sent it."""
        with self._lock, self._db:
            at = event["timestamp"]
            if fields is not None:
                session = self._session_for(beacon.integer(fields, "m"), fields.get("pr"), at)
                row = beacon.readings(fields) | {
                    "timestamp": utc_iso(at),
                    "mission_id": session,
                    "raw_json": json.dumps(fields),
                }
                self._db.execute(
                    f"INSERT INTO telemetry ({', '.join(row)}) "
                    f"VALUES ({', '.join('?' * len(row))})",
                    tuple(row.values()),
                )
            else:
                session = self.session or self._open(None, None, at)
            columns = ("direction", "kind", "text", "bytes", "sender", "snr", "rssi", "hops")
            cursor = self._db.execute(
                f"INSERT INTO radio_log (mission_id, t, {', '.join(columns)}, sent) "
                f"VALUES (?, ?, {', '.join('?' * len(columns))}, ?)",
                (session, at, *(event.get(key) for key in columns), event.get("sent")),
            )
            if fields is not None and fields.get("down") == "1":
                self._end("battery_critical")
            return int(cursor.lastrowid or 0)

    # -- reading -------------------------------------------------------------

    def telemetry(self, limit: int) -> list[dict[str, Any]]:
        """The newest session's rows, newest first."""
        with self._lock:
            rows = self._db.execute(
                "SELECT * FROM telemetry WHERE mission_id = (SELECT MAX(mission_id) FROM telemetry)"
                " ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [{k: row[k] for k in row.keys() if k != "raw_json"} for row in rows]  # noqa: SIM118

    def radio(self, since: float, limit: int) -> list[dict[str, Any]]:
        """The latest traffic, oldest first. Across sessions: a shutdown ends one,
        and what was said before it is still the last that is known."""
        with self._lock:
            rows = self._db.execute(
                "SELECT * FROM radio_log WHERE t > ? ORDER BY id DESC LIMIT ?",
                (since, limit),
            ).fetchall()
        events = []
        for row in reversed(rows):
            event = dict(row)
            event["timestamp"] = event.pop("t")
            event["sent"] = None if event["sent"] is None else bool(event["sent"])
            events.append(event)
        return events
