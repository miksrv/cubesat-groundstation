import { render, screen } from '@testing-library/react'

import { mockDhs, mockObc } from '../../test-fixtures'

import FlightRecorderWidget from './FlightRecorderWidget'

import '@testing-library/jest-dom'

describe('FlightRecorderWidget', () => {
    it('says which mission is being written, from the retained dhs_status', () => {
        render(
            <FlightRecorderWidget
                dhs={mockDhs}
                obc={null}
                isLoading={false}
            />
        )
        // Twice: the Recording row, and the footer's status detail.
        expect(screen.getAllByText('mission 42').length).toBeGreaterThan(0)
        expect(screen.getByText('120')).toBeInTheDocument()
        expect(screen.getByText('2.4 MB')).toBeInTheDocument()
        expect(screen.getByText('30 days')).toBeInTheDocument()
    })

    it('renders both tracks as rows written, with held rows only when writes fail', () => {
        render(
            <FlightRecorderWidget
                dhs={mockDhs}
                obc={null}
                isLoading={false}
            />
        )
        expect(screen.getByText('3600')).toBeInTheDocument()
        expect(screen.getByText('34')).toBeInTheDocument()
        expect(screen.queryByText(/held/)).not.toBeInTheDocument()
    })

    it('marks rows the card refused — heard, not yet on disk', () => {
        render(
            <FlightRecorderWidget
                dhs={{ ...mockDhs, radio: { written: 34, buffered: 12 } }}
                obc={null}
                isLoading={false}
            />
        )
        expect(screen.getByText('34 (+12 held)')).toBeInTheDocument()
    })

    it('calls an idle recorder idle, never broken', () => {
        render(
            <FlightRecorderWidget
                dhs={{ ...mockDhs, recording: false, mission: null }}
                obc={null}
                isLoading={false}
            />
        )
        expect(screen.getByText('idle')).toBeInTheDocument()
        expect(screen.getByText(/no mission open/)).toBeInTheDocument()
    })

    it('shows skeleton when loading with no data', () => {
        const { container } = render(
            <FlightRecorderWidget
                dhs={null}
                obc={null}
                isLoading={true}
            />
        )
        expect(container.querySelector('[data-testid="skeleton"]')).toBeInTheDocument()
    })

    it('says OFF, not a dash, for a recorder the profile never started', () => {
        render(
            <FlightRecorderWidget
                dhs={null}
                obc={{ ...mockObc, profile: 'MAINTENANCE', subsystems: { watched: ['eps', 'comms'], lost: [] } }}
                isLoading={false}
            />
        )
        expect(screen.getByText('OFF')).toBeInTheDocument()
        expect(screen.getByText('not started by MAINTENANCE')).toBeInTheDocument()
    })
})
