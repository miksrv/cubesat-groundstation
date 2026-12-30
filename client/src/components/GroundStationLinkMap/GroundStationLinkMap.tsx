import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
    AttributionControl,
    CircleMarker,
    MapContainer,
    Marker,
    Polyline,
    TileLayer,
    Tooltip,
    useMap
} from 'react-leaflet'
import L from 'leaflet'
import { Container, Skeleton } from 'simple-react-ui-kit'

import type { OperatorLocation } from '../../features/location/useOperatorLocation'
import type { OrbitState } from '../../features/orbit/simulate'
import type { AdcsStatus, CommsStatus, HostNetwork, HostStatus } from '../../features/telemetry/types'
import { distanceLabel } from '../../features/timeline/labels'
import StatRow from '../common/StatRow/StatRow'

import 'leaflet/dist/leaflet.css'
import styles from './GroundStationLinkMap.module.scss'

interface Props {
    adcs: AdcsStatus | null
    comms: CommsStatus | null
    /** For the Wi-Fi half of the link, which HOSTD owns. */
    host: HostStatus | null
    isLoading: boolean
    /** Where the person watching is, from their browser. The link is drawn to
     *  them when known, to {@link DEFAULT_GROUND_STATION} otherwise. */
    operator?: OperatorLocation
    /**
     * The public demo has no satellite to place: it passes the simulated orbit
     * instead, and the map flies the satellite along it, labelled as simulated.
     * Never set on the live page — a real fix and an invented one on the same
     * map would be the confusion `orbit/simulate.ts` exists to prevent.
     */
    orbit?: OrbitState | null
}

/** The default ground station: the demo's, and the live page's until the
 *  browser says where its user is. Deliberately a public place. */
const DEFAULT_GROUND_STATION = { name: 'ORENBURG, RUSSIA', lat: 51.7727, lon: 55.0988 }

/** Why the link is drawn to the default rather than to the person. */
const FALLBACK_REASON: Partial<Record<OperatorLocation['status'], string>> = {
    asking: 'waiting for your location',
    denied: 'location not shared',
    unavailable: 'location unavailable',
    insecure: 'location needs HTTPS'
}

/** Great-circle distance in metres, for the "to you" readout. */
export const distanceMetres = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
    const r = 6_371_000
    const dPhi = toRad(lat2 - lat1)
    const dLambda = toRad(lon2 - lon1)
    const a = Math.sin(dPhi / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLambda / 2) ** 2
    return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)))
}

// Custom satellite icon
const satelliteIcon = L.divIcon({
    className: styles.satelliteIcon,
    html: `<div class="${styles.satelliteMarker}">
        <span class="${styles.satellitePulse}"></span>
        <span class="${styles.satelliteCore}">🛰️</span>
    </div>`,
    iconSize: [40, 40],
    iconAnchor: [20, 20]
})

/**
 * How close the map is drawn for a ground speed, slowest first: standing still
 * close enough to see the street, walking a little wider, cycling or driving
 * wider still, and anything faster than a car at a regional scale. Speeds are
 * the receiver's, in m/s.
 */
const ZOOM_BANDS: ReadonlyArray<{ below: number; zoom: number }> = [
    { below: 0.5, zoom: 17 }, // standing: GNSS noise alone is a few tenths of a m/s
    { below: 2.5, zoom: 16 }, // walking
    { below: 8, zoom: 15 }, // running, cycling
    { below: 35, zoom: 13 }, // a car
    { below: 100, zoom: 11 }, // a train
    { below: Infinity, zoom: 8 } // anything faster
]

/** How far past a band's edge the speed must go before the zoom changes. */
const HYSTERESIS = 0.25

/**
 * The zoom for a speed, given the band the map is in now.
 *
 * With hysteresis: a stationary receiver reports a few tenths of a metre per
 * second of noise, and a walk wavers around 1–2 m/s, so plain thresholds would
 * zoom in and out on every fix. The map leaves its current band only once the
 * speed is clearly past the edge — a quarter beyond it either way.
 */
export const zoomForSpeed = (speed: number, current: number | null = null): number => {
    const band = ZOOM_BANDS.findIndex((b) => speed < b.below)
    const at = current == null ? -1 : ZOOM_BANDS.findIndex((b) => b.zoom === current)
    if (at < 0 || band === at) {
        return ZOOM_BANDS[band].zoom
    }
    if (band > at) {
        // Faster: past the upper edge of the current band by a margin.
        return speed >= ZOOM_BANDS[at].below * (1 + HYSTERESIS) ? ZOOM_BANDS[band].zoom : current!
    }
    // Slower: below the lower edge of the current band by a margin.
    const lower = ZOOM_BANDS[at - 1].below
    return speed < lower * (1 - HYSTERESIS) ? ZOOM_BANDS[band].zoom : current!
}

interface MapUpdaterProps {
    position: [number, number] | null
    speed: number | null
    /** False once the user has zoomed by hand: their zoom is kept. */
    autoZoom: boolean
    onUserZoom: () => void
}

/**
 * Follows the satellite while it has a fix, and leaves the view where it was
 * when it has none — a lost fix is not a reason to fly the map to 0,0.
 *
 * The zoom follows the speed (see `zoomForSpeed`) until the user zooms by hand;
 * from then on their zoom is kept and only the centre follows, until they ask
 * for the automatic zoom back. A zoom this component asked for is told apart
 * from the user's by a flag set just before it asks.
 */
const MapUpdater: React.FC<MapUpdaterProps> = ({ position, speed, autoZoom, onUserZoom }) => {
    const map = useMap()
    const ours = useRef(false)
    const lat = position?.[0]
    const lng = position?.[1]

    useEffect(() => {
        const started = () => {
            if (!ours.current) {
                onUserZoom()
            }
        }
        const ended = () => {
            ours.current = false
        }
        map.on('zoomstart', started)
        map.on('zoomend', ended)
        return () => {
            map.off('zoomstart', started)
            map.off('zoomend', ended)
        }
    }, [map, onUserZoom])

    useEffect(() => {
        if (lat == null || lng == null) {
            return
        }
        const zoom = map.getZoom()
        const target = autoZoom && speed != null ? zoomForSpeed(speed, zoom) : zoom
        if (target !== zoom) {
            ours.current = true
        }
        map.setView([lat, lng], target, { animate: true })
    }, [lat, lng, speed, autoZoom, map])

    return null
}

function toRad(deg: number): number {
    return (deg * Math.PI) / 180
}
const toDeg = (rad: number): number => (rad * 180) / Math.PI

/**
 * Interpolate points along the great-circle path between two lat/lng
 * coordinates (spherical slerp), so the link line curves realistically on
 * the map instead of a naive straight line between the two points.
 */
const greatCirclePoints = (
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
    segments = 32
): Array<[number, number]> => {
    const phi1 = toRad(lat1)
    const lambda1 = toRad(lon1)
    const phi2 = toRad(lat2)
    const lambda2 = toRad(lon2)

    const d =
        2 *
        Math.asin(
            Math.sqrt(
                Math.sin((phi2 - phi1) / 2) ** 2 +
                    Math.cos(phi1) * Math.cos(phi2) * Math.sin((lambda2 - lambda1) / 2) ** 2
            )
        )

    if (d === 0) {
        return [[lat1, lon1]]
    }

    const points: Array<[number, number]> = []
    for (let i = 0; i <= segments; i++) {
        const f = i / segments
        const a = Math.sin((1 - f) * d) / Math.sin(d)
        const b = Math.sin(f * d) / Math.sin(d)
        const x = a * Math.cos(phi1) * Math.cos(lambda1) + b * Math.cos(phi2) * Math.cos(lambda2)
        const y = a * Math.cos(phi1) * Math.sin(lambda1) + b * Math.cos(phi2) * Math.sin(lambda2)
        const z = a * Math.sin(phi1) + b * Math.sin(phi2)
        const phi = Math.atan2(z, Math.sqrt(x * x + y * y))
        const lambda = Math.atan2(y, x)
        points.push([toDeg(phi), toDeg(lambda)])
    }
    return points
}

/**
 * Split a path into segments wherever it crosses the antimeridian (a jump of
 * more than 180° in longitude between consecutive points). Leaflet draws a
 * straight line between consecutive positions on its flat projection, so an
 * unsplit path crossing ±180° would otherwise be rendered as one long line
 * stretching across the entire map instead of wrapping around the edge.
 */
const splitAtAntimeridian = (points: Array<[number, number]>): Array<Array<[number, number]>> => {
    if (points.length < 2) {
        return points.length ? [points] : []
    }

    const segments: Array<Array<[number, number]>> = []
    let current: Array<[number, number]> = [points[0]]

    for (let i = 1; i < points.length; i++) {
        const [, prevLon] = points[i - 1]
        const [, lon] = points[i]
        if (Math.abs(lon - prevLon) > 180) {
            segments.push(current)
            current = []
        }
        current.push(points[i])
    }
    segments.push(current)

    return segments.filter((segment) => segment.length > 1)
}

/**
 * The Wi-Fi mode in words. An access point raised because no known network
 * connected says so: it is the satellite asking to be found, not a profile
 * somebody chose, and the two call for different things from whoever is
 * looking at the page.
 */
const wifiLabel = (network: HostNetwork): string => {
    if (network.mode === 'ap') {
        return network.fallback ? 'AP (fallback)' : 'access point'
    }
    return network.mode
}

const GroundStationLinkMap: React.FC<Props> = React.memo(({ adcs, comms, host, isLoading, operator, orbit }) => {
    const showSkeleton = isLoading && !adcs && !orbit
    const located = operator?.status === 'located' && operator.lat != null && operator.lon != null
    const station =
        located && operator.lat != null && operator.lon != null
            ? {
                  name: operator.accuracy != null ? `YOU (±${distanceLabel(operator.accuracy)})` : 'YOU',
                  lat: operator.lat,
                  lon: operator.lon
              }
            : DEFAULT_GROUND_STATION
    const fallbackReason = operator ? FALLBACK_REASON[operator.status] : undefined
    // Why the station is where it is. A tooltip rather than inline text: the
    // reason in brackets wrapped the bottom row onto several lines.
    const stationTitle =
        !located && fallbackReason
            ? `Default ground station: ${fallbackReason}`
            : located
              ? 'Your position, from this browser. It stays in this tab.'
              : undefined
    // The zoom follows the speed until somebody zooms by hand.
    const [autoZoom, setAutoZoom] = useState(true)
    const userZoomed = useCallback(() => setAutoZoom(false), [])

    /*
      Only a real fix goes on the map. The GNSS sub-object always carries the
      *last known* position and never blocks the poll loop, so with no signal it
      holds stale coordinates and `fix: false` — drawing those would put the
      satellite somewhere it is not. And 0,0 is a real place in the Gulf of
      Guinea, which is exactly what this receiver reports when it has nothing.
    */
    const gnss = adcs?.gnss
    const position: [number, number] | null = orbit
        ? [orbit.latDeg, orbit.lonDeg]
        : gnss?.fix === true && gnss.lat != null && gnss.lon != null
          ? [gnss.lat, gnss.lon]
          : null
    const currentLat = position?.[0] ?? null
    const currentLng = position?.[1] ?? null
    // Null when the receiver did not report one: a withheld altitude is drawn
    // as a dash, never as sea level.
    const currentAlt = orbit ? orbit.altitudeKm * 1000 : position != null ? (gnss?.alt ?? null) : null
    const toStation =
        currentLat != null && currentLng != null
            ? distanceMetres(currentLat, currentLng, station.lat, station.lon)
            : null

    const linkSegments = useMemo(() => {
        if (currentLat == null || currentLng == null) {
            return []
        }
        const points = greatCirclePoints(currentLat, currentLng, station.lat, station.lon)
        return splitAtAntimeridian(points)
    }, [currentLat, currentLng, station.lat, station.lon])

    // Simplified footprint radius: visible coverage ≈ sqrt(2 * R * h + h²).
    // The receiver reports altitude in metres; this formula wants kilometres,
    // and feeding it metres once inflated a 116 m walk into a 116 km orbit.
    const footprintRadius = useMemo(() => {
        const earthRadius = 6371 // km
        if (currentAlt == null || currentAlt <= 0) {
            return 500
        }
        const altKm = currentAlt / 1000
        const radius = Math.sqrt(2 * earthRadius * altKm + altKm * altKm)
        return Math.min(radius, 3000)
    }, [currentAlt])

    const autoZoomButton = !autoZoom ? (
        <button
            type='button'
            className={styles.layerButton}
            onClick={() => setAutoZoom(true)}
            title='Zoom by speed again: close when standing still, wider when moving'
        >
            AUTO ZOOM
        </button>
    ) : null
    if (showSkeleton) {
        return (
            <Container
                title='Ground Station Link'
                className={styles.panel}
            >
                <Skeleton style={{ height: '300px', width: '100%' }} />
            </Container>
        )
    }

    return (
        <Container
            title='Ground Station Link'
            className={styles.panel}
            action={autoZoomButton ?? undefined}
        >
            <div className={styles.mapWrapper}>
                <MapContainer
                    // Where the map opens before any fix: the ground station,
                    // a real place this page knows, rather than 0,0.
                    center={position ?? [station.lat, station.lon]}
                    zoom={3}
                    className={styles.map}
                    scrollWheelZoom={false}
                    worldCopyJump={true}
                    attributionControl={false}
                >
                    {/* Without the Leaflet prefix; the tiles' own credit stays. */}
                    <AttributionControl prefix={false} />
                    {/* Esri's dark grey canvas: no key and no account. Carto's
                        dark_all, used until 2026-12-06, began answering every
                        keyless request with an "API KEY REQUIRED" tile. The
                        attribution is a condition of using these tiles. */}
                    <TileLayer
                        url='https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'
                        attribution='Tiles &copy; Esri'
                        maxNativeZoom={16}
                    />

                    <MapUpdater
                        position={position}
                        // An orbit is not zoomed by speed: 7.7 km/s would ask
                        // for the whole planet, and zoom 3 already shows it.
                        speed={!orbit && gnss?.fix === true ? (gnss.speed ?? null) : null}
                        autoZoom={autoZoom}
                        onUserZoom={userZoomed}
                    />

                    {linkSegments.map((segment, idx) => (
                        <Polyline
                            key={`link-${idx}`}
                            positions={segment}
                            pathOptions={{ color: '#22c55e', weight: 2, opacity: 0.8, dashArray: '6, 6' }}
                        />
                    ))}

                    {position != null && (
                        <CircleMarker
                            center={position}
                            // Display floor only: a walking-height footprint is
                            // under a pixel, and an invisible marker reads as a
                            // missing satellite rather than a low one.
                            radius={Math.max(6, footprintRadius / 50)}
                            pathOptions={{ color: '#22c55e', fillColor: '#22c55e', fillOpacity: 0.1, weight: 1 }}
                        />
                    )}

                    {position != null && (
                        <Marker
                            position={position}
                            icon={satelliteIcon}
                        >
                            <Tooltip
                                permanent
                                direction='top'
                                offset={[0, -20]}
                                className={styles.tooltip}
                            >
                                <div className={styles.tooltipContent}>
                                    {orbit && <div>SIMULATED ORBIT</div>}
                                    <div>
                                        Alt:{' '}
                                        {currentAlt != null
                                            ? orbit
                                                ? `${orbit.altitudeKm} km`
                                                : `${currentAlt.toFixed(1)} m`
                                            : '—'}
                                    </div>
                                    {located && toStation != null && <div>To you: {distanceLabel(toStation)}</div>}
                                </div>
                            </Tooltip>
                        </Marker>
                    )}

                    <CircleMarker
                        center={[station.lat, station.lon]}
                        radius={6}
                        pathOptions={{ color: '#f97316', fillColor: '#f97316', fillOpacity: 0.8, weight: 2 }}
                    >
                        <Tooltip
                            direction='top'
                            offset={[0, -5]}
                        >
                            {station.name}
                            {toStation != null ? ` · ${distanceLabel(toStation)} to the satellite` : ''}
                        </Tooltip>
                    </CircleMarker>
                </MapContainer>
            </div>

            <div className={styles.info}>
                {/*
                  RSSI, SNR, latency, packet loss and a bitrate used to be here.
                  **None of them is telemetry on this satellite.** The radio is a
                  Heltec running Meshtastic, which does the framing, retries and
                  encryption itself and reports none of that back over the serial
                  link; SNR exists only on a message that has already arrived.
                  What COMMS does publish is whether the node answered, which
                  node it is, which mesh channel it takes commands from, whether the scheduled beacon runs, whether it is still
                  listening, and when an uplink last landed — so that is what is
                  shown.
                */}
                <div className={styles.coords}>
                    <div className={styles.coord}>
                        <span>Radio</span>
                        <b>{comms?.radio ? (comms.radio.present ? 'answered' : 'silent') : '—'}</b>
                    </div>
                    <div className={styles.coord}>
                        <span>Node</span>
                        <b>{comms?.radio?.node ?? '—'}</b>
                    </div>
                    {/*
                      Beside the node because two radios have to agree on it
                      before a conversation is possible, and it is invisible
                      from the outside: since 2026-09-03 the satellite acts on an
                      uplink only if it arrived on this mesh channel. A ground
                      station one index out transmits perfectly, receives
                      perfectly and is never answered — a fault with no symptom
                      except silence, and this number is the five-second check
                      for it.
                    */}
                    <div
                        className={styles.coord}
                        title='Commands are acted on only from this mesh channel. A ground node on another index is heard and ignored.'
                    >
                        <span>Cmd channel</span>
                        <b>{comms?.commandChannel != null ? comms.commandChannel : '—'}</b>
                    </div>
                    <div className={styles.coord}>
                        <span>Last uplink</span>
                        <b>
                            {comms?.lastUplink != null
                                ? new Date(comms.lastUplink * 1000).toLocaleTimeString(undefined, { hour12: false })
                                : 'none'}
                        </b>
                    </div>
                </div>
                {/*
                  The other link. HOSTD owns the Wi-Fi — in GROUND the satellite
                  joins a known network and raises its own access point only if
                  none connects (the fallback), in FLIGHT it is offline — and
                  until now none of that reached the page: a satellite that had
                  dropped to AP mode looked identical to one on the house network.
                */}
                <div className={styles.coords}>
                    <div className={styles.coord}>
                        <span>Wi-Fi</span>
                        <b>{host?.network ? wifiLabel(host.network) : '—'}</b>
                    </div>
                    <div className={styles.coord}>
                        <span>SSID</span>
                        <b>{host?.network?.ssid ?? '—'}</b>
                    </div>
                    {/* Where to point a browser. Read off the interface by HOSTD,
                        so it is the address the satellite actually holds rather
                        than the one a config file hoped for. */}
                    <div className={styles.coord}>
                        <span>Address</span>
                        <b>{host?.network?.address ?? '—'}</b>
                    </div>
                    <div className={styles.coord}>
                        <span>Clients</span>
                        <b>{host?.network?.clients ?? '—'}</b>
                    </div>
                </div>
                <div className={styles.bottomRow}>
                    <div className={styles.uplinkDownlink}>
                        {/*
                          Quiet and deaf are different states, and this is the
                          only place the difference is visible: a satellite that
                          has stopped beaconing and still listens is the way back
                          in from SAFE, not a fault.

                          The row was labelled `Transmitting` until 2026-09-03,
                          and that had become a lie: the flag rations the
                          *scheduled* beacon, while a reply to an accepted
                          command goes out on `Listening` alone. So a satellite
                          reading `Transmitting: no` was answering commands the
                          whole time, and an operator who believed this row would
                          have read an unanswered command as the flag's doing.
                          `Beacon on|off` is the same value under the name of
                          what it actually decides.
                        */}
                        <StatRow
                            label='Beacon'
                            value={comms ? (comms.beaconEnabled ? 'on' : 'off') : '—'}
                            mono
                        />
                        {/* `Listening` used to sit here, and in every profile that
                            runs COMMS it read `yes`: a row that cannot change
                            says nothing. Where the link is drawn to does. */}
                        <StatRow
                            label='Station'
                            value={<span title={stationTitle}>{station.name}</span>}
                            mono
                        />
                    </div>
                    <div className={styles.legend}>
                        <div className={styles.legendItem}>
                            <span
                                className={styles.legendLine}
                                style={{ borderColor: '#22c55e' }}
                            />
                            <span>Ground Station Link</span>
                        </div>
                        <div className={styles.legendItem}>
                            <span
                                className={styles.legendDot}
                                style={{ background: '#f97316' }}
                            />
                            <span title={stationTitle}>Ground Station</span>
                        </div>
                    </div>
                </div>
            </div>
        </Container>
    )
})

GroundStationLinkMap.displayName = 'GroundStationLinkMap'
export default GroundStationLinkMap
