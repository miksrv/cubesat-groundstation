/**
 * What the simulated satellite's camera sees: the ground straight below it, cut
 * out of the same Earth textures the globe is drawn with. The night side comes
 * from the night texture, so a frame taken in eclipse shows city lights.
 */

import earthDayUrl from '../../../assets/earth/earth_day.jpg'
import earthNightUrl from '../../../assets/earth/earth_night.png'
import type { OrbitState } from '../../orbit/simulate'

const WIDTH = 640
const HEIGHT = 480
/** Degrees of latitude in the frame. Wider than a real camera at 420 km would
 *  see: the textures hold about 6 pixels per degree. */
const FIELD_DEG = 40

const images = new Map<string, Promise<HTMLImageElement>>()

const load = (url: string): Promise<HTMLImageElement> => {
    let image = images.get(url)
    if (image == null) {
        image = new Promise((resolve, reject) => {
            const element = new Image()
            element.onload = () => resolve(element)
            element.onerror = () => reject(new Error(`could not load ${url}`))
            element.src = url
        })
        images.set(url, image)
        // A failed download is not kept: the next frame asks again.
        image.catch(() => images.delete(url))
    }
    return image
}

/** One JPEG as a data URL, or null where there is no canvas to draw on. */
export const captureEarth = async (orbit: OrbitState): Promise<string | null> => {
    const image = await load(orbit.eclipse ? earthNightUrl : earthDayUrl)
    const canvas = document.createElement('canvas')
    canvas.width = WIDTH
    canvas.height = HEIGHT
    const context = canvas.getContext('2d')
    if (context == null) {
        return null
    }

    const perDegree = image.width / 360
    const height = FIELD_DEG * perDegree
    // An equirectangular map stretches longitude by 1/cos(latitude), so a
    // square piece of ground is wider in the texture away from the equator.
    const width = (height * WIDTH) / HEIGHT / Math.cos((orbit.latDeg * Math.PI) / 180)
    const left = (orbit.lonDeg + 180) * perDegree - width / 2
    const top = Math.min(Math.max((90 - orbit.latDeg) * perDegree - height / 2, 0), image.height - height)

    // Three copies side by side, so a frame over the antimeridian has no gap.
    const scale = WIDTH / width
    for (const shift of [-1, 0, 1]) {
        context.drawImage(
            image,
            (shift * image.width - left) * scale,
            (-top * HEIGHT) / height,
            image.width * scale,
            (image.height * HEIGHT) / height
        )
    }
    return canvas.toDataURL('image/jpeg', 0.85)
}
