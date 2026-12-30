/**
 * A simulated satellite in orbit. What the public demo runs on.
 *
 * The page is static files with no satellite behind them, and it shows the
 * *live* dashboard: a satellite flying now, on the orbit `features/orbit`
 * computes from the clock, that answers commands. It is not a recording, so
 * there is no archive and nothing to play back; a trip is replayed from the
 * satellite's own archive.
 *
 * Every number here is made up, and the page says so. The *shapes* are not:
 * this publishes what the satellite publishes and withholds what it withholds
 * (`uvIndex` is null here too), so a widget cannot come to depend on a value
 * that does not exist.
 *
 * One model, advanced in time by {@link SimulationSource.advance}. The history
 * the charts open with is the same model started one orbit ago, which is why
 * the battery and the temperatures follow the real terminator: in sunlight the
 * panels charge the pack, in eclipse it drains.
 */

import type { OrbitState } from '../../orbit/simulate'
import { simulateOrbit } from '../../orbit/simulate'
import type { AttitudeUpdate, ConnectionState, SourceCapabilities, TelemetrySource } from '../source'
import type {
    AdcsStatus,
    Command,
    CommandEcho,
    CommandResult,
    CommandResultStatus,
    LiveState,
    MissionDetail,
    MissionState,
    MissionSummary,
    Photo,
    PhotoFile,
    PhotoRefusal,
    Profile,
    RadioEvent,
    TelemetryRecord,
    TelemetrySnapshot
} from '../types'
import { EMPTY_LIVE_STATE } from '../types'

/** Attitude at the satellite's own 2 Hz; the state on every second tick. */
const TICK_MS = 500
const TICKS_PER_STATE = 2
/** DHS' row cadence, the beacon's and the mission camera's, all in NOMINAL. */
const ROW_S = 30
/** Seconds between beacons, by state; a state that is not here sends none. */
const BEACON_S: Record<string, number> = { NOMINAL: 60, LOW_POWER: 300, SAFE: 600 }
const FRAME_S = 30
/** How much past the page opens with: the 200 rows the charts draw. */
const MAX_ROWS = 200
const MAX_RADIO = 20

/** One turn about the vertical, in seconds. */
const TURN_S = 120
/** Bearing of the sensor frame's +X. Any constant: the compass measures it. */
const NORTH_OFFSET_DEG = 42
const ORBITAL_SPEED_M_S = 7660

/** mV per hour: the idle drain measured on the real pack, and a charge that
 *  returns it in the longer sunlit part of the orbit. */
const DRAIN_MV_H = -197
const CHARGE_MV_H = 150
const MIN_VOLTS = 3.9
const FULL_VOLTS = 4.15

/** The services a ground `restart` may name: `eps` and `obc` are never stopped. */
const RESTARTABLE = ['adcs', 'payload', 'dhs', 'comms']
const SERVICES = ['adcs', 'comms', 'dhs', 'eps', 'payload']
const DATA_DIR = '/var/lib/cubesat'

type Answer = (service: string, status: CommandResultStatus, message: string, reasonCode?: string | null) => void

/** How long the simulated reboot spends in each state on the way back. */
const REBOOT_STEPS: ReadonlyArray<{ afterMs: number; state: MissionState }> = [
    { afterMs: 3000, state: 'BOOT' },
    { afterMs: 6000, state: 'STANDBY' },
    { afterMs: 9000, state: 'DEPLOY' },
    { afterMs: 12_000, state: 'NOMINAL' }
]

const rad = (degrees: number): number => (degrees * Math.PI) / 180
const round = (value: number, places: number): number => Number(value.toFixed(places))
/** A slow wander around zero, in [-1, 1]. A function of time, not random. */
const wander = (t: number, period: number): number => Math.sin((t / period) * 2 * Math.PI)
const iso = (t: number): string => new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')

/** The top of the satellite's own voltage curve (`common/battery.py`), which is
 *  the only part this pack visits. */
const PACK_CURVE: ReadonlyArray<[number, number]> = [
    [3.9, 70],
    [3.95, 78],
    [4.0, 85],
    [4.1, 93],
    [4.2, 100]
]
const percentOf = (volts: number): number => {
    const above = Math.max(
        1,
        PACK_CURVE.findIndex(([v]) => v >= volts)
    )
    const [v0, p0] = PACK_CURVE[above - 1]
    const [v1, p1] = PACK_CURVE[above]
    return p0 + ((volts - v0) / (v1 - v0)) * (p1 - p0)
}

/** The orientation at a moment: a steady turn about the vertical and a slight
 *  wobble. Quaternion, angles, rates and gravity all come from the same three
 *  angles, because the 3D view checks them against each other. */
const attitudeAt = (t: number) => {
    const turn = ((t % TURN_S) / TURN_S) * 360
    const roll = 4 * wander(t, 47)
    const pitch = 3 * wander(t, 61)
    const [cy, sy] = [Math.cos(rad(turn) / 2), Math.sin(rad(turn) / 2)]
    const [cp, sp] = [Math.cos(rad(pitch) / 2), Math.sin(rad(pitch) / 2)]
    const [cr, sr] = [Math.cos(rad(roll) / 2), Math.sin(rad(roll) / 2)]
    return {
        roll,
        pitch,
        // A bearing runs clockwise, the turn counter-clockwise.
        yaw: (NORTH_OFFSET_DEG - turn + 720) % 360,
        quaternion: {
            w: cr * cp * cy + sr * sp * sy,
            x: sr * cp * cy - cr * sp * sy,
            y: cr * sp * cy + sr * cp * sy,
            z: cr * cp * sy - sr * sp * cy
        },
        accel: {
            x: -Math.sin(rad(pitch)),
            y: Math.cos(rad(pitch)) * Math.sin(rad(roll)),
            z: Math.cos(rad(pitch)) * Math.cos(rad(roll))
        }
    }
}

export interface SimulationOptions {
    /** Epoch seconds. Replaced in tests. */
    now?: () => number
    /** The camera: a data URL for the ground below, or null when it cannot. */
    capture?: (orbit: OrbitState) => Promise<string | null>
}

export class SimulationSource implements TelemetrySource {
    public readonly kind = 'simulation' as const
    public readonly label = 'simulated satellite'
    public readonly capabilities: SourceCapabilities = {
        commands: true,
        archive: false,
        deleteMissions: false,
        photos: true,
        radio: true,
        historyRefreshMs: 5000
    }

    private readonly now: () => number
    private readonly capture: (orbit: OrbitState) => Promise<string | null>

    // ── the model ───────────────────────────────────────────────────────────
    private t: number
    private orbit: OrbitState
    private state: MissionState = 'NOMINAL'
    private profile: Profile = 'FLIGHT'
    private beaconEnabled = true
    private volts = 4.02
    private boardTemp = 24
    private bootedAt: number
    private mission: { id: number; startedAt: number; rows: number; frames: number } | null
    private lastMissionId = 1
    private rows: TelemetryRecord[] = []
    private rowCount = 0
    private radio: RadioEvent[] = []
    private nextRowAt: number
    private nextBeaconAt: number
    private nextFrameAt: number
    /** Pixels of the newest mission frame, by file name: a mission frame is
     *  announced without them, exactly as on the satellite. */
    private frame: { file: string; src: string } | null = null
    private photo: Photo | null = null

    // ── the transport ───────────────────────────────────────────────────────
    private timer: ReturnType<typeof setInterval> | null = null
    private readonly pending = new Set<ReturnType<typeof setTimeout>>()
    private ticks = 0
    private requests = 0
    private rebooting = false
    private readonly listeners = new Set<(state: LiveState) => void>()
    private readonly attitudeListeners = new Set<(sample: AttitudeUpdate) => void>()
    private readonly photoListeners = new Set<(photo: Photo | null) => void>()
    private readonly refusalListeners = new Set<(refusal: PhotoRefusal) => void>()
    private readonly snapshotListeners = new Set<(snapshot: TelemetrySnapshot) => void>()
    private readonly radioListeners = new Set<(event: RadioEvent) => void>()
    private readonly commandListeners = new Set<(echo: CommandEcho) => void>()
    private readonly resultListeners = new Set<(result: CommandResult) => void>()

    public constructor({ now = () => Date.now() / 1000, capture = async () => null }: SimulationOptions = {}) {
        this.now = now
        this.capture = capture
        const opened = now()
        this.t = opened - MAX_ROWS * ROW_S
        this.orbit = simulateOrbit(this.t)
        this.bootedAt = this.t - 3600
        this.mission = { id: this.lastMissionId, startedAt: this.t, rows: 0, frames: MAX_ROWS }
        this.nextRowAt = this.t + ROW_S
        this.nextBeaconAt = this.t + (BEACON_S[this.state] ?? 60)
        this.nextFrameAt = opened
        this.advance(opened)
    }

    // ── what the page subscribes to ─────────────────────────────────────────

    public subscribe(listener: (state: LiveState) => void): () => void {
        listener(this.liveState())
        return this.add(this.listeners, listener)
    }

    public subscribeAttitude(listener: (sample: AttitudeUpdate) => void): () => void {
        return this.add(this.attitudeListeners, listener)
    }

    public subscribeConnection(listener: (state: ConnectionState) => void): () => void {
        // Nothing to lose: the satellite is in this page.
        listener('online')
        return () => undefined
    }

    public subscribePhotos(listener: (photo: Photo | null) => void): () => void {
        if (this.photo != null) {
            listener(this.photo)
        }
        return this.add(this.photoListeners, listener)
    }

    public subscribePhotoRefusals(listener: (refusal: PhotoRefusal) => void): () => void {
        return this.add(this.refusalListeners, listener)
    }

    public subscribeSnapshots(listener: (snapshot: TelemetrySnapshot) => void): () => void {
        return this.add(this.snapshotListeners, listener)
    }

    public subscribeRadio(listener: (event: RadioEvent) => void): () => void {
        // The last few minutes, so the log does not open empty.
        this.radio.forEach(listener)
        return this.add(this.radioListeners, listener)
    }

    public subscribeCommands(listener: (echo: CommandEcho) => void): () => void {
        return this.add(this.commandListeners, listener)
    }

    public subscribeCommandResults(listener: (result: CommandResult) => void): () => void {
        return this.add(this.resultListeners, listener)
    }

    public subscribeDeletes(_listener: (missionId: number) => void): () => void {
        return () => undefined
    }

    public async recentTelemetry(limit: number): Promise<TelemetryRecord[]> {
        return this.rows.slice(-limit).reverse()
    }

    // No archive: `capabilities.archive` is false and the page offers none.
    public async listMissions(): Promise<MissionSummary[]> {
        return []
    }

    public async loadMission(_id: number): Promise<MissionDetail> {
        throw new Error('the simulated satellite keeps no archive')
    }

    public async deleteMission(_id: number): Promise<void> {
        throw new Error('the simulated satellite keeps no archive')
    }

    public async listPhotos(_missionId: number): Promise<PhotoFile[]> {
        return []
    }

    public photoUrl(photo: Photo): string | null {
        return this.frame != null && this.frame.file === photo.file ? this.frame.src : null
    }

    public close(): void {
        this.stop()
        for (const listeners of [
            this.listeners,
            this.attitudeListeners,
            this.photoListeners,
            this.refusalListeners,
            this.snapshotListeners,
            this.radioListeners,
            this.commandListeners,
            this.resultListeners
        ]) {
            listeners.clear()
        }
    }

    // ── commands ────────────────────────────────────────────────────────────

    /** Echoed and answered the way the satellite does it: the command crosses
     *  the bus, then the service that handled it reports. */
    public async send(command: Command): Promise<void> {
        const requestId = command.requestId ?? `demo-${(this.requests += 1)}`
        const params = command.params ?? {}
        this.emit(this.commandListeners, {
            at: this.now(),
            command: command.command,
            params: command.params ?? null,
            requestId
        })
        const answer: Answer = (service, status, message, reasonCode = null) =>
            this.emit(this.resultListeners, {
                at: this.now(),
                requestId,
                command: command.command,
                service,
                status,
                message,
                reasonCode
            })

        switch (command.command) {
            case 'take_photo':
                await this.takePhoto(requestId, answer)
                return
            case 'get_telemetry':
                this.emit(this.snapshotListeners, this.snapshot(requestId))
                answer('comms', 'done', 'snapshot published on comms/data')
                return
            case 'set_comms_config':
                if (typeof params.beacon_enabled !== 'boolean') {
                    answer('comms', 'refused', 'beacon_enabled must be true or false; nothing changed')
                    return
                }
                this.beaconEnabled = params.beacon_enabled
                answer('comms', 'done', `beacon ${this.beaconEnabled ? 'on' : 'off'}`)
                break
            case 'safe_mode':
                if (this.state === 'SAFE') {
                    answer('obc', 'done', 'already in SAFE; latched until recover')
                    return
                }
                answer('obc', 'done', `mission state ${this.state} → SAFE`)
                this.state = 'SAFE'
                break
            case 'recover':
                if (this.state !== 'SAFE') {
                    answer('obc', 'refused', `nothing to recover from in ${this.state}`)
                    return
                }
                this.state = 'NOMINAL'
                answer('obc', 'done', 'mission state SAFE → NOMINAL')
                break
            case 'restart_service': {
                const service = String(params.service ?? '')
                answer('obc', 'accepted', `asking HOSTD to restart ${service}`)
                this.later(1500, () =>
                    RESTARTABLE.includes(service)
                        ? answer('hostd', 'done', `${service} restarted`)
                        : answer('hostd', 'failed', `${service} is not a service HOSTD may restart`)
                )
                return
            }
            case 'set_profile': {
                const profile = params.profile
                // MAINTENANCE would stop every service this page shows, and a
                // visitor would have no way back but to reload.
                if (profile !== 'GROUND' && profile !== 'FLIGHT') {
                    answer('obc', 'refused', `${String(profile)} is not available in the simulation`)
                    return
                }
                answer('obc', 'accepted', `asking HOSTD for ${profile}`)
                this.later(1500, () => {
                    this.applyProfile(profile)
                    answer('hostd', 'done', `profile ${profile} applied`)
                    this.publish()
                })
                return
            }
            case 'reboot':
                if (this.rebooting) {
                    answer('obc', 'refused', 'a reboot is already pending')
                    return
                }
                this.rebooting = true
                answer('obc', 'accepted', `rebooting in ${REBOOT_STEPS[0].afterMs / 1000} s; back in GROUND`)
                for (const { afterMs, state } of REBOOT_STEPS) {
                    this.later(afterMs, () => {
                        if (state === 'BOOT') {
                            this.bootedAt = this.now()
                            this.applyProfile('GROUND')
                            this.rebooting = false
                            answer('hostd', 'done', 'rebooting now')
                        }
                        this.state = state
                        this.publish()
                    })
                }
                return
            case 'delete_mission':
                answer('dhs', 'refused', `${command.command} is not available in the simulation`)
                return
        }
        this.publish()
    }

    /** Only FLIGHT records a mission; GROUND listens without beaconing. */
    private applyProfile(profile: Profile): void {
        if (profile === this.profile) {
            return
        }
        this.profile = profile
        this.beaconEnabled = profile === 'FLIGHT'
        this.mission =
            profile === 'FLIGHT' ? { id: (this.lastMissionId += 1), startedAt: this.now(), rows: 0, frames: 0 } : null
    }

    private async takePhoto(requestId: string, answer: Answer): Promise<void> {
        const at = this.now()
        const refuse = (status: CommandResultStatus, reason: string, reasonCode: string) => {
            this.emit(this.refusalListeners, { timestamp: at, requestId, reason, reasonCode })
            answer('payload', status, reason, reasonCode)
        }
        if (this.state !== 'NOMINAL') {
            refuse('refused', `Photo capture not allowed: mission state is '${this.state}'`, 'state')
            return
        }
        const src = await this.capture(simulateOrbit(at)).catch(() => null)
        if (src == null) {
            refuse('failed', 'Photo capture failed: the simulated camera has no picture', 'camera')
            return
        }
        const file = `photo_${stamp(at)}.jpg`
        const fields = this.photoFields(at, file, src)
        this.showPhoto({ ...fields, kind: 'photo', photoBase64: src.split(',')[1] ?? '' })
        const where = this.mission != null ? `mission ${this.mission.id}` : 'not stored'
        answer('payload', 'done', `photo ${file}, ${Math.round(fields.sizeBytes / 1024)} KB (${where})`)
    }

    private async takeFrame(mission: NonNullable<typeof this.mission>): Promise<void> {
        const at = this.t
        const src = await this.capture(this.orbit).catch(() => null)
        if (src == null) {
            return
        }
        mission.frames += 1
        const file = `frame_${stamp(at)}_${String(mission.frames).padStart(4, '0')}.jpg`
        this.frame = { file, src }
        this.showPhoto({ ...this.photoFields(at, file, src), kind: 'mission_frame', sequence: mission.frames })
    }

    private photoFields(at: number, file: string, src: string) {
        return {
            timestamp: at,
            file,
            path: `${DATA_DIR}/photos/${this.mission?.id ?? ''}/${file}`,
            // Base64 is four characters for every three bytes.
            sizeBytes: Math.round((src.length * 3) / 4),
            missionId: this.mission?.id ?? null,
            overlay: null
        }
    }

    private showPhoto(photo: Photo): void {
        this.photo = photo
        this.emit(this.photoListeners, photo)
    }

    // ── time ────────────────────────────────────────────────────────────────

    private add<T>(listeners: Set<T>, listener: T): () => void {
        listeners.add(listener)
        this.start()
        return () => {
            listeners.delete(listener)
            if (this.listeners.size === 0 && this.attitudeListeners.size === 0) {
                this.stop()
            }
        }
    }

    private emit<T>(listeners: Set<(value: T) => void>, value: T): void {
        listeners.forEach((listener) => listener(value))
    }

    private start(): void {
        this.timer ??= setInterval(() => this.tick(), TICK_MS)
    }

    private stop(): void {
        if (this.timer != null) {
            clearInterval(this.timer)
            this.timer = null
        }
        this.pending.forEach(clearTimeout)
        this.pending.clear()
    }

    private later(ms: number, action: () => void): void {
        const timer = setTimeout(() => {
            this.pending.delete(timer)
            action()
        }, ms)
        this.pending.add(timer)
    }

    private tick(): void {
        const now = this.now()
        this.advance(now)
        this.emit(this.attitudeListeners, { t: now, ...attitudeAt(now).quaternion })
        this.ticks += 1
        if (this.ticks % TICKS_PER_STATE === 0) {
            this.publish()
        }
    }

    private publish(): void {
        this.emit(this.listeners, this.liveState())
    }

    /** Bring the model up to `now`, writing every row and beacon due on the way:
     *  the opening history, one tick, and a tab that slept for an hour alike. */
    private advance(now: number): void {
        while (this.nextRowAt <= now) {
            this.step(this.nextRowAt)
            this.writeRow()
            this.nextRowAt += ROW_S
            if (this.nextBeaconAt <= this.t) {
                this.nextBeaconAt = this.t + (BEACON_S[this.state] ?? 60)
                this.transmitBeacon()
            }
        }
        this.step(now)
        if (this.nextFrameAt <= now) {
            this.nextFrameAt = now + FRAME_S
            if (this.mission != null && this.state === 'NOMINAL') {
                void this.takeFrame(this.mission)
            }
        }
    }

    private step(t: number): void {
        const dt = Math.max(0, t - this.t)
        this.t = t
        this.orbit = simulateOrbit(t)
        const volts = this.volts + (this.voltageRate() * dt) / 3600 / 1000
        this.volts = Math.min(Math.max(volts, MIN_VOLTS), FULL_VOLTS)
        // Towards the temperature of the side it is on, over about 20 minutes.
        const target = this.orbit.eclipse ? 14 : 32
        this.boardTemp += (target - this.boardTemp) * (1 - Math.exp(-dt / 1200))
    }

    /** mV/h. Sunlight stands in for the real satellite's external power. */
    private voltageRate(): number {
        if (this.orbit.eclipse) {
            return DRAIN_MV_H
        }
        return this.volts < FULL_VOLTS ? CHARGE_MV_H : 0
    }

    // ── what it publishes ───────────────────────────────────────────────────

    private adcs(): AdcsStatus {
        const { t, orbit } = this
        const { roll, pitch, yaw, quaternion, accel } = attitudeAt(t)
        return {
            timestamp: t,
            roll: round(roll, 2),
            pitch: round(pitch, 2),
            yaw: round(yaw, 2),
            quaternion,
            calibStatus: { sys: 3, gyro: 3, accel: 3, mag: 3 },
            imuTemp: round(this.boardTemp + 6, 1),
            accel: { x: round(accel.x, 3), y: round(accel.y, 3), z: round(accel.z, 3) },
            gyro: {
                x: round(0.4 * wander(t, 47), 2),
                y: round(0.3 * wander(t, 61), 2),
                z: round(360 / TURN_S, 2)
            },
            gnss: {
                lat: round(orbit.latDeg, 5),
                lon: round(orbit.lonDeg, 5),
                alt: orbit.altitudeKm * 1000,
                speed: round(ORBITAL_SPEED_M_S + 4 * wander(t, 900), 1),
                fix: true,
                satellites: 14 + Math.round(3 * wander(t, 700))
            }
        }
    }

    private liveState(): LiveState {
        const { t, mission, profile } = this
        const rate = this.voltageRate()
        const flying = profile === 'FLIGHT'
        const volts = round(this.volts, 3)
        const camera = this.state === 'NOMINAL'
        return {
            ...EMPTY_LIVE_STATE,
            host: {
                timestamp: t,
                profile,
                profileRequested: profile,
                network: {
                    mode: flying ? 'off' : 'client',
                    ssid: null,
                    clients: null,
                    fallback: false,
                    address: null
                },
                units: {},
                governor: flying ? 'powersave' : 'ondemand',
                errors: [],
                ttlExpiresAt: null
            },
            obc: {
                timestamp: t,
                status: this.state,
                profile,
                cadenceScale: 1,
                persistence: flying ? 'mission_db' : 'none',
                missionLabel: mission != null ? 'orbit demo' : null,
                subsystems: { watched: SERVICES, lost: [] }
            },
            eps: {
                timestamp: t,
                voltage: volts,
                voltageMedian: volts,
                batteryPercent: round(percentOf(this.volts), 1),
                gaugePercent: round(percentOf(this.volts) - 2, 1),
                externalPower: !this.orbit.eclipse,
                voltageRate: rate,
                chargeRate: null,
                timeToEmptySec: null,
                timeToFullSec: null
            },
            adcs: this.adcs(),
            payload: {
                timestamp: t,
                sensor: { device: 'SEN0501', present: true, readings: this.rowCount, lastRead: t },
                camera: { device: 'Camera Module V2', present: true },
                storage: { freeMb: 21_400, minFreeMb: 512, blocked: false },
                missionPhotos: {
                    active: mission != null && camera,
                    intervalSec: mission != null ? FRAME_S : null,
                    frames: mission?.frames ?? 0,
                    reason: null
                },
                liveVideo: null,
                missionId: mission?.id ?? null,
                photoDir: mission != null ? `${DATA_DIR}/photos/${mission.id}` : null
            },
            science: { timestamp: t, ...this.science(), uvRaw: null },
            dhs: {
                timestamp: t,
                recording: mission != null,
                database: `${DATA_DIR}/comms.db`,
                mission:
                    mission != null
                        ? {
                              id: mission.id,
                              label: 'orbit demo',
                              startedAt: iso(mission.startedAt),
                              rows: mission.rows
                          }
                        : null,
                rows: this.rowCount,
                dbSizeBytes: 2_400_000 + this.rowCount * 900,
                lastWrite: mission != null ? this.nextRowAt - ROW_S : null,
                retentionDays: 30,
                attitude: { written: (mission?.rows ?? 0) * ROW_S, buffered: 0, minIntervalSec: 1 },
                radio: { written: this.radio.length, buffered: 0 },
                photos: { freeMb: 21_400, minFreeMb: 512 }
            },
            comms: {
                timestamp: t,
                radio: { present: true, node: '!c0be5a70', region: 'US' },
                beaconEnabled: this.beaconEnabled,
                loraListening: true,
                commandChannel: 1,
                lastUplink: null
            }
        }
    }

    private science() {
        const { t, orbit } = this
        return {
            temperature: round(this.boardTemp, 1),
            humidity: round(38 - (this.boardTemp - 24) * 0.6, 1),
            // Inside a sealed payload bay, so it follows the temperature.
            pressure: round(1008 + (this.boardTemp - 24) * 0.8, 1),
            light: orbit.eclipse ? 0 : round(9000 + 2500 * wander(t, TURN_S), 0),
            // Withheld, as on the satellite: its board revision is unknown.
            uvIndex: null
        }
    }

    private system() {
        const { t } = this
        return {
            cpuPercent: round(16 + 5 * wander(t, 410) + 3 * wander(t, 97), 1),
            ramPercent: round(39 + 2 * wander(t, 1300), 1),
            swapPercent: 0,
            diskPercent: 24,
            uptimeSeconds: Math.max(0, Math.round(t - this.bootedAt)),
            cpuTemperature: round(this.boardTemp + 21, 1)
        }
    }

    private writeRow(): void {
        const { eps } = this.liveState()
        const { timestamp: _timestamp, ...adcs } = this.adcs()
        this.rowCount += 1
        if (this.mission != null) {
            this.mission.rows += 1
        }
        this.rows.push({
            id: this.rowCount,
            timestamp: iso(this.t),
            missionId: this.mission?.id ?? null,
            profile: this.profile,
            obcState: this.state,
            battery: eps?.batteryPercent ?? null,
            voltage: eps?.voltage ?? null,
            gaugePercent: eps?.gaugePercent ?? null,
            externalPower: eps?.externalPower ?? null,
            voltageRate: eps?.voltageRate ?? null,
            chargeRate: null,
            ...adcs,
            ...this.science(),
            ...this.system()
        })
        this.rows = this.rows.slice(-MAX_ROWS)
    }

    private snapshot(requestId: string): TelemetrySnapshot {
        const { eps, adcs, science } = this.liveState()
        return {
            timestamp: this.t,
            requestId,
            obcState: this.state,
            profile: this.profile,
            missionId: this.mission?.id ?? null,
            eps,
            adcs,
            science,
            system: this.system()
        }
    }

    /** One scheduled beacon, in the fields `comms/beacon.py` puts on the air. */
    private transmitBeacon(): void {
        if (!this.beaconEnabled || !(this.state in BEACON_S)) {
            return
        }
        const { gnss } = this.adcs()
        const text = [
            `CSAT t=${Math.round(this.t)}`,
            `st=${this.state}`,
            `pr=${this.profile}`,
            `b=${percentOf(this.volts).toFixed(1)}`,
            `v=${this.volts.toFixed(2)}`,
            `ep=${this.orbit.eclipse ? 0 : 1}`,
            `lat=${gnss.lat?.toFixed(4)}`,
            `lon=${gnss.lon?.toFixed(4)}`,
            `alt=${gnss.alt}`,
            `sat=${gnss.satellites}`,
            ...(this.mission != null ? [`m=${this.mission.id}`] : [])
        ].join(' ')
        const event: RadioEvent = {
            timestamp: this.t,
            direction: 'tx',
            kind: 'beacon',
            text,
            bytes: text.length,
            sender: null,
            snr: null,
            rssi: null,
            hops: null,
            sent: true
        }
        this.radio = [...this.radio, event].slice(-MAX_RADIO)
        this.emit(this.radioListeners, event)
    }
}

/** `20260830_120000`, the way the satellite names its photographs. */
const stamp = (t: number): string => iso(t).replace(/[-:Z]/g, '').replace('T', '_')
