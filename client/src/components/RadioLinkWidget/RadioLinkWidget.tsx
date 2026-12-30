import React from 'react'
import { Container } from 'simple-react-ui-kit'

import type { AdcsStatus, FieldStatus, ObcStatus } from '../../features/telemetry/types'
import { formatAge } from '../../utils/age'
import type { StatusLevel } from '../../utils/subsystemStatus'
import StatRow from '../common/StatRow/StatRow'
import StatusBadge from '../common/StatusBadge/StatusBadge'

import styles from './RadioLinkWidget.module.scss'

interface Props {
    field: FieldStatus
    obc: ObcStatus | null
    adcs: AdcsStatus | null
    /** Epoch seconds, ticking: silence is only visible against a clock. */
    now: number
}

/** Seconds between scheduled beacons, from `beacon:` in the satellite's
 *  `config.yaml`. A state that is not here sends none. */
const BEACON_SEC: Record<string, number> = { NOMINAL: 60, LOW_POWER: 300, SAFE: 600 }

/** One missed beacon is ordinary on a mesh; the second is worth a warning. */
const LATE_AFTER = 2.5

interface Verdict {
    level: StatusLevel
    label: string
    next: string
}

export const linkVerdict = (field: FieldStatus, obc: ObcStatus | null, now: number): Verdict => {
    if (field.heard == null) {
        return { level: 'UNKNOWN', label: 'WAITING', next: 'nothing heard yet' }
    }
    if (field.down) {
        return { level: 'OFF', label: 'SWITCHED OFF', next: 'none: it announced a shutdown' }
    }
    if (field.beaconOff) {
        return { level: 'UNKNOWN', label: 'ON REQUEST', next: 'turned off by command' }
    }
    // GROUND answers and does not volunteer, so its silence means nothing.
    const interval = obc?.profile === 'FLIGHT' ? BEACON_SEC[obc.status] : undefined
    if (interval == null) {
        return { level: 'UNKNOWN', label: 'ON REQUEST', next: 'only answers in this profile or state' }
    }
    const next = `every ${interval / 60} min`
    return now - field.heard.at > interval * LATE_AFTER
        ? { level: 'WARN', label: 'SILENT', next }
        : { level: 'OK', label: 'HEARD', next }
}

/** With no beacon to expect, an answer describes the satellite for this long. */
const ANSWER_CURRENT_SEC = 300

/** Whether what was last heard still describes the satellite now. */
export const isCurrent = (field: FieldStatus, obc: ObcStatus | null, now: number): boolean => {
    const { level } = linkVerdict(field, obc, now)
    return level === 'OK' || (level === 'UNKNOWN' && field.heard != null && now - field.heard.at < ANSWER_CURRENT_SEC)
}

/**
 * Is the satellite there? The first question in the field, so the time since it
 * was last heard is the largest thing on the page, with how well it was heard
 * and this computer's own end of the link under it.
 */
const RadioLinkWidget: React.FC<Props> = ({ field, obc, adcs, now }) => {
    const { heard, link } = field
    const verdict = linkVerdict(field, obc, now)
    const { lat, lon, satellites, fix, alt } = adcs?.gnss ?? {}
    const unit = (value: number | null | undefined, suffix: string) => (value != null ? `${value}${suffix}` : '—')

    return (
        <Container
            title='Radio Link'
            className={styles.panel}
        >
            <div className={styles.age}>
                <span className={styles.ageValue}>{heard ? formatAge(now - heard.at) : '—'}</span>
                <StatusBadge
                    status={verdict.level}
                    label={verdict.label}
                />
            </div>
            <div className={styles.body}>
                <div>
                    <StatRow
                        label='Beacon'
                        value={verdict.next}
                    />
                    <StatRow
                        label='Mission'
                        value={field.missionId != null ? `#${field.missionId}` : 'none open'}
                        mono
                    />
                    <StatRow
                        label='Signal (RSSI)'
                        value={unit(heard?.rssi != null ? Math.round(heard.rssi) : null, ' dBm')}
                        mono
                    />
                    <StatRow
                        label='Signal to noise (SNR)'
                        value={unit(heard?.snr, ' dB')}
                        mono
                    />
                    <StatRow
                        label='Relays'
                        value={heard?.hops === 0 ? 'direct' : unit(heard?.hops, '')}
                    />
                </div>
                <div>
                    <div className={styles.group}>Last position</div>
                    <StatRow
                        label='Coordinates'
                        value={lat != null && lon != null ? `${lat.toFixed(4)}, ${lon.toFixed(4)}` : '—'}
                        mono
                    />
                    <StatRow
                        label='Fixed'
                        // 0: a position repeated without a fix, never heard live here.
                        value={!adcs ? '—' : adcs.timestamp > 0 ? formatAge(now - adcs.timestamp) : 'time unknown'}
                        accent={adcs != null && fix !== true ? 'orange' : 'default'}
                        mono
                    />
                    <StatRow
                        label='Altitude / satellites'
                        value={`${unit(alt, ' m')} / ${unit(satellites, '')}`}
                        mono
                    />
                </div>
                <div>
                    <div className={styles.group}>This station</div>
                    <StatRow
                        label='Meshtastic node'
                        value={link.connected ? (link.node ?? 'connected') : 'not connected'}
                        accent={link.connected ? 'default' : 'red'}
                        mono
                    />
                    <StatRow
                        label='Channel'
                        value={link.channel ?? '—'}
                    />
                    {link.error != null && <div className={styles.error}>{link.error}</div>}
                </div>
            </div>
        </Container>
    )
}

export default RadioLinkWidget
