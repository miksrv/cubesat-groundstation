import React, { useEffect, useMemo, useRef } from 'react'
import * as echarts from 'echarts'
import { Container, Skeleton } from 'simple-react-ui-kit'

import type { TelemetryRecord } from '../../features/telemetry/types'
import { chartColors } from '../../styles/chartColors'
import { createChartTooltip, valueFormatters } from '../../styles/chartTooltip'

import styles from './TelemetryGraphsWidget.module.scss'

interface Props {
    history: TelemetryRecord[]
    isLoading: boolean
    /** Rows that each carry a few of the values, as they come over the radio.
     *  The points are then joined and marked: a null is a value nobody asked
     *  for, not one the satellite withheld. */
    sparse?: boolean
}

type Point = [Date, number | null]

interface MiniChartProps {
    title: string
    color: string
    /** Chronological, and honestly gappy: a null is a reading the satellite
     *  withheld, drawn as a break in the line rather than a dive to zero. */
    data: Array<[Date, number | null]>
    valueFormatter: (v: number | null) => string
    marked: boolean
}

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/**
 * Three charts share each row of the card, so each one gets barely 200 px of axis —
 * room for three or four labels, not for one per sample. How much of a
 * timestamp is worth printing depends on how wide the window is: seconds carry
 * the information on a walk that spans minutes, and are noise once the mission
 * is long enough that the hour is what distinguishes two points.
 */
const axisTimeFormat = (data: Array<[Date, number | null]>): string => {
    if (data.length < 2) {
        return '{HH}:{mm}:{ss}'
    }
    const span = data[data.length - 1][0].getTime() - data[0][0].getTime()
    if (span < 10 * MINUTE) {
        return '{HH}:{mm}:{ss}'
    }
    if (span < DAY) {
        return '{HH}:{mm}'
    }
    return '{dd}.{MM}\n{HH}:{mm}'
}

const MiniChart: React.FC<MiniChartProps> = React.memo(({ title, color, data, valueFormatter, marked }) => {
    const ref = useRef<HTMLDivElement>(null)
    const chart = useRef<echarts.ECharts | null>(null)

    useEffect(() => {
        if (ref.current && !chart.current) {
            chart.current = echarts.init(ref.current, 'dark')
        }
        const observer = new ResizeObserver(() => chart.current?.resize())
        if (ref.current) {
            observer.observe(ref.current)
        }
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        return () => {
            chart.current?.dispose()
            chart.current = null
        }
    }, [])

    const timeFormat = useMemo(() => axisTimeFormat(data), [data])

    const option = useMemo(() => {
        const twoLineLabels = timeFormat.includes('\n')

        return {
            backgroundColor: 'transparent',
            // Room on the right for the last label's second half, and a taller
            // gutter when the format wraps onto a date line.
            grid: { top: 8, right: 14, bottom: twoLineLabels ? 30 : 20, left: 34 },
            xAxis: {
                type: 'time',
                // `splitNumber` asks for few ticks; `hideOverlap` is what
                // actually guarantees it, dropping any label that would collide
                // with one already drawn instead of stacking them into a smear.
                splitNumber: 3,
                axisLabel: {
                    color: '#3a3a3a',
                    fontSize: 9,
                    hideOverlap: true,
                    formatter: timeFormat
                },
                axisLine: { lineStyle: { color: 'rgba(255,255,255,0.06)', width: 1 } }
            },
            yAxis: {
                type: 'value',
                axisLabel: { color: '#3a3a3a', fontSize: 9 },
                splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)', width: 1 } },
                scale: true
            },
            series: [
                {
                    // The tooltip prints `seriesName`; without one ECharts
                    // invents "series0" and every chart's tooltip claims to be
                    // the same nameless line.
                    name: title,
                    type: 'line',
                    data,
                    smooth: true,
                    lineStyle: { color, width: 1 },
                    itemStyle: { color },
                    areaStyle: { color: `${color}26` },
                    symbol: marked ? 'circle' : 'none',
                    symbolSize: 4
                }
            ],
            tooltip: createChartTooltip({ dateFormat: 'full', valueFormatter: (v) => valueFormatter(v) })
        }
    }, [data, title, color, valueFormatter, timeFormat, marked])

    useEffect(() => {
        chart.current?.setOption(option, { notMerge: false })
    }, [option])

    const latestValue = data.length > 0 ? data[data.length - 1][1] : null

    return (
        <div className={styles.miniChart}>
            <div className={styles.miniHeader}>
                <span className={styles.miniTitle}>{title}</span>
                <span
                    className={styles.miniValue}
                    style={{ color }}
                >
                    {valueFormatter(latestValue)}
                </span>
            </div>
            <div
                ref={ref}
                className={styles.miniCanvas}
            />
        </div>
    )
})
MiniChart.displayName = 'MiniChart'

const TelemetryGraphsWidget: React.FC<Props> = React.memo(({ history, isLoading, sparse = false }) => {
    const showSkeleton = isLoading && history.length === 0

    // The source hands history newest-first; the charts want the newest 50 in
    // chronological order. `slice(-50)` here once charted the *oldest* rows of
    // the window while claiming to be live.
    const series = useMemo(() => {
        // Nulls stay nulls: `?? 0` would draw a withheld reading as a dive
        // to zero — a battery "at 0 %" that was never measured. ECharts
        // breaks the line at a null, which is what a gap in the data is.
        const of = (value: (row: TelemetryRecord) => number | null): Point[] =>
            (sparse ? history.filter((row) => value(row) != null) : history)
                .slice(0, 50)
                .reverse()
                .map((row) => [new Date(row.timestamp), value(row)])
        return {
            voltage: of((row) => row.voltage),
            temperature: of((row) => row.temperature),
            // RSSI used to be charted here. Nothing on this satellite measures
            // signal strength as telemetry — Meshtastic reports SNR on a message
            // that has already arrived, and nothing else. Battery charge is a real
            // series and the one an operator actually watches on a walk.
            battery: of((row) => row.battery),
            humidity: of((row) => row.humidity),
            socTemperature: of((row) => row.cpuTemperature),
            cpu: of((row) => row.cpuPercent)
        }
    }, [history, sparse])

    return (
        <Container
            title='Telemetry Graphs'
            className={styles.panel}
        >
            {showSkeleton && <Skeleton style={{ height: '260px', width: '100%' }} />}
            {!showSkeleton && (
                <div className={styles.grid}>
                    {/* Power on the first row, the air on the second, the
                        computer on the third. The Temperatures card used to
                        hold the SoC and air readings beside these; the trend
                        is here now and the instant value is on the card of
                        the subsystem that owns the thermometer. */}
                    <MiniChart
                        title='Battery Voltage'
                        color={chartColors.blue[0]}
                        data={series.voltage}
                        marked={sparse}
                        valueFormatter={valueFormatters.voltage}
                    />
                    <MiniChart
                        title='Battery'
                        color={chartColors.green[0]}
                        data={series.battery}
                        marked={sparse}
                        valueFormatter={valueFormatters.battery}
                    />
                    {/* Three thermometers fly on this satellite — the SoC die, the
                        BNO055's die and the SEN0501's air reading. `temperature` is
                        the last of those, and an unqualified "Temperature" left the
                        chart claiming all three. */}
                    <MiniChart
                        title='Air Temp (SEN0501)'
                        color={chartColors.orange[0]}
                        data={series.temperature}
                        marked={sparse}
                        valueFormatter={valueFormatters.temperature}
                    />
                    <MiniChart
                        title='Humidity'
                        color={chartColors.teal[0]}
                        data={series.humidity}
                        marked={sparse}
                        valueFormatter={valueFormatters.percent}
                    />
                    {/* Cyan, deliberately not red: red is the alarm colour, and a
                        trend line wearing it would read as one that is not there. */}
                    <MiniChart
                        title='SoC Temp'
                        color={chartColors.cyan[0]}
                        data={series.socTemperature}
                        marked={sparse}
                        valueFormatter={valueFormatters.temperature}
                    />
                    <MiniChart
                        title='CPU Usage'
                        color={chartColors.purple[0]}
                        data={series.cpu}
                        marked={sparse}
                        valueFormatter={valueFormatters.percent}
                    />
                </div>
            )}
        </Container>
    )
})

TelemetryGraphsWidget.displayName = 'TelemetryGraphsWidget'
export default TelemetryGraphsWidget
