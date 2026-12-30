import { useEffect, useState } from 'react'

import type { TelemetryRecord } from './types'
import { getSource } from './useSource'

/** How many recorded rows are read, unless the page asks for more. */
const HISTORY_ROWS = 200

/**
 * How often the recorded history is re-read.
 *
 * Not a polling interval for the *live* view — that arrives by subscription and
 * costs nothing to keep current. This is only for what the satellite records
 * rather than publishes: the host's CPU, RAM and disk, and the chart history.
 * DHS writes one row every 30 s in `NOMINAL`, so asking much faster than that
 * would re-read the same rows.
 */
const HISTORY_REFRESH_MS = 30_000

/** The recorded rows, newest first, re-read at the pace the source asks for. */
export const useHistory = (limit = HISTORY_ROWS): { rows: TelemetryRecord[]; error: boolean; loaded: boolean } => {
    const [rows, setRows] = useState<TelemetryRecord[]>([])
    const [error, setError] = useState(false)
    const [loaded, setLoaded] = useState(false)

    useEffect(() => {
        let cancelled = false
        const refresh = async () => {
            try {
                const read = await getSource().recentTelemetry(limit)
                if (!cancelled) {
                    // Kept as the same array when nothing changed: a replay
                    // re-reads every second, and a fresh array each time would
                    // re-render every chart for the same rows.
                    setRows((current) =>
                        current.length === read.length && current[0]?.timestamp === read[0]?.timestamp ? current : read
                    )
                    setError(false)
                }
            } catch {
                // Survivable: the live view is a separate channel and keeps
                // working. Only the charts and the host metrics go stale, and
                // saying so beats blanking a dashboard that is still correct.
                if (!cancelled) {
                    setError(true)
                }
            } finally {
                if (!cancelled) {
                    setLoaded(true)
                }
            }
        }
        void refresh()
        // The source says how fast its history moves: the satellite's own
        // cadence by default, the playhead's when the rows are a replay — so a
        // chart is never ten rows behind the widgets beside it.
        const timer = setInterval(() => void refresh(), getSource().capabilities.historyRefreshMs ?? HISTORY_REFRESH_MS)
        return () => {
            cancelled = true
            clearInterval(timer)
        }
    }, [limit])
    return { rows, error, loaded }
}
