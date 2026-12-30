import React, { useEffect, useMemo } from 'react'
import * as THREE from 'three'

import { Line, OrbitControls, Stars, useTexture } from '@react-three/drei'

import earthDayUrl from '../../assets/earth/earth_day.jpg'
import earthNightUrl from '../../assets/earth/earth_night.png'
import type { OrbitState } from '../../features/orbit/simulate'
import { subsolarPoint } from '../../features/orbit/sun'
import type { TelemetryRecord } from '../../features/telemetry/types'
import { createEarthMaterial } from '../../three/earthMaterial'
import { latLonToVector3 } from '../../three/geo'

interface Props {
    latest: TelemetryRecord | null
    history: TelemetryRecord[]
    orbit: OrbitState | null
    /** Epoch seconds — the moment the daylight is drawn for. Chosen by
     *  `useSunInstant`, which is where the live/replay rule is written down. */
    sunInstant: number
}

const EARTH_RADIUS = 2
const EARTH_REAL_RADIUS_KM = 6371

/** How much of the history the track and the ring are drawn from: the newest
 *  rows, half an hour at the satellite's cadence. History is newest first. */
const TRACK_ROWS = 60

const Earth: React.FC<{ sunDirection: THREE.Vector3 }> = ({ sunDirection }) => {
    const [dayMap, nightMap] = useTexture([earthDayUrl, earthNightUrl])
    const material = useMemo(() => createEarthMaterial(dayMap, nightMap), [dayMap, nightMap])

    // The uniform is written, not baked in: the material depends on the
    // textures alone, so moving the terminator does not recompile the shader.
    // An effect runs after commit and before the next animation frame, so no
    // frame is ever drawn with the placeholder direction.
    useEffect(() => {
        material.uniforms.sunDirection.value.copy(sunDirection)
    }, [material, sunDirection])

    return (
        <mesh material={material}>
            <sphereGeometry args={[EARTH_RADIUS, 64, 64]} />
        </mesh>
    )
}

/**
 * Fit the orbital plane through two real ground-track positions (on the unit
 * sphere) and return a full ring of points around that plane at the given
 * radius. Returns null if the two positions are too close together to
 * define a stable plane (near-zero cross product).
 */
const fitOrbitalPlaneRing = (
    unitP1: THREE.Vector3,
    unitP2: THREE.Vector3,
    radius: number,
    segments = 128
): THREE.Vector3[] | null => {
    const normal = new THREE.Vector3().crossVectors(unitP1, unitP2)
    if (normal.lengthSq() < 1e-6) {
        return null
    }
    normal.normalize()

    const u = unitP1.clone().normalize()
    const v = new THREE.Vector3().crossVectors(normal, u).normalize()

    const points: THREE.Vector3[] = []
    for (let i = 0; i <= segments; i++) {
        const t = (i / segments) * Math.PI * 2
        points.push(
            new THREE.Vector3(
                radius * (Math.cos(t) * u.x + Math.sin(t) * v.x),
                radius * (Math.cos(t) * u.y + Math.sin(t) * v.y),
                radius * (Math.cos(t) * u.z + Math.sin(t) * v.z)
            )
        )
    }
    return points
}

/** Fallback ring built from the independently-simulated /orbit elements, used only when there isn't enough real ground-track data yet to fit a plane. */
const fallbackOrbitRing = (
    inclinationDeg: number,
    raanDeg: number,
    radius: number,
    segments = 128
): THREE.Vector3[] => {
    const inclinationRad = (inclinationDeg * Math.PI) / 180
    const raanRad = (raanDeg * Math.PI) / 180

    const raw: THREE.Vector3[] = []
    for (let i = 0; i <= segments; i++) {
        const t = (i / segments) * Math.PI * 2
        raw.push(new THREE.Vector3(radius * Math.cos(t), 0, radius * Math.sin(t)))
    }

    const inclineMatrix = new THREE.Matrix4().makeRotationZ(inclinationRad)
    const raanMatrix = new THREE.Matrix4().makeRotationY(raanRad)
    return raw.map((p) => p.applyMatrix4(inclineMatrix).applyMatrix4(raanMatrix))
}

interface OrbitRingProps {
    orbit: OrbitState | null
    latest: TelemetryRecord | null
    history: TelemetryRecord[]
}

const OrbitRing: React.FC<OrbitRingProps> = ({ orbit, latest, history }) => {
    // Only the fields the ring is built from. `orbit` is a fresh object every
    // second (the simulated position moves), and depending on it rebuilt 129
    // vectors and a Line geometry each time for a ring that had not changed.
    const inclinationDeg = orbit?.inclinationDeg ?? 51.6
    const raanDeg = orbit?.raanDeg ?? 0
    const simulatedAltitudeKm = orbit?.altitudeKm ?? null
    // The receiver reports metres; the ring wants kilometres. Read as km, a
    // 150 m walk put the ring 150 km up.
    const gnssAltitudeM = latest?.gnss.alt ?? null

    const points = useMemo(() => {
        const altitudeKm = gnssAltitudeM != null ? gnssAltitudeM / 1000 : (simulatedAltitudeKm ?? 500)
        const radius = EARTH_RADIUS * (1 + altitudeKm / EARTH_REAL_RADIUS_KM)

        // Fit the ring through the actual ground track (oldest vs. newest recent
        // fix gives the widest, most stable angular baseline) so it always
        // matches the real satellite position/inclination instead of the
        // independently-simulated /orbit elements.
        const validFixes = history.slice(0, TRACK_ROWS).filter((r) => r.gnss.lat != null && r.gnss.lon != null)
        if (validFixes.length >= 2) {
            const first = validFixes[0]
            const last = validFixes[validFixes.length - 1]
            const unitP1 = latLonToVector3(first.gnss.lat!, first.gnss.lon!, 1)
            const unitP2 = latLonToVector3(last.gnss.lat!, last.gnss.lon!, 1)
            const fitted = fitOrbitalPlaneRing(unitP1, unitP2, radius)
            if (fitted) {
                return fitted
            }
        }

        return fallbackOrbitRing(inclinationDeg, raanDeg, radius)
    }, [inclinationDeg, raanDeg, simulatedAltitudeKm, gnssAltitudeM, history])

    return (
        <Line
            points={points}
            color='#22c55e'
            transparent
            opacity={0.45}
            lineWidth={1}
        />
    )
}

const GroundTrack: React.FC<{ history: TelemetryRecord[] }> = ({ history }) => {
    const points = useMemo(() => {
        const radius = EARTH_RADIUS * 1.015
        return history
            .filter((r) => r.gnss.lat != null && r.gnss.lon != null)
            .slice(0, TRACK_ROWS)
            .map((r) => latLonToVector3(r.gnss.lat!, r.gnss.lon!, radius))
    }, [history])

    if (points.length < 2) {
        return null
    }

    return (
        <Line
            points={points}
            color='#3b82f6'
            lineWidth={1.5}
        />
    )
}

const SatelliteMarker: React.FC<{ latest: TelemetryRecord | null }> = ({ latest }) => {
    if (latest?.gnss.lat == null || latest?.gnss.lon == null) {
        return null
    }
    const position = latLonToVector3(latest.gnss.lat, latest.gnss.lon, EARTH_RADIUS * 1.02)

    return (
        <mesh position={position}>
            <sphereGeometry args={[0.035, 16, 16]} />
            <meshBasicMaterial color='#22c55e' />
        </mesh>
    )
}

const EarthScene: React.FC<Props> = ({ latest, history, orbit, sunInstant }) => {
    // Built with the same function the ground track and the satellite marker
    // use, so the lit half and the geography share one convention by
    // construction rather than by two matching comments.
    const sunDirection = useMemo(() => {
        const { latDeg, lonDeg } = subsolarPoint(sunInstant)
        return latLonToVector3(latDeg, lonDeg, 1)
    }, [sunInstant])

    return (
        <>
            <ambientLight intensity={0.15} />
            {/* Aimed at the Sun as well. Nothing in this scene is lit — the
                globe is a ShaderMaterial and everything else is unlit — but a
                light pointing somewhere the Sun is not is a contradiction
                waiting for the first object that does take lighting. */}
            <directionalLight
                position={sunDirection.clone().multiplyScalar(5)}
                intensity={1.2}
            />
            <Stars
                radius={50}
                depth={30}
                count={2000}
                factor={2}
                fade
            />
            <Earth sunDirection={sunDirection} />
            <OrbitRing
                orbit={orbit}
                latest={latest}
                history={history}
            />
            <GroundTrack history={history} />
            <SatelliteMarker latest={latest} />
            <OrbitControls
                autoRotate
                autoRotateSpeed={0.4}
                enableZoom
                enablePan={false}
                minDistance={3}
                maxDistance={10}
            />
        </>
    )
}

export default EarthScene
