# Changelog

## 1.3.0

A field dashboard that talks to the satellite by radio, and a public demo that flies a simulated satellite.

### Minor Changes

- Field dashboard: with a Meshtastic node on USB it shows the track, battery, link and radio log without Wi-Fi, and sends commands. It cannot reboot the satellite or switch its radio off
- Every release carries `cubesat-receiver.tar.gz`, the program behind the field dashboard, with its page already built
- The public demo is a simulated flight on the live dashboard, not a recording being played
- New version of the interface library

### Patch Changes

- The Leaflet label is gone from the maps
- The globe draws the newest part of the track, not the oldest
- On a phone the status bar no longer runs under the state badge
- The hidden weather widget and unused code are removed

## 1.2.0

A redesigned dashboard with a trip view, live camera video and a demo that redeploys itself.

### Minor Changes

- Two layouts: the live satellite, and a trip view with the track map and photographs placed on it
- LIVE button on the camera widget opens full-screen video from the satellite
- The console shows each command's result: accepted, done, refused or failed
- Status bar with a light per subsystem and the satellite's network and address
- Mission Events can be filtered to alerts only
- Temperatures are split by subsystem, with six telemetry charts
- The Ground Station Link map draws the link to where you are, in a browser on HTTPS
- The page warns when its contract version and the satellite's disagree
- Every release carries `dashboard-live.tar.gz`, the build the satellite installs
- The public demo redeploys on every push to main, without a moment of broken pages
