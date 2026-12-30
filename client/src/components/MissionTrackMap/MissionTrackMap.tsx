import React, { useEffect, useMemo } from 'react'
import { AttributionControl, CircleMarker, MapContainer, Polyline, Popup, TileLayer, useMap } from 'react-leaflet'
import { Container, Skeleton } from 'simple-react-ui-kit'

import type { TelemetryRecord } from '../../features/telemetry/types'
import type { PlacedPhoto } from '../../features/timeline/photoPositions'
import { fixesOf } from '../../features/timeline/photoPositions'

import 'leaflet/dist/leaflet.css'
import styles from './MissionTrackMap.module.scss'

interface Props {
    /** The mission's rows, in any order. Only rows with a real fix are drawn. */
    track: TelemetryRecord[]
    /** Epoch seconds the replay is at; null draws the whole track as travelled. */
    playhead: number | null
    /** The mission's photographs that could be placed on the track. */
    photos: PlacedPhoto[]
    /** How many photographs the mission has in all, placed or not. */
    photoCount: number
    isLoading: boolean
    /** The satellite is out there now: the map keeps it in view, and there is
     *  neither a part of the track still ahead nor a photograph to pin. */
    following?: boolean
}

const TRACK = '#3b82f6'
const TRAVELLED = '#22c55e'
const PHOTO = '#f59e0b'

const clock = (epoch: number): string => new Date(epoch * 1000).toLocaleTimeString(undefined, { hour12: false })

/** Frames the whole track once per mission, not on every tick of the replay. */
const FitTrack: React.FC<{ points: Array<[number, number]>; mission: string }> = ({ points, mission }) => {
    const map = useMap()
    useEffect(() => {
        if (points.length === 1) {
            map.setView(points[0], 16)
        } else if (points.length > 1) {
            map.fitBounds(points, { padding: [24, 24], maxZoom: 17 })
        }
        // Keyed on the mission, deliberately: refitting as the playhead moves
        // would fight anybody who has zoomed in to look at one stretch.
    }, [map, mission])
    return null
}

/** Keeps the newest position in view without fighting a map moved by hand:
 *  it pans only once the satellite has left the screen. */
const Follow: React.FC<{ to: [number, number] }> = ({ to }) => {
    const map = useMap()
    const [lat, lon] = to
    useEffect(() => {
        if (!map.getBounds().contains([lat, lon])) {
            map.panTo([lat, lon])
        }
    }, [map, lat, lon])
    return null
}

/**
 * The trip on a map: where the satellite went, how far the replay has got, and
 * where each photograph was taken.
 *
 * Only real fixes are drawn — a row whose receiver had no fix carries the last
 * known position, and drawing it would invent a pause. A photograph is pinned
 * only where a fix close in time vouches for it (see `photoPositions.ts`); the
 * footer says how many could not be placed, so a sparse map is not mistaken for
 * a mission that took few pictures.
 */
const MissionTrackMap: React.FC<Props> = React.memo((props) => {
    const { track, playhead, photos, photoCount, isLoading, following = false } = props
    const fixes = useMemo(() => fixesOf(track), [track])
    const points = useMemo(() => fixes.map((fix): [number, number] => [fix.lat, fix.lon]), [fixes])
    const travelled = useMemo(
        () =>
            playhead == null
                ? points
                : fixes.filter((fix) => fix.at <= playhead).map((fix): [number, number] => [fix.lat, fix.lon]),
        [fixes, points, playhead]
    )
    const here = travelled.length > 0 ? travelled[travelled.length - 1] : null
    // A live track loses its oldest rows as it grows, so its start is no key:
    // it is framed once, and from then on the map only follows.
    const missionKey = following ? 'live' : `${fixes[0]?.at ?? 'none'}`

    return (
        <Container
            title='Mission Track'
            className={styles.panel}
        >
            {isLoading && fixes.length === 0 ? (
                <Skeleton style={{ height: '360px', width: '100%' }} />
            ) : (
                <>
                    <div className={styles.mapWrapper}>
                        {points.length === 0 ? (
                            <div className={styles.empty}>
                                {following
                                    ? 'No position received yet'
                                    : 'No GNSS fix was recorded on this mission — there is no track to draw'}
                            </div>
                        ) : (
                            <MapContainer
                                center={points[0]}
                                zoom={15}
                                className={styles.map}
                                scrollWheelZoom={true}
                                attributionControl={false}
                            >
                                {/* Without the Leaflet prefix; the tiles' own credit stays. */}
                                <AttributionControl prefix={false} />
                                <TileLayer
                                    url='https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'
                                    attribution='Tiles &copy; Esri'
                                    maxNativeZoom={16}
                                    maxZoom={19}
                                />
                                <FitTrack
                                    points={points}
                                    mission={missionKey}
                                />
                                {following && here != null && <Follow to={here} />}
                                <Polyline
                                    positions={points}
                                    pathOptions={{ color: TRACK, weight: 3, opacity: 0.35 }}
                                />
                                {travelled.length > 1 && (
                                    <Polyline
                                        positions={travelled}
                                        pathOptions={{ color: TRAVELLED, weight: 3, opacity: 0.9 }}
                                    />
                                )}
                                {photos.map((placed) => {
                                    const taken = playhead == null || placed.photo.at <= playhead
                                    return (
                                        <CircleMarker
                                            key={placed.photo.name}
                                            center={[placed.lat, placed.lon]}
                                            radius={6}
                                            pathOptions={{
                                                color: PHOTO,
                                                fillColor: PHOTO,
                                                fillOpacity: taken ? 0.9 : 0.15,
                                                opacity: taken ? 1 : 0.4,
                                                weight: 1.5
                                            }}
                                        >
                                            <Popup
                                                className={styles.popup}
                                                maxWidth={280}
                                            >
                                                <img
                                                    className={styles.popupImage}
                                                    src={placed.photo.url}
                                                    alt={`Photograph taken at ${clock(placed.photo.at)}`}
                                                    loading='lazy'
                                                />
                                                <div className={styles.popupCaption}>
                                                    {clock(placed.photo.at)}
                                                    {placed.gapSec > 0 &&
                                                        ` · position from a fix ${Math.round(placed.gapSec)} s away`}
                                                </div>
                                            </Popup>
                                        </CircleMarker>
                                    )
                                })}
                                {here != null && (
                                    <CircleMarker
                                        center={here}
                                        radius={7}
                                        pathOptions={{
                                            color: '#ffffff',
                                            fillColor: TRAVELLED,
                                            fillOpacity: 1,
                                            weight: 2
                                        }}
                                    />
                                )}
                            </MapContainer>
                        )}
                    </div>
                    <div className={styles.footer}>
                        <span className={styles.legendItem}>
                            <span
                                className={styles.legendLine}
                                style={{ borderColor: TRAVELLED }}
                            />
                            travelled
                        </span>
                        {!following && (
                            <>
                                <span className={styles.legendItem}>
                                    <span
                                        className={styles.legendLine}
                                        style={{ borderColor: TRACK }}
                                    />
                                    still ahead
                                </span>
                                <span className={styles.legendItem}>
                                    <span
                                        className={styles.legendDot}
                                        style={{ background: PHOTO }}
                                    />
                                    {photoCount === 0
                                        ? 'no photographs'
                                        : photos.length === photoCount
                                          ? `${photoCount} photographs`
                                          : `${photos.length} of ${photoCount} photographs placed — the rest had no fix nearby`}
                                </span>
                            </>
                        )}
                    </div>
                </>
            )}
        </Container>
    )
})

MissionTrackMap.displayName = 'MissionTrackMap'
export default MissionTrackMap
