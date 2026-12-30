import React, { useEffect, useState } from 'react'
import { Badge } from 'simple-react-ui-kit'

import type { ConnectionState } from '../../features/telemetry/source'
import type { HostNetwork, LiveState, TelemetryRecord } from '../../features/telemetry/types'
import type { StatusLevel } from '../../utils/subsystemStatus'
import { getMissionStatus, getSubsystemStatuses } from '../../utils/subsystemStatus'

import styles from './MissionStatusBar.module.scss'

interface Props {
    live: LiveState
    /** For uptime and the OBC light's CPU and RAM, which only DHS records. */
    latest: TelemetryRecord | null
    /**
     * How the satellite is on the network **now** — always the live value, a
     * replay included, for the same reason `connection` is: it is this page's
     * present, and it is the answer to "why can't I reach it" when it cannot be
     * reached. `host_status` is not recorded, so a replay has no past one.
     */
    network: HostNetwork | null
    isLoading: boolean
    /** The transport's own state — the one fact the page knows without the
     *  satellite. A broker that is down must not look like a satellite that
     *  has not published yet. */
    connection: ConnectionState
    /** Over the radio neither the uptime nor the subsystems' health is known, so
     *  they are left out rather than shown as dashes for ever. The network is
     *  known only from an answer, and is shown beside that answer's age. */
    radioOnly?: boolean
    /** Set when the state no longer describes the satellite: how old it is. */
    outdated?: string | null
}

const LINK_STATUS: Record<ConnectionState, { label: string; value: string; dot: string }> = {
    connecting: { label: 'CONNECTING', value: styles.linkConnecting, dot: styles.dotConnecting },
    online: { label: 'ACTIVE', value: styles.linkActive, dot: styles.dotLive },
    offline: { label: 'OFFLINE', value: styles.linkOffline, dot: styles.dotError }
}

const LIGHT_CLASS: Record<StatusLevel, string> = {
    OK: styles.lightOk,
    WARN: styles.lightWarn,
    FAIL: styles.lightFail,
    OFF: styles.lightOff,
    UNKNOWN: styles.lightUnknown
}

/**
 * The network in one line, in the words somebody looking for the satellite
 * needs: which network to be on, and what to type into a browser. An access
 * point raised because no saved network answered says so — the satellite is
 * asking to be found there, which is a different situation from a profile that
 * chose it.
 */
export const describeNetwork = (network: HostNetwork | null): { text: string; title: string; className: string } => {
    if (network == null) {
        return { text: '—', title: 'HOSTD has not reported the network yet', className: '' }
    }
    const at = network.address != null ? ` · ${network.address}` : ''
    switch (network.mode) {
        case 'client':
            return {
                text: `${network.ssid ?? 'Wi-Fi'}${at}`,
                title: `Joined the Wi-Fi network ${network.ssid ?? '(name unknown)'}`,
                className: styles.netClient
            }
        case 'ap':
            return {
                text: `AP${network.ssid != null ? ` ${network.ssid}` : ''}${network.fallback ? ' (fallback)' : ''}${at}`,
                title: network.fallback
                    ? `No saved network answered, so the satellite raised its own access point ${network.ssid ?? ''}. Join it to reach the dashboard.`
                    : `The satellite is its own access point ${network.ssid ?? ''}`,
                className: network.fallback ? styles.netFallback : styles.netAp
            }
        case 'off':
            return { text: 'Wi-Fi off', title: 'The profile turned Wi-Fi off; the radio is the way in', className: '' }
        case 'unknown':
            return { text: 'unknown', title: 'HOSTD could not read the Wi-Fi state', className: styles.netFallback }
    }
}

const pad = (n: number): string => n.toString().padStart(2, '0')

const formatMissionTime = (uptimeSeconds: number | null | undefined): string => {
    if (uptimeSeconds == null) {
        return '—'
    }
    const days = Math.floor(uptimeSeconds / 86400)
    const hours = Math.floor((uptimeSeconds % 86400) / 3600)
    const minutes = Math.floor((uptimeSeconds % 3600) / 60)
    const seconds = Math.floor(uptimeSeconds % 60)
    return `T+${pad(days)}:${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
}

const statusBadgeClass = (status: string): string => {
    switch (status) {
        case 'NOMINAL':
            return styles.statusNominal
        case 'WARNING':
            return styles.statusWarning
        case 'CRITICAL':
            return styles.statusCritical
        default:
            return styles.statusUnknown
    }
}

const obcBadgeClass = (state: string): string => {
    switch (state) {
        case 'NOMINAL':
            return styles.badgeNominal
        // The bring-up states, STANDBY included: waiting, not wrong.
        case 'BOOT':
        case 'STANDBY':
        case 'DEPLOY':
            return styles.badgeBoot
        case 'LOW_POWER':
            return styles.badgeLowPower
        case 'SAFE':
            return styles.badgeSafe
        // The one state permitted to power the host off. It must not render
        // in the neutral grey an unknown state gets.
        case 'CRITICAL':
            return styles.badgeCritical
        default:
            return styles.badgeUnknown
    }
}

const MissionStatusBar: React.FC<Props> = (props) => {
    const { live, latest, network, isLoading, connection, radioOnly = false, outdated = null } = props
    const [utcClock, setUtcClock] = useState('')

    useEffect(() => {
        const tick = () => setUtcClock(new Date().toUTCString().replace(' GMT', ' UTC').toUpperCase())
        tick()
        const interval = setInterval(tick, 1000)
        return () => clearInterval(interval)
    }, [])

    const obcState = live.obc?.status ?? 'UNKNOWN'
    const missionStatus = getMissionStatus(live)
    const utcTime = utcClock.split(' ').slice(-2).join(' ')
    const subsystems = getSubsystemStatuses(live, latest)
    const net = describeNetwork(network)

    return (
        <header className={styles.bar}>
            <div className={styles.brand}>
                <span className={styles.logoMark}>◈</span>
                <div className={styles.logoTextColumn}>
                    <div className={styles.logoRow}>
                        <span className={styles.logoName}>CUBESAT</span>
                        <span className={styles.logoDivider}>/</span>
                        <span className={styles.logoSub}>GS</span>
                    </div>
                    <div className={styles.copyright}>
                        <a
                            href={'https://miksoft.pro'}
                            className={styles.link}
                            title={'Mik — author'}
                            target={'_blank'}
                            rel={'noopener noreferrer'}
                        >
                            <img
                                className={styles.copyrightImage}
                                src={'https://miksoft.pro/favicon.ico'}
                                alt={'Mik'}
                                width={10}
                                height={10}
                            />
                            {'Mik'}
                        </a>
                        {` ${new Date().getFullYear()}`}
                    </div>
                </div>
            </div>

            <div className={styles.stats}>
                <div className={styles.stat}>
                    <span className={styles.statLabel}>Mission Status</span>
                    <span className={`${styles.statValue} ${statusBadgeClass(outdated == null ? missionStatus : '')}`}>
                        <span className={styles.statusDot} />
                        {missionStatus}
                        {outdated != null && ` · ${outdated}`}
                    </span>
                </div>

                <div className={styles.stat}>
                    <span className={styles.statLabel}>UTC Time</span>
                    <span className={`${styles.statValue} ${styles.mono}`}>{utcTime || '—'}</span>
                </div>

                {!radioOnly && (
                    <>
                        <div className={`${styles.stat} ${styles.hideMobile}`}>
                            <span className={styles.statLabel}>Mission Time</span>
                            <span className={`${styles.statValue} ${styles.mono}`}>
                                {formatMissionTime(latest?.uptimeSeconds)}
                            </span>
                        </div>

                        {/*
                  One light per subsystem, in a fixed order so the eye learns
                  where each one is. This used to be a whole card (Subsystem
                  Status); the cards below carry the detail, and the reason is on
                  hover here, because a colour alone says a subsystem is unhappy
                  without saying why.
                */}
                        <div className={`${styles.stat} ${styles.hideMobile}`}>
                            <span className={styles.statLabel}>Subsystems</span>
                            <span className={styles.lights}>
                                {subsystems.map((s) => (
                                    <span
                                        key={s.key}
                                        className={`${styles.light} ${LIGHT_CLASS[s.status]}`}
                                        title={`${s.label}: ${s.status} — ${s.detail}`}
                                    >
                                        <span className={styles.lightDot} />
                                        {s.key}
                                    </span>
                                ))}
                            </span>
                        </div>
                    </>
                )}

                <div className={styles.stat}>
                    {/* The MQTT connection to the broker — not data freshness,
                        and not the REST archive, which has a banner of its own.
                        Only what the transport knows about itself. */}
                    <span className={styles.statLabel}>Link Status</span>
                    <span className={`${styles.statValue} ${LINK_STATUS[connection].value}`}>
                        <span className={`${styles.liveDot} ${LINK_STATUS[connection].dot}`} />
                        {LINK_STATUS[connection].label}
                    </span>
                </div>

                {!radioOnly && (
                    <div
                        className={styles.stat}
                        title={net.title}
                    >
                        <span className={styles.statLabel}>Network</span>
                        <span className={`${styles.statValue} ${styles.mono} ${net.className}`}>{net.text}</span>
                    </div>
                )}
            </div>

            <div className={styles.right}>
                <Badge
                    label={obcState}
                    className={obcBadgeClass(outdated == null ? obcState : '')}
                />
                {isLoading && <span className={styles.syncing}>SYNC</span>}
            </div>
        </header>
    )
}

export default MissionStatusBar
