import { fireEvent, render, screen } from '@testing-library/react'

import type { ObservedEvent } from '../../features/events/observed'

import MissionEventsWidget from './MissionEventsWidget'

import '@testing-library/jest-dom'

/**
 * What the page witnessed, not what a backend stored. The satellite keeps no
 * events table — this log is built from state transitions seen since the tab
 * was opened.
 */
const mockEvents: ObservedEvent[] = [
    { id: '1-1', at: 1767268800, severity: 'success', message: 'mission 42 opened' },
    { id: '2-1', at: 1767268860, severity: 'info', message: 'mission state BOOT -> NOMINAL' }
]

describe('MissionEventsWidget', () => {
    it('renders event messages', () => {
        render(
            <MissionEventsWidget
                events={mockEvents}
                isLoading={false}
            />
        )
        expect(screen.getByText('mission 42 opened')).toBeInTheDocument()
        expect(screen.getByText('mission state BOOT -> NOMINAL')).toBeInTheDocument()
    })

    it('shows an empty state when there are no events', () => {
        render(
            <MissionEventsWidget
                events={[]}
                isLoading={false}
            />
        )
        expect(screen.getByText('Nothing observed since this page was opened')).toBeInTheDocument()
    })

    it('shows skeleton when loading with no events', () => {
        const { container } = render(
            <MissionEventsWidget
                events={[]}
                isLoading={true}
            />
        )
        expect(container.querySelector('[data-testid="skeleton"]')).toBeInTheDocument()
    })
})

describe('MissionEventsWidget filter', () => {
    const mixed: ObservedEvent[] = [
        { id: '1-1', at: 1767268800, severity: 'info', message: 'beacon on - scheduled telemetry resumed' },
        { id: '2-1', at: 1767268860, severity: 'warning', message: 'card full - captures refused' },
        { id: '3-1', at: 1767268920, severity: 'critical', message: 'mission state SAFE -> CRITICAL' }
    ]

    it('shows everything by default and counts the alerts on their tab', () => {
        render(
            <MissionEventsWidget
                events={mixed}
                isLoading={false}
            />
        )
        expect(screen.getByText('beacon on - scheduled telemetry resumed')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'ALERTS 2' })).toBeInTheDocument()
    })

    it('narrows to warnings and criticals', () => {
        render(
            <MissionEventsWidget
                events={mixed}
                isLoading={false}
            />
        )
        fireEvent.click(screen.getByRole('button', { name: 'ALERTS 2' }))
        expect(screen.queryByText('beacon on - scheduled telemetry resumed')).not.toBeInTheDocument()
        expect(screen.getByText('card full - captures refused')).toBeInTheDocument()
        expect(screen.getByText('mission state SAFE -> CRITICAL')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
        expect(screen.getByText('beacon on - scheduled telemetry resumed')).toBeInTheDocument()
    })

    it('says so when there are no alerts', () => {
        render(
            <MissionEventsWidget
                events={[mixed[0]]}
                isLoading={false}
            />
        )
        fireEvent.click(screen.getByRole('button', { name: 'ALERTS' }))
        expect(screen.getByText('No alerts')).toBeInTheDocument()
    })
})
