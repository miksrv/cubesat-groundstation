/**
 * The photograph a replayed mission had taken by the playhead.
 *
 * A mission photographs itself every 30 seconds while it is open, and those
 * frames are on the satellite's card under the mission's own directory — so a
 * replay can show them changing as it plays, which is most of what makes a
 * replayed walk look like a walk rather than a chart.
 *
 * **The frame shown is the last one whose moment has passed**, never the
 * nearest. Showing a photograph before it was taken would put the satellite
 * somewhere it had not reached yet, which is the same class of mistake as
 * drawing a stale GNSS fix as current — and it is the one the whole timeline
 * exists to avoid.
 *
 * The listing is fetched once per mission, not per tick: the names carry the
 * capture time, so choosing between them is arithmetic rather than a request.
 * An unreachable archive costs the photograph and nothing else — every other
 * widget keeps replaying.
 */

import { useEffect, useMemo, useState } from 'react'

import type { CameraShot, PhotoFile } from '../telemetry/types'
import { captureTimeFromName, getSource } from '../telemetry/useSource'

export interface DatedPhoto extends PhotoFile {
    /** Epoch seconds of the capture, from the file name (UTC). */
    at: number
}

/**
 * A mission's photographs, oldest first, each with its capture time. Fetched
 * once per mission. Shared by the replayed camera and the photo pins on the
 * mission's map, so both show the same set.
 */
export const useMissionPhotos = (missionId: number | null): DatedPhoto[] => {
    const [photos, setPhotos] = useState<DatedPhoto[]>([])

    useEffect(() => {
        const source = getSource()
        if (missionId == null || !source.capabilities.photos) {
            setPhotos([])
            return
        }
        let cancelled = false
        source
            .listPhotos(missionId)
            .then((listed) => {
                if (cancelled) {
                    return
                }
                // A frame whose name carries no time cannot be placed on the
                // timeline at all, so it is dropped rather than shown at the
                // wrong instant.
                const dated: DatedPhoto[] = []
                for (const photo of listed) {
                    const at = captureTimeFromName(photo.name)
                    if (at != null) {
                        dated.push({ ...photo, at })
                    }
                }
                dated.sort((left, right) => left.at - right.at)
                setPhotos(dated)
            })
            .catch(() => {
                // Survivable: the widget says it has no photograph, which is
                // true of what it can reach.
                if (!cancelled) {
                    setPhotos([])
                }
            })
        return () => {
            cancelled = true
        }
    }, [missionId])

    return photos
}

/** The frame on screen at the playhead: the last one already taken. */
export const useReplayShot = (photos: DatedPhoto[], missionId: number | null, playhead: number): CameraShot | null =>
    useMemo(() => {
        let shown: DatedPhoto | null = null
        for (const photo of photos) {
            if (photo.at > playhead) {
                break
            }
            shown = photo
        }
        if (shown == null || missionId == null) {
            return null
        }
        return {
            src: shown.url,
            kind: 'mission_frame',
            file: shown.name,
            timestamp: shown.at,
            missionId,
            // Not in the listing, and not worth a request per frame: the widget
            // renders a dash, which is honest.
            sizeBytes: null
        }
    }, [photos, playhead, missionId])
