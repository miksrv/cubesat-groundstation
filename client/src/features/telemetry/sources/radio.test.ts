import type { FieldStatus, LiveState, RadioEvent } from '../types'
import { COMMAND_NAMES } from '../types'

import { radioLine, RadioSource } from './radio'

class FakeEvents {
    public static last: FakeEvents
    public onopen: (() => void) | null = null
    public onerror: (() => void) | null = null
    private readonly handlers = new Map<string, (event: { data: string }) => void>()
    public constructor(public readonly url: string) {
        FakeEvents.last = this
    }
    public addEventListener(name: string, handler: (event: { data: string }) => void): void {
        this.handlers.set(name, handler)
    }
    public emit(name: string, data: unknown): void {
        this.handlers.get(name)?.({ data: JSON.stringify(data) })
    }
    public close(): void {
        this.onerror = null
    }
}

const LINK = { connected: true, node: '!1', channel: 'CubeSat', error: null, simulated: false }

describe('RadioSource', () => {
    let source: RadioSource
    const fetchMock = jest.fn()

    beforeEach(() => {
        Object.assign(globalThis, { EventSource: FakeEvents, fetch: fetchMock })
        fetchMock.mockReset()
        source = new RadioSource()
    })

    it('says what the satellite said and leaves the rest null', () => {
        const states: LiveState[] = []
        const fields: FieldStatus[] = []
        source.subscribe((state) => states.push(state))
        source.subscribeField((field) => fields.push(field))
        FakeEvents.last.emit('state', {
            obc: { timestamp: 5, status: 'SAFE', profile: 'FLIGHT' },
            eps: { timestamp: 5, voltage: 3.9, battery_percent: null, external_power: false },
            heard: { at: 5, snr: 6.5, rssi: null, hops: 0 },
            mission_id: 8
        })
        const state = states[states.length - 1]
        expect(state.obc?.status).toBe('SAFE')
        expect(state.eps?.batteryPercent).toBeNull()
        expect(state.payload).toBeNull()
        const field = fields[fields.length - 1]
        expect(field).toMatchObject({ missionId: 8, down: false, beaconOff: false, system: null, network: null })
        expect(field.heard).toStrictEqual({ at: 5, snr: 6.5, rssi: null, hops: 0 })
    })

    it('is online only while the receiver runs and has its node', () => {
        const seen: string[] = []
        source.subscribeConnection((state) => seen.push(state))
        FakeEvents.last.onopen?.()
        FakeEvents.last.emit('link', LINK)
        FakeEvents.last.emit('link', { ...LINK, connected: false, error: 'unplugged' })
        FakeEvents.last.emit('link', LINK)
        FakeEvents.last.onerror?.()
        expect(seen).toStrictEqual(['connecting', 'online', 'offline', 'online', 'offline'])
    })

    it('does not repeat the log when the stream reconnects', () => {
        const heard: RadioEvent[] = []
        source.subscribeRadio((event) => heard.push(event))
        const event = { id: 3, timestamp: 1, direction: 'rx', text: 'CSAT t=1' }
        FakeEvents.last.emit('radio', event)
        FakeEvents.last.emit('radio', event)
        FakeEvents.last.emit('radio', { ...event, id: 4 })
        expect(heard).toHaveLength(2)
    })

    it('keeps logging when the receiver comes back with a new recording', () => {
        const heard: RadioEvent[] = []
        source.subscribeRadio((event) => heard.push(event))
        const event = { id: 40, timestamp: 100, direction: 'rx', text: 'CSAT t=1' }
        FakeEvents.last.emit('radio', event)
        FakeEvents.last.emit('radio', { ...event, id: 1, timestamp: 200 })
        FakeEvents.last.emit('radio', { ...event, id: 1, timestamp: 200 })
        expect(heard).toHaveLength(2)
    })

    it('has no way to reboot the satellite or to take its radio away', async () => {
        const params = { profile: 'FLIGHT', service: 'dhs', beacon_enabled: true }
        const sendable = COMMAND_NAMES.filter((command) => radioLine({ command, params }) != null)
        expect(sendable).toStrictEqual([
            'set_profile',
            'safe_mode',
            'recover',
            'restart_service',
            'take_photo',
            'set_comms_config'
        ])
        expect(source.refuses({ command: 'set_profile', params: { profile: 'MAINTENANCE' } })).not.toBeNull()
        await expect(source.send({ command: 'reboot' })).rejects.toThrow('Not available')
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('transmits a line and passes on why one was refused', async () => {
        fetchMock.mockResolvedValueOnce({ ok: true })
        await source.send({ command: 'set_profile', params: { profile: 'GROUND' } })
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toStrictEqual({ line: 'profile ground' })
        fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ error: 'no node' }) })
        await expect(source.ask('env')).rejects.toThrow('no node')
    })
})
