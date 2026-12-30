/**
 * One interface, several places the numbers can come from.
 *
 * The things this dashboard has to be are the same picture with different
 * plumbing behind it: live on the satellite, replaying a mission out of its
 * archive, a simulated flight with no backend at all, and the radio through a
 * receiver on a field computer. The widgets must not be able to tell which.
 *
 * So the interface is **domain-level**. "Give me the live state", "list the
 * missions", "load this one". Never "GET this path" or "subscribe to that
 * topic": the moment a transport word appears here, the static build has to
 * implement an HTTP client that talks to nothing.
 *
 * A source is picked once, at startup, from build-time configuration. There is
 * deliberately no `if (demo)` inside a widget — that variant breaks every time
 * somebody edits the live path, and nobody notices until it is deployed.
 */

import type {
    Command,
    CommandEcho,
    CommandResult,
    FieldStatus,
    LiveState,
    MissionDetail,
    MissionSummary,
    Photo,
    PhotoFile,
    PhotoRefusal,
    QueryName,
    RadioEvent,
    TelemetryRecord,
    TelemetrySnapshot
} from './types'

export type SourceKind = 'live' | 'replay' | 'simulation' | 'radio'

/**
 * The state of the transport itself — not of the satellite. `connecting` is
 * the moment after the page opened, before the first connect or failure;
 * after that it is `online`/`offline` as the connection comes and goes. This
 * is the only fact the transport knows with certainty about itself, which is
 * why the channel carries nothing more: "the broker is unreachable" and "the
 * satellite is silent" are different findings, and only the first one is the
 * transport's to make.
 */
export type ConnectionState = 'connecting' | 'online' | 'offline'

/** What a source can do. Capabilities differ; the UI asks rather than assumes. */
export interface SourceCapabilities {
    /** Whether {@link TelemetrySource.send} does anything. False on a replay:
     *  a recording cannot be commanded, and a button that silently does nothing
     *  is worse than one that is not there. */
    commands: boolean
    /** Whether the mission archive is reachable. */
    archive: boolean
    /** Whether {@link TelemetrySource.deleteMission} does anything. False on a
     *  replay, and false is not a detail: the archive dialog hides the verb
     *  rather than offering a button that can only fail. */
    deleteMissions: boolean
    /** Whether photographs arrive. */
    photos: boolean
    /** Whether radio traffic arrives — false on a source with none, so the radio table
     *  is not rendered as a widget that can only ever be empty. */
    radio: boolean
    /** Where the satellite's live camera video is served (MJPEG, for an
     *  `<img>`), or absent when there is no satellite behind this source. The
     *  satellite decides whether it may run: see `PayloadStatus.liveVideo`. */
    liveVideoUrl?: string
    /** How often {@link TelemetrySource.recentTelemetry} is worth re-reading,
     *  in ms. Absent means the satellite's own cadence (one DHS row per 30 s).
     *  A replay crosses a row every few seconds of wall time, and a chart
     *  re-read on the satellite's cadence would lag the widgets beside it by
     *  ten rows. */
    historyRefreshMs?: number
    /** How long the satellite may take to answer a command, in ms, where it
     *  answers once and slowly: over the radio. Absent means the bus, where
     *  every handler answers at once and an `accepted` is followed by an outcome. */
    answerWaitMs?: number
}

export interface TelemetrySource {
    readonly kind: SourceKind
    /** Shown in the UI so it is never a mystery which of these is running. */
    readonly label: string
    readonly capabilities: SourceCapabilities

    /**
     * Start producing live state. Returns the unsubscribe.
     *
     * Called with the whole state on every change rather than with a delta:
     * the object is small, the widgets are pure in it, and a delta protocol is
     * a second place for the two sides to disagree about what changed.
     */
    subscribe(listener: (state: LiveState) => void): () => void

    /**
     * The transport's own state, called immediately with the current value and
     * then on every change. Deliberately outside {@link LiveState}: everything
     * there is something the satellite published, and this is the one fact the
     * page knows without the satellite — a broker that is down must be
     * distinguishable from a satellite that has not published yet.
     */
    subscribeConnection(listener: (state: ConnectionState) => void): () => void

    /**
     * Attitude, at the rate it is measured, **outside the state object**.
     *
     * Deliberately its own channel. Orientation arrives at 2 Hz, and putting it
     * through the same path as everything else means a store update and a React
     * render sixty times a minute for a value that drives one imperative
     * three.js scene. Subscribe here, write to a ref, and interpolate.
     */
    subscribeAttitude(listener: (sample: AttitudeUpdate) => void): () => void

    /** Photographs as they arrive, and null when the satellite clears the
     *  retained one (an empty payload on `cubesat/payload/photo`). */
    subscribePhotos(listener: (photo: Photo | null) => void): () => void

    /**
     * The camera saying no, from the same topic the photographs arrive on.
     * A response, not a state: a refusal answers one button press, and whoever
     * pressed it is the thing waiting — without this channel a refused
     * `take_photo` produces no feedback at all and reads as a dead camera.
     */
    subscribePhotoRefusals(listener: (refusal: PhotoRefusal) => void): () => void

    /**
     * COMMS' answers to `get_telemetry`, as they arrive on `cubesat/comms/data`.
     * A response channel, not a state: the bundle exists because some ground
     * client asked, and the console that asked is the thing waiting on it.
     */
    subscribeSnapshots(listener: (snapshot: TelemetrySnapshot) => void): () => void

    /**
     * Radio transactions as they happen — every message heard and every
     * transmission attempted, from `cubesat/comms/radio`. A replay source
     * emits nothing here (the bundled recording predates the radio log);
     * whether the channel exists at all is `capabilities.radio`.
     */
    subscribeRadio(listener: (event: RadioEvent) => void): () => void

    /**
     * Commands as they cross `cubesat/command` — including this page's own, and
     * including a phone's, the CLI's and an uplink relayed off the radio.
     *
     * A channel rather than a return value from {@link send} deliberately: the
     * console shows what actually reached the bus, not what a widget meant to
     * put there, and one log of the traffic is truer than each widget narrating
     * itself. A replay source emits nothing — a recording has no command bus.
     */
    subscribeCommands(listener: (echo: CommandEcho) => void): () => void

    /**
     * What became of commands, from `cubesat/command/result` — whoever sent
     * them. A response channel: the console prints each one under the command
     * line it answers. A replay source emits nothing.
     */
    subscribeCommandResults(listener: (result: CommandResult) => void): () => void

    /**
     * The most recent telemetry rows, newest first.
     *
     * Needed as well as {@link subscribe} because two things a dashboard shows
     * are not on any status topic: the host's own CPU, RAM and disk, which only
     * DHS records, and any history at all. So "live" here means the retained
     * MQTT state for what the subsystems publish, and the newest recorded row
     * for what only the recorder collects — up to one DHS cadence stale, which
     * is what those numbers are.
     */
    recentTelemetry(limit: number): Promise<TelemetryRecord[]>

    listMissions(): Promise<MissionSummary[]>

    /** One mission with its detail. Rejects if the archive is unreachable; a
     *  mission whose detail was purged resolves with empty arrays and a
     *  `purgedAt` on the summary, which is a different thing and must render
     *  differently. */
    loadMission(id: number): Promise<MissionDetail>

    /**
     * Erase one mission from the satellite's archive — its rows, its track, its
     * radio traffic and its photographs.
     *
     * Domain-level like everything else here, and deliberately so: on the live
     * satellite this is a `delete_mission` command on `cubesat/command` answered
     * on `dhs_status`, because DHS owns the database and the dashboard's own
     * HTTP surface is read-only by construction. None of that is the caller's
     * business.
     *
     * Resolves only when the satellite says it deleted it. Rejects with the
     * satellite's own reason when it refuses — its access point is up, the
     * mission is the one being recorded, there is no such mission — and when no
     * answer comes at all, which is what a recorder that is not running looks
     * like from here. That last rejection means **outcome unknown**, not "not
     * deleted": a late answer is still matched, and reported through
     * {@link subscribeDeletes}.
     */
    deleteMission(id: number): Promise<void>

    /**
     * Missions this page asked to delete whose confirmation arrived after
     * {@link deleteMission} had already given up waiting. The archive listing
     * catches up from here instead of showing a mission that is gone.
     */
    subscribeDeletes(listener: (missionId: number) => void): () => void

    /**
     * The photographs a mission has on disk, oldest first — the order the
     * satellite lists them in, which is chronological because the names embed
     * the UTC capture time. Names and fetchable URLs, never pixels: a page
     * that just opened wants the newest image, not the whole directory.
     */
    listPhotos(missionId: number): Promise<PhotoFile[]>

    /**
     * Where this photograph's pixels can be fetched, or null when they cannot
     * be: a frame with no mission (the satellite serves only photos
     * filed under a mission), or a source with no backend at all. This is how
     * a mission frame — announced by metadata only — becomes an image.
     */
    photoUrl(photo: Photo): string | null

    /** Publish a ground command. Rejects when {@link SourceCapabilities.commands}
     *  is false, and when the satellite is not reachable right now — a command
     *  is never queued to go out later, when it may no longer be wanted. */
    send(command: Command): Promise<void>

    /**
     * Put a question to the satellite itself, over the radio. Present only
     * where the page does not already hold the answer; elsewhere the console
     * answers from what the satellite publishes.
     */
    ask?(query: QueryName): Promise<void>

    /**
     * Why this source will not send a command, or null when it will. Absent
     * means it sends the whole vocabulary. The page offers no button and no
     * help line for a command that would be refused.
     */
    refuses?(command: Command): string | null

    /** What only a radio link has: when the satellite was last heard, how
     *  well, and the ground's own node. Present on the field source alone. */
    subscribeField?(listener: (status: FieldStatus) => void): () => void

    /** Release the transport. */
    close(): void
}

/** What the attitude channel carries: a quaternion and when it was measured. */
export interface AttitudeUpdate {
    /** Epoch seconds, from the ADCS payload — when the IMU was read. */
    t: number
    w: number
    x: number
    y: number
    z: number
}

/** Nothing to command, nothing to fetch. The floor every source starts from. */
export const NO_CAPABILITIES: SourceCapabilities = {
    commands: false,
    archive: false,
    deleteMissions: false,
    photos: false,
    radio: false
}
