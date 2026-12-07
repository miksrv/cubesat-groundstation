import { act } from 'react'

import { renderHook } from '@testing-library/react'

import { useOperatorLocation } from './useOperatorLocation'

type Success = (position: { coords: { latitude: number; longitude: number; accuracy: number } }) => void
type Failure = (error: { code: number; PERMISSION_DENIED: number }) => void

const install = () => {
    const calls: { success?: Success; failure?: Failure } = {}
    const geolocation = {
        watchPosition: jest.fn((success: Success, failure: Failure) => {
            calls.success = success
            calls.failure = failure
            return 7
        }),
        clearWatch: jest.fn()
    }
    Object.defineProperty(navigator, 'geolocation', { value: geolocation, configurable: true })
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    return { calls, geolocation }
}

describe('useOperatorLocation', () => {
    afterEach(() => {
        delete (navigator as { geolocation?: unknown }).geolocation
        Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    })

    it('asks nothing of a recording', () => {
        const { geolocation } = install()
        const { result } = renderHook(() => useOperatorLocation(false))
        expect(result.current.status).toBe('off')
        expect(geolocation.watchPosition).not.toHaveBeenCalled()
    })

    it('says a plain-HTTP page cannot ask', () => {
        const { geolocation } = install()
        Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
        const { result } = renderHook(() => useOperatorLocation(true))
        expect(result.current.status).toBe('insecure')
        expect(geolocation.watchPosition).not.toHaveBeenCalled()
    })

    it('says a browser without geolocation cannot answer', () => {
        Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
        delete (navigator as { geolocation?: unknown }).geolocation
        const { result } = renderHook(() => useOperatorLocation(true))
        expect(result.current.status).toBe('unavailable')
    })

    it('follows the position, keeps it through a lost signal, and stops watching on unmount', () => {
        const { calls, geolocation } = install()
        const { result, unmount } = renderHook(() => useOperatorLocation(true))
        expect(result.current.status).toBe('asking')
        act(() => calls.success?.({ coords: { latitude: 51.5, longitude: -0.1, accuracy: 30 } }))
        expect(result.current).toStrictEqual({ status: 'located', lat: 51.5, lon: -0.1, accuracy: 30 })
        act(() => calls.failure?.({ code: 2, PERMISSION_DENIED: 1 }))
        expect(result.current.status).toBe('located')
        unmount()
        expect(geolocation.clearWatch).toHaveBeenCalledWith(7)
    })

    it('reports a refusal', () => {
        const { calls } = install()
        const { result } = renderHook(() => useOperatorLocation(true))
        act(() => calls.failure?.({ code: 1, PERMISSION_DENIED: 1 }))
        expect(result.current.status).toBe('denied')
    })

    it('reports a position that could not be fixed', () => {
        const { calls } = install()
        const { result } = renderHook(() => useOperatorLocation(true))
        act(() => calls.failure?.({ code: 2, PERMISSION_DENIED: 1 }))
        expect(result.current.status).toBe('unavailable')
    })
})
