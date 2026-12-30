import React from 'react'

export const MapContainer = ({ children }: { children: React.ReactNode }) => (
    <div data-testid='map-container'>{children}</div>
)
export const AttributionControl = () => null
export const TileLayer = () => <div data-testid='tile-layer' />
export const Marker = ({ children }: { children?: React.ReactNode }) => <div data-testid='marker'>{children}</div>
export const CircleMarker = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid='circle-marker'>{children}</div>
)
export const Polyline = () => <div data-testid='polyline' />
export const Popup = ({ children }: { children?: React.ReactNode }) => <div data-testid='popup'>{children}</div>
export const Tooltip = ({ children }: { children: React.ReactNode }) => <div data-testid='tooltip'>{children}</div>
/**
 * One map for the whole test file, so a test can read where the page asked it
 * to go and play the user's part by firing its events. `__mockMap.reset()` in
 * a beforeEach puts it back.
 */
type Handler = () => void
export const __mockMap = {
    zoom: 3,
    views: [] as Array<{ center: [number, number]; zoom: number }>,
    handlers: {} as Record<string, Handler[]>,
    reset() {
        this.zoom = 3
        this.views = []
        this.handlers = {}
    },
    /** Fires a map event, as Leaflet would. */
    fire(event: string) {
        for (const handler of this.handlers[event] ?? []) {
            handler()
        }
    },
    setView(center: [number, number], zoom: number) {
        this.views.push({ center, zoom })
        if (zoom !== this.zoom) {
            this.fire('zoomstart')
            this.zoom = zoom
            this.fire('zoomend')
        }
    },
    fitBounds() {},
    panTo() {},
    getBounds: () => ({ contains: () => true }),
    getZoom() {
        return this.zoom
    },
    on(event: string, handler: Handler) {
        ;(this.handlers[event] ??= []).push(handler)
    },
    off(event: string, handler: Handler) {
        this.handlers[event] = (this.handlers[event] ?? []).filter((h) => h !== handler)
    }
}
export const useMap = () => __mockMap
