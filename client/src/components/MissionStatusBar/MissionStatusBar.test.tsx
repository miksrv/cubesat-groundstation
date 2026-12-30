import { render, screen } from '@testing-library/react'

import { emptyLiveState, mockLiveState, mockTelemetryRecord } from '../../test-fixtures'

import MissionStatusBar from './MissionStatusBar'

import '@testing-library/jest-dom'

const mockRecord = { ...mockTelemetryRecord, uptimeSeconds: 90061 }

describe('MissionStatusBar', () => {
    it('renders the mission state the satellite reported', () => {
        render(
            <MissionStatusBar
                live={mockLiveState}
                latest={mockRecord}
                network={null}
                isLoading={false}
                connection={'online'}
            />
        )
        expect(screen.getAllByText('NOMINAL').length).toBeGreaterThan(0)
    })

    it('gives CRITICAL its own badge, never the grey an unknown state gets', () => {
        const { container } = render(
            <MissionStatusBar
                live={{ ...mockLiveState, obc: { ...mockLiveState.obc!, status: 'CRITICAL' } }}
                latest={mockRecord}
                network={null}
                isLoading={false}
                connection={'online'}
            />
        )
        expect(container.querySelector('.badgeCritical')).toHaveTextContent('CRITICAL')
        expect(container.querySelector('.badgeUnknown')).toBeNull()
    })

    it('shows STANDBY as a bring-up state', () => {
        const { container } = render(
            <MissionStatusBar
                live={{ ...mockLiveState, obc: { ...mockLiveState.obc!, status: 'STANDBY' } }}
                latest={mockRecord}
                network={null}
                isLoading={false}
                connection={'online'}
            />
        )
        expect(container.querySelector('.badgeBoot')).toHaveTextContent('STANDBY')
    })

    it('renders the formatted mission time from the recorded uptime', () => {
        render(
            <MissionStatusBar
                live={mockLiveState}
                latest={mockRecord}
                network={null}
                isLoading={false}
                connection={'online'}
            />
        )
        expect(screen.getByText('T+01:01:01:01')).toBeInTheDocument()
    })

    it('shows which Wi-Fi network the satellite joined and its address', () => {
        render(
            <MissionStatusBar
                live={mockLiveState}
                latest={mockRecord}
                network={{ mode: 'client', ssid: 'BP_GUEST', clients: null, fallback: false, address: '10.10.0.62' }}
                isLoading={false}
                connection={'online'}
            />
        )
        expect(screen.getByText('BP_GUEST · 10.10.0.62')).toBeInTheDocument()
    })

    it('says when the access point is a fallback, in the warning colour', () => {
        // The satellite asking to be found: no saved network answered.
        render(
            <MissionStatusBar
                live={mockLiveState}
                latest={mockRecord}
                network={{ mode: 'ap', ssid: 'CubeSat', clients: 1, fallback: true, address: '10.42.0.1' }}
                isLoading={false}
                connection={'online'}
            />
        )
        const value = screen.getByText('AP CubeSat (fallback) · 10.42.0.1')
        expect(value.className).toMatch(/netFallback/)
        expect(value.closest('[title]')?.getAttribute('title')).toMatch(/Join it/)
    })

    it.each([
        [{ mode: 'ap' as const, ssid: null, clients: null, fallback: false, address: null }, 'AP', /netAp/],
        [{ mode: 'client' as const, ssid: null, clients: null, fallback: false, address: null }, 'Wi-Fi', /netClient/],
        [{ mode: 'off' as const, ssid: null, clients: null, fallback: false, address: null }, 'Wi-Fi off', /^/],
        [
            { mode: 'unknown' as const, ssid: null, clients: null, fallback: false, address: null },
            'unknown',
            /netFallback/
        ]
    ])('names the network mode %#', (network, text, cls) => {
        render(
            <MissionStatusBar
                live={mockLiveState}
                latest={mockRecord}
                network={network}
                isLoading={false}
                connection={'online'}
            />
        )
        expect(screen.getByText(text).className).toMatch(cls)
    })

    it('shows one light per subsystem with the reason on hover', () => {
        render(
            <MissionStatusBar
                live={mockLiveState}
                latest={mockRecord}
                network={null}
                isLoading={false}
                connection={'online'}
            />
        )
        for (const key of ['OBC', 'EPS', 'ADCS', 'PAYLOAD', 'DHS', 'COMMS']) {
            expect(screen.getByText(key).getAttribute('title')).toMatch(new RegExp(': (OK|WARN|FAIL|OFF|UNKNOWN) — '))
        }
    })

    it('lights FAIL for a subsystem OBC declared lost, and OFF for one the profile never started', () => {
        const obc = {
            ...mockLiveState.obc!,
            profile: 'MAINTENANCE' as const,
            subsystems: { watched: ['comms', 'eps'], lost: ['comms'] }
        }
        render(
            <MissionStatusBar
                live={{ ...mockLiveState, obc, adcs: null, payload: null, dhs: null, science: null }}
                latest={null}
                network={null}
                isLoading={false}
                connection={'online'}
            />
        )
        expect(screen.getByText('COMMS').className).toMatch(/lightFail/)
        for (const key of ['ADCS', 'PAYLOAD', 'DHS']) {
            expect(screen.getByText(key).className).toMatch(/lightOff/)
        }
    })

    it('shows OFFLINE when the broker connection is lost', () => {
        // The point of the whole channel: a broker that is down must not look
        // like a satellite that has not published yet — the (stale) live state
        // still renders, but the link says what the transport knows.
        render(
            <MissionStatusBar
                live={mockLiveState}
                latest={mockRecord}
                network={null}
                isLoading={false}
                connection={'offline'}
            />
        )
        expect(screen.getByText('OFFLINE')).toBeInTheDocument()
    })

    it('shows CONNECTING before the first connect or failure', () => {
        render(
            <MissionStatusBar
                live={mockLiveState}
                latest={mockRecord}
                network={null}
                isLoading={false}
                connection={'connecting'}
            />
        )
        expect(screen.getByText('CONNECTING')).toBeInTheDocument()
    })

    it('shows ACTIVE while the broker connection is up', () => {
        render(
            <MissionStatusBar
                live={mockLiveState}
                latest={mockRecord}
                network={null}
                isLoading={false}
                connection={'online'}
            />
        )
        expect(screen.getByText('ACTIVE')).toBeInTheDocument()
    })

    it('renders placeholders when there is no data yet', () => {
        render(
            <MissionStatusBar
                live={emptyLiveState}
                latest={null}
                network={null}
                isLoading={false}
                connection={'online'}
            />
        )
        expect(screen.getAllByText('UNKNOWN').length).toBeGreaterThan(0)
    })
})
