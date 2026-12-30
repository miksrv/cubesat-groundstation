# The field dashboard

For when the satellite is on a trip in `FLIGHT` and only its radio reaches you. A computer with a
Meshtastic node on USB shows where the satellite is, how its battery is doing and whether it is
still talking, and sends it commands.

The satellite transmits by itself about once a minute: state, profile, battery, position and mission
number. Air readings and the load of its computer arrive only when you ask. There is no picture, no
video and no live orientation: they do not fit into the radio.

## What you need

- Python 3.10 or newer
- A Meshtastic node on USB, set to the same region and modem preset as the satellite, with the
  satellite's private `CubeSat` channel and its key. The channel may have any number on your node,
  it is found by name. How the satellite's node is set up:
  [`cubesat-sim/docs/hardware-heltec-lora32-v4.md`](https://github.com/miksrv/cubesat-sim/blob/main/docs/hardware-heltec-lora32-v4.md)

## Install and run

Take `cubesat-receiver.tar.gz` from a release (the page is already built inside):

```bash
tar -xzf cubesat-receiver.tar.gz && cd receiver
python3 -m venv .venv && .venv/bin/pip install -e .
.venv/bin/cubesat-receiver
```

Open http://127.0.0.1:8080. From a checkout, build the page first: `cd client && yarn build:radio`.

No node at hand? A pretend satellite walks around Orenburg and answers commands:

```bash
.venv/bin/cubesat-receiver --simulate
```

| Option | Default | |
|---|---|---|
| `--port` | the only node found | Serial device of the node, e.g. `/dev/ttyACM0` |
| `--channel` | `CubeSat` | Name of the satellite's channel |
| `--host`, `--http-port` | `127.0.0.1`, `8080` | Where the page is served. Anybody who can open the page can command the satellite, so think before `--host 0.0.0.0` |
| `--db` | see `--help` | Where everything heard is recorded |

## Commands

The same words as in the dashboard's console and from a phone: `ping`, `pos`, `sys`, `env`,
`mission`, `photo`, `safe`, `recover`, `beacon on|off`, `profile ground|flight`,
`restart adcs|payload|dhs|comms`. The full vocabulary is in
[`cubesat-sim/README.md`](https://github.com/miksrv/cubesat-sim#the-command-vocabulary).

**`reboot` and `profile maintenance` are not here on purpose.** The first restarts the satellite
remotely; the second switches its radio off with no way back over the air. The receiver refuses them
even if the page is bypassed.

A question is answered within about a minute: the satellite wakes to listen every 30 seconds in
`NOMINAL` and every 60 in `LOW_POWER` and `SAFE`. Any other command is acknowledged one wake later, so
in `SAFE` that takes up to two minutes. `restart comms` gets no answer, because COMMS is what answers. A
photograph stays on the satellite; the reply says only its size and number.

## What it does not do

- Map tiles come from the internet. Without it the track is drawn on an empty map.
- Everything heard is recorded, in the satellite recorder's own SQLite schema, but there is no page
  to look through past trips yet.

## Development

```bash
pip install -e ".[test]"
ruff check && ruff format --check && mypy && pytest
```

`yarn radio` in `client/` runs the page with hot reload against a receiver on port 8080.
