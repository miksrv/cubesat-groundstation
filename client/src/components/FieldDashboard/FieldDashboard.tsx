import React, { useEffect, useState } from 'react'

import { useObservedEvents } from '../../features/events/useObservedEvents'
import { useHistory } from '../../features/telemetry/useHistory'
import { useConnection, useField, useLiveState, useRadioLog } from '../../features/telemetry/useSource'
import { formatAge } from '../../utils/age'
import FieldReadingsWidget from '../FieldReadingsWidget/FieldReadingsWidget'
import MissionConsoleWidget from '../MissionConsoleWidget/MissionConsoleWidget'
import MissionEventsWidget from '../MissionEventsWidget/MissionEventsWidget'
import MissionStatusBar, { describeNetwork } from '../MissionStatusBar/MissionStatusBar'
import MissionTrackMap from '../MissionTrackMap/MissionTrackMap'
import PowerSystemWidget from '../PowerSystemWidget/PowerSystemWidget'
import QuickCommandsWidget from '../QuickCommandsWidget/QuickCommandsWidget'
import RadioLinkLogWidget from '../RadioLinkLogWidget/RadioLinkLogWidget'
import RadioLinkWidget, { isCurrent } from '../RadioLinkWidget/RadioLinkWidget'
import TelemetryGraphsWidget from '../TelemetryGraphsWidget/TelemetryGraphsWidget'

import page from '../Dashboard/Dashboard.module.scss'
import styles from './FieldDashboard.module.scss'

/** A whole trip: ten hours of one line a minute, and the answers. */
const TRIP_ROWS = 1000

const fixed = (value: number | null | undefined, places: number, unit: string): string | null =>
    value != null ? `${value.toFixed(places)} ${unit}` : null

/**
 * The page for when the satellite is out on a trip and only the radio reaches
 * it: where it is, whether it is still talking, its battery, and a way to
 * command it.
 *
 * Its own page rather than the live one with holes in it: no camera, no
 * orientation, no recorder and no bus, because none of that is on the radio.
 */
const FieldDashboard: React.FC = () => {
    const live = useLiveState()
    const field = useField()
    const connection = useConnection()
    const events = useObservedEvents(live)
    const radio = useRadioLog()
    const history = useHistory(TRIP_ROWS)
    const [now, setNow] = useState(() => Date.now() / 1000)

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now() / 1000), 1000)
        return () => clearInterval(timer)
    }, [])

    if (field == null) {
        return null
    }
    const { science } = live
    const { system } = field
    const outdated =
        field.heard == null || isCurrent(field, live.obc, now) ? null : `heard ${formatAge(now - field.heard.at)}`

    return (
        <div className={page.dashboard}>
            <MissionStatusBar
                live={live}
                latest={null}
                network={null}
                isLoading={false}
                connection={connection}
                radioOnly
                outdated={outdated}
            />
            {field.link.simulated && (
                <div className={page.simulationNote}>
                    <b>SIMULATION</b> The receiver is running with a pretend satellite. Nothing is received or
                    transmitted.
                </div>
            )}
            {connection === 'offline' && (
                <div className={page.errorBanner}>
                    ⚠ {field.link.error ?? 'The receiver is not running on this computer'}
                </div>
            )}
            {history.error && connection !== 'offline' && (
                <div className={page.errorBanner}>⚠ The receiver&apos;s recording cannot be read</div>
            )}
            <main className={page.grid}>
                <div className={page.rowTripTop}>
                    <MissionTrackMap
                        track={history.rows}
                        playhead={null}
                        photos={[]}
                        photoCount={0}
                        isLoading={!history.loaded}
                        following
                    />
                    <RadioLinkWidget
                        field={field}
                        obc={live.obc}
                        adcs={live.adcs}
                        now={now}
                    />
                </div>
                <div className={styles.rowCards}>
                    <PowerSystemWidget
                        eps={live.eps}
                        obc={live.obc}
                        history={history.rows}
                        isLoading={false}
                        rates={false}
                        outdated={outdated}
                    />
                    <FieldReadingsWidget
                        title='Environment'
                        rows={[
                            { label: 'Air temperature', value: fixed(science?.temperature, 1, '°C') },
                            { label: 'Humidity', value: fixed(science?.humidity, 0, '%') },
                            { label: 'Pressure', value: fixed(science?.pressure, 0, 'hPa') },
                            { label: 'Light', value: fixed(science?.light, 0, 'lx') }
                        ]}
                        at={science?.timestamp ?? null}
                        now={now}
                    />
                    <FieldReadingsWidget
                        title='Onboard Computer'
                        rows={[
                            { label: 'Processor', value: fixed(system?.cpuPercent, 0, '%') },
                            { label: 'Memory', value: fixed(system?.ramPercent, 0, '%') },
                            { label: 'Disk', value: fixed(system?.diskPercent, 0, '%') },
                            { label: 'Processor temperature', value: fixed(system?.cpuTemperature, 1, '°C') },
                            {
                                label: 'Uptime',
                                value: fixed(system?.uptimeSeconds != null ? system.uptimeSeconds / 3600 : null, 1, 'h')
                            },
                            { label: 'Network', value: field.network && describeNetwork(field.network).text }
                        ]}
                        at={system?.timestamp ?? null}
                        now={now}
                    />
                </div>
                <div className={page.rowConsole}>
                    <MissionConsoleWidget
                        live={live}
                        latest={null}
                    />
                    <QuickCommandsWidget profile={live.obc?.profile ?? null} />
                </div>
                <div className={page.rowGraphs}>
                    <TelemetryGraphsWidget
                        history={history.rows}
                        isLoading={!history.loaded}
                        sparse
                    />
                    <MissionEventsWidget
                        events={events}
                        isLoading={false}
                    />
                </div>
                <RadioLinkLogWidget
                    events={radio}
                    emptyMessage='Nothing heard on the satellite’s channel yet'
                />
            </main>
        </div>
    )
}

export default FieldDashboard
