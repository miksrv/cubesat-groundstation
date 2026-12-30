# CubeSat Ground Station

The ground segment of **[CubeSat Sim](https://github.com/miksrv/cubesat-sim)** — a working CubeSat
model built on real hardware, running independent Python services on a Raspberry Pi.

This repository is **one React interface over several data sources**. The same page draws the same
satellite whether the numbers arrive from the satellite's own broker, from a mission replayed out of
its archive, or from a simulated satellite inside a static build that has no backend at all.

![CubeSat Ground Station](docs/cover.jpg)

**Architecture:** [`docs/dashboard-architecture.md`](docs/dashboard-architecture.md) — what the four
cases are and why the boundary between the two repositories falls where it does.
**Plan:** [`docs/dashboard-plan.md`](docs/dashboard-plan.md) — the order of work and what is left.

---

## Table of Contents

- [The four cases](#the-four-cases)
- [How the source is chosen](#how-the-source-is-chosen)
- [The contract](#the-contract)
- [What the satellite does not measure](#what-the-satellite-does-not-measure)
- [Project structure](#project-structure)
- [Quick start](#quick-start)
- [Testing](#testing)
- [Deployment](#deployment)
- [What used to be here](#what-used-to-be-here)
- [License](#license)

---

## The four cases

| # | Case | Runs on | Data from |
|---|---|---|---|
| 1 | Live dashboard in `GROUND` | the satellite | its MQTT bus and SQLite |
| 2 | Mission archive: load a mission, play its timeline | the satellite | its SQLite |
| 3 | Public demo, always reachable | ordinary static hosting | itself — no backend at all |
| 4 | Field dashboard: listen to the satellite on a trip and command it | a field computer with a Meshtastic node on USB | the radio, through [`receiver/`](receiver/README.md) and its own SQLite |

They differ in where the numbers come from, and **no widget may know which it is**: that is the whole
architecture, and everything below follows from it. The field dashboard is a page of its own over the
same widgets, because the radio carries far less: no camera, no live orientation, and air and
computer readings only when they are asked for.

## How the source is chosen

By the bundler, at build time:

```bash
yarn build                         # PUBLIC_SOURCE defaults to live — the satellite
yarn build:demo                    # PUBLIC_SOURCE=simulation: the public demo, a simulated satellite, no backend
yarn build:radio                   # PUBLIC_SOURCE=radio: the field dashboard, built into ../receiver/web
```

`#active-source` is an alias resolved in `rsbuild.config.ts` to `active.live.ts`,
`active.simulation.ts`, `active.radio.ts` or `active.replay.ts`. The module that is not chosen is never imported and never bundled, so the static
demo carries no MQTT client and the satellite's build carries no simulation. A runtime `if (demo)`
would ship both — and, worse, would let a widget depend on which one is running.

| Variable | Default | What it does |
|---|---|---|
| `PUBLIC_SOURCE` | `live` | `live`, `simulation` (the public demo), `radio` (the field dashboard) or `replay` (the bundled recording, for working on the trip layout) |
| `PUBLIC_BROKER_URL` | `ws://<this host>:9001` | mosquitto's WebSocket listener |
| `PUBLIC_API_BASE` | `/api` | the dashboard service's read-only REST |
| `DASHBOARD_URL` | `http://localhost:${DASHBOARD_PORT:-80}` | `yarn dev` only: where `/api` is proxied — the satellite's dashboard service, e.g. `http://cubesat.local` |

**The browser talks to the broker directly.** mosquitto carries a WebSocket listener and the
satellite's `cubesat-dashboard` service serves this page; there is no MQTT-to-WebSocket bridge to
write, test or keep in step with the topic list. Subscribing also replays every retained message, so
a page that has just been opened knows the profile, the battery and the mission before a poll would
have finished. What a browser may publish is an allowlist on the broker's side — `cubesat/command`
and nothing else.

## The contract

`src/features/telemetry/types.ts`, and **the satellite defines it**: every shape there is a column
of `telemetry` or `attitude`, a row of `missions`, or a documented MQTT payload. The authority is
`cubesat-sim` — `src/cubesat/dhs/schema.py` and its README. When the two disagree, this repository
is wrong.

That direction is deliberate: a shape invented here would leave the emulated source faithful to
something that does not exist.

**And it is checked, not just stated.** The satellite publishes its contract as data:
`contract.json`, generated from its own code and attached to every `cubesat-sim` release. A copy lives
in `client/src/contract/satellite-contract.json` (refresh with `yarn contract:update <tag|latest|path>`),
and `client/src/contract/contract.test.ts` holds this page against it: the topic names, the profile
and state enums, the console vocabulary (every radio line must parse to the same JSON here), and every
decoder (a field the satellite sends and no decoder reads must be listed in `IGNORED` with a reason; a
field a decoder reads that the satellite never sends fails). Live, the page also asks the satellite
for `/api/contract` on every connect and says in the console when the versions disagree: a newer
minor means fields this page does not show, a different major means something it relies on may be
gone.

**Null means withheld, and it is never a zero.** The satellite refuses to publish a value it cannot
justify — `yaw` is null until the magnetometer is calibrated, because the BNO055 reports a *constant*
below that rather than a poor estimate; `uv_index` is null until the SEN0501 board revision is known,
because two revisions read one register with formulas that disagree by a factor of forty. Render a
null as absent. Substituting 0 re-introduces exactly the confident wrong number the satellite went
out of its way not to send.

## What the satellite does not measure

Three things this dashboard used to show were removed rather than left dashed out, because a row
that is always empty is a promise that something will fill it:

- **Battery current and wattage.** There is no current sensor, and no shunt or coulomb counter
  either: the gauge is a MAX17040/41, which reads the terminal voltage and reconstructs a state of
  charge from an internal model. What replaced those two rows was `charge_rate`, described here as a
  rate the gauge "really does report" — it does not, and the driver was decoding the `0xFFFF` of an
  unimplemented register into a constant −0.208 %/h. Since the satellite's 2026-09-04 change the
  rate shown is `voltage_rate`, millivolts per hour fitted over the measured voltage, and that is
  what tells "plugged in and charging" from "plugged in and still going down". **Every power
  threshold in this dashboard is a voltage** for the same reason: the gauge's percentage was
  measured falling at 8–10 %/h on mains with the terminal voltage flat to the millivolt, and
  `battery_percent` is now derived from the voltage through an inferred pack curve, for display
  only. The time remaining is the satellite's own estimate and is not recomputed here.
- **Four per-subsystem temperatures.** There are three thermometers and none is on a subsystem
  board: the SoC die, the BNO055 die, and the air.
- **Latency, packet loss, bitrate.** The radio is a Heltec running stock Meshtastic, which handles
  framing, retries and encryption itself and reports none of it back over the serial link. Signal
  strength exists only per received message (RSSI, SNR and hops), so the Radio Link Log shows it
  there, and the field dashboard for the last message it heard.

Two more things are computed here rather than fetched, and are labelled as such wherever they
appear:

- **The orbit is a simulation** (`src/features/orbit/simulate.ts`). The satellite sits on a desk,
  goes to a science fair and rides to work in a backpack; it has no orbit and never will. The
  parameters are the ISS's, rounded — a real orbit rather than numbers chosen to look plausible.
  It is drawn on the Orbit & Ground Track globe only, never on the map of where the satellite is.
  The *real* position comes from the GNSS receiver, and only from rows where `fix` is true.
- **The mission log is what this page witnessed** (`src/features/events/observed.ts`). The satellite
  keeps no events table. The log starts empty on every load and says so, because nothing recorded
  what came before.

## Project structure

```
client/
├── src/
│   ├── features/
│   │   ├── telemetry/
│   │   │   ├── types.ts            # the contract — from the satellite's schema
│   │   │   ├── decode.ts           # wire (snake_case, nulls) -> domain, once
│   │   │   ├── source.ts           # the interface every source implements
│   │   │   ├── useSource.ts        # the hooks; attitude goes into a ref
│   │   │   ├── recordings/         # the bundled mission for PUBLIC_SOURCE=replay
│   │   │   └── sources/
│   │   │       ├── live.ts         # MQTT over WebSockets + REST for the archive
│   │   │       ├── simulation.ts   # a simulated satellite in orbit: the public demo
│   │   │       ├── radio.ts        # the receiver on this computer: the field dashboard
│   │       ├── replay.ts       # a recording, no backend of any kind
│   │   │       ├── active.live.ts  # the build-time swap: exactly one is bundled
│   │   │       ├── active.simulation.ts
│   │       ├── active.radio.ts
│   │   │       └── active.replay.ts
│   │   ├── orbit/                  # the simulation, said out loud
│   │   ├── events/                 # the log built from observed transitions
│   │   ├── timeline/               # playing a recorded mission
│   │   ├── location/               # where the viewer is, if they share it
│   │   └── console/                # notices printed in the Mission Console
│   ├── contract/                   # the satellite's contract.json and the test against it
│   ├── components/                 # widgets: plain props, no idea where data came from
│   └── utils/subsystemStatus.ts    # health, derived from what is actually published
└── scripts/                        # contract refresh, the placeholder recording generator

receiver/                           # Python: Meshtastic node -> SQLite -> the field dashboard
```

## Quick start

```bash
cd client
yarn install
yarn dev                       # http://localhost:3000
```

With no satellite on the network the live source simply finds no broker: the page renders, the
panels say what they do not know, and nothing hangs. To see it full of data without a satellite:

```bash
yarn demo                             # a simulated satellite on the live page
PUBLIC_SOURCE=replay yarn dev         # the bundled recording on the trip page
(cd ../receiver && cubesat-receiver --simulate)   # the field dashboard with a pretend satellite
```

Against a real satellite on the LAN:

```bash
PUBLIC_BROKER_URL=ws://cubesat.local:9001 yarn dev
```

## Testing

```bash
cd client
yarn test              # jest, including the satellite contract
yarn contract:update latest   # refresh the vendored contract.json from a cubesat-sim release
yarn eslint:check
yarn prettier:check
```

Tests need neither a broker nor a server. `src/test-source.ts` installs a fake implementation of
the source interface, pushes state by hand, and the widgets are asserted on what they drew — which
is the cheapest possible proof that the abstraction holds.

## Deployment

**The public demo** lives at **https://cubesat.miksoft.pro/**. It is built with `yarn build:demo`
(`PUBLIC_SOURCE=simulation`) and mirrored over FTPS to that domain's document root on Apache shared
hosting by `.github/workflows/deploy.yml` on every push to `main` that touches `client/` (secrets `FTP_HOSTNAME`, `FTP_USERNAME`,
`FTP_PASSWORD`). The page is the live dashboard over a simulated satellite: it flies
the simulated orbit, photographs the ground below it and answers commands, and a line at the top says
it is a simulation. There is no archive and nothing to play back. The bundle carries no MQTT client,
opens no connection and makes no request to any satellite. Assets are referenced from `/`, so it
must be served from a domain root. It works with no rewrite rules, which holds while there is no
`react-router`; `client/deploy/demo/.htaccess` (copied into the demo build only) still adds the SPA
fallback and cache headers. Third-party requests it does make: Esri map tiles, Google Fonts, and
the glyph data drei's `Text` loads from jsDelivr.

To build it locally and look: `cd client && yarn build:demo && npx serve dist` (any static server).

**The satellite's copy** is a release asset. Publishing a release runs `.github/workflows/release.yml`:
tests, `PUBLIC_SOURCE=live yarn build`, and `dashboard-live.tar.gz` attached to the release. On the
satellite's side `cubesat-sim/scripts/deploy-dashboard.sh <tag|latest> user@host` downloads it and
rsyncs it into the directory `cubesat-dashboard` serves (`CUBESAT_DASHBOARD_ROOT`). Building React on
a Pi 4 costs minutes and a `node_modules` tree on the SD card to produce a few megabytes of static
files, so the artefact travels rather than the source.

**The field dashboard** is a second asset of the same release, `cubesat-receiver.tar.gz`: the Python
receiver with the built page inside, so the field computer needs Python and no Node. See
[`receiver/README.md`](receiver/README.md).

## What used to be here

A PHP/CodeIgniter 4 backend and a MySQL database. The satellite POSTed telemetry to it every 30
seconds and this React client read it back.

That leg is gone, in both repositories. No cloud service was ever deployed and none is planned:
`downlink.api` and the `CloudApi` code have been removed from the satellite too. The consequence is
worth stating plainly — **telemetry now lives only on the satellite's card**, and the mission export
endpoint is what gets a copy off it.

⚠️ The recording bundled with the `replay` build is a **placeholder**, generated by
`client/scripts/make-placeholder-recording.mjs`. It reproduces the awkward parts of real telemetry
on purpose — a withheld heading, a null UV index, a fix that drops and leaves the coordinates stale
— but no walk has been recorded in `FLIGHT` yet, so there is no real export to bundle. Replace it with
the first one.

## License

See [LICENSE](LICENSE).
