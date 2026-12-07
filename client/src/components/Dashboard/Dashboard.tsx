import React, { useEffect, useMemo, useState } from 'react'

import { useObservedEvents } from '../../features/events/useObservedEvents'
import { useOperatorLocation } from '../../features/location/useOperatorLocation'
import { useOrbit } from '../../features/orbit/useOrbit'
import { useSunInstant } from '../../features/orbit/useSunInstant'
import type { TelemetryRecord } from '../../features/telemetry/types'
import { EMPTY_LIVE_STATE } from '../../features/telemetry/types'
import { getSource, useCameraShot, useConnection, useLiveState, useRadioLog } from '../../features/telemetry/useSource'
import { placePhotos } from '../../features/timeline/photoPositions'
import { epochOf } from '../../features/timeline/playback'
import { useMissionPhotos, useReplayShot } from '../../features/timeline/useReplayShot'
import { useTimeline } from '../../features/timeline/useTimeline'
import ADCSWidget from '../ADCSWidget/ADCSWidget'
import CameraViewWidget from '../CameraViewWidget/CameraViewWidget'
import FlightRecorderWidget from '../FlightRecorderWidget/FlightRecorderWidget'
import GroundStationLinkMap from '../GroundStationLinkMap/GroundStationLinkMap'
import LiveTelemetryStreamWidget from '../LiveTelemetryStreamWidget/LiveTelemetryStreamWidget'
import MissionConsoleWidget from '../MissionConsoleWidget/MissionConsoleWidget'
import MissionEventsWidget from '../MissionEventsWidget/MissionEventsWidget'
import MissionStatusBar from '../MissionStatusBar/MissionStatusBar'
import MissionTimelineBar from '../MissionTimelineBar/MissionTimelineBar'
import MissionTrackMap from '../MissionTrackMap/MissionTrackMap'
import MqttBusMonitorWidget from '../MqttBusMonitorWidget/MqttBusMonitorWidget'
import OBCSystemWidget from '../OBCSystemWidget/OBCSystemWidget'
import OrbitGroundTrack from '../OrbitGroundTrack/OrbitGroundTrack'
// Hidden, not deleted (2026-12-06): may come back.
// import OrbitInfoWidget from '../OrbitInfoWidget/OrbitInfoWidget'
import PayloadWidget from '../PayloadWidget/PayloadWidget'
import PowerSystemWidget from '../PowerSystemWidget/PowerSystemWidget'
import QuickCommandsWidget from '../QuickCommandsWidget/QuickCommandsWidget'
import RadioLinkLogWidget from '../RadioLinkLogWidget/RadioLinkLogWidget'
import Satellite3DView from '../Satellite3DView/Satellite3DView'
import TelemetryGraphsWidget from '../TelemetryGraphsWidget/TelemetryGraphsWidget'

import styles from './Dashboard.module.scss'

/** How many recorded rows the charts draw. */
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

/**
 * The one place data is fetched.
 *
 * Every widget below takes plain props and none of them knows where the numbers
 * came from — which is what lets the same code run against the satellite, a
 * mission replayed out of the archive, and a recording bundled with a static
 * build that has no backend at all.
 *
 * Two channels, deliberately different in kind:
 *
 *   - **Live state** arrives by subscription. On the satellite that is the
 *     broker replaying its retained messages the moment the page connects, so a
 *     freshly opened tab knows the profile, the battery and the mission without
 *     waiting for a poll.
 *   - **Recorded rows** are fetched, because CPU, RAM, disk and any history at
 *     all exist only in what DHS wrote down.
 *
 * Attitude is a third channel and it is not here on purpose: it goes into a ref
 * inside `Satellite3DView`, because 2 Hz through this component would re-render
 * the whole tree for a value only the WebGL scene consumes.
 *
 * The mission timeline replays through the same three channels: while it is
 * active, the widgets receive the state and rows derived from its one clock
 * instead of the live ones, and the 3D scene reads the timeline's attitude ref.
 *
 * **Two layouts: the satellite now, and a trip afterwards** (2026-12-06).
 * Until then the set of widgets never changed, on the argument that a grid
 * rebuilding itself on entering a replay is a jarring thing to do to somebody
 * watching. That held while a replay was an occasional glance back; it stopped
 * holding once replay became the way a trip is reviewed, because half the live
 * page — the console, the quick commands, the Wi-Fi panel, the bus monitor —
 * has nothing to say about last Tuesday, and the one thing a review needs, the
 * route with the photographs on it, had no place on the live page at all. So a
 * replay gets its own page: the track and its photographs first, then what the
 * satellite saw and measured along it. The switch happens once, on entering and
 * leaving, never while either is on screen.
 *
 * The bundled demo recording is a trip too, played rather than picked, and it
 * gets the same page.
 *
 * The two that command rather than display — the console and the quick commands
 * — are not on the replay page at all: there is no present to command while a
 * past afternoon is on screen. On the demo recording they are on neither page,
 * for the same reason.
 */
const Dashboard: React.FC = () => {
    const live = useLiveState()
    // The transport's own state, shown even during a replay: the replay is a
    // past mission, but the connection is this page's present.
    const connection = useConnection()
    const orbit = useOrbit()
    const events = useObservedEvents(live)
    const radio = useRadioLog()
    const timeline = useTimeline()
    // The newest photograph, by whichever channel has one — the live message,
    // or one fetch into the open mission's directory. DHS owns the mission id.
    const shot = useCameraShot(live.dhs?.mission?.id ?? null)
    // And the frame a replayed mission had taken by the playhead: the last one
    // whose moment has passed, never the nearest, because a photograph shown
    // before it was taken puts the satellite somewhere it had not reached.
    const replaying = timeline.phase === 'ready'
    const recording = getSource().kind === 'replay'
    // The live page only: a recording's ground station is the default one,
    // and a public demo has no business asking a visitor where they are.
    const operator = useOperatorLocation(!recording)
    // The photographs of the trip on screen, once per mission: the replayed
    // camera and the pins on the track map read the same list. The demo's trip
    // is the mission its recording has open; the live page needs no list.
    const tripMissionId = replaying
        ? (timeline.detail?.mission.id ?? null)
        : recording
          ? (live.dhs?.mission?.id ?? null)
          : null
    const missionPhotos = useMissionPhotos(tripMissionId)
    const replayShot = useReplayShot(missionPhotos, timeline.detail?.mission.id ?? null, timeline.playhead)

    const [history, setHistory] = useState<TelemetryRecord[]>([])
    const [historyError, setHistoryError] = useState(false)
    const [historyLoaded, setHistoryLoaded] = useState(false)

    useEffect(() => {
        let cancelled = false
        const read = async () => {
            try {
                const rows = await getSource().recentTelemetry(HISTORY_ROWS)
                if (!cancelled) {
                    // Kept as the same array when nothing changed: a replay
                    // re-reads every second, and a fresh array each time would
                    // re-render every chart for the same rows.
                    setHistory((current) =>
                        current.length === rows.length && current[0]?.timestamp === rows[0]?.timestamp ? current : rows
                    )
                    setHistoryError(false)
                }
            } catch {
                // Survivable: the live view is a separate channel and keeps
                // working. Only the charts and the host metrics go stale, and
                // saying so beats blanking a dashboard that is still correct.
                if (!cancelled) {
                    setHistoryError(true)
                }
            } finally {
                if (!cancelled) {
                    setHistoryLoaded(true)
                }
            }
        }
        void read()
        // The source says how fast its history moves: the satellite's own
        // cadence by default, the playhead's when the rows are a replay — so a
        // chart is never ten rows behind the widgets beside it.
        const timer = setInterval(() => void read(), getSource().capabilities.historyRefreshMs ?? HISTORY_REFRESH_MS)
        return () => {
            cancelled = true
            clearInterval(timer)
        }
    }, [])

    // Which sky the globe is shaded with: the viewer's present. The globe is
    // on the live page only, and `useSunInstant` carries the argument.
    const sunInstant = useSunInstant(null)
    // One clock: while the timeline is active every widget reads its instant.
    // Before the mission's first row the replayed state is honestly empty —
    // nothing had been recorded yet — never the live satellite's present.
    const shown = replaying ? (timeline.state ?? EMPTY_LIVE_STATE) : live
    const shownHistory = replaying ? timeline.rows : history
    // The mission's own log, derived from its rows by the same diff the live
    // log uses — see useTimeline. The satellite keeps no events table, and this
    // is why it does not need one.
    const shownEvents = replaying ? timeline.events : events
    const shownRadio = replaying ? timeline.radio : radio
    const shownShot = replaying ? replayShot : shot

    // Newest first, as the source returns them.
    const latest = shownHistory[0] ?? null
    // Nothing has arrived on any topic yet — as opposed to a satellite that is
    // reporting and simply has no mission open.
    const connecting = !replaying && live.obc == null && !historyLoaded

    // The trip's route. A picked mission has all of it, so the map can show the
    // part still ahead of the playhead; the demo has what it has played so far.
    const track = replaying ? (timeline.detail?.telemetry ?? []) : shownHistory
    const trackPlayhead = replaying ? timeline.playhead : latest != null ? epochOf(latest.timestamp) : null
    // On the demo only what has been taken by now: its later photographs exist
    // in the listing already, and pinning them would give the ending away.
    const tripPhotos = useMemo(
        () => (replaying || trackPlayhead == null ? missionPhotos : missionPhotos.filter((p) => p.at <= trackPlayhead)),
        [replaying, trackPlayhead, missionPhotos]
    )
    const placedPhotos = useMemo(() => placePhotos(tripPhotos, track), [tripPhotos, track])

    const radioAvailable = getSource().capabilities.radio
    const radioLog = radioAvailable ? (
        <RadioLinkLogWidget
            events={shownRadio}
            emptyMessage={
                replaying ? 'This mission recorded no radio traffic — it may predate the radio log.' : undefined
            }
        />
    ) : null
    const camera = (
        <CameraViewWidget
            shot={shownShot}
            photosAvailable={getSource().capabilities.photos}
            isLoading={connecting}
            // Live video is the satellite now; a trip on screen is not.
            liveVideo={replaying || recording ? null : (shown.payload?.liveVideo ?? null)}
            liveVideoUrl={getSource().capabilities.liveVideoUrl}
            emptyHint={replaying || recording ? 'No photograph taken yet at this point of the trip' : undefined}
        />
    )
    const attitudeView = (
        <Satellite3DView
            adcs={shown.adcs}
            isLoading={connecting}
            attitude={replaying ? timeline.attitudeRef : undefined}
        />
    )
    const graphs = (
        <TelemetryGraphsWidget
            history={shownHistory}
            isLoading={connecting}
        />
    )
    const eventsLog = (
        <MissionEventsWidget
            events={shownEvents}
            isLoading={false}
        />
    )
    const power = (
        <PowerSystemWidget
            eps={shown.eps}
            obc={shown.obc}
            history={shownHistory}
            isLoading={connecting}
        />
    )
    const adcsCard = (
        <ADCSWidget
            adcs={shown.adcs}
            obc={shown.obc}
            isLoading={connecting}
        />
    )
    const payloadCard = (
        <PayloadWidget
            payload={shown.payload}
            science={shown.science}
            obc={shown.obc}
            isLoading={connecting}
        />
    )

    return (
        <div className={styles.dashboard}>
            <MissionStatusBar
                live={shown}
                latest={latest}
                network={live.host?.network ?? null}
                isLoading={connecting}
                connection={connection}
            />
            <MissionTimelineBar
                timeline={timeline}
                network={live.host?.network ?? null}
            />
            {!replaying && historyError && (
                <div className={styles.errorBanner}>
                    ⚠ The recorded history is unreachable — live telemetry is unaffected
                </div>
            )}
            {/* HOSTD's own errors: the root process saying what it tried and
                could not do. These used to reach nobody but the journal. */}
            {!replaying && live.host != null && live.host.errors.length > 0 && (
                <div className={styles.errorBanner}>⚠ HOSTD: {live.host.errors.join(' · ')}</div>
            )}
            {replaying || recording ? (
                <main
                    className={styles.grid}
                    data-layout='trip'
                >
                    {/* The route first: on a trip that is the story, and the
                        photographs are pinned where they were taken. The camera
                        beside it shows the frame the playhead has reached. */}
                    <div className={styles.rowTripTop}>
                        <MissionTrackMap
                            track={track}
                            playhead={trackPlayhead}
                            photos={placedPhotos}
                            photoCount={tripPhotos.length}
                            isLoading={connecting}
                        />
                        {camera}
                    </div>
                    {/* The public demo flies the satellite along the
                        simulated orbit to the default ground station: there
                        is no satellite behind it to place on a map. */}
                    <div className={recording ? styles.rowTripMiddleDemo : styles.rowTripMiddle}>
                        {attitudeView}
                        {recording && (
                            <GroundStationLinkMap
                                adcs={null}
                                comms={shown.comms}
                                host={null}
                                isLoading={false}
                                orbit={orbit}
                            />
                        )}
                        {graphs}
                    </div>
                    <div className={styles.rowTripCards}>
                        {power}
                        {adcsCard}
                        {payloadCard}
                        {eventsLog}
                    </div>
                    {radioLog}
                </main>
            ) : (
                <main
                    className={styles.grid}
                    data-layout='live'
                >
                    <div className={styles.rowTop}>
                        {attitudeView}
                        {/* The satellite's own position and both links. */}
                        <GroundStationLinkMap
                            adcs={shown.adcs}
                            comms={shown.comms}
                            host={shown.host}
                            isLoading={connecting}
                            operator={operator}
                        />
                        {/* The widest of the three: in GROUND the camera is
                            what a visitor at the desk looks at first. */}
                        {camera}
                    </div>
                    {/* Temperatures used to be a fifth card here. Each reading
                        is now on the card of the subsystem that owns the
                        thermometer, and its trend is in the graphs. */}
                    <div className={styles.rowSubsystems}>
                        {power}
                        {adcsCard}
                        <OBCSystemWidget
                            live={shown}
                            latest={latest}
                            isLoading={connecting}
                        />
                        {payloadCard}
                    </div>
                    <div className={styles.rowGraphs}>
                        {graphs}
                        {/* One log with an alerts filter: Recent Alerts was this
                            list filtered, so every alert was shown twice. */}
                        {eventsLog}
                    </div>
                    {/* The radio session log with the flight recorder beside it —
                        what the radio is saying and what DHS is writing down are
                        the two journals of the satellite. A source whose
                        recording predates radio_log declares the channel absent,
                        and the recorder takes the full row. */}
                    <div className={`${styles.rowRadio} ${!radioAvailable ? styles.rowSolo : ''}`}>
                        {radioLog}
                        <FlightRecorderWidget
                            dhs={shown.dhs}
                            obc={shown.obc}
                            isLoading={connecting}
                        />
                    </div>
                    <div className={styles.rowConsole}>
                        {/* `live` and the live host metrics: the console answers
                            about the satellite, never about a recording. */}
                        <MissionConsoleWidget
                            live={live}
                            latest={history[0] ?? null}
                            disabled={false}
                        />
                        <QuickCommandsWidget
                            comms={live.comms}
                            profile={live.obc?.profile ?? null}
                            disabled={false}
                        />
                    </div>
                    {/* The bus as it is: the raw stream, the topic diagram, and
                        the globe — the one view a visitor recognises, with the
                        satellite's real track on it and a simulated orbit
                        labelled as one. */}
                    <div className={styles.rowBottom}>
                        <LiveTelemetryStreamWidget
                            latest={latest}
                            isLoading={connecting}
                        />
                        <MqttBusMonitorWidget live={shown} />
                        <OrbitGroundTrack
                            latest={latest}
                            history={shownHistory}
                            orbit={orbit}
                            sunInstant={sunInstant}
                            isLoading={connecting}
                        />
                    </div>
                    {/* Orbit Info, hidden 2026-12-06. Kept for a possible return:
                    <OrbitInfoWidget orbit={orbit} /> */}
                </main>
            )}
        </div>
    )
}

export default Dashboard
