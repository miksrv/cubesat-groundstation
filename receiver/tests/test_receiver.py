"""The receiver without a node: lines in, database and events out."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace

import pytest

from cubesat_receiver import beacon, commands
from cubesat_receiver.radio import (
    BROADCAST,
    LinkStatus,
    MeshtasticLink,
    Message,
    RadioError,
    channel_index,
    to_message,
)
from cubesat_receiver.server import Server
from cubesat_receiver.simulator import SimulatedLink
from cubesat_receiver.station import MAX_QUEUED_EVENTS, Station
from cubesat_receiver.store import Store

NOW = 1_800_000_000.0
FLIGHT = (
    "CSAT t={t} st=NOMINAL pr=FLIGHT b=78.2 v=3.94 ep=0 lat=51.7727 lon=55.0988 alt=112 sat=14 m=8"
)


class FakeLink:
    def __init__(self) -> None:
        self.sent: list[str] = []
        self.broken = False

    def start(self, on_message, on_link) -> None:
        self.hear, self.on_link = on_message, on_link
        on_link(LinkStatus(connected=True, node="!1", channel="CubeSat"))

    def send(self, text: str) -> None:
        if self.broken:
            raise RadioError("unplugged")
        self.sent.append(text)

    def close(self) -> None: ...


class Bench:
    def __init__(self, path: Path | str = ":memory:", now: float = NOW) -> None:
        self.now = now
        self.link = FakeLink()
        self.store = Store(path, now)
        self.station = Station(self.link, self.store, clock=lambda: self.now)
        self.station.start()
        self.events = self.station.listen()
        self.drain()

    def drain(self, name: str | None = None) -> list[dict]:
        found = []
        while not self.events.empty():
            kind, data = self.events.get()
            if name in (None, kind):
                found.append(data)
        return found

    def hear(self, line: str, after: float = 1) -> None:
        self.now += after
        self.link.hear(Message(line.format(t=int(self.now)), self.now, "!sat", 6.5, -80, 0))

    def missions(self) -> list[tuple]:
        query = "SELECT label, profile, end_reason FROM missions ORDER BY id"
        return [tuple(row) for row in self.store._db.execute(query)]


# -- lines -------------------------------------------------------------------


def test_only_a_satellite_line_is_parsed() -> None:
    assert beacon.parse("!ping") is None
    assert beacon.parse("CSAT is nice") is None
    assert beacon.parse("CSAT t=1 st=SAFE new=7") == {"t": "1", "st": "SAFE", "new": "7"}


def test_a_beacon_becomes_a_row_with_nothing_it_did_not_say() -> None:
    row = beacon.readings(beacon.parse("CSAT t=1 st=SAFE b=nan v=3.6"))
    assert row == {"obc_state": "SAFE", "voltage": 3.6}


def test_tc_is_the_processor_in_sys_and_the_air_in_env() -> None:
    system = beacon.readings(beacon.parse("CSAT t=1 re=sys cpu=12 ram=31 disk=44 up=1.5h tc=48.3"))
    assert (system["cpu_temperature"], system["uptime_seconds"]) == (48.3, 5400)
    assert "temperature" not in system
    air = beacon.readings(beacon.parse("CSAT t=1 re=env age=4 tc=21.6 rh=43"))
    assert air == {"temperature": 21.6, "humidity": 43}


def test_an_old_reading_is_not_recorded_as_a_present_one() -> None:
    assert beacon.readings(beacon.parse("CSAT t=1 re=env age=4000 tc=21.6")) == {}
    old = beacon.readings(beacon.parse("CSAT t=1 re=pos lat=1.0 lon=2.0 fix=1 age=4000"))
    assert old["fix"] == 0


def test_a_lost_fix_keeps_the_last_position_and_its_time() -> None:
    state = beacon.State()
    state.apply(beacon.parse(FLIGHT.format(t=1)), 100)
    state.apply(beacon.parse("CSAT t=2 st=NOMINAL pr=FLIGHT b=78 v=3.9 m=8"), 160)
    assert state.blocks["adcs"]["timestamp"] == 100
    assert state.blocks["adcs"]["gnss"]["lat"] == 51.7727
    assert state.blocks["adcs"]["gnss"]["fix"] is False
    assert state.blocks["eps"]["timestamp"] == 160


def test_a_position_repeated_without_a_fix_is_not_a_fresh_one() -> None:
    state = beacon.State()
    state.apply(beacon.parse(FLIGHT.format(t=1)), 100)
    state.apply(beacon.parse("CSAT t=2 re=pos lat=51.7727 lon=55.0988 fix=0 age=1"), 3700)
    assert state.blocks["adcs"]["timestamp"] == 100
    state.apply(beacon.parse("CSAT t=3 re=pos lat=51.7000 lon=55.0988 fix=0 age=1"), 3800)
    assert state.blocks["adcs"]["timestamp"] is None
    state.apply(beacon.parse("CSAT t=4 re=pos lat=51.7000 lon=55.0988 fix=1 age=2"), 3900)
    assert state.blocks["adcs"]["timestamp"] == 3898


def test_a_mission_is_closed_when_the_satellite_says_so() -> None:
    state = beacon.State()
    state.apply(beacon.parse(FLIGHT.format(t=1)), 100)
    state.apply(beacon.parse("CSAT t=2 st=NOMINAL re=sys pr=FLIGHT cpu=3"), 110)
    assert state.blocks["mission_id"] == 8
    state.apply(beacon.parse("CSAT t=3 st=STANDBY re=profile pr=GROUND"), 120)
    assert state.blocks["mission_id"] is None
    state.apply(beacon.parse(FLIGHT.format(t=4)), 130)
    state.apply(beacon.parse("CSAT t=5 st=NOMINAL re=mission ok=0 err=nodata pr=FLIGHT"), 140)
    assert state.blocks["mission_id"] is None


# -- commands ----------------------------------------------------------------


@pytest.mark.parametrize(
    "line",
    ["reboot", "!REBOOT", " reboot ", "profile maintenance", "poweroff", "restart hostd", ""],
)
def test_what_would_take_the_satellite_down_is_never_sent(line: str) -> None:
    bench = Bench()
    with pytest.raises(commands.RefusedError):
        bench.station.command(line)
    assert bench.link.sent == []


def test_a_command_is_sent_recorded_and_matched_to_its_answer() -> None:
    bench = Bench()
    request = bench.station.command("Safe")
    assert bench.link.sent == ["!safe"]
    assert bench.drain("command") == [{"timestamp": NOW, "line": "safe", "request_id": request}]
    bench.hear("CSAT t={t} st=SAFE re=safe pr=FLIGHT b=78 v=3.9", after=40)
    (result,) = bench.drain("result")
    assert (result["request_id"], result["status"]) == (request, "done")


def test_an_answer_that_does_not_show_the_change_is_only_heard() -> None:
    assert commands.outcome("safe", {"st": "NOMINAL"})[0] == "accepted"
    assert commands.outcome("profile ground", {"pr": "GROUND"})[0] == "done"
    assert commands.outcome("photo", {"ok": "0", "err": "nospace"})[0] == "refused"
    assert commands.outcome("photo", {"err": "noreply"})[0] == "failed"


def test_a_question_is_answered_without_the_routine_telemetry() -> None:
    fields = beacon.parse("CSAT t=1 st=SAFE re=env age=4 tc=21.6 pr=FLIGHT b=78 v=3.9 m=8")
    assert commands.outcome("env", fields) == ("done", "age=4 tc=21.6")
    ping = beacon.parse("CSAT t=1 st=SAFE re=ping pr=FLIGHT b=78 v=3.9 m=8")
    assert commands.outcome("ping", ping) == ("done", "state SAFE, profile FLIGHT")


def test_a_newer_question_replaces_an_older_one_as_on_the_satellite() -> None:
    bench = Bench()
    bench.station.command("sys")
    bench.station.command("env")
    bench.hear("CSAT t={t} st=NOMINAL re=env age=1 tc=20")
    assert [(r["command"], r["status"]) for r in bench.drain("result")] == [
        ("sys", "failed"),
        ("env", "done"),
    ]


def test_an_answer_leaves_the_question_asked_after_it_open() -> None:
    bench = Bench()
    bench.station.command("pos")
    bench.station.command("env")
    bench.hear("CSAT t={t} st=NOMINAL re=pos ok=0 err=nodata")
    assert [r["command"] for r in bench.drain("result")] == ["pos"]
    bench.hear("CSAT t={t} st=NOMINAL re=env age=1 tc=20")
    assert [(r["command"], r["status"]) for r in bench.drain("result")] == [("env", "done")]


def test_an_answer_goes_to_the_command_it_describes() -> None:
    bench = Bench()
    bench.station.command("profile flight")
    bench.station.command("profile ground")
    bench.hear("CSAT t={t} st=STANDBY re=profile pr=GROUND")
    assert [(r["command"], r["status"]) for r in bench.drain("result")] == [
        ("profile ground", "done")
    ]
    bench.station.command("restart adcs")
    bench.now += 200
    bench.station.command("restart dhs")
    bench.hear("CSAT t={t} st=STANDBY re=restart pr=GROUND")
    assert [r["command"] for r in bench.drain("result")] == ["restart dhs"]


def test_restarting_comms_waits_for_no_answer() -> None:
    bench = Bench()
    bench.station.command("restart comms")
    assert [r["status"] for r in bench.drain("result")] == ["accepted"]
    bench.station.command("restart dhs")
    bench.hear("CSAT t={t} st=NOMINAL re=restart pr=FLIGHT")
    assert [r["command"] for r in bench.drain("result")] == ["restart dhs"]


def test_a_beacon_turned_off_is_remembered_until_the_next_one() -> None:
    bench = Bench()
    bench.hear(FLIGHT)
    bench.station.command("beacon off")
    bench.hear("CSAT t={t} st=NOMINAL re=beacon pr=FLIGHT")
    assert bench.drain("state")[-1]["beacon_off"] is True
    bench.hear("CSAT t={t} st=NOMINAL re=ping pr=FLIGHT")
    assert bench.station.state()["beacon_off"] is True
    bench.hear(FLIGHT)
    assert bench.station.state()["beacon_off"] is False


def test_a_failed_send_is_recorded_as_one() -> None:
    bench = Bench()
    bench.link.broken = True
    with pytest.raises(RadioError):
        bench.station.command("ping")
    (event,) = bench.drain("radio")
    assert (event["direction"], event["sent"]) == ("tx", False)


# -- the recording -----------------------------------------------------------


def test_one_satellite_mission_is_one_session() -> None:
    bench = Bench()
    bench.hear("CSAT t={t} st=DEPLOY pr=FLIGHT v=4.0")
    bench.hear(FLIGHT)
    bench.hear("CSAT t={t} st=NOMINAL re=sys cpu=3")
    bench.hear("CSAT t={t} st=STANDBY pr=GROUND v=4.0")
    assert bench.missions() == [("Mission 8", "FLIGHT", "profile_change"), (None, "GROUND", None)]


def test_going_down_closes_the_session() -> None:
    bench = Bench()
    bench.hear(FLIGHT)
    bench.hear("CSAT t={t} st=CRITICAL down=1 pr=FLIGHT v=3.4 m=8")
    assert bench.missions() == [("Mission 8", "FLIGHT", "battery_critical")]
    assert bench.station.state()["down"] is True


def test_a_restart_continues_where_it_stopped(tmp_path: Path) -> None:
    first = Bench(tmp_path / "ground.db")
    first.hear(FLIGHT)
    first.station.close()
    second = Bench(tmp_path / "ground.db", now=NOW + 600)
    assert second.station.state()["heard"]["at"] == NOW + 1
    second.hear(FLIGHT)
    assert len(second.missions()) == 1
    assert len(second.station.telemetry(10)) == 2


def test_a_shutdown_and_its_position_survive_a_restart(tmp_path: Path) -> None:
    first = Bench(tmp_path / "ground.db")
    first.hear(FLIGHT)
    first.hear("CSAT t={t} st=CRITICAL down=1 pr=FLIGHT v=3.4 m=8")
    first.station.command("ping")
    first.station.close()
    second = Bench(tmp_path / "ground.db", now=NOW + 600)
    assert second.station.state()["down"] is True
    assert second.station.state()["adcs"]["gnss"]["lat"] == 51.7727


def test_a_session_left_open_long_ago_is_closed(tmp_path: Path) -> None:
    first = Bench(tmp_path / "ground.db")
    first.hear(FLIGHT)
    first.station.close()
    second = Bench(tmp_path / "ground.db", now=NOW + 13 * 3600)
    assert second.missions() == [("Mission 8", "FLIGHT", "interrupted")]
    assert second.station.state()["heard"] is None


def test_a_page_that_stopped_reading_is_dropped() -> None:
    bench = Bench()
    assert bench.station.is_listening(bench.events)
    for _ in range(MAX_QUEUED_EVENTS + 1):
        bench.station._publish("link", {})
    assert not bench.station.is_listening(bench.events)


def test_the_same_transmission_is_recorded_once() -> None:
    bench = Bench()
    message = Message(FLIGHT.format(t=1), NOW)
    bench.link.hear(message)
    bench.link.hear(message)
    assert len(bench.station.telemetry(10)) == 1


def test_chat_is_logged_and_is_not_telemetry() -> None:
    bench = Bench()
    bench.hear("hello")
    assert bench.drain("radio")[0]["text"] == "hello"
    assert bench.station.telemetry(10) == []


# -- the node ----------------------------------------------------------------


def _node(*names: str) -> SimpleNamespace:
    channels = [
        SimpleNamespace(index=i, role=1, settings=SimpleNamespace(name=name))
        for i, name in enumerate(names)
    ]
    return SimpleNamespace(localNode=SimpleNamespace(channels=channels))


def test_the_channel_is_found_by_name() -> None:
    assert channel_index(_node("", "Friends", "CubeSat"), "CubeSat") == 2
    assert channel_index(_node(""), "CubeSat") is None


def test_only_broadcasts_on_the_satellites_channel_are_taken() -> None:
    link, heard = MeshtasticLink(), []
    link._on_message = heard.append
    node = _node("CubeSat", "Friends")
    packet = {"decoded": {"text": "hi"}, "to": BROADCAST}
    link._received(packet, node)
    link._received({**packet, "channel": 1}, node)
    link._received({**packet, "to": 7}, node)
    link._received({**packet, "decoded": None}, node)
    assert [message.text for message in heard] == ["hi"]


def test_a_queued_message_keeps_the_time_it_was_heard() -> None:
    packet = {"decoded": {"text": "x"}, "rxTime": 1000, "hopStart": 3, "hopLimit": 1}
    assert to_message(packet, 1500).at == 1000
    assert to_message(packet, 1500).hops == 2
    del packet["hopLimit"]  # a zero is not transmitted
    assert to_message(packet, 1500).hops == 3
    assert to_message(packet, 10_000_000).at == 10_000_000


def test_nothing_is_sent_without_a_node() -> None:
    with pytest.raises(RadioError):
        MeshtasticLink().send("!ping")


# -- the page's addresses ----------------------------------------------------


@pytest.fixture
def served(tmp_path: Path):
    (tmp_path / "web").mkdir()
    (tmp_path / "web" / "index.html").write_text("<p>page")
    (tmp_path / "secret").write_text("no")
    bench = Bench()
    server = Server(("127.0.0.1", 0), bench.station, tmp_path / "web")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield bench, f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


def _ask(url: str, body: bytes | None = None, **headers: str) -> tuple[int, str]:
    names = {key.replace("_", "-"): value for key, value in headers.items()}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, body, names)) as answer:
            return answer.status, answer.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()


def test_the_page_and_the_rows_are_served(served) -> None:
    bench, url = served
    bench.hear(FLIGHT)
    assert _ask(url + "/")[1] == "<p>page"
    assert json.loads(_ask(url + "/api/telemetry?limit=5")[1])["records"][0]["voltage"] == 3.94
    assert _ask(url + "/../secret")[0] == 404


def test_a_command_is_taken_from_the_page_and_from_nobody_else(served) -> None:
    bench, url = served
    body = json.dumps({"line": "ping"}).encode()
    assert _ask(url + "/api/command", body, Content_Type="application/json")[0] == 200
    assert _ask(url + "/api/command", body, Content_Type="text/plain")[0] == 415
    foreign = {"Content_Type": "application/json", "Host": "evil.example"}
    assert _ask(url + "/api/command", body, **foreign)[0] == 403
    reboot = json.dumps({"line": "reboot"}).encode()
    assert _ask(url + "/api/command", reboot, Content_Type="application/json")[0] == 403
    assert bench.link.sent == ["!ping"]


def test_the_events_open_with_what_is_known(served) -> None:
    bench, url = served
    bench.hear(FLIGHT)
    with urllib.request.urlopen(url + "/api/events") as stream:
        text = "".join(stream.readline().decode() for _ in range(8))
    assert text.index("event: link") < text.index("event: state") < text.index("event: radio")


def test_the_simulated_satellite_answers() -> None:
    heard: list[Message] = []
    answered = threading.Event()
    link = SimulatedLink(beacon_sec=60, answer_sec=0.01)

    def on_message(message: Message) -> None:
        heard.append(message)
        if " re=env" in message.text:
            answered.set()

    link.start(on_message, lambda status: None)
    link.send("!env")
    assert answered.wait(2)
    link.close()
    assert all(beacon.parse(message.text) for message in heard)
