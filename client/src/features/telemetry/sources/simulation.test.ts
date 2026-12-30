import { simulateOrbit } from '../../orbit/simulate'
import type { CommandResult, LiveState, Photo, RadioEvent } from '../types'

import { SimulationSource } from './simulation'

const START = Date.parse('2026-12-28T12:00:00Z') / 1000

describe('SimulationSource', () => {
    let source: SimulationSource
    let state: LiveState
    let results: CommandResult[]

    beforeEach(() => {
        jest.useFakeTimers({ now: START * 1000 })
        source = new SimulationSource({ capture: async () => 'data:image/jpeg;base64,QUJD' })
        results = []
        source.subscribe((next) => (state = next))
        source.subscribeCommandResults((result) => results.push(result))
    })

    afterEach(() => {
        source.close()
        jest.useRealTimers()
    })

    it('has no archive to open and nothing to play back', () => {
        expect(source.capabilities.archive).toBe(false)
        expect(source.capabilities.commands).toBe(true)
    })

    it('flies the simulated orbit, moving with the clock', () => {
        const before = state.adcs!.gnss
        jest.advanceTimersByTime(60_000)
        const orbit = simulateOrbit(state.adcs!.timestamp)
        expect(state.adcs!.gnss.lat).toBeCloseTo(orbit.latDeg, 4)
        expect(state.adcs!.gnss.lon).toBeCloseTo(orbit.lonDeg, 4)
        expect(state.adcs!.gnss.lat).not.toBeCloseTo(before.lat!, 1)
    })

    it('opens with an orbit of history, newest first, and keeps adding to it', async () => {
        const rows = await source.recentTelemetry(200)
        expect(rows).toHaveLength(200)
        expect(Date.parse(rows[0].timestamp)).toBeGreaterThan(Date.parse(rows[199].timestamp))
        // Longer than an orbit, so it has seen both sides of the terminator.
        expect(new Set(rows.map((row) => row.externalPower))).toStrictEqual(new Set([true, false]))
        jest.advanceTimersByTime(31_000)
        expect((await source.recentTelemetry(1))[0].id).toBe(rows[0].id + 1)
    })

    it('catches up after a tab slept, without growing the history', async () => {
        jest.setSystemTime((START + 6 * 3600) * 1000)
        jest.advanceTimersByTime(1000)
        const rows = await source.recentTelemetry(1000)
        expect(rows).toHaveLength(200)
        expect(START + 6 * 3600 - Date.parse(rows[0].timestamp) / 1000).toBeLessThanOrEqual(30)
    })

    it('publishes a unit quaternion whose gravity points up', () => {
        const { quaternion: q, accel: a } = state.adcs!
        const [w, x, y, z] = [q.w!, q.x!, q.y!, q.z!]
        expect(Math.hypot(w, x, y, z)).toBeCloseTo(1, 6)
        // The world z of the body-frame acceleration: one g, straight up.
        const up = 2 * (x * z - w * y) * a.x! + 2 * (y * z + w * x) * a.y! + (1 - 2 * (x * x + y * y)) * a.z!
        expect(up).toBeCloseTo(1, 2)
    })

    it('withholds the UV index, as the satellite does', () => {
        expect(state.science!.uvIndex).toBeNull()
    })

    it('goes to SAFE and back on command, answering under the request id', async () => {
        await source.send({ command: 'safe_mode', requestId: 'a' })
        expect(state.obc!.status).toBe('SAFE')
        await source.send({ command: 'recover', requestId: 'b' })
        expect(state.obc!.status).toBe('NOMINAL')
        expect(results.map((r) => [r.requestId, r.status])).toStrictEqual([
            ['a', 'done'],
            ['b', 'done']
        ])
    })

    it('records a mission in FLIGHT only', async () => {
        expect(state.dhs!.recording).toBe(true)
        await source.send({ command: 'set_profile', params: { profile: 'GROUND' } })
        jest.advanceTimersByTime(2000)
        expect(state.obc!.profile).toBe('GROUND')
        expect(state.dhs!.recording).toBe(false)
        expect(state.comms!.beaconEnabled).toBe(false)
        await source.send({ command: 'set_profile', params: { profile: 'FLIGHT' } })
        jest.advanceTimersByTime(2000)
        expect(state.dhs!.mission!.id).toBe(2)
    })

    it('reboots into GROUND', async () => {
        await source.send({ command: 'reboot' })
        jest.advanceTimersByTime(4000)
        expect(state.obc!.status).toBe('BOOT')
        jest.advanceTimersByTime(10_000)
        expect(state.obc).toMatchObject({ status: 'NOMINAL', profile: 'GROUND' })
    })

    it('stops beaconing when told to', async () => {
        const heard: RadioEvent[] = []
        source.subscribeRadio((event) => heard.push(event))
        const past = heard.length
        expect(past).toBeGreaterThan(0)
        jest.advanceTimersByTime(61_000)
        expect(heard.length).toBeGreaterThan(past)
        await source.send({ command: 'set_comms_config', params: { beacon_enabled: false } })
        const quiet = heard.length
        jest.advanceTimersByTime(180_000)
        expect(heard).toHaveLength(quiet)
    })

    it('takes photographs, on schedule and on request', async () => {
        const photos: Array<Photo | null> = []
        source.subscribePhotos((photo) => photos.push(photo))
        await jest.advanceTimersByTimeAsync(31_000)
        const frame = photos[photos.length - 1]!
        expect(frame.kind).toBe('mission_frame')
        expect(source.photoUrl(frame)).toBe('data:image/jpeg;base64,QUJD')
        await source.send({ command: 'take_photo' })
        expect(photos[photos.length - 1]).toMatchObject({ kind: 'photo', photoBase64: 'QUJD' })
    })

    it('refuses a photograph in SAFE and says why', async () => {
        await source.send({ command: 'safe_mode' })
        await source.send({ command: 'take_photo' })
        expect(results[results.length - 1]).toMatchObject({
            status: 'refused',
            message: "Photo capture not allowed: mission state is 'SAFE'"
        })
    })

    it('answers like the satellite when a service may not be restarted or a reboot is under way', async () => {
        await source.send({ command: 'restart_service', params: { service: 'eps' } })
        await jest.advanceTimersByTimeAsync(2000)
        expect(results.map((result) => result.status)).toStrictEqual(['accepted', 'failed'])
        await source.send({ command: 'reboot' })
        await source.send({ command: 'reboot' })
        expect(results[results.length - 1]).toMatchObject({
            status: 'refused',
            message: 'a reboot is already pending'
        })
    })
})
