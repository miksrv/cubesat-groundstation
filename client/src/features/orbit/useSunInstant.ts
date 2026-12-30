import { useEffect, useState } from 'react'

/**
 * Which instant the daylight on the globe is drawn for: now. The globe is on
 * the live page only, where the satellite, or the demo's simulated one, is
 * flying at this moment.
 */

/** How often the wall clock is re-read. The subsolar point moves 0.25° of
 *  longitude a minute, so a minute's staleness is a quarter of a degree — far
 *  below what a terminator drawn 64 segments to a sphere can show, and this
 *  re-renders the scene, so it should not be a per-second affair. */
const TICK_MS = 30_000

export const useSunInstant = (): number => {
    const [now, setNow] = useState(() => Date.now() / 1000)

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now() / 1000), TICK_MS)
        return () => clearInterval(timer)
    }, [])

    return now
}
