/**
 * The satellite over the radio: the field dashboard, for when it is out on a
 * trip with its Wi-Fi off.
 *
 * The other end is the receiver in `receiver/`, on this same computer: it reads
 * a Meshtastic node, records what it hears and serves this page. What arrives
 * is a line of a hundred bytes a minute, so most of what the satellite
 * publishes on its bus is simply not here: no orientation, no pictures, no
 * recorder status. Those stay null rather than guessed.
 *
 * The receiver reads the lines; this file only turns its answers into the
 * page's shapes. It also spells commands the way the radio takes them. A command with
 * no spelling here cannot be sent, and the receiver holds the same list,
 * because it is what holds the transmitter.
 */

import {
    bool,
    decodeAdcs,
    decodeCommandResult,
    decodeEps,
    decodeNetwork,
    decodeObc,
    decodeRadio,
    decodeScience,
    decodeTelemetry,
    num,
    str
} from '../decode'
import type { AttitudeUpdate, ConnectionState, SourceCapabilities, TelemetrySource } from '../source'
import { NO_CAPABILITIES } from '../source'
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
} from '../types'
import { EMPTY_LIVE_STATE } from '../types'

type Raw = Record<string, unknown>

const nothing = () => undefined

/** The radio's spelling of a command, or null for one that is not sent. */
export const radioLine = ({ command, params }: Command): string | null => {
    switch (command) {
        case 'take_photo':
            return 'photo'
        case 'safe_mode':
            return 'safe'
        case 'recover':
            return 'recover'
        case 'restart_service':
            return `restart ${String(params?.service)}`
        case 'set_comms_config':
            return `beacon ${params?.beacon_enabled === true ? 'on' : 'off'}`
        case 'set_profile':
            // MAINTENANCE takes the radio away, which from here is the same as
            // switching the satellite off.
            return params?.profile === 'MAINTENANCE' ? null : `profile ${String(params?.profile).toLowerCase()}`
        case 'reboot':
        case 'get_telemetry':
        case 'delete_mission':
            return null
    }
}

const EMPTY_FIELD: FieldStatus = {
    link: { connected: false, node: null, channel: null, error: null, simulated: false },
    heard: null,
    down: false,
    beaconOff: false,
    missionId: null,
    system: null,
    network: null
}

const record = (value: unknown): Raw | null => (typeof value === 'object' && value != null ? (value as Raw) : null)

const decodeHeard = (raw: Raw | null): FieldStatus['heard'] =>
    raw && { at: num(raw.at) ?? 0, snr: num(raw.snr), rssi: num(raw.rssi), hops: num(raw.hops) }

const decodeSystem = (raw: Raw | null): FieldStatus['system'] =>
    raw && {
        timestamp: num(raw.timestamp) ?? 0,
        cpuPercent: num(raw.cpu_percent),
        ramPercent: num(raw.ram_percent),
        diskPercent: num(raw.disk_percent),
        uptimeSeconds: num(raw.uptime_seconds),
        cpuTemperature: num(raw.cpu_temperature)
    }

export class RadioSource implements TelemetrySource {
    public readonly kind = 'radio' as const
    public readonly label = 'radio link'
    public readonly capabilities: SourceCapabilities = {
        ...NO_CAPABILITIES,
        commands: true,
        radio: true,
        // The recording is on this computer, so reading it often costs nothing.
        historyRefreshMs: 5000,
        // COMMS answers one command each time it wakes, which in SAFE is once a
        // minute, and it waits 10 s first so the answer can show the outcome.
        answerWaitMs: 180_000
    }

    private events: EventSource | null = null
    private streaming = false
    private connection: ConnectionState = 'connecting'
    private state: LiveState = EMPTY_LIVE_STATE
    private field: FieldStatus = EMPTY_FIELD
    /** The stream opens with the last hundred lines, on a reconnect too. */
    private lastRadio = { id: 0, at: 0 }
    private readonly stateListeners = new Set<(state: LiveState) => void>()
    private readonly fieldListeners = new Set<(status: FieldStatus) => void>()
    private readonly connectionListeners = new Set<(state: ConnectionState) => void>()
    private readonly radioListeners = new Set<(event: RadioEvent) => void>()
    private readonly commandListeners = new Set<(echo: CommandEcho) => void>()
    private readonly resultListeners = new Set<(result: CommandResult) => void>()

    public constructor(private readonly apiBase = '/api') {}

    public subscribe(listener: (state: LiveState) => void): () => void {
        listener(this.state)
        return this.add(this.stateListeners, listener)
    }

    public subscribeField(listener: (status: FieldStatus) => void): () => void {
        listener(this.field)
        return this.add(this.fieldListeners, listener)
    }

    public subscribeConnection(listener: (state: ConnectionState) => void): () => void {
        listener(this.connection)
        return this.add(this.connectionListeners, listener)
    }

    public subscribeRadio(listener: (event: RadioEvent) => void): () => void {
        return this.add(this.radioListeners, listener)
    }

    public subscribeCommands(listener: (echo: CommandEcho) => void): () => void {
        return this.add(this.commandListeners, listener)
    }

    public subscribeCommandResults(listener: (result: CommandResult) => void): () => void {
        return this.add(this.resultListeners, listener)
    }

    // What does not fit on the radio.
    public subscribeAttitude(_listener: (sample: AttitudeUpdate) => void): () => void {
        return nothing
    }

    public subscribePhotos(_listener: (photo: Photo | null) => void): () => void {
        return nothing
    }

    public subscribePhotoRefusals(_listener: (refusal: PhotoRefusal) => void): () => void {
        return nothing
    }

    public subscribeSnapshots(_listener: (snapshot: TelemetrySnapshot) => void): () => void {
        return nothing
    }

    public subscribeDeletes(_listener: (missionId: number) => void): () => void {
        return nothing
    }

    public async listMissions(): Promise<MissionSummary[]> {
        return []
    }

    public async loadMission(_id: number): Promise<MissionDetail> {
        throw new Error('the archive is on the satellite')
    }

    public async deleteMission(_id: number): Promise<void> {
        throw new Error('missions are not deleted over the radio')
    }

    public async listPhotos(_missionId: number): Promise<PhotoFile[]> {
        return []
    }

    public photoUrl(_photo: Photo): string | null {
        return null
    }

    public async recentTelemetry(limit: number): Promise<TelemetryRecord[]> {
        const response = await fetch(`${this.apiBase}/telemetry?limit=${limit}`)
        if (!response.ok) {
            throw new Error(`the receiver answered ${response.status}`)
        }
        const body = (await response.json()) as { records?: Raw[] }
        return (body.records ?? []).map(decodeTelemetry)
    }

    // ── commands ────────────────────────────────────────────────────────────

    public refuses(command: Command): string | null {
        return radioLine(command) == null ? 'Not available from the field dashboard.' : null
    }

    public async send(command: Command): Promise<void> {
        const line = radioLine(command)
        if (line == null) {
            throw new Error('Not available from the field dashboard.')
        }
        await this.transmit(line)
    }

    public async ask(query: QueryName): Promise<void> {
        await this.transmit(query)
    }

    private async transmit(line: string): Promise<void> {
        const response = await fetch(`${this.apiBase}/command`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ line })
        })
        if (!response.ok) {
            const body = (await response.json().catch(() => ({}))) as Raw
            throw new Error(str(body.error) ?? `the receiver answered ${response.status}`)
        }
    }

    public close(): void {
        this.events?.close()
        this.events = null
    }

    // ── the stream ──────────────────────────────────────────────────────────

    private add<T>(listeners: Set<T>, listener: T): () => void {
        listeners.add(listener)
        this.open()
        return () => {
            listeners.delete(listener)
        }
    }

    private open(): void {
        if (this.events != null) {
            return
        }
        // Reconnects by itself for as long as the page is open.
        const events = new EventSource(`${this.apiBase}/events`)
        this.events = events
        // The stream opens with a `link` event, which settles the connection.
        events.onopen = () => {
            this.streaming = true
        }
        events.onerror = () => {
            this.streaming = false
            // What the receiver last said about its node went with the receiver.
            this.setField({ link: { ...this.field.link, connected: false, error: null } })
            this.setConnection()
        }
        const on = (name: string, handle: (raw: Raw) => void) =>
            events.addEventListener(name, (event) => handle(JSON.parse((event as MessageEvent<string>).data) as Raw))
        on('link', (raw) => {
            this.setField({
                link: {
                    connected: raw.connected === true,
                    node: str(raw.node),
                    channel: str(raw.channel),
                    error: str(raw.error),
                    simulated: bool(raw.simulated) ?? false
                }
            })
            this.setConnection()
        })
        on('state', (raw) => this.onState(raw))
        on('radio', (raw) => {
            const id = num(raw.id) ?? 0
            const event = decodeRadio(raw)
            // A later line under a lower number is a receiver with a new recording.
            if (event != null && (id > this.lastRadio.id || event.timestamp > this.lastRadio.at)) {
                this.lastRadio = { id, at: Math.max(event.timestamp, this.lastRadio.at) }
                this.radioListeners.forEach((listener) => listener(event))
            }
        })
        on('command', (raw) =>
            this.commandListeners.forEach((listener) =>
                listener({
                    at: num(raw.timestamp) ?? 0,
                    command: str(raw.line) ?? '',
                    params: null,
                    requestId: str(raw.request_id)
                })
            )
        )
        on('result', (raw) => {
            const result = decodeCommandResult(raw)
            if (result != null) {
                this.resultListeners.forEach((listener) => listener(result))
            }
        })
    }

    private onState(raw: Raw): void {
        const [obc, eps, adcs, science] = [raw.obc, raw.eps, raw.adcs, raw.science].map(record)
        this.state = {
            ...EMPTY_LIVE_STATE,
            obc: obc && decodeObc(obc),
            eps: eps && decodeEps(eps),
            adcs: adcs && decodeAdcs(adcs),
            science: science && decodeScience(science)
        }
        this.stateListeners.forEach((listener) => listener(this.state))
        this.setField({
            heard: decodeHeard(record(raw.heard)),
            down: raw.down === true,
            beaconOff: raw.beacon_off === true,
            missionId: num(raw.mission_id),
            system: decodeSystem(record(raw.system)),
            network: decodeNetwork(raw.network)
        })
    }

    private setField(change: Partial<FieldStatus>): void {
        this.field = { ...this.field, ...change }
        this.fieldListeners.forEach((listener) => listener(this.field))
    }

    /** Online means this side works: the receiver runs and has its node. */
    private setConnection(): void {
        const next: ConnectionState = this.streaming && this.field.link.connected ? 'online' : 'offline'
        if (next !== this.connection) {
            this.connection = next
            this.connectionListeners.forEach((listener) => listener(next))
        }
    }
}
