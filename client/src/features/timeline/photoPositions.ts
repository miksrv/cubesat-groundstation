/**
 * Where on the track each photograph of a mission was taken.
 *
 * A mission frame carries no position of its own (only a photograph taken with
 * an overlay has a sidecar), but its file name carries the UTC second it was
 * taken, and the mission's telemetry carries a GNSS fix every row. So the
 * position is the fix of the **nearest recorded row**, and only when that row
 * is close enough in time to vouch for it: a photograph taken during a gap in
 * the fixes is left off the map rather than pinned to wherever the satellite
 * was a minute earlier. The gap travels with the pin so the page can say how
 * far apart the two instants were.
 */

import type { TelemetryRecord } from '../telemetry/types'

import { epochOf } from './playback'
import type { DatedPhoto } from './useReplayShot'

/** The furthest a row may be from the photograph and still place it. A walk
 *  covers ~40 m in 30 s, so beyond this the pin is a guess. */
export const MAX_POSITION_GAP_SEC = 30

export interface PlacedPhoto {
    photo: DatedPhoto
    lat: number
    lon: number
    /** Seconds between the photograph and the row its position came from. */
    gapSec: number
}

interface Fix {
    at: number
    lat: number
    lon: number
}

/** Rows with a real fix, oldest first. Shared with the track it is drawn on. */
export const fixesOf = (track: TelemetryRecord[]): Fix[] => {
    const fixes: Fix[] = []
    for (const row of track) {
        const { fix, lat, lon } = row.gnss
        if (fix === true && lat != null && lon != null) {
            fixes.push({ at: epochOf(row.timestamp), lat, lon })
        }
    }
    return fixes.sort((left, right) => left.at - right.at)
}

export const placePhotos = (
    photos: DatedPhoto[],
    track: TelemetryRecord[],
    maxGapSec: number = MAX_POSITION_GAP_SEC
): PlacedPhoto[] => {
    const fixes = fixesOf(track)
    if (fixes.length === 0) {
        return []
    }
    const placed: PlacedPhoto[] = []
    for (const photo of photos) {
        // The first fix at or after the photograph, and the one before it.
        let low = 0
        let high = fixes.length
        while (low < high) {
            const middle = (low + high) >> 1
            if (fixes[middle].at < photo.at) {
                low = middle + 1
            } else {
                high = middle
            }
        }
        const candidates = [fixes[low - 1], fixes[low]].filter((fix): fix is Fix => fix != null)
        const nearest = candidates.reduce((best, fix) =>
            Math.abs(fix.at - photo.at) < Math.abs(best.at - photo.at) ? fix : best
        )
        const gapSec = Math.abs(nearest.at - photo.at)
        if (gapSec <= maxGapSec) {
            placed.push({ photo, lat: nearest.lat, lon: nearest.lon, gapSec })
        }
    }
    return placed
}
