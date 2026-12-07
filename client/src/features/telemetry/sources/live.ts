/**
 * The satellite itself: MQTT over WebSockets, plus REST for the archive.
 *
 * **The browser talks to the broker directly.** `mosquitto` carries a WebSocket
 * listener on 9001 and the dashboard service serves this page; there is no
 * MQTT-to-WebSocket bridge in the satellite's code, so there is none to fall
 * out of step with the topic list either. Subscribing also replays every
 * retained message, which is exactly what a page that has just been opened
 * needs — the current profile, battery and mission arrive before the first
 * poll would have.
 *
 * **Commands go over the same connection, not over REST.** `cubesat/command` is
 * the one topic the broker's ACL lets a browser write, and it is the same topic
 * a laptop, the `cubesat` CLI and an uplink relayed off the radio all use.
 * Nothing downstream knows which it was, and that property is worth more than a
 * private endpoint would be.
 *
 * The ACL is why the rest of this file publishes nothing else. `cubesat/host/command`
 * is HOSTD's inbox and HOSTD runs as root; `cubesat/+/status` is the telemetry
 * OBC makes decisions from, and a forged `eps_status` at 4 % would walk the
 * satellite into `CRITICAL`. Both are refused by the broker — this code simply
 * never asks.
 */

import type { MqttClient } from 'mqtt'
import mqtt from 'mqtt'

import type { Compatibility } from '../../../contract'
import { compatibility, CONTRACT_VERSION } from '../../../contract'
import { postNotice } from '../../console/notices'
import {
    decodeAdcs,
    decodeCommandResult,
    decodeComms,
    decodeDeleteResult,
    decodeDhs,
    decodeEps,
    decodeHost,
    decodeMission,
    decodeObc,
    decodePayload,
    decodePhoto,
    decodePhotoRefusal,
    decodeRadio,
    decodeScience,
    decodeSnapshot,
    decodeTelemetry,
    num,
    str
} from '../decode'
import type { AttitudeUpdate, ConnectionState, SourceCapabilities, TelemetrySource } from '../source'
import type {
    Command,
    CommandEcho,
    CommandResult,
    LiveState,
    MissionDetail,
    MissionSummary,
    Photo,
    PhotoFile,
    PhotoRefusal,
    RadioEvent,
    TelemetryRecord,
    TelemetrySnapshot
} from '../types'
import { EMPTY_LIVE_STATE } from '../types'

import { decodeRadioLogRow } from './load'

/** Mirrors `cubesat/common/topics.py`. Kept as one table for the same reason it
 *  is one table there: a topic spelled out at a call site is a topic that
 *  eventually gets spelled differently at another one.
 *
 *  `cubesat/heartbeat` is deliberately absent. It is OBC's raw material, and
 *  OBC's finished verdict already arrives on `obc_status.subsystems`
 *  (`watched`/`lost`); a dashboard reading the heartbeats too would be a
 *  second, competing opinion about liveness — one with worse information,
 *  since it cannot know the profile's grace periods. */
export const TOPICS = {
    command: 'cubesat/command',
    commandResult: 'cubesat/command/result',
    hostStatus: 'cubesat/host/status',
    obcStatus: 'cubesat/obc/status',
    epsStatus: 'cubesat/eps/status',
    adcsStatus: 'cubesat/adcs/status',
    payloadStatus: 'cubesat/payload/status',
    payloadData: 'cubesat/payload/data',
    payloadPhoto: 'cubesat/payload/photo',
    dhsStatus: 'cubesat/dhs/status',
    commsStatus: 'cubesat/comms/status',
    commsData: 'cubesat/comms/data',
    commsRadio: 'cubesat/comms/radio'
} as const

/**
 * Everything on the bus, `cubesat/command` included.
 *
 * That topic used to be excluded — a page publishing onto it had no reason to
 * hear itself. It is subscribed since 2026-09-01 because the console shows the
 * command traffic rather than each widget narrating its own button: what crosses
 * this topic is also what a phone, the CLI and an uplink relayed off the radio
 * put there, and that is worth seeing. The browser ACL already permits
 * `read cubesat/#`.
 */
const SUBSCRIBED = Object.values(TOPICS)

/** A fresh `request_id` for a command this page sends: short, and inside
 *  {@link REQUEST_ID}. */
export const newRequestId = (): string => `ui-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** How long a `delete_mission` waits for `dhs_status` to answer it. Generous
 *  against a busy satellite on an access point, and short enough that a recorder
 *  which is not running is reported rather than waited on for ever. */
const DELETE_TIMEOUT_MS = 15_000

/** What the satellite accepts as a `request_id`. Anything else is dropped by
 *  OBC and HOSTD — and an answer that cannot be correlated is a delete this
 *  page would wait on until it timed out. Checked here so a malformed id
 *  fails at the call site instead of going silent on the satellite. */
export const REQUEST_ID = /^[A-Za-z0-9_.:-]{1,64}$/

/** One delete this page is waiting on. */
interface PendingDelete {
    missionId: number
    resolve: () => void
    reject: (cause: Error) => void
    timer: ReturnType<typeof setTimeout>
}

export interface LiveOptions {
    /** e.g. `ws://cubesat.local:9001`. */
    brokerUrl: string
    /** Base path of the dashboard's read-only REST. */
    apiBase: string
}

export class LiveSource implements TelemetrySource {
    public readonly kind = 'live' as const
    public readonly label = 'satellite'
    public readonly capabilities: SourceCapabilities

    private client: MqttClient | null = null
    private state: LiveState = { ...EMPTY_LIVE_STATE }
    private connection: ConnectionState = 'connecting'
    /** The last contract verdict said in the console, so it is said once. */
    private contractVerdict: Compatibility | null = null
    private readonly listeners = new Set<(state: LiveState) => void>()
    private readonly connectionListeners = new Set<(state: ConnectionState) => void>()
    private readonly attitudeListeners = new Set<(sample: AttitudeUpdate) => void>()
    private readonly photoListeners = new Set<(photo: Photo | null) => void>()
    private readonly photoRefusalListeners = new Set<(refusal: PhotoRefusal) => void>()
    private readonly radioListeners = new Set<(event: RadioEvent) => void>()
    private readonly commandListeners = new Set<(echo: CommandEcho) => void>()
    private readonly resultListeners = new Set<(result: CommandResult) => void>()
    private readonly snapshotListeners = new Set<(snapshot: TelemetrySnapshot) => void>()
    /** Deletes this page has asked for and not yet had an answer to, by the
     *  `request_id` they went out with. See {@link deleteMission}. */
    private readonly pendingDeletes = new Map<string, PendingDelete>()
    /** Deletes that timed out unanswered, by `request_id` → mission id. Their
     *  outcome is unknown, not negative: the command did reach the broker, and
     *  a recorder that answers late is still telling the truth. */
    private readonly lateDeletes = new Map<string, number>()
    private readonly deleteListeners = new Set<(missionId: number) => void>()

    public constructor(private readonly options: LiveOptions) {
        this.capabilities = {
            commands: true,
            archive: true,
            deleteMissions: true,
            photos: true,
            radio: true,
            // Proxied by the satellite's dashboard service from PAYLOAD, which
            // owns the camera and decides whether it may run.
            liveVideoUrl: `${options.apiBase}/video`
        }
    }

    public subscribe(listener: (state: LiveState) => void): () => void {
        this.listeners.add(listener)
        this.connect()
        // Whatever is already known, immediately: a widget mounting after the
        // retained messages arrived must not wait for the next publish, and
        // `adcs_status` is not retained at all — nothing would come for it.
        listener(this.state)
        return () => {
            this.listeners.delete(listener)
        }
    }

    public subscribeConnection(listener: (state: ConnectionState) => void): () => void {
        this.connectionListeners.add(listener)
        this.connect()
        listener(this.connection)
        return () => {
            this.connectionListeners.delete(listener)
        }
    }

    public subscribeAttitude(listener: (sample: AttitudeUpdate) => void): () => void {
        this.attitudeListeners.add(listener)
        this.connect()
        return () => {
            this.attitudeListeners.delete(listener)
        }
    }

    public subscribePhotos(listener: (photo: Photo | null) => void): () => void {
        this.photoListeners.add(listener)
        this.connect()
        return () => {
            this.photoListeners.delete(listener)
        }
    }

    public subscribePhotoRefusals(listener: (refusal: PhotoRefusal) => void): () => void {
        this.photoRefusalListeners.add(listener)
        this.connect()
        return () => {
            this.photoRefusalListeners.delete(listener)
        }
    }

    public subscribeRadio(listener: (event: RadioEvent) => void): () => void {
        this.radioListeners.add(listener)
        this.connect()
        return () => {
            this.radioListeners.delete(listener)
        }
    }

    public subscribeCommands(listener: (echo: CommandEcho) => void): () => void {
        this.commandListeners.add(listener)
        this.connect()
        return () => {
            this.commandListeners.delete(listener)
        }
    }

    public subscribeCommandResults(listener: (result: CommandResult) => void): () => void {
        this.resultListeners.add(listener)
        this.connect()
        return () => {
            this.resultListeners.delete(listener)
        }
    }

    public subscribeDeletes(listener: (missionId: number) => void): () => void {
        this.deleteListeners.add(listener)
        this.connect()
        return () => {
            this.deleteListeners.delete(listener)
        }
    }

    public subscribeSnapshots(listener: (snapshot: TelemetrySnapshot) => void): () => void {
        this.snapshotListeners.add(listener)
        this.connect()
        return () => {
            this.snapshotListeners.delete(listener)
        }
    }

    public async recentTelemetry(limit: number): Promise<TelemetryRecord[]> {
        const body = await this.get<{ records: unknown[] }>(`/telemetry?limit=${limit}`)
        return (body.records ?? []).map((row) => decodeTelemetry(row as Record<string, unknown>))
    }

    public async listMissions(): Promise<MissionSummary[]> {
        const body = await this.get<{ missions: unknown[] }>('/missions')
        return (body.missions ?? []).map((row) => decodeMission(row as Record<string, unknown>))
    }

    public async loadMission(id: number): Promise<MissionDetail> {
        const body = await this.get<Record<string, unknown>>(`/missions/${id}`)
        return {
            mission: decodeMission((body.mission ?? {}) as Record<string, unknown>),
            telemetry: ((body.telemetry ?? []) as unknown[]).map((row) =>
                decodeTelemetry(row as Record<string, unknown>)
            ),
            // radio_log rows, not topic payloads: `t` for the instant and `sent`
            // as SQLite's 0/1 — the same decoder a bundled export goes through.
            radio: ((body.radio ?? []) as unknown[]).flatMap((row) => {
                const decoded = decodeRadioLogRow(row as Record<string, unknown>)
                return decoded ? [decoded] : []
            }),
            attitude: ((body.attitude ?? []) as unknown[]).map((row) => {
                const sample = row as Record<string, unknown>
                return {
                    t: num(sample.t) ?? 0,
                    quaternion: {
                        w: num(sample.quat_w),
                        x: num(sample.quat_x),
                        y: num(sample.quat_y),
                        z: num(sample.quat_z)
                    },
                    gyro: { x: num(sample.gyro_x), y: num(sample.gyro_y), z: num(sample.gyro_z) }
                }
            })
        }
    }

    /**
     * Publish `delete_mission` and wait for the recorder's own answer.
     *
     * A command with a reply, which is unusual on this bus and is why the wait
     * is here rather than at the caller. `cubesat/command` is fire-and-forget by
     * design — nothing downstream knows which channel a command arrived on — so
     * the answer comes back the way every other fact does: on the retained
     * `dhs_status`, in `last_delete`, stamped with the `request_id` that asked.
     * Matching on that id is what makes the retention safe: a page that opens
     * long after somebody else's delete sees their result and correctly ignores
     * it.
     *
     * The timeout is not a formality. DHS does not run in every profile, and a
     * command published to a service that is not there produces exactly nothing
     * — which without this would be a dialog spinning for ever on a mission that
     * is still very much on the card. A timeout is worded as what it is, an
     * unknown outcome: the request stays matchable, and a late success is
     * announced on {@link subscribeDeletes} so the listing catches up.
     */
    public async deleteMission(id: number): Promise<void> {
        // Letters, digits and `_` only, well under 64 characters: inside the
        // satellite's REQUEST_ID pattern by construction. The random tail keeps
        // two deletes pressed in the same millisecond apart.
        const requestId = `del_${id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        await new Promise<void>((resolve, reject) => {
            const pending: PendingDelete = {
                missionId: id,
                resolve,
                reject,
                timer: setTimeout(() => {
                    this.pendingDeletes.delete(requestId)
                    this.lateDeletes.set(requestId, id)
                    reject(
                        new Error(
                            `the recorder did not answer within ${DELETE_TIMEOUT_MS / 1000} s — the outcome is ` +
                                'unknown; the list updates if it answers later. Is DHS running?'
                        )
                    )
                }, DELETE_TIMEOUT_MS)
            }
            this.pendingDeletes.set(requestId, pending)
            this.send({ command: 'delete_mission', params: { mission_id: id }, requestId }).catch((cause: unknown) => {
                clearTimeout(pending.timer)
                this.pendingDeletes.delete(requestId)
                reject(cause instanceof Error ? cause : new Error('the command could not be published'))
            })
        })
    }

    public async listPhotos(missionId: number): Promise<PhotoFile[]> {
        const body = await this.get<{ photos: unknown[] }>(`/missions/${missionId}/photos`)
        return (body.photos ?? []).flatMap((row) => {
            const name = str((row as Record<string, unknown>).name)
            // The URL is built against this source's own API base rather than
            // taken from the wire: the listing's `url` field is relative to
            // the satellite's HTTP root, which is only the same origin when
            // the page came from the satellite itself.
            return name ? [{ name, url: `${this.options.apiBase}/photos/${missionId}/${name}` }] : []
        })
    }

    public photoUrl(photo: Photo): string | null {
        return photo.missionId != null && photo.file != null
            ? `${this.options.apiBase}/photos/${photo.missionId}/${photo.file}`
            : null
    }

    /**
     * Publish one command, now or not at all.
     *
     * Refused outright while the broker is unreachable, and published at QoS 0.
     * Both for the same reason: mqtt.js keeps a QoS 1 publish that has not been
     * acknowledged and replays it on reconnect, so a `safe`, a `profile` or a
     * `delete_mission` pressed during a dropout could reach the satellite
     * minutes later — after the operator had seen it fail, and possibly after
     * they had done something else instead. A command on this bus is a request
     * about *now*; one that cannot go now must say so, not wait.
     */
    public async send(command: Command): Promise<void> {
        // Every command gets an id, so its answers on `cubesat/command/result`
        // can be printed under the line that asked.
        command = { ...command, requestId: command.requestId ?? newRequestId() }
        if (command.requestId != null && !REQUEST_ID.test(command.requestId)) {
            throw new Error(`request id ${JSON.stringify(command.requestId)} would be dropped by the satellite`)
        }
        const client = this.connect()
        if (!client.connected) {
            throw new Error('not connected to the satellite — the command was not sent')
        }
        const payload = JSON.stringify({
            command: command.command,
            ...(command.params ? { params: command.params } : {}),
            ...(command.requestId ? { request_id: command.requestId } : {})
        })
        await new Promise<void>((resolve, reject) => {
            client.publish(TOPICS.command, payload, { qos: 0 }, (error) => (error ? reject(error) : resolve()))
        })
    }

    public close(): void {
        this.client?.end(true)
        this.client = null
        // Nothing will ever answer these now. Rejected rather than left hanging:
        // a promise that never settles is a dialog that never stops spinning.
        this.pendingDeletes.forEach((pending) => {
            clearTimeout(pending.timer)
            pending.reject(new Error('the connection to the satellite was closed'))
        })
        this.pendingDeletes.clear()
        this.lateDeletes.clear()
    }

    // ── the connection ──────────────────────────────────────────────────────

    private connect(): MqttClient {
        if (this.client) {
            return this.client
        }
        const client = mqtt.connect(this.options.brokerUrl, {
            // Reconnecting is the normal case, not the exception: the satellite
            // may be its own access point, a phone walks out of range of it,
            // and a `reboot` takes the broker away for as long as the boot.
            // Retried for as long as the page is open.
            reconnectPeriod: 2000,
            clean: true
        })
        client.on('connect', () => {
            client.subscribe(SUBSCRIBED, { qos: 0 })
            this.setConnection('online')
            // On every connect, not once: the satellite may have been updated
            // and rebooted while this page stayed open.
            void this.checkContract()
        })
        // `close` fires on every failed reconnect attempt too, which is what
        // keeps the state honest while the broker stays away; setConnection
        // only notifies on an actual change.
        client.on('close', () => this.setConnection('offline'))
        client.on('offline', () => this.setConnection('offline'))
        // Listened to so a transport error is never an unhandled event; the
        // `close` that follows it is what drives the state.
        client.on('error', () => undefined)
        client.on('message', (topic, payload) => this.onMessage(topic, payload))
        this.client = client
        return client
    }

    /** Answer whichever delete this `last_delete` belongs to, if it is ours. */
    private settleDelete(raw: unknown): void {
        const result = decodeDeleteResult(raw)
        if (result?.requestId == null) {
            return
        }
        const late = this.lateDeletes.get(result.requestId)
        if (late != null) {
            this.lateDeletes.delete(result.requestId)
            if (result.ok) {
                this.deleteListeners.forEach((listener) => listener(late))
            }
            return
        }
        const pending = this.pendingDeletes.get(result.requestId)
        if (pending == null) {
            // Somebody else's delete, or one from before this page was opened —
            // `dhs_status` is retained, so both arrive here as a matter of
            // course. Not an error, and not ours to report.
            return
        }
        clearTimeout(pending.timer)
        this.pendingDeletes.delete(result.requestId)
        if (result.ok) {
            pending.resolve()
            return
        }
        // The satellite's own words. It knows why it refused — its access point
        // is up, the mission is being recorded — and paraphrasing that here would
        // put a second, worse explanation in front of the operator.
        pending.reject(new Error(result.error ?? `mission ${result.missionId ?? '?'} was not deleted`))
    }

    private setConnection(next: ConnectionState): void {
        if (this.connection === next) {
            return
        }
        this.connection = next
        this.connectionListeners.forEach((listener) => listener(next))
    }

    private onMessage(topic: string, payload: Uint8Array): void {
        if (payload.length === 0 && topic === TOPICS.payloadPhoto) {
            // An empty retained payload is how the satellite *clears* the last
            // photograph — a capture with no mission is deleted once its pixels
            // have been on the bus. Not malformed JSON to drop: without this
            // the page keeps showing a photograph that no longer exists.
            this.photoListeners.forEach((listener) => listener(null))
            return
        }
        let raw: Record<string, unknown>
        try {
            raw = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>
        } catch {
            // A malformed payload is dropped, never rendered. Nothing on this
            // bus is worth taking the page down for.
            return
        }
        switch (topic) {
            case TOPICS.obcStatus: {
                const obc = decodeObc(raw)
                // Null only for a payload with no status string at all — a
                // state name this build has not heard of decodes fine and
                // renders verbatim; the satellite is the authority on its own
                // state machine.
                if (obc) {
                    this.patch({ obc })
                }
                return
            }
            case TOPICS.hostStatus:
                return this.patch({ host: decodeHost(raw) })
            case TOPICS.epsStatus:
                return this.patch({ eps: decodeEps(raw) })
            case TOPICS.adcsStatus: {
                const adcs = decodeAdcs(raw)
                // Attitude leaves by its own door as well as into the state: the
                // 3D scene wants every sample at 2 Hz and must not cost a store
                // update to get one.
                const { w, x, y, z } = adcs.quaternion
                if (w != null && x != null && y != null && z != null) {
                    const sample: AttitudeUpdate = { t: adcs.timestamp, w, x, y, z }
                    this.attitudeListeners.forEach((listener) => listener(sample))
                }
                return this.patch({ adcs })
            }
            case TOPICS.command: {
                const name = str(raw.command)
                if (name == null) {
                    // Not a command, whatever else it is. Dropped rather than
                    // printed: this topic is open to every ground client, so a
                    // malformed payload is somebody else's typo, not an event.
                    return
                }
                const params = raw.params
                const requestId = str(raw.request_id)
                const echo: CommandEcho = {
                    requestId: requestId != null && REQUEST_ID.test(requestId) ? requestId : null,
                    at: Date.now() / 1000,
                    command: name,
                    params:
                        params != null && typeof params === 'object' && !Array.isArray(params)
                            ? (params as Record<string, unknown>)
                            : null
                }
                this.commandListeners.forEach((listener) => listener(echo))
                return
            }
            case TOPICS.commandResult: {
                const result = decodeCommandResult(raw)
                if (result) {
                    this.resultListeners.forEach((listener) => listener(result))
                }
                return
            }
            case TOPICS.payloadStatus:
                return this.patch({ payload: decodePayload(raw) })
            case TOPICS.payloadData:
                return this.patch({ science: decodeScience(raw) })
            case TOPICS.dhsStatus:
                // The status carries the recorder's answer to a delete as well
                // as its state. Settled first: the dialog is waiting on it, and
                // the patch below re-renders the page either way.
                this.settleDelete(raw.last_delete)
                return this.patch({ dhs: decodeDhs(raw) })
            case TOPICS.commsStatus:
                return this.patch({ comms: decodeComms(raw) })
            case TOPICS.commsData: {
                // A response, not a state: COMMS publishes this only because a
                // ground client asked, and whoever asked is subscribed here.
                const snapshot = decodeSnapshot(raw)
                this.snapshotListeners.forEach((listener) => listener(snapshot))
                return
            }
            case TOPICS.commsRadio: {
                // A stream, not a state: like photographs, each event leaves by
                // its own door and nothing of it lives in LiveState — a "last
                // packet" field would be stale the moment it was rendered.
                const event = decodeRadio(raw)
                if (event) {
                    this.radioListeners.forEach((listener) => listener(event))
                }
                return
            }
            case TOPICS.payloadPhoto: {
                const photo = decodePhoto(raw)
                if (photo) {
                    this.photoListeners.forEach((listener) => listener(photo))
                    return
                }
                const refusal = decodePhotoRefusal(raw)
                if (refusal) {
                    this.photoRefusalListeners.forEach((listener) => listener(refusal))
                }
                return
            }
            default:
                return
        }
    }

    private patch(change: Partial<LiveState>): void {
        this.state = { ...this.state, ...change }
        this.listeners.forEach((listener) => listener(this.state))
    }

    /**
     * Ask the satellite which wire contract it speaks, and say so in the
     * console when this page cannot be sure it understands it. Said once per
     * verdict, not once per reconnect: a page left open beside a satellite on a
     * flaky access point would otherwise print the same warning every minute.
     */
    private async checkContract(): Promise<void> {
        let version: unknown
        try {
            const response = await fetch(`${this.options.apiBase}/contract`)
            if (response.status === 404) {
                version = undefined
            } else if (!response.ok) {
                return
            } else {
                version = ((await response.json()) as { contract_version?: unknown }).contract_version
            }
        } catch {
            // Unreachable is a connection problem, which the status bar already
            // shows — not a statement about the contract.
            return
        }
        const verdict = compatibility(version)
        if (verdict === this.contractVerdict) {
            return
        }
        this.contractVerdict = verdict
        const theirs = typeof version === 'string' ? version : 'none'
        if (verdict === 'incompatible') {
            postNotice(
                `Contract mismatch: the satellite speaks ${theirs}, this page was built for ${CONTRACT_VERSION}. ` +
                    'Some readings may be missing or wrong until the dashboard is updated.'
            )
        } else if (verdict === 'newer-minor') {
            postNotice(
                `The satellite's contract ${theirs} is newer than this page's ${CONTRACT_VERSION}: ` +
                    'anything it added will not show until the dashboard is updated.'
            )
        } else if (verdict === 'unknown') {
            postNotice(
                'The satellite does not say which contract it speaks (it predates /api/contract); ' +
                    `this page expects ${CONTRACT_VERSION}.`
            )
        }
    }

    private async get<T>(path: string): Promise<T> {
        const response = await fetch(`${this.options.apiBase}${path}`)
        if (!response.ok) {
            throw new Error(`${path}: ${response.status} ${response.statusText}`)
        }
        return (await response.json()) as T
    }
}
