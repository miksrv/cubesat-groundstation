/**
 * The one exchange on this bus that has a reply: `delete_mission`.
 *
 * Everything else the live source publishes is fire-and-forget — a command
 * crosses `cubesat/command` and the satellite's next retained status is the
 * feedback. A delete is different because somebody is standing in front of a
 * dialog waiting to be told whether their walk is gone, and the answer comes
 * back on a **retained** topic, which means results that are not theirs arrive
 * too. The correlation that sorts those out is what this file pins.
 *
 * The broker is a fake: one object with the four methods `mqtt.connect` returns
 * and a way to push a message at the handler the source registers.
 */

import type { MqttClient } from 'mqtt'
import mqtt from 'mqtt'

import { TextDecoder, TextEncoder } from 'util'

import { CONTRACT_VERSION } from '../../../contract'
import { subscribeNotices } from '../../console/notices'

import { LiveSource, REQUEST_ID } from './live'

// jsdom ships neither, and the source decodes every broker payload with them.
Object.assign(globalThis, { TextEncoder, TextDecoder })

jest.mock('mqtt', () => ({
    __esModule: true,
    default: { connect: jest.fn() }
}))

type Handler = (topic: string, payload: Uint8Array) => void

const DHS_STATUS = 'cubesat/dhs/status'

class FakeClient {
    public readonly published: Array<{ topic: string; payload: string; options: unknown }> = []
    public ended = false
    /** mqtt.js' own flag; a test flips it to simulate a dropout. */
    public connected = true
    private message: Handler | null = null
    private connectHandler: (() => void) | null = null

    public on(event: string, handler: (...args: unknown[]) => void): this {
        if (event === 'message') {
            this.message = handler as Handler
        }
        if (event === 'connect') {
            this.connectHandler = handler as () => void
        }
        return this
    }

    /** The broker accepting the connection. */
    public fireConnect(): void {
        this.connectHandler?.()
    }

    public subscribe(): this {
        return this
    }

    public publish(topic: string, payload: string, options: unknown, done: (error?: Error) => void): this {
        this.published.push({ topic, payload, options })
        done()
        return this
    }

    public end(): this {
        this.ended = true
        return this
    }

    /** Bytes as the broker delivers them, for payloads that are not JSON. */
    public deliverBytes(topic: string, payload: Uint8Array): void {
        this.message?.(topic, payload)
    }

    /** What the broker delivers to the page. */
    public deliver(topic: string, body: unknown): void {
        this.message?.(topic, new TextEncoder().encode(JSON.stringify(body)))
    }
}

const dhsStatus = (lastDelete: unknown) => ({
    timestamp: 1_756_000_000,
    recording: false,
    last_delete: lastDelete
})

/** The `request_id` the source generated for its delete. */
const requestIdOf = (client: FakeClient): string =>
    (JSON.parse(client.published[0].payload) as { request_id: string }).request_id

describe('LiveSource.deleteMission', () => {
    let client: FakeClient
    let source: LiveSource

    beforeEach(() => {
        client = new FakeClient()
        ;(mqtt.connect as jest.Mock).mockReturnValue(client as unknown as MqttClient)
        source = new LiveSource({ brokerUrl: 'ws://localhost:9001', apiBase: '/api' })
    })

    it('asks the satellite rather than the dashboard, and names the mission', async () => {
        // There is no HTTP DELETE: the dashboard's surface is read-only by
        // construction and DHS owns the database.
        const deleting = source.deleteMission(8)
        expect(client.published[0].topic).toBe('cubesat/command')
        const sent = JSON.parse(client.published[0].payload) as Record<string, unknown>
        expect(sent.command).toBe('delete_mission')
        expect(sent.params).toStrictEqual({ mission_id: 8 })
        expect(typeof sent.request_id).toBe('string')

        client.deliver(DHS_STATUS, dhsStatus({ ok: true, request_id: sent.request_id, mission_id: 8 }))
        await expect(deleting).resolves.toBeUndefined()
    })

    it('rejects with the reason the satellite itself gave when it refuses', async () => {
        const deleting = source.deleteMission(8)
        client.deliver(
            DHS_STATUS,
            dhsStatus({
                ok: false,
                request_id: requestIdOf(client),
                mission_id: 8,
                error: 'deleting a mission is not permitted while the access point is up'
            })
        )
        await expect(deleting).rejects.toThrow('not permitted while the access point is up')
    })

    it('ignores a result that belongs to somebody else', async () => {
        // `dhs_status` is retained, so a page opening after another operator's
        // delete meets their answer as a matter of course. Answering our own
        // promise with it would report a mission gone that we never asked about.
        const deleting = source.deleteMission(8)
        client.deliver(DHS_STATUS, dhsStatus({ ok: false, request_id: 'del_99_abc', error: 'no mission 99' }))
        client.deliver(DHS_STATUS, dhsStatus(null))
        client.deliver(DHS_STATUS, dhsStatus({ ok: true, request_id: requestIdOf(client), mission_id: 8 }))
        await expect(deleting).resolves.toBeUndefined()
    })

    it('gives up rather than waiting for a recorder that is not running', async () => {
        // DHS does not run in every profile, and a command published to a
        // service that is not there produces exactly nothing.
        jest.useFakeTimers()
        try {
            // Caught as it is created: the rejection lands the moment the timer
            // fires, and a promise nobody is holding at that point is an
            // unhandled rejection rather than a test.
            const caught = source.deleteMission(8).catch((cause: Error) => cause)
            jest.advanceTimersByTime(20_000)
            await expect(caught).resolves.toThrow('did not answer')
        } finally {
            jest.useRealTimers()
        }
    })

    it('says a timed-out delete has an unknown outcome, and announces a late success', async () => {
        // The command reached the broker; a recorder that answers after the
        // dialog stopped waiting is still telling the truth, and the archive
        // listing must catch up rather than keep offering a mission that is gone.
        jest.useFakeTimers()
        try {
            const late: number[] = []
            source.subscribeDeletes((id) => late.push(id))
            const caught = source.deleteMission(8).catch((cause: Error) => cause)
            const requestId = requestIdOf(client)
            jest.advanceTimersByTime(20_000)
            await expect(caught).resolves.toThrow('outcome is unknown')
            client.deliver(DHS_STATUS, dhsStatus({ ok: true, request_id: requestId, mission_id: 8 }))
            expect(late).toStrictEqual([8])
            // Matched once: the retained status arriving again is not a second delete.
            client.deliver(DHS_STATUS, dhsStatus({ ok: true, request_id: requestId, mission_id: 8 }))
            expect(late).toStrictEqual([8])
        } finally {
            jest.useRealTimers()
        }
    })

    it('answers a pending delete when the connection goes away', async () => {
        // A promise that never settles is a dialog that never stops spinning.
        const deleting = source.deleteMission(8)
        source.close()
        await expect(deleting).rejects.toThrow('connection to the satellite was closed')
    })
})

describe('LiveSource.send', () => {
    let client: FakeClient
    let source: LiveSource

    beforeEach(() => {
        client = new FakeClient()
        ;(mqtt.connect as jest.Mock).mockReturnValue(client as unknown as MqttClient)
        source = new LiveSource({ brokerUrl: 'ws://localhost:9001', apiBase: '/api' })
    })

    it('refuses a command while the broker is unreachable, rather than queueing it', async () => {
        // mqtt.js would hold it and publish it on reconnect — a `safe` or a
        // `profile` arriving minutes after the operator saw it fail.
        client.connected = false
        await expect(source.send({ command: 'safe_mode' })).rejects.toThrow('not connected')
        expect(client.published).toStrictEqual([])
    })

    it('generates delete request ids the satellite accepts', async () => {
        // OBC and HOSTD drop any request_id outside [A-Za-z0-9_.:-]{1,64},
        // and with it the only way to match the recorder's answer.
        void source.deleteMission(123456789).catch(() => undefined)
        expect(requestIdOf(client)).toMatch(REQUEST_ID)
        source.close()
    })

    it('refuses to send a request id the satellite would drop', async () => {
        await expect(source.send({ command: 'get_telemetry', requestId: 'has space' })).rejects.toThrow(
            'would be dropped'
        )
        await expect(source.send({ command: 'get_telemetry', requestId: 'x'.repeat(65) })).rejects.toThrow(
            'would be dropped'
        )
        expect(client.published).toStrictEqual([])
    })

    it('publishes at QoS 0, so nothing is replayed after a reconnect', async () => {
        await source.send({ command: 'take_photo' })
        expect(client.published[0].options).toStrictEqual({ qos: 0 })
    })

    it('fails a delete at once when the broker is unreachable', async () => {
        client.connected = false
        await expect(source.deleteMission(8)).rejects.toThrow('not connected')
    })
})

describe('LiveSource, what arrives', () => {
    let client: FakeClient
    let source: LiveSource

    beforeEach(() => {
        client = new FakeClient()
        ;(mqtt.connect as jest.Mock).mockReturnValue(client as unknown as MqttClient)
        source = new LiveSource({ brokerUrl: 'ws://localhost:9001', apiBase: '/api' })
    })

    afterEach(() => {
        delete (globalThis as { fetch?: unknown }).fetch
    })

    it('reads radio_log rows from the archive with sent as SQLite 0/1', async () => {
        // The topic's decoder wants a JSON boolean, so a failed transmit read
        // through it came out as unknown and was never shown as failed.
        ;(globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({
            ok: true,
            json: async () => ({
                mission: { id: 3, profile: 'FLIGHT', started_at: '2026-08-24T07:00:00Z' },
                telemetry: [],
                attitude: [],
                radio: [
                    { t: 1756018800, direction: 'tx', kind: 'beacon', text: 'b=50', sent: 0 },
                    { t: 1756018830, direction: 'tx', kind: 'beacon', text: 'b=49', sent: 1 }
                ]
            })
        }))
        const detail = await source.loadMission(3)
        expect(detail.radio.map((event) => event.sent)).toStrictEqual([false, true])
        expect(detail.radio[0].timestamp).toBe(1756018800)
    })

    it('stamps every command with a request id the satellite accepts', async () => {
        // So its answers on cubesat/command/result can be printed under it.
        await source.send({ command: 'take_photo' })
        const sent = JSON.parse(client.published[0].payload) as { request_id: string }
        expect(sent.request_id).toMatch(/^ui-/)
        expect(sent.request_id).toMatch(REQUEST_ID)
    })

    it('echoes a command with its request id, and drops one the satellite would', () => {
        const seen: unknown[] = []
        source.subscribeCommands((echo) => seen.push(echo.requestId))
        client.deliver('cubesat/command', { command: 'take_photo', request_id: 'ui-1' })
        client.deliver('cubesat/command', { command: 'take_photo', request_id: 'has space' })
        client.deliver('cubesat/command', { command: 'take_photo' })
        expect(seen).toStrictEqual(['ui-1', null, null])
    })

    it('hands a command result to the console, and skips one it cannot read', () => {
        const seen: unknown[] = []
        source.subscribeCommandResults((result) => seen.push(result))
        client.deliver('cubesat/command/result', { status: 'nonsense' })
        client.deliver('cubesat/command/result', {
            timestamp: 5,
            request_id: 'ui-1',
            command: 'take_photo',
            service: 'payload',
            status: 'done',
            message: 'photo a.jpg, 120 KB',
            reason_code: null
        })
        expect(seen).toStrictEqual([
            {
                at: 5,
                requestId: 'ui-1',
                command: 'take_photo',
                service: 'payload',
                status: 'done',
                message: 'photo a.jpg, 120 KB',
                reasonCode: null
            }
        ])
    })

    it('treats an empty retained photo as the satellite clearing it', () => {
        const seen: unknown[] = []
        source.subscribePhotos((photo) => seen.push(photo))
        client.deliverBytes('cubesat/payload/photo', new Uint8Array())
        expect(seen).toStrictEqual([null])
    })
})

describe('LiveSource, the wire contract', () => {
    let client: FakeClient
    let notices: string[]
    let unsubscribe: () => void

    const satelliteSpeaks = (response: { status: number; body?: unknown } | Error): void => {
        ;(globalThis as { fetch?: unknown }).fetch = jest.fn(async () => {
            if (response instanceof Error) {
                throw response
            }
            return {
                ok: response.status >= 200 && response.status < 300,
                status: response.status,
                json: async () => response.body
            }
        })
    }

    /** Connect, and let the contract request settle. */
    const connect = async (): Promise<void> => {
        client.fireConnect()
        await new Promise((resolve) => setTimeout(resolve, 0))
    }

    beforeEach(() => {
        client = new FakeClient()
        ;(mqtt.connect as jest.Mock).mockReturnValue(client as unknown as MqttClient)
        const source = new LiveSource({ brokerUrl: 'ws://localhost:9001', apiBase: '/api' })
        source.subscribe(() => undefined)
        notices = []
        unsubscribe = subscribeNotices((text) => notices.push(text))
    })

    afterEach(() => {
        unsubscribe()
        delete (globalThis as { fetch?: unknown }).fetch
    })

    it('says nothing when the satellite speaks the contract this page was built for', async () => {
        satelliteSpeaks({ status: 200, body: { contract_version: CONTRACT_VERSION } })
        await connect()
        expect(fetch).toHaveBeenCalledWith('/api/contract')
        expect(notices).toStrictEqual([])
    })

    it('warns once about a different major version, however often it reconnects', async () => {
        satelliteSpeaks({ status: 200, body: { contract_version: '99.0.0' } })
        await connect()
        await connect()
        expect(notices).toHaveLength(1)
        expect(notices[0]).toMatch(/Contract mismatch: the satellite speaks 99\.0\.0/)
    })

    it('says a newer minor version means fields this page will not show', async () => {
        const [major] = CONTRACT_VERSION.split('.')
        satelliteSpeaks({ status: 200, body: { contract_version: `${major}.999.0` } })
        await connect()
        expect(notices[0]).toMatch(/is newer than this page/)
    })

    it('says so when the satellite predates the contract endpoint', async () => {
        satelliteSpeaks({ status: 404 })
        await connect()
        expect(notices[0]).toMatch(/does not say which contract it speaks/)
    })

    it('stays quiet when the satellite cannot be reached or errs', async () => {
        satelliteSpeaks(new Error('offline'))
        await connect()
        satelliteSpeaks({ status: 500 })
        await connect()
        expect(notices).toStrictEqual([])
    })
})

describe('LiveSource, live video', () => {
    it('points at the satellite dashboard service, beside the rest of its API', () => {
        const source = new LiveSource({ brokerUrl: 'ws://localhost:9001', apiBase: '/api' })
        expect(source.capabilities.liveVideoUrl).toBe('/api/video')
    })
})
