import { act, fireEvent, render, screen } from '@testing-library/react'

import { __mockMap } from '../../__mocks__/react-leaflet'
import { simulateOrbit } from '../../features/orbit/simulate'
import { distanceLabel } from '../../features/timeline/labels'
import { mockAdcs, mockComms, mockHost } from '../../test-fixtures'

import GroundStationLinkMap, { distanceMetres, zoomForSpeed } from './GroundStationLinkMap'

import '@testing-library/jest-dom'

// react-leaflet / leaflet / leaflet.css are mocked globally, see jest.config.ts moduleNameMapper

global.ResizeObserver = jest.fn(() => ({
    observe: jest.fn(),
    unobserve: jest.fn(),
    disconnect: jest.fn()
}))

describe('GroundStationLinkMap', () => {
    it('renders the panel title', () => {
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
            />
        )
        expect(screen.getAllByText(/Ground Station Link/).length).toBeGreaterThan(0)
    })

    it('shows skeleton when isLoading=true and latest is null', () => {
        const { container } = render(
            <GroundStationLinkMap
                adcs={null}
                comms={null}
                host={null}
                isLoading={true}
            />
        )
        expect(container.querySelector('[data-testid="skeleton"]')).toBeInTheDocument()
    })

    it('displays comms link stats from the latest record', () => {
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
            />
        )
        // RSSI, SNR, latency and packet loss are gone. None of them is telemetry
        // on this satellite: the radio is a Heltec running Meshtastic, which does
        // its own framing and retries and reports none of it back over the serial
        // link. What COMMS publishes is whether the node answered, which channel
        // it takes commands from and whether the scheduled beacon runs — so that
        // is what the panel shows.
        expect(screen.getByText('answered')).toBeInTheDocument()
        expect(screen.getByText('!698204b0')).toBeInTheDocument()
        expect(screen.getByText('Beacon')).toBeInTheDocument()
        expect(screen.getByText('Station')).toBeInTheDocument()
        expect(screen.queryByText('Listening')).not.toBeInTheDocument()
    })

    it('names the mesh channel commands must arrive on', () => {
        // The fault this row exists for: a ground node one index out transmits
        // perfectly, receives perfectly and is never answered, because since
        // 2026-09-03 the satellite acts only on uplinks from its own channel.
        // Nothing else on the page would show it.
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={{ ...mockComms, commandChannel: 3 }}
                host={mockHost}
                isLoading={false}
            />
        )
        expect(screen.getByText('Cmd channel')).toBeInTheDocument()
        expect(screen.getByText('3')).toBeInTheDocument()
    })

    it('withholds the command channel a satellite too old to filter never sent', () => {
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={{ ...mockComms, commandChannel: null }}
                host={mockHost}
                isLoading={false}
            />
        )
        // A dash, not a zero: channel 0 is the public primary, and claiming the
        // satellite takes commands there would be the opposite of the truth.
        expect(screen.getByText('Cmd channel').parentElement).toHaveTextContent('—')
        expect(screen.getByText('Cmd channel').parentElement).not.toHaveTextContent('0')
    })

    it('shows a beacon that is off as off, and the receiver as still listening and answering', () => {
        // The GROUND case since 2026-09-01: the profile starts the beacon off,
        // and this panel is where an operator checks whether the satellite is
        // quiet (a setting) or deaf (a different profile entirely). The two rows
        // must not read the same — and since 2026-09-03 the quiet one is
        // narrower than it was: the beacon rations the schedule, while a command
        // is answered on the listening half alone. `Transmitting: no` said the
        // satellite would not speak, which it does.
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={{ ...mockComms, beaconEnabled: false, loraListening: true }}
                host={mockHost}
                isLoading={false}
            />
        )
        // By label, not by value: `off` is also what the Wi-Fi row reads in
        // FLIGHT, and the two say entirely different things.
        expect(screen.getByText('Beacon').parentElement).toHaveTextContent('Beaconoff')
        expect(screen.queryByText('Transmitting')).not.toBeInTheDocument()
    })

    it('shows the Wi-Fi half of the link, which HOSTD owns', () => {
        // In FLIGHT the Wi-Fi is off, in GROUND the satellite may be its own
        // access point — until these rows existed the page could not tell the
        // two apart.
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={{
                    ...mockHost,
                    network: { mode: 'ap', ssid: 'CubeSat', clients: 3, fallback: false, address: null }
                }}
                isLoading={false}
            />
        )
        expect(screen.getByText('access point')).toBeInTheDocument()
        expect(screen.getByText('CubeSat')).toBeInTheDocument()
        expect(screen.getByText('3')).toBeInTheDocument()
    })

    it('says when the access point is a fallback because no known network connected', () => {
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={{
                    ...mockHost,
                    network: { mode: 'ap', ssid: 'CubeSat', clients: 1, fallback: true, address: null }
                }}
                isLoading={false}
            />
        )
        expect(screen.getByText('AP (fallback)')).toBeInTheDocument()
    })

    it('renders the map container and ground station marker', () => {
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
            />
        )
        expect(screen.getByTestId('map-container')).toBeInTheDocument()
        expect(screen.getAllByText('ORENBURG, RUSSIA').length).toBeGreaterThan(0)
    })

    it('does not show skeleton when data is available even if loading', () => {
        const { container } = render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={mockHost}
                isLoading={true}
            />
        )
        expect(container.querySelector('[data-testid="skeleton"]')).not.toBeInTheDocument()
    })

    it('shows the address to point a browser at', () => {
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={{
                    ...mockHost,
                    network: { mode: 'client', ssid: 'BP_GUEST', clients: null, fallback: false, address: '10.10.0.62' }
                }}
                isLoading={false}
            />
        )
        expect(screen.getByText('10.10.0.62')).toBeInTheDocument()
    })

    it('draws no simulated orbit: the map is where the satellite is', () => {
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
            />
        )
        expect(screen.queryByRole('button', { name: 'ORBIT (SIM)' })).not.toBeInTheDocument()
        expect(screen.queryByText(/simulated/i)).not.toBeInTheDocument()
    })
})

describe('zoomForSpeed', () => {
    it('draws standing still close and moving wider', () => {
        expect(zoomForSpeed(0)).toBe(17)
        expect(zoomForSpeed(1.4)).toBe(16)
        expect(zoomForSpeed(5)).toBe(15)
        expect(zoomForSpeed(20)).toBe(13)
        expect(zoomForSpeed(60)).toBe(11)
        expect(zoomForSpeed(250)).toBe(8)
    })

    it('does not flicker on the noise of a receiver standing still', () => {
        // 0.55 m/s is past the 0.5 edge, but not by the margin: still standing.
        expect(zoomForSpeed(0.55, 17)).toBe(17)
        expect(zoomForSpeed(0.7, 17)).toBe(16)
        // And back: 0.45 is under the edge, but not clearly.
        expect(zoomForSpeed(0.45, 16)).toBe(16)
        expect(zoomForSpeed(0.3, 16)).toBe(17)
    })

    it('jumps straight to a far band when the speed is clearly there', () => {
        expect(zoomForSpeed(30, 17)).toBe(13)
        expect(zoomForSpeed(0, 8)).toBe(17)
    })

    it('starts from the speed alone when the map is at a zoom of its own', () => {
        expect(zoomForSpeed(0, 3)).toBe(17)
    })
})

describe('GroundStationLinkMap zoom', () => {
    beforeEach(() => __mockMap.reset())

    const at = (speed: number) => ({ ...mockAdcs, gnss: { ...mockAdcs.gnss, fix: true, speed } })

    it('zooms in on a satellite standing still and out when it moves', () => {
        const { rerender } = render(
            <GroundStationLinkMap
                adcs={at(0)}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
            />
        )
        expect(__mockMap.zoom).toBe(17)
        rerender(
            <GroundStationLinkMap
                adcs={at(20)}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
            />
        )
        expect(__mockMap.zoom).toBe(13)
    })

    it('keeps a zoom made by hand, and gives the automatic one back on request', () => {
        const { rerender } = render(
            <GroundStationLinkMap
                adcs={at(0)}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
            />
        )
        expect(screen.queryByRole('button', { name: 'AUTO ZOOM' })).not.toBeInTheDocument()
        // The user zooms out with the wheel.
        act(() => {
            __mockMap.fire('zoomstart')
            __mockMap.zoom = 10
            __mockMap.fire('zoomend')
        })
        rerender(
            <GroundStationLinkMap
                adcs={at(0.1)}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
            />
        )
        // The map still follows the satellite, at the user's zoom.
        expect(__mockMap.zoom).toBe(10)
        expect(__mockMap.views[__mockMap.views.length - 1].zoom).toBe(10)
        fireEvent.click(screen.getByRole('button', { name: 'AUTO ZOOM' }))
        expect(__mockMap.zoom).toBe(17)
        expect(screen.queryByRole('button', { name: 'AUTO ZOOM' })).not.toBeInTheDocument()
    })

    it('leaves the zoom alone with no fix, where the speed means nothing', () => {
        render(
            <GroundStationLinkMap
                adcs={{ ...mockAdcs, gnss: { ...mockAdcs.gnss, fix: false, speed: 0 } }}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
            />
        )
        expect(__mockMap.zoom).toBe(3)
        expect(__mockMap.views).toStrictEqual([])
    })
})

describe('GroundStationLinkMap, whose ground station', () => {
    it('draws the link to the person watching once their browser says where they are', () => {
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
                operator={{ status: 'located', lat: 55.7568, lon: 37.6173, accuracy: 20 }}
            />
        )
        expect(screen.queryByText(/ORENBURG/)).not.toBeInTheDocument()
        expect(screen.getAllByText(/YOU \(±20 m\)/).length).toBeGreaterThan(0)
        // 0.001° of latitude, about 111 m, from the fixture's satellite.
        expect(screen.getByText('To you: 111 m')).toBeInTheDocument()
        expect(screen.getAllByTestId('polyline').length).toBeGreaterThan(0)
    })

    it('keeps Orenburg and says why when the browser will not tell', () => {
        render(
            <GroundStationLinkMap
                adcs={mockAdcs}
                comms={mockComms}
                host={mockHost}
                isLoading={false}
                operator={{ status: 'insecure', lat: null, lon: null, accuracy: null }}
            />
        )
        expect(screen.getByText('ORENBURG, RUSSIA')).toHaveAttribute(
            'title',
            'Default ground station: location needs HTTPS'
        )
        expect(screen.queryByText(/To you/)).not.toBeInTheDocument()
    })

    it('flies a demo along the simulated orbit, and says it is simulated', () => {
        render(
            <GroundStationLinkMap
                adcs={null}
                comms={null}
                host={null}
                isLoading={true}
                orbit={simulateOrbit(0)}
            />
        )
        expect(screen.getByText('SIMULATED ORBIT')).toBeInTheDocument()
        expect(screen.getByText(/Alt:.*420 km/)).toBeInTheDocument()
        expect(screen.getAllByText(/ORENBURG, RUSSIA/).length).toBeGreaterThan(0)
    })

    it('measures and spells distances', () => {
        expect(distanceMetres(0, 0, 0, 1)).toBeCloseTo(111_195, -1)
        expect(distanceLabel(842)).toBe('842 m')
        expect(distanceLabel(2_345)).toBe('2.3 km')
        expect(distanceLabel(1_234_567)).toBe('1235 km')
    })
})
