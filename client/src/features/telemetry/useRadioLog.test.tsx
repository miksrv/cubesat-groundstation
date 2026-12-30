import { act } from 'react'

import { renderHook } from '@testing-library/react'

import { mockLiveState } from '../../test-fixtures'
import { installFakeSource } from '../../test-source'
import { useObservedEvents } from '../events/useObservedEvents'

import type { RadioEvent } from './types'
import { useRadioLog } from './useSource'

const event = (timestamp: number, text: string): RadioEvent => ({
    timestamp,
    direction: 'tx',
    kind: 'beacon',
    text,
    bytes: text.length,
    sender: null,
    snr: null,
    rssi: null,
    hops: null,
    sent: true
})

describe('useRadioLog', () => {
    it('keeps the newest first', () => {
        const fake = installFakeSource()
        const { result } = renderHook(() => useRadioLog())
        act(() => fake.emitRadio(event(1000, 'a')))
        act(() => fake.emitRadio(event(1030, 'b')))
        expect(result.current.map((e) => e.text)).toStrictEqual(['b', 'a'])
    })

    it('starts again when the stream rewinds, as a replay does on its next lap', () => {
        // Kept, the next lap's traffic would stack above the last lap's later
        // events, out of order and every line twice.
        const fake = installFakeSource()
        const { result } = renderHook(() => useRadioLog())
        act(() => fake.emitRadio(event(1000, 'a')))
        act(() => fake.emitRadio(event(2800, 'z')))
        act(() => fake.emitRadio(event(1000, 'a')))
        expect(result.current.map((e) => e.text)).toStrictEqual(['a'])
    })

    it('tolerates a little disorder without clearing', () => {
        const fake = installFakeSource()
        const { result } = renderHook(() => useRadioLog())
        act(() => fake.emitRadio(event(1000, 'a')))
        act(() => fake.emitRadio(event(990, 'b')))
        expect(result.current).toHaveLength(2)
    })
})

describe('useObservedEvents', () => {
    it('gives the same transition seen twice two different ids', () => {
        // A replay's next lap replays the same states with the same satellite
        // timestamps; one id twice is one React key twice.
        installFakeSource()
        const boot = { ...mockLiveState, obc: { ...mockLiveState.obc!, status: 'BOOT', timestamp: 100 } }
        const nominal = { ...mockLiveState, obc: { ...mockLiveState.obc!, status: 'NOMINAL', timestamp: 200 } }
        const { result, rerender } = renderHook(({ live }) => useObservedEvents(live), {
            initialProps: { live: boot }
        })
        rerender({ live: nominal })
        rerender({ live: boot })
        rerender({ live: nominal })
        const ids = result.current.map((e) => e.id)
        expect(new Set(ids).size).toBe(ids.length)
    })
})
