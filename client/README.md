# CubeSat Ground Station — client

The React dashboard. One UI, two data sources chosen at build time (see the repository
[README](../README.md) for the architecture).

```bash
corepack enable                   # yarn 4, pinned in package.json
yarn install
yarn dev                          # http://localhost:3000, live source; /api proxied to DASHBOARD_URL
yarn demo                         # the same, replaying the bundled recording
yarn test && yarn typecheck && yarn eslint:check && yarn prettier:check
yarn contract:update latest       # refresh src/contract/satellite-contract.json (tag, latest or a sim checkout)
yarn build                        # live: the satellite's copy, served by cubesat-dashboard
                                  # (released as dashboard-live.tar.gz by release.yml)
yarn build:demo                   # replay: the public demo
```

## The public demo

`yarn build:demo` produces a static site in `dist/` for **https://cubesat.miksoft.pro/**:

- No backend. The recording is compiled into the bundle; there is no MQTT client in it and no
  request to any satellite. Typed queries are answered from the recording; commands are refused
  ("this is a recording").
- Served from the domain root: asset URLs start at `/`.
- `deploy/demo/.htaccess` is copied in for Apache (SPA fallback for refreshes and stale deep links,
  cache headers). Any other static host works too; give it an `index.html` fallback.
- Deployed by `.github/workflows/deploy.yml` on every push to `main` that touches `client/` (or by hand: `gh workflow run deploy.yml`), which uploads `dist/` over FTPS.
