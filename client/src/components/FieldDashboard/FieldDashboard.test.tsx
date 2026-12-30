import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { TelemetrySource } from '../../features/telemetry/source'
import type { FieldStatus, QueryName } from '../../features/telemetry/types'
import { mockLiveState } from '../../test-fixtures'
import type { FakeSource } from '../../test-source'
import { installFakeSource } from '../../test-source'
import { linkVerdict } from '../RadioLinkWidget/RadioLinkWidget'

import FieldDashboard from './FieldDashboard'

import '@testing-library/jest-dom'

jest.mock('echarts', () => ({
    init: jest.fn(() => ({ setOption: jest.fn(), resize: jest.fn(), dispose: jest.fn() }))
}))
global.ResizeObserver = jest.fn(() => ({ observe: jest.fn(), unobserve: jest.fn(), disconnect: jest.fn() }))

const FIELD: FieldStatus = {
    link: { connected: true, node: '!1', channel: 'CubeSat', error: null, simulated: false },
    heard: { at: 1000, snr: 6.5, rssi: -80, hops: 0 },
    down: false,
    beaconOff: false,
    missionId: 8,
    system: null,
    network: null
}
const obc = (status: string, profile = 'FLIGHT') => ({ ...mockLiveState.obc!, status, profile })

describe('linkVerdict', () => {
    it('measures silence against the beacon of the current state', () => {
        expect(linkVerdict(FIELD, obc('NOMINAL'), 1100).level).toBe('OK')
        expect(linkVerdict(FIELD, obc('NOMINAL'), 1200).level).toBe('WARN')
        expect(linkVerdict(FIELD, obc('SAFE'), 1200).level).toBe('OK')
    })

    it('does not call it silence where no beacon is due', () => {
        expect(linkVerdict(FIELD, obc('NOMINAL', 'GROUND'), 9000).level).toBe('UNKNOWN')
        expect(linkVerdict({ ...FIELD, beaconOff: true }, obc('NOMINAL'), 9000).level).toBe('UNKNOWN')
        expect(linkVerdict({ ...FIELD, down: true }, obc('CRITICAL'), 9000).level).toBe('OFF')
        expect(linkVerdict({ ...FIELD, heard: null }, null, 9000).level).toBe('UNKNOWN')
    })
})

describe('FieldDashboard', () => {
    let source: FakeSource
    const asked: QueryName[] = []

    beforeEach(() => {
        asked.length = 0
        source = installFakeSource()
        const radio: Partial<TelemetrySource> = {
            ask: async (query) => void asked.push(query),
            refuses: (command) =>
                command.command === 'reboot' || command.params?.profile === 'MAINTENANCE' ? 'Not available.' : null,
            subscribeField: (listener) => {
                listener(FIELD)
                return () => undefined
            }
        }
        Object.assign(source, radio)
    })

    const type = (line: string) => {
        const input = screen.getByPlaceholderText('Type a command…')
        fireEvent.change(input, { target: { value: line } })
        fireEvent.submit(input.closest('form')!)
    }

    it('has no camera and no reboot anywhere', async () => {
        render(<FieldDashboard />)
        await act(async () => source.emit(mockLiveState))
        expect(screen.getByText('Radio Link')).toBeInTheDocument()
        expect(screen.queryByText(/onboard camera/i)).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /reboot/i })).not.toBeInTheDocument()
        await act(async () => type('help'))
        expect(screen.queryByText(/reboot the satellite/)).not.toBeInTheDocument()
        expect(screen.getByText(/GROUND \| FLIGHT$/)).toBeInTheDocument()
        await act(async () => type('reboot'))
        expect(screen.getByText('Not available.')).toBeInTheDocument()
        expect(source.sent).toStrictEqual([])
    })

    it('does not show an old state as the present one', async () => {
        render(<FieldDashboard />)
        await act(async () => source.emit({ ...mockLiveState, obc: obc('NOMINAL') }))
        // FIELD was last heard at 1970.
        expect(screen.getAllByText(/heard \d+ h ago/)).toHaveLength(2)
        expect(screen.queryByText('Network')).toBeInTheDocument()
    })

    it('puts questions to the satellite from the console and the buttons', async () => {
        render(<FieldDashboard />)
        await act(async () => type('env'))
        fireEvent.click(screen.getByRole('button', { name: 'SYSTEM' }))
        await waitFor(() => expect(asked).toStrictEqual(['env', 'sys']))
    })
})
