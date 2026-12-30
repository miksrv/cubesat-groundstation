import { act, fireEvent, render, screen, within } from '@testing-library/react'

import type { CameraShot } from '../../features/telemetry/types'

import CameraViewWidget from './CameraViewWidget'

import '@testing-library/jest-dom'

const shot = (overrides: Partial<CameraShot> = {}): CameraShot => ({
    src: '/api/photos/42/photo_20260830_120000.jpg',
    kind: 'photo',
    file: 'photo_20260830_120000.jpg',
    timestamp: 1741863600,
    missionId: 42,
    sizeBytes: 245760,
    ...overrides
})

describe('CameraViewWidget', () => {
    it('says no photograph has arrived yet, rather than faking one', () => {
        render(
            <CameraViewWidget
                shot={null}
                photosAvailable={true}
                isLoading={false}
            />
        )
        expect(screen.getByText(/No photograph yet/)).toBeInTheDocument()
        expect(screen.queryByRole('img')).not.toBeInTheDocument()
        // The caption row stays, saying in words what is missing — the card
        // keeps its shape.
        expect(screen.getByText('no photo data')).toBeInTheDocument()
    })

    it('says a recording carries no photographs, which is not a silent camera', () => {
        render(
            <CameraViewWidget
                shot={null}
                photosAvailable={false}
                isLoading={false}
            />
        )
        expect(screen.getByText(/recording carries no photographs/)).toBeInTheDocument()
    })

    it('renders the image with its provenance in the caption', () => {
        render(
            <CameraViewWidget
                shot={shot()}
                photosAvailable={true}
                isLoading={false}
            />
        )
        const image = screen.getByRole('img')
        expect(image).toHaveAttribute('src', '/api/photos/42/photo_20260830_120000.jpg')
        expect(screen.getByText('PHOTO')).toBeInTheDocument()
        expect(screen.getByText(/mission 42/)).toBeInTheDocument()
        expect(screen.getByText(/240 KB/)).toBeInTheDocument()
        // The caption carries the capture date, not the time alone: the
        // archive fallback can surface a photograph days old.
        expect(screen.getByText(/2025/)).toBeInTheDocument()
    })

    it('labels an archive image by its file name when no capture time is known', () => {
        render(
            <CameraViewWidget
                shot={shot({ kind: 'archive', timestamp: null, sizeBytes: null })}
                photosAvailable={true}
                isLoading={false}
            />
        )
        expect(screen.getByText('ARCHIVE')).toBeInTheDocument()
        expect(screen.getByText(/photo_20260830_120000\.jpg · mission 42/)).toBeInTheDocument()
    })

    it('says a photograph with no mission belongs to none, never to one of its own', () => {
        render(
            <CameraViewWidget
                shot={shot({ missionId: null, src: 'data:image/jpeg;base64,abc' })}
                photosAvailable={true}
                isLoading={false}
            />
        )
        expect(screen.getByText(/no mission/)).toBeInTheDocument()
    })

    it('opens the photograph full screen, and closes on Escape', () => {
        render(
            <CameraViewWidget
                shot={shot()}
                photosAvailable={true}
                isLoading={false}
            />
        )
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: /full screen/i }))

        const lightbox = screen.getByRole('dialog')
        expect(lightbox).toBeInTheDocument()
        // Both the card and the lightbox show the same photograph.
        expect(screen.getAllByRole('img')).toHaveLength(2)
        // Provenance travels with it: full screen is where an operator asks
        // which mission this was.
        expect(within(lightbox).getByText(/mission 42/)).toBeInTheDocument()

        fireEvent.keyDown(document, { key: 'Escape' })
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('closes the full-screen photograph on the backdrop and on its close button', () => {
        render(
            <CameraViewWidget
                shot={shot()}
                photosAvailable={true}
                isLoading={false}
            />
        )

        fireEvent.click(screen.getByRole('button', { name: /full screen/i }))
        fireEvent.click(screen.getByRole('button', { name: /Close the full-screen/i }))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: /full screen/i }))
        // The darkness itself, not a child of it — a click that began on the
        // image and drifted off must not close it.
        fireEvent.click(screen.getByRole('dialog'))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('takes the full-screen view down with a photograph the satellite has deleted', () => {
        render(
            <CameraViewWidget
                shot={shot()}
                photosAvailable={true}
                isLoading={false}
            />
        )
        fireEvent.click(screen.getByRole('button', { name: /full screen/i }))

        const enlarged = within(screen.getByRole('dialog')).getByRole('img')
        fireEvent.error(enlarged)

        // No black screen left over the dashboard, and the card says why.
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(screen.getByText(/retention removes/)).toBeInTheDocument()
    })

    it('falls back to the placeholder when the image is gone from the satellite', () => {
        render(
            <CameraViewWidget
                shot={shot()}
                photosAvailable={true}
                isLoading={false}
            />
        )
        fireEvent.error(screen.getByRole('img'))
        expect(screen.queryByRole('img')).not.toBeInTheDocument()
        expect(screen.getByText(/retention removes/)).toBeInTheDocument()
    })
})

describe('CameraViewWidget, empty hint', () => {
    it('says what fits the page instead of telling a replay to take a photo', () => {
        render(
            <CameraViewWidget
                shot={null}
                photosAvailable={true}
                isLoading={false}
                emptyHint='No photograph taken yet at this point of the trip'
            />
        )
        expect(screen.getByText('No photograph taken yet at this point of the trip')).toBeInTheDocument()
    })
})

describe('CameraViewWidget, live video', () => {
    const permitted = { permitted: true, active: false, viewers: 0, maxSessionSec: 300 }
    const URL = '/api/video'

    const renderLive = (liveVideo: typeof permitted | null = permitted) =>
        render(
            <CameraViewWidget
                shot={shot()}
                photosAvailable={true}
                isLoading={false}
                liveVideo={liveVideo}
                liveVideoUrl={URL}
            />
        )

    afterEach(() => jest.useRealTimers())

    it('offers LIVE only where the satellite permits it', () => {
        const { rerender } = renderLive({ ...permitted, permitted: false })
        expect(screen.queryByRole('button', { name: /LIVE/ })).not.toBeInTheDocument()
        rerender(
            <CameraViewWidget
                shot={shot()}
                photosAvailable={true}
                isLoading={false}
                liveVideo={null}
                liveVideoUrl={URL}
            />
        )
        expect(screen.queryByRole('button', { name: /LIVE/ })).not.toBeInTheDocument()
    })

    it('offers no LIVE on a source with no satellite behind it', () => {
        render(
            <CameraViewWidget
                shot={shot()}
                photosAvailable={true}
                isLoading={false}
                liveVideo={permitted}
            />
        )
        expect(screen.queryByRole('button', { name: /LIVE/ })).not.toBeInTheDocument()
    })

    it('swaps the photograph for the stream and back', () => {
        renderLive()
        fireEvent.click(screen.getByRole('button', { name: '● LIVE' }))
        const video = screen.getByAltText('Live video from the satellite camera')
        expect(video.getAttribute('src')).toMatch(/^\/api\/video\?t=\d+$/)
        expect(screen.getByText('LIVE')).toBeInTheDocument()
        expect(screen.getByText('5:00 left')).toBeInTheDocument()
        // While live, the photograph cannot be opened in the lightbox: that
        // would be a second stream.
        expect(screen.queryByRole('button', { name: 'Open the photograph full screen' })).not.toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: '■ STOP' }))
        expect(screen.queryByAltText('Live video from the satellite camera')).not.toBeInTheDocument()
        expect(screen.getByRole('img')).toHaveAttribute('src', '/api/photos/42/photo_20260830_120000.jpg')
    })

    it('enlarges the running stream itself rather than opening a second one', () => {
        Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true })
        const requestFullscreen = jest.fn(() => Promise.resolve())
        Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
            configurable: true,
            value: requestFullscreen
        })
        try {
            renderLive()
            expect(screen.queryByRole('button', { name: 'Watch full screen' })).not.toBeInTheDocument()
            fireEvent.click(screen.getByRole('button', { name: '● LIVE' }))
            fireEvent.click(screen.getByRole('button', { name: 'Watch full screen' }))
            expect(requestFullscreen).toHaveBeenCalledTimes(1)
            expect(screen.getAllByAltText('Live video from the satellite camera')).toHaveLength(1)
        } finally {
            delete (document as { fullscreenEnabled?: boolean }).fullscreenEnabled
            delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen
        }
    })

    it('counts the session down and ends it where the satellite would', () => {
        jest.useFakeTimers()
        renderLive({ ...permitted, maxSessionSec: 3 })
        fireEvent.click(screen.getByRole('button', { name: '● LIVE' }))
        expect(screen.getByText('0:03 left')).toBeInTheDocument()
        act(() => {
            jest.advanceTimersByTime(1000)
        })
        expect(screen.getByText('0:02 left')).toBeInTheDocument()
        act(() => {
            jest.advanceTimersByTime(3000)
        })
        expect(screen.queryByAltText('Live video from the satellite camera')).not.toBeInTheDocument()
        expect(screen.getByText(/ended at the session limit/)).toBeInTheDocument()
    })

    it('stops when the satellite withdraws permission', () => {
        const { rerender } = renderLive()
        fireEvent.click(screen.getByRole('button', { name: '● LIVE' }))
        rerender(
            <CameraViewWidget
                shot={shot()}
                photosAvailable={true}
                isLoading={false}
                liveVideo={{ ...permitted, permitted: false }}
                liveVideoUrl={URL}
            />
        )
        expect(screen.queryByAltText('Live video from the satellite camera')).not.toBeInTheDocument()
        expect(screen.getByText(/no longer permits it/)).toBeInTheDocument()
    })

    it('says so when the stream cannot be had', () => {
        renderLive()
        fireEvent.click(screen.getByRole('button', { name: '● LIVE' }))
        fireEvent.error(screen.getByAltText('Live video from the satellite camera'))
        expect(screen.getByText(/not available right now/)).toBeInTheDocument()
        // And it can be tried again.
        expect(screen.getByRole('button', { name: '● LIVE' })).toBeInTheDocument()
    })

    it('pauses when the page is hidden, so a locked phone does not hold the camera', () => {
        renderLive()
        fireEvent.click(screen.getByRole('button', { name: '● LIVE' }))
        Object.defineProperty(document, 'hidden', { configurable: true, value: true })
        act(() => {
            document.dispatchEvent(new Event('visibilitychange'))
        })
        Object.defineProperty(document, 'hidden', { configurable: true, value: false })
        expect(screen.queryByAltText('Live video from the satellite camera')).not.toBeInTheDocument()
        expect(screen.getByText(/paused while the page was hidden/)).toBeInTheDocument()
    })

    it('drops the stream connection when the view goes away', () => {
        renderLive()
        fireEvent.click(screen.getByRole('button', { name: '● LIVE' }))
        const video = screen.getByAltText('Live video from the satellite camera') as HTMLImageElement
        fireEvent.click(screen.getByRole('button', { name: '■ STOP' }))
        expect(video.getAttribute('src')).toBe('data:,')
    })
})
