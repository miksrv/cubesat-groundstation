# Roadmap

The ground segment of **[CubeSat Sim](https://github.com/miksrv/cubesat-sim)**: one React interface
over several data sources.

**Finished work is removed from this file rather than ticked off.** The reasoning behind a closed
stage lives in the plan below, next to what "done" meant for it; git holds what this file used to
say. What is left here is what is left to do.

Two documents carry the reasoning, and this file only tracks state:

- [`docs/dashboard-architecture.md`](docs/dashboard-architecture.md) — what this repository is, and
  why the boundary with `cubesat-sim` falls where it does.
- [`docs/dashboard-plan.md`](docs/dashboard-plan.md) — the staged plan, with what "done" means for
  each stage.

---

## Where the work stands

Stages 0–5 are done and gone from this table; what each of them settled is recorded in
[`docs/dashboard-plan.md`](docs/dashboard-plan.md) under its own stage.

| Stage | What | Repository | Status |
|---|---|---|---|
| 6 | The mission timeline: play, scrub, one clock for map and attitude | here | ☐ built, awaiting a hands-on run |
| 7 | Export a real mission; replace the placeholder recording | both | ☐ next |
| 8 | The field dashboard: the USB Meshtastic receiver and its page | here | ☐ built, never run with a real node |

**Stage 6 is implemented and deployed**, and stays unticked until the timeline has been stepped
through by hand in front of the satellite. It grew on 2026-09-01: the replay keeps the whole widget
set in place, draws the mission's own events, radio traffic and photographs, and plays (since
2026-12-06 on a trip page of its own, without the widgets that command) at ×1 through ×16. On 2026-09-02 the picker became a modal —
`MissionArchiveDialog` — and gained the second verb: a mission can be erased from the satellite's
archive, rows, attitude, radio log and photographs together. **Deleting is the satellite's, never
this page's**: the dashboard's HTTP surface is read-only by construction, so the dialog publishes
`delete_mission` on `cubesat/command` and DHS, which owns the database, performs it and answers in
`dhs_status.last_delete`. That answer is retained, so it is matched by `request_id`: somebody else's
must not be mistaken for our own. Export and import are not
in the dialog and are Stage 7's, for the reason below.

**Stage 7 needs two things from the satellite before it is worth doing:** the export must carry the
mission's photographs (it now carries `radio` as of 2026-09-01, but the body is still
`{mission, telemetry, attitude, radio}` with frames listed separately), and it needs a real walk to
export — only `FLIGHT` records now, so a session in `GROUND` leaves nothing to bundle.

---

## Open

**The 3D view's world frame is only half-verified, on purpose.** The scene now draws a floor, a
horizon and a compass, and the mapping from the BNO055's world frame to the scene lives in one
constant (`client/src/components/Satellite3DView/worldFrame.ts`). Only the *up* axis is established
— from the bench dump, where the fused quaternion goes to identity as the board goes level. The
scene's +X heading is not assumed to be magnetic north: it is reconciled at runtime against the
published `yaw`, and the ring keeps its letters only while the two agree. Two things follow, and
both are expected rather than broken:

- Below magnetometer calibration 3 there is no heading anywhere in the widget — the ring is a plain
  circle, as `yaw` is withheld and for the same reason.
- In a *mission replay* the compass may never fix north at all. The two heading sources are
  simultaneous live, but a replay interpolates attitude at the playhead while ADCS comes from the
  nearest DHS row, so pairs are only accepted while the gyro says the satellite was nearly still.
  A sparse recording of a moving satellite legitimately yields nothing.

The frame check itself is live: the measured `accel`, rotated by the attitude, must point at the
scene's up. When it does not, the horizon dims and says so rather than drawing a confident ground
plane. **Nothing here has been confirmed against the real chip yet** — the bundled recording is
synthetic, so the check exists precisely to speak up when a real walk finally arrives.

**`Mission Status` says NOMINAL for a satellite that is not on a mission — found 2026-09-02.** The
satellite was switched from `DEMO` back to `HOSTED` (both since folded into `GROUND`) with the page left open; the headline stayed
`NOMINAL` while the satellite sat in `STANDBY`. Nothing is stale here, and that is the point: the
page is receiving live `obc_status` every 30 s and classifying it correctly. `getMissionStatus`
(`client/src/utils/subsystemStatus.ts`) is a three-level *health verdict* — `CRITICAL` for
`CRITICAL`, `WARNING` for `SAFE` and `LOW_POWER`, `UNKNOWN` for silence or a state this build cannot
name, and `NOMINAL` for everything else. So `BOOT`, `STANDBY` and `DEPLOY` all read `NOMINAL`, and
the verdict's label collides with the name of a mission state the satellite has just left. It is a
correct answer printed in a word that means something else — the failure mode `cubesat-sim`'s own
rules single out, a plausible reading being worse than a gap.

The fix is the vocabulary, not the classifier: a verdict needs words that are not state names
(`OK` / `WARNING` / `CRITICAL` / `UNKNOWN`, say), and the headline should carry the actual state
beside it rather than leaving the operator to infer it. The OBC row is already right and is worth
checking against a live page while this is done: `getObcStatus` returns `OK` with the detail
`state STANDBY`, and `obcBadgeClass` renders the real state — so the badge should read `STANDBY`
there. If it does not, that is a second and separate defect.

**The same session exposed the condition underneath it: the page outlives its own service.** A
browser takes live data from mosquitto's WebSocket listener, which runs in every profile, while
`cubesat-dashboard` is stopped by the profile it is not named in. So after leaving `GROUND` an open
page keeps updating from MQTT with every HTTP route behind it gone, and it says nothing about that:

- Live widgets keep working, the camera included — a frame arrives as base64 inside the retained
  `payload_photo`, not over HTTP.
- `/api/telemetry` is gone, so CPU, RAM, disk and the charts fed by the session ring freeze;
  `/api/missions` is gone, so the archive dialog fails. A reload shows nothing at all.
- Retained `payload_status` and `dhs_status` **linger in the broker** after the profile stops those
  services, still asserting their last value, while `adcs_status` is not retained and simply stops.
  `obc_status.subsystems.watched` is what resolves the three cases, and is exactly what it exists
  for — the page should lean on it rather than on whether a status is present.

Wanted: the page notices that its own origin has gone — a failed `/api/telemetry` is enough — and
says so once, plainly ("dashboard service stopped: live telemetry only, no history"). A page half
live and half frozen, with no sign of which half is which, is worse than either.

**`Mission Events` should be a ship's log, and it is missing the entries an operator looks for
first — requested 2026-09-01.** Three transitions (`beacon on`/`beacon off` is there already), all already on the bus and all derivable in
`features/events/observed.ts` the way the existing entries are: `eps_status.external_power` flipping
("mains lost" / "mains restored" — the charging investigation kept wanting that timestamp);
`payload_photo` arriving (an on-demand `photo` and a mission `mission_frame` are different lines, with
file name and sequence); `adcs_status.gnss.fix` flipping, with the satellite count. Rename the widget to what it is —
a ship's log, *бортовой журнал*. The honest limitation stays: this log starts when the page does.
Whether the satellite should keep an `events` table of its own — the same transitions recorded by DHS
beside `radio_log`, exported and replayed with the mission — is a decision filed in `cubesat-sim`'s
`ROADMAP.md`; if it lands, the widget reads that table for history and keeps deriving live lines as
now.

**The LoRa antenna is not drawn on the satellite model.** The BNO055 notes fix the camera face
(`+X points away from the camera`), which is what anchors the drawing to the real object, but no
document in `cubesat-sim` — hardware notes, README or the frame STLs — records which face the
antenna leaves from. A mast on a guessed face is the same invention as the nadir vector that was
removed from this widget, so it stays off until somebody measures it. Two lines to add back.

**Two 2026-09-01 items are done and gone from here:** the three logs on the page now all read
newest-first (the console keeps bottom-append — it has a prompt at the bottom), and `Quick Commands`
no longer narrates its own buttons. The console prints what crosses `cubesat/command` instead, which
covers a phone, the `cubesat` CLI and an uplink relayed off the radio as well; a publish that failed
has no echo, so it is posted into the console explicitly.

**The globe's day and night are real as of 2026-09-02, and were not before.** The terminator was
the constant `THREE.Vector3(1, 0.3, 0.5)` in `client/src/three/earthMaterial.ts` — a subsolar point
of 15.0° N, 26.6° W, about 13:46 UTC in mid-June — and the sphere never rotated, so Moscow was
permanently in daylight and Vladivostok permanently in the dark whatever the clock said. `eclipse`
in `features/orbit/simulate.ts` was a *second*, unrelated fiction (`cos(trueAnomaly) < 0` against a
Sun assumed to sit at longitude 0), so the panel could read `Eclipse: YES` with the satellite marker
sitting in daylight. Both now come from one Sun, computed in `features/orbit/sun.ts` from the clock
alone by the Astronomical Almanac's low-precision formulae — including the equation of time and the
declination, which is what tilts the terminator with the season. **The orbit stays a fiction and the
sunlight does not**: where the Sun stands over the Earth needs nothing measured, so it is exact for
the real planet even though the satellite drawn against it is not, and the widget prints the
subsolar point so the shading is checkable rather than decorative. Which instant to draw is
`features/orbit/useSunInstant.ts`: now, because the globe is on the live page only. `sun.test.ts` asserts against the almanac rather than against a
previous run — solstice declinations, equinoxes, and the equation of time at its annual extremes.

**The bundled recording is a placeholder.** `client/scripts/make-placeholder-recording.mjs` generates
it and it is meant to be thrown away — the `replay` build should carry a real walk exported from the
satellite. The public demo does not use it since 2026-12-28: it is a simulated flight. The stack has run on the Pi twice, and there are recorded missions, so what Stage 7 waits
on is a *walk* rather than a working satellite. See the note under Stage 6 above for what the export
must carry first.

**Commands are unrestricted by design, for now — with one exception.** The dashboard publishes onto
`cubesat/command` exactly as the radio does — one vocabulary, whatever the channel. When `GROUND`
falls back to its own access point the satellite may be in a public room, so a visitor can send
`set_profile flight` or `reboot` and end the session by taking the access point down. The ground vocabulary has no `poweroff`, so
the worst case is a nuisance. If it becomes one in a real room, the fix is a per-profile command
allowlist enforced on the satellite, not a change to the broker ACL — that file cannot see which
profile is active.

The exception is `delete_mission`, added 2026-09-02, because erasing somebody's recorded flight is
not a nuisance. DHS refuses it outright while the access point is up (or the network mode is
unknown) — the archive dialog mirrors that by disabling DELETE with the reason — and it deliberately has **no compact spelling**
on the satellite, so it is in neither the radio vocabulary nor this console's mirror of it — the
archive dialog is the only thing here that sends it. When the general fence is built, the
network-shaped half of that is what it should look like.

**The field dashboard has never met a real node.** Everything is tested against parsed lines and
`cubesat-receiver --simulate`. What the bench has to settle, with the satellite in `FLIGHT` and a
second Meshtastic node holding the `CubeSat` channel: that the channel is found by its name, that a
beacon arrives with its RSSI, SNR and hops, that a command typed on the page is answered, and that
unplugging the node is reported and recovered from. Two things it does not do: the map tiles come
from the internet, so with no network the track is drawn on an empty map; and there is no archive
view, although everything heard is kept in the receiver's database.

**There is no end-to-end test.** The Cypress spec went with the PHP backend: it stubbed
`/api/cubesat/*` endpoints that no longer exist and asserted on widgets that were rewritten, so it
could not have passed. It was deleted rather than left as a file nobody runs — it was wired into
neither CI nor `package.json`. The replacement is cheaper than the original was: a
`PUBLIC_SOURCE=replay` build needs no interception at all, because the page carries its own data.
Stage 6 is the natural place for it, once there is a timeline worth driving.

**Little here has run against a real satellite.** Every source is exercised against a fake or a
recording in the tests. The page has been open in front of the hardware twice (2026-08-28 and
2026-08-31, the second of which found two display bugs), but everything since — the widget passes,
the camera, the timeline, and the 2026-09-01 replay work — has been written and tested without one.
The next deploy is where they meet it.

**The chart line should break on a gap in the data.** The last open item from the 2026-08-31 run: a
recorder that stops when `FLIGHT` is left and resumes on the next trip leaves a hole, and a line
drawn straight through it invents a trend. Worth doing whichever source answered `/api/telemetry` —
gaps happen *within* a mission too.
