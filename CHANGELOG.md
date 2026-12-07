# Changelog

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
