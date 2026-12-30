import { defineConfig } from '@rsbuild/core'
import { pluginReact } from '@rsbuild/plugin-react'
import { pluginSass } from '@rsbuild/plugin-sass'

/**
 * Which data source this bundle talks to is decided here, at build time.
 *
 *   PUBLIC_SOURCE=live        the satellite (the default, and what runs on the Pi)
 *   PUBLIC_SOURCE=radio       the field dashboard, served by the receiver in
 *                             `../receiver`, which reads a Meshtastic node
 *   PUBLIC_SOURCE=simulation  a simulated satellite in orbit — the public demo,
 *                             which has no backend of any kind
 *   PUBLIC_SOURCE=replay      the bundled recording, for working on the trip
 *                             layout with no satellite around
 *
 * Inlined as a literal rather than read at runtime, so the branch that is not
 * taken is dead code and rspack drops it: the static build carries no MQTT
 * client, and the satellite's build carries no simulation.
 */
const SOURCE = ['radio', 'simulation', 'replay'].find((source) => source === process.env.PUBLIC_SOURCE) ?? 'live'

/**
 * Where `yarn dev` sends `/api`: the satellite's dashboard service. It listens
 * on 80 by default (`DASHBOARD_PORT` on the satellite), and a copy run on a
 * laptop sets a port above 1024 — so the same variable picks it here.
 * `DASHBOARD_URL` overrides both, e.g. `DASHBOARD_URL=http://cubesat.local`
 * to develop against the real satellite.
 */
const DASHBOARD_URL = process.env.DASHBOARD_URL || `http://localhost:${process.env.DASHBOARD_PORT || 80}`

export default defineConfig({
    plugins: [pluginReact(), pluginSass()],
    html: {
        template: './src/index.html',
        title: 'CubeSat Ground Station'
    },
    server: {
        port: 3000,
        proxy: {
            // The dashboard service on the satellite. Only the archive goes over
            // HTTP — live telemetry arrives over the broker's own WebSocket
            // listener, which needs no proxy.
            '/api': { target: DASHBOARD_URL, changeOrigin: true }
        }
    },
    source: {
        entry: { index: './src/index.tsx' },
        define: {
            'process.env.PUBLIC_BROKER_URL': JSON.stringify(process.env.PUBLIC_BROKER_URL ?? ''),
            'process.env.PUBLIC_API_BASE': JSON.stringify(process.env.PUBLIC_API_BASE ?? '/api')
        }
    },
    resolve: {
        alias: {
            // The whole of the build-time swap. The module that is not chosen is
            // never imported, so it is never bundled.
            '#active-source': `./src/features/telemetry/sources/active.${SOURCE}.ts`
        }
    },
    output: {
        // The demo is served from the root of its own domain
        // (cubesat.miksoft.pro), so asset URLs stay absolute from `/` — the
        // default, spelled out because a sub-path deploy would need it changed.
        assetPrefix: '/',
        // The field dashboard goes where its receiver serves it from, so it
        // cannot be mistaken for the satellite's build in `dist`.
        distPath: { root: SOURCE === 'radio' ? '../receiver/web' : 'dist' },
        cleanDistPath: true,
        // Apache's SPA fallback, for the static demo host only. See the file.
        copy: SOURCE === 'simulation' ? [{ from: 'deploy/demo/.htaccess', to: '' }] : []
    }
})
