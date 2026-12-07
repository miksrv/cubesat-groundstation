import React, { useMemo, useState } from 'react'
import { Container, Skeleton } from 'simple-react-ui-kit'

import type { EventSeverity, ObservedEvent } from '../../features/events/observed'

import styles from './MissionEventsWidget.module.scss'

interface Props {
    events: ObservedEvent[]
    isLoading: boolean
}

type Filter = 'all' | 'alerts'

const severityClass: Record<EventSeverity, string> = {
    info: 'severityInfo',
    success: 'severitySuccess',
    warning: 'severityWarning',
    critical: 'severityCritical'
}

const isAlert = (event: ObservedEvent): boolean => event.severity === 'warning' || event.severity === 'critical'

/**
 * The clock time, not "Nd ago": the timestamps come from the payloads
 * themselves, so on a replayed recording a relative age counts from the
 * recording's own past and reads as nonsense. The full date is in the row's
 * tooltip for exactly that case.
 */
const formatTime = (epochSeconds: number): string =>
    new Date(epochSeconds * 1000).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    })

const formatFull = (epochSeconds: number): string =>
    new Date(epochSeconds * 1000).toLocaleString(undefined, { hour12: false })

/**
 * One log for everything the page saw happen, with the alerts a click away.
 *
 * There used to be two widgets fed by the same array — this one and Recent
 * Alerts, which was this list filtered to warnings and criticals — so every
 * alert was on the screen twice. The filter is that second widget, folded in.
 * The tab shows how many alerts there are, so an alert is not hidden behind
 * "All" either.
 */
const MissionEventsWidget: React.FC<Props> = React.memo(({ events, isLoading }) => {
    const [filter, setFilter] = useState<Filter>('all')
    const alerts = useMemo(() => events.filter(isAlert), [events])
    const shown = filter === 'alerts' ? alerts : events
    const showSkeleton = isLoading && events.length === 0

    return (
        <Container
            title='Mission Events'
            className={styles.panel}
            action={
                <div
                    className={styles.filter}
                    role='group'
                    aria-label='Which events to show'
                >
                    <button
                        type='button'
                        className={`${styles.filterButton} ${filter === 'all' ? styles.filterActive : ''}`}
                        aria-pressed={filter === 'all'}
                        onClick={() => setFilter('all')}
                    >
                        ALL
                    </button>
                    <button
                        type='button'
                        className={`${styles.filterButton} ${filter === 'alerts' ? styles.filterActive : ''} ${
                            alerts.length > 0 ? styles.filterHasAlerts : ''
                        }`}
                        aria-pressed={filter === 'alerts'}
                        onClick={() => setFilter('alerts')}
                    >
                        ALERTS{alerts.length > 0 ? ` ${alerts.length}` : ''}
                    </button>
                </div>
            }
        >
            {showSkeleton && <Skeleton style={{ height: '220px', width: '100%' }} />}
            {!showSkeleton && (
                <ul className={styles.list}>
                    {shown.map((event) => (
                        <li
                            key={event.id}
                            className={`${styles.item} ${event.severity === 'critical' ? styles.critical : ''}`}
                        >
                            <span
                                className={styles.time}
                                title={formatFull(event.at)}
                            >
                                {formatTime(event.at)}
                            </span>
                            <span className={`${styles.dot} ${styles[severityClass[event.severity]]}`} />
                            <span className={styles.message}>{event.message}</span>
                        </li>
                    ))}
                    {/*
                        The satellite keeps no events table: this log is built from
                        what the page itself has witnessed since it was opened, so
                        empty is the normal state right after a reload rather than a
                        claim that nothing has happened. Say so.
                    */}
                    {shown.length === 0 && (
                        <li className={styles.empty}>
                            {filter === 'alerts' ? 'No alerts' : 'Nothing observed since this page was opened'}
                        </li>
                    )}
                </ul>
            )}
        </Container>
    )
})

MissionEventsWidget.displayName = 'MissionEventsWidget'
export default MissionEventsWidget
