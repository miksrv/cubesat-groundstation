# Dashboard architecture

**Status:** agreed 2026-08-25, and carried out; [`dashboard-plan.md`](dashboard-plan.md) says what is
left. The PHP/CodeIgniter backend and MySQL it
replaced are deleted; `README.md`, `ROADMAP.md` and `CLAUDE.md` describe the system as it now is.

This repository stops being a cloud backend with a React frontend attached, and becomes **one user
interface with several data sources behind a single seam**. No PHP and no MySQL survive the change.

---

## The four cases this has to serve

| # | Case | Runs on | Data comes from |
|---|---|---|---|
| 1 | Live dashboard in `GROUND` | the satellite | the satellite's own MQTT bus and SQLite |
| 2 | Mission archive: list the missions, replay one, delete one | the satellite | the satellite's SQLite, and `delete_mission` on its command bus |
| 3 | Public demo, always reachable on the internet | ordinary static hosting | itself — no backend at all |
| 4 | Field dashboard: hear the satellite on a trip, and command it | a field computer with a Meshtastic node on USB | the radio, through `receiver/` and its own SQLite |

They draw the same map, the same 3D attitude, the same charts, the same photographs. They differ
only in where the numbers come from. That is the whole architecture: **no widget may know which
case it is in.** Case 4 is a page of its own over the same widgets (`FieldDashboard.tsx`): the radio
carries no picture and no live orientation, and some readings only on request.

The seam is `client/src/features/telemetry/source.ts` — the `TelemetrySource` interface — with
`sources/live.ts` (MQTT over WebSockets plus the dashboard's read-only REST) and
`sources/simulation.ts` (a simulated satellite, the public demo) and `sources/replay.ts` (a bundled
recording) and `sources/radio.ts` (the receiver on this computer) behind it, one of them chosen at build time through the
`#active-source` alias. Every widget is fed from `Dashboard.tsx` and none of them knows about
transport. (Before Stage 3 the seam was an RTK Query `telemetryAPI.ts` over the PHP API.)

One thing only case 1 has: **live camera video** (2026-12-06). The live source declares
`capabilities.liveVideoUrl` (`/api/video`, an MJPEG stream the satellite's dashboard service passes
through from PAYLOAD), and the Onboard Camera widget offers a LIVE button only while
`payload_status.live_video.permitted` is true. The satellite decides; the page follows: the session
countdown ends where the satellite's `max_session_sec` does, a withdrawn permission ends the view at
once, and a hidden page stops it so a locked phone does not hold the camera. The LIVE view can go
full screen; that enlarges the same `<img>`, never opens a second stream.

**Two layouts** (2026-12-06). The satellite *now* and a *trip* get different pages, and
`Dashboard.tsx` is the only place that chooses: the trip layout is used while a mission replays off
the timeline and for a bundled recording (`source.kind === 'replay'`). The public demo is on the live
layout. It leads with the
Mission Track map (the route, the part the playhead has reached, and each photograph pinned where a
GNSS fix within 30 s vouches for it, `features/timeline/photoPositions.ts`), then the camera,
attitude, charts, the power/ADCS/payload cards, events and the radio log. Nothing that commands, and
nothing that only describes the present (Wi-Fi, bus monitor, flight recorder), is on it. Widgets
still do not know which case they are in; only the page arrangement does.

The live layout: status bar (mission state, six subsystem lights, link, and the network the
satellite is on: SSID or its own AP, fallback marked, and the address to open), then 3D view, Ground
Station Link map (with a zoom that follows the GNSS speed:
street level standing still, wider when moving, with hysteresis against receiver noise; a zoom by
hand is kept until AUTO ZOOM is pressed), and a larger camera; the four subsystem
cards (each carrying its own thermometer); six charts; Mission Events with an All/Alerts filter;
radio log and flight recorder; console and quick commands (labelled pairs: data, beacon, state,
profile, with the current beacon and profile marked, and REBOOT alone on the last row); and a last row with the raw telemetry
stream, the MQTT bus monitor and the Orbit & Ground Track globe. Orbit Info is hidden, not deleted.

**Every card in a row is as tall as the tallest, with no band of empty card under its content.**
One card sets the row's height by its content; the others grow one part of themselves (a log, a
list, a picture, a chart grid) into the space left. That is two mixins in `styles/_mixins.scss`:
`fill-card` on the card, `fill-rest` on the part that grows. `fill-rest` carries `contain: size`,
which keeps a growing part out of the row's height, so a long log scrolls instead of stretching the
row. Chart tooltips are appended to the page body for the same reason cards clip: inside a card
they were cut off on the top row. A new widget follows the same rule, and is checked against it on the page, not only in tests.

---

## Where each piece lives

| Piece | Repository | Why there |
|---|---|---|
| React UI | **this one** | one codebase for all four cases |
| Data-source layer and the emulated source | **this one** | part of the interface, not of any backend |
| Ground receiver for case 4 | **this one** | runs on a laptop, needs a serial port, has no satellite on it |
| The satellite's dashboard service | **cubesat-sim**, as `cubesat.dashboard` | see below |

### Why the satellite's service is not in this repository

It is one of the eight services in `cubesat-sim`, and it needs what only that repository has:

- `TOPICS` from `common/topics.py` — the project's rule is that a topic is never a literal string
- the `Profile` and mission-state enums from `common/states.py`
- the table layout owned by `dhs/schema.py`
- `common.service.Service`, which already provides broker connect, retained subscriptions,
  heartbeat, the MQTT last will, cadence and graceful shutdown
- `common/config.py` and `config/config.yaml`

Putting the service here would mean duplicating all of it — and a second copy of a topic name or a
column list is the kind that drifts on the first edit. The slot is already reserved:
`src/cubesat/dashboard/__init__.py` exists, `systemd/cubesat-dashboard.service` runs
`python -m cubesat.dashboard`, and HOSTD's allowlist already names the unit.

### Why the satellite's service is not Node

The Pi already runs seven Python services on one virtualenv. A Node backend there would add a
second runtime and a second package manager to a machine on battery, and would re-implement the
broker plumbing that `Service` already provides and tests cover. It buys nothing that Python does
not already have on that machine.

Node stays where it belongs: building this repository's UI.

### The UI reaches the satellite as a built artifact

`client/dist`, not a checkout. Building React on a Pi 4 costs minutes and a `node_modules` tree on
the SD card to produce a few megabytes of static files. `cubesat-sim` already designates
`/var/lib/cubesat/` for the dashboard build, and the service serves it from
`CUBESAT_DASHBOARD_ROOT`.

Since 2026-12-06 the artifact is a release asset (`dashboard-live.tar.gz`, built by this repository's
`release.yml`), and `cubesat-sim/scripts/deploy-dashboard.sh <tag|latest>` installs it. The wire
between the two is pinned the same way from the other side: `cubesat-sim` attaches `contract.json`
(JSON Schema for every topic, the REST rows and the command vocabulary) to its releases and serves it
at `/api/contract`; this repository's tests check its decoders and console against a vendored copy,
and the live page compares versions on connect.

**The Ground Station Link map draws the link to the person watching.** The live page asks the
browser for its position (`features/location/useOperatorLocation.ts`) and draws the dashed link from
the satellite to it, with the distance. The position stays in the tab: it is not published, sent or
stored. Orenburg is the default, and stays when the browser will not answer; the legend says why.
Browsers answer only on HTTPS or localhost, so on the satellite's own plain-HTTP page the reason is
"location needs HTTPS". The public demo never asks: it keeps Orenburg and flies the satellite along
the simulated orbit in the middle row, labelled `SIMULATED ORBIT`. No real address is in any default.

**The console prints what became of each command** (contract 1.3.0). The live source stamps a
`request_id` on every command it sends; each handler on the satellite answers on
`cubesat/command/result` (`accepted`, `done`, `refused`, `failed`, one sentence), and the console
prints that as a `↳` line under the command, coloured by outcome. A command with no answer in 15 s,
or no outcome 90 s after `accepted`, gets a "no answer" line instead. Answers to commands from a
phone or the CLI are printed too: the console is the satellite's log, not this tab's.

### HOSTD starts it, never OBC

`OBC` has no privileges and never touches systemd — that split is structural in `cubesat-sim`.
A profile with `dashboard: true` is all it takes: HOSTD's `_wanted_units()` already brings the unit
up and takes it down again when the profile changes. Nothing needs adding on that side.

---

## The static demo is a constraint, not a later concern

Case 3 must run on ordinary hosting as plain files. Four rules follow, and they are cheap now and
expensive to retrofit:

1. **The UI never assumes a backend exists.** The data source is an interface with several
   implementations, chosen by configuration. Not an `if (DEMO)` spread through the widgets — that
   version breaks every time somebody edits the live one, and nobody notices until it is deployed.
2. **The static build must work on a host with no rewrite rules.** This holds today: there is no
   `react-router` in the dependencies and the SPA is a single page. If case 2 wants addressable
   mission URLs, hash routing is the only option that keeps this true. (The demo host gets an SPA
   fallback anyway — `client/deploy/demo/.htaccess` — so a stale deep link lands on the page.)
3. **The satellite defines the contract, not the emulator.** Real data is born on the Pi; the
   payload schemas are in `cubesat-sim/README.md` and the columns in `dhs/schema.py`, and
   `types.ts` is redefined from them (it once described the PHP API) — which is what stops the
   emulator being faithful to something imaginary.
4. **Anything reaching outside must degrade visibly.** The map tiles (Esri), the web fonts (Google
   Fonts) and the 3D labels' glyph data (troika's default CDN) come from third parties. That works
   on hosting and fails when `GROUND` has fallen back to its own access point, or in the field, where
   there may be no internet.

**The demo is a simulated flight, not a recording** (decided 2026-12-28). It used to loop a bundled
trip, on the argument that a recording shows something the satellite actually measured. A visitor saw
a player rather than a satellite. The demo now runs the live page over `sources/simulation.ts`: a
satellite on the simulated orbit, now, that answers commands. There is no archive and no playback
control, and a line at the top says it is a simulation. The recording stays as the `replay` build, for
working on the trip layout with no satellite around.

---

## Order of work

**The contract and the data-source layer here first; the Python service in `cubesat-sim` second,
against a contract that already exists.**

Not the other way round. A service written first produces a contract shaped by whatever was
convenient to hand out of SQLite and MQTT, and case 3 then spends its life imitating the quirks of
a backend it does not have.

---

## Open questions

Settled 2026-08-25. The decisions and the order of work are in
[`dashboard-plan.md`](dashboard-plan.md); `cubesat-sim/ROADMAP.md` → **Next: DASHBOARD** carries
D1–D5 and their answers.
