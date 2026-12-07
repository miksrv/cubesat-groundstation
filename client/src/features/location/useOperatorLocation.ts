import { useEffect, useState } from 'react'

/**
 * Where the person looking at the dashboard is, from their own browser.
 *
 * The Ground Station Link map draws the link from the satellite to *somebody*.
 * Until 2026-12-06 that was always Orenburg, a fixed point that is the right
 * answer for a public demo and the wrong one for an operator standing next to
 * the satellite in a park. So the live page asks the browser, and Orenburg is
 * what it falls back to.
 *
 * Privacy, deliberately: the position stays in this tab's memory. It is never
 * published, never sent to the satellite, never stored, and the bundled
 * defaults name no real person's address.
 *
 * Browsers only answer on a secure origin (HTTPS, or localhost). The dashboard
 * on the satellite is plain HTTP on the local network, so there the answer is
 * `insecure` and the map says why it is showing Orenburg rather than guessing.
 */

export type LocationStatus =
    /** Not asked: the source is a recording, or the hook is disabled. */
    | 'off'
    /** Asked, no answer yet. */
    | 'asking'
    | 'located'
    /** The person said no, or the browser said no for them. */
    | 'denied'
    /** No geolocation in this browser, or it could not fix a position. */
    | 'unavailable'
    /** Not a secure origin: the browser will not even ask. */
    | 'insecure'

export interface OperatorLocation {
    status: LocationStatus
    lat: number | null
    lon: number | null
    /** Metres, as the browser estimates it. */
    accuracy: number | null
}

const NOWHERE = { lat: null, lon: null, accuracy: null }

/** One position a minute is plenty: a person does not outrun a radio link. */
const MAX_AGE_MS = 60_000

const initial = (enabled: boolean): OperatorLocation => {
    if (!enabled) {
        return { status: 'off', ...NOWHERE }
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
        return { status: 'insecure', ...NOWHERE }
    }
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
        return { status: 'unavailable', ...NOWHERE }
    }
    return { status: 'asking', ...NOWHERE }
}

export const useOperatorLocation = (enabled: boolean): OperatorLocation => {
    const [location, setLocation] = useState<OperatorLocation>(() => initial(enabled))

    useEffect(() => {
        const start = initial(enabled)
        setLocation(start)
        if (start.status !== 'asking') {
            return undefined
        }
        const { geolocation } = navigator
        const id = geolocation.watchPosition(
            (position) =>
                setLocation({
                    status: 'located',
                    lat: position.coords.latitude,
                    lon: position.coords.longitude,
                    accuracy: position.coords.accuracy
                }),
            (error) =>
                // A failure after a fix keeps the fix: a phone losing its
                // signal for a moment has not moved to Orenburg.
                setLocation((previous) =>
                    previous.status === 'located'
                        ? previous
                        : {
                              status: error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable',
                              ...NOWHERE
                          }
                ),
            { enableHighAccuracy: false, maximumAge: MAX_AGE_MS }
        )
        return () => geolocation.clearWatch(id)
    }, [enabled])

    return location
}
