"""What this station may say to the satellite.

An allowlist, checked here as well as on the page, because this process is what
holds the transmitter. The words are the satellite's own radio vocabulary
(`cubesat-sim/src/cubesat/comms/compact.py`) with two left out on purpose:

* ``reboot`` - restarting the satellite from a distance is too dangerous. It
  ends the recording, and a satellite that does not come back cannot be helped.
* ``profile maintenance`` - it switches the satellite's radio off, so from here
  it is the same thing as switching the satellite off.

There is no command that powers the satellite down in any vocabulary.
"""

from __future__ import annotations

from itertools import takewhile

QUERIES = frozenset({"ping", "pos", "sys", "env", "mission"})

ALLOWED: frozenset[str] = QUERIES | {
    "photo",
    "safe",
    "recover",
    "beacon on",
    "beacon off",
    "profile ground",
    "profile flight",
    "restart adcs",
    "restart payload",
    "restart dhs",
    "restart comms",
}

WITHHELD = {
    "reboot": "reboot is not available from the field dashboard",
    "profile maintenance": "MAINTENANCE switches the satellite's radio off, so not from here",
}


class RefusedError(ValueError):
    """The line may not be transmitted. The message is for the operator."""


def check(line: str) -> str:
    """The canonical spelling of an allowed line. Raises :class:`RefusedError`."""
    canonical = " ".join(line.strip().removeprefix("!").lower().split())
    if canonical in ALLOWED:
        return canonical
    raise RefusedError(WITHHELD.get(canonical, f"not a command this station sends: {line[:40]!r}"))


def outcome(line: str, fields: dict[str, str]) -> tuple[str, str]:
    """What an answer says about the command: a status and one sentence.

    The satellite's answer is its state a few seconds after the command, so a
    change is ``done`` only when that state shows it. Otherwise the command was
    heard and that is all this station knows: ``accepted``.
    """
    verb, _, argument = line.partition(" ")
    if fields.get("ok") == "0":
        return "refused", f"refused: {fields.get('err', 'no reason given')}"
    if "err" in fields:
        return "failed", f"no outcome: {fields['err']}"
    state, profile = fields.get("st", "?"), fields.get("pr", "?")
    shown = {
        "safe": state == "SAFE",
        "recover": state not in ("SAFE", "?"),
        "profile": profile == argument.upper(),
    }.get(verb, verb in QUERIES or fields.get("ok") == "1")
    now = f"state {state}, profile {profile}"
    if verb in QUERIES or verb == "photo":
        return ("done" if shown else "accepted"), _answer(fields) or now
    return ("done", now) if shown else ("accepted", f"heard by the satellite; {now}")


def _answer(fields: dict[str, str]) -> str:
    """The part of the line that answers: from ``re=`` to the routine telemetry."""
    words = list(fields.items())
    start = next((i for i, (key, _) in enumerate(words) if key == "re"), -1) + 1
    said = takewhile(lambda word: word[0] not in ("pr", "b", "v", "ep"), words[start:])
    return " ".join(f"{key}={value}" for key, value in said if key != "ok")
