/**
 * One recorded telemetry row, rendered as the live state it once was.
 *
 * Two replays need this mapping — the bundled recording of the
 * `replay` build, and the mission timeline replaying a row out of the archive — and the
 * widgets must not be able to tell either from the satellite. So the mapping
 * exists once, here, and both callers use it: a second copy would drift on the
 * first edit, and the drift would show up as a widget that renders live but
 * not replayed.
 *
 * Everything a row does not carry is null, never derived. A telemetry row is
 * what DHS wrote down, and a replay shows what happened — inventing the fields
 * the recorder does not keep would put numbers on screen the satellite never
 * measured.
 */

import { epochOf } from '../timeline/playback'

import type { AdcsStatus, LiveState, MissionSummary, TelemetryRecord } from './types'
import { EMPTY_LIVE_STATE } from './types'

/** Where the replay stands in the recording, for the DHS panel's counters. */
export interface ReplayProgress {
    /** Rows replayed so far — what the recorder's row count read at this row. */
    played: number
    /** Rows the recording holds in total. */
    total: number
}

export const liveStateFromRow = (
    row: TelemetryRecord,
    mission: MissionSummary,
    progress: ReplayProgress
): LiveState => {
    const at = epochOf(row.timestamp)
    return {
        ...EMPTY_LIVE_STATE,
        // Only what the row recorded. A row with no `obc_state` gives no OBC
        // block at all rather than a guessed NOMINAL, and the fields OBC
        // publishes but DHS does not record — cadence, persistence, its health
        // verdict — are null: a replay shows "not recorded", never a value the
        // satellite did not send. (`subsystems: null` is the case the widgets
        // already handle for a satellite older than that field: each subsystem
        // is judged on its own data, and nothing is overridden.)
        obc:
            row.obcState != null
                ? {
                      timestamp: at,
                      status: row.obcState,
                      profile: row.profile,
                      cadenceScale: null,
                      persistence: null,
                      missionLabel: mission.label,
                      subsystems: null
                  }
                : null,
        eps: {
            timestamp: at,
            voltage: row.voltage,
            // EPS' 120 s median is deliberately not a column: the recorder keeps
            // the raw sample because a median is recoverable from a run of them
            // and the raw value is not. Null rather than reconstructed — a
            // replay would otherwise show a level the satellite never published
            // — and every consumer falls back to `voltage`, which is what the
            // satellite's own power policy does for EPS' first ticks.
            voltageMedian: null,
            batteryPercent: row.battery,
            // Real columns since schema migrations 6, 7 and 8, so a replayed
            // mission shows the same rate row as a live satellite instead of a
            // dash. Read off the record rather than derived: differencing two
            // stored readings would produce a slope in exactly the windows
            // where EPS published none on purpose — its first five minutes, and
            // the five after the mains pin moved — and those nulls are what the
            // policy read as "trust the pin" at the time.
            gaugePercent: row.gaugePercent,
            externalPower: row.externalPower,
            voltageRate: row.voltageRate,
            chargeRate: row.chargeRate,
            // Never stored, and rightly: both are derivable from the level and
            // the slope, and deriving them needs the inferred pack curve, which
            // lives on the satellite. A replay shows no time remaining rather
            // than a number this dashboard invented from a curve of its own.
            timeToEmptySec: null,
            timeToFullSec: null
        },
        adcs: adcsFromRow(row, at),
        science: {
            timestamp: at,
            temperature: row.temperature,
            humidity: row.humidity,
            pressure: row.pressure,
            light: row.light,
            uvIndex: row.uvIndex,
            uvRaw: null
        },
        dhs: {
            timestamp: at,
            recording: true,
            database: null,
            mission: {
                id: mission.id,
                label: mission.label,
                startedAt: mission.startedAt,
                rows: progress.played
            },
            rows: progress.total,
            dbSizeBytes: null,
            lastWrite: at,
            retentionDays: null,
            attitude: null,
            radio: null,
            photos: null
        }
    }
}

const adcsFromRow = (row: TelemetryRecord, at: number): AdcsStatus => ({
    timestamp: at,
    roll: row.roll,
    pitch: row.pitch,
    yaw: row.yaw,
    quaternion: row.quaternion,
    calibStatus: row.calibStatus,
    imuTemp: row.imuTemp,
    accel: row.accel,
    gyro: row.gyro,
    gnss: row.gnss
})
