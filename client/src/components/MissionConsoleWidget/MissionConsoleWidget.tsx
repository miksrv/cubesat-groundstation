import React, { useEffect, useRef, useState } from 'react'
import { Container } from 'simple-react-ui-kit'

import { subscribeNotices } from '../../features/console/notices'
import type {
    Command,
    CommandEcho,
    CommandResult,
    LiveState,
    Profile,
    QueryName,
    TelemetryRecord,
    TelemetrySnapshot
} from '../../features/telemetry/types'
import { PROFILES } from '../../features/telemetry/types'
import { getSource } from '../../features/telemetry/useSource'

import styles from './MissionConsoleWidget.module.scss'

interface Props {
    live: LiveState
    /** For uptime and the host metrics, which only DHS records. */
    latest: TelemetryRecord | null
}

/**
 * The satellite's own vocabulary, typed out — and it is the *radio's*
 * vocabulary, verbatim.
 *
 * These are exactly the lines `comms/compact.py` accepts over the Meshtastic
 * uplink, so an operator learns one command language: what works here works
 * from a phone in a field, and vice versa (the radio also tolerates a `!`
 * prefix, and so does this parser). The queries — ping, pos, sys, env,
 * mission — are answered by COMMS from its caches over the radio; here they
 * are answered from the same data the page already holds, printed in the
 * radio reply's own `re=... key=value` syntax so the answer reads the same on
 * both channels.
 *
 * The previous console offered `reboot obc` and `reset adcs`, which the
 * satellite has never implemented — a console that accepts a command and does
 * nothing teaches the operator something false about the thing they are
 * operating. `poweroff` is absent because the vocabulary has no such thing
 * (`CRITICAL` is the only thing permitted to power the host down), and
 * `science start|stop` went on 2026-09-02 with the state it named. This console
 * must not know more commands than the satellite does.
 */
const HELP_TEXT = [
    'Satellite commands - the same lines work over the Meshtastic uplink:',
    '  ping                    - proof of life',
    '  pos                     - last known position',
    '  sys                     - cpu, ram, disk, uptime, network',
    '  env                     - temperature, humidity, pressure, light',
    '  mission                 - the mission being recorded',
    '  photo                   - take one photograph',
    '  restart <service>       - restart adcs, payload, dhs or comms through HOSTD',
    '  profile <name>          - GROUND | FLIGHT | MAINTENANCE',
    '  reboot                  - reboot the satellite; it comes back in GROUND (~15 s, this page drops)',
    '  safe                    - request SAFE',
    '  recover                 - leave SAFE once the fault is gone',
    '  beacon on|off           - start or stop the scheduled beacon (replies and listening are unaffected)',
    'Console commands:',
    '  status                  - what the satellite is reporting right now',
    '  telemetry               - ask COMMS to republish its whole cache',
    '  clear                   - clear the console',
    '  help                    - show this message'
]

/** The help, without what this source will not send. */
const helpText = (): string[] => {
    const refuses = getSource().refuses?.bind(getSource())
    if (refuses == null) {
        return HELP_TEXT
    }
    return HELP_TEXT.flatMap((line) => {
        const verb = line.trim().split(' ')[0]
        if (verb === 'profile') {
            const offered = PROFILES.filter(
                (profile) => refuses({ command: 'set_profile', params: { profile } }) == null
            )
            return [line.replace(PROFILES.join(' | '), offered.join(' | '))]
        }
        const parsed = parseConsoleLine(verb)
        return parsed != null && 'command' in parsed && refuses(parsed.command) != null ? [] : [line]
    })
}

export type Parsed = { command: Command } | { query: QueryName } | { usage: string } | null

/**
 * COMMS' answer to `telemetry`, rendered. Nulls stay dashes: the bundle is
 * COMMS' cache of what it has *heard*, and a block it has heard nothing on
 * arrives empty rather than zeroed.
 */
const snapshotLines = (snapshot: TelemetrySnapshot): string[] => {
    const lines = [
        `COMMS telemetry cache${snapshot.requestId != null ? ` (request ${snapshot.requestId})` : ''}:`,
        `  State:     ${snapshot.obcState ?? '-'}, profile ${snapshot.profile ?? '-'}, mission ${snapshot.missionId ?? '-'}`,
        `  Battery:   ${snapshot.eps?.voltage?.toFixed(3) ?? '-'} V (${snapshot.eps?.batteryPercent?.toFixed(0) ?? '-'}%)`
    ]
    if (snapshot.adcs) {
        const { gnss } = snapshot.adcs
        lines.push(
            gnss.fix === true
                ? `  Position:  ${gnss.lat?.toFixed(5) ?? '-'}, ${gnss.lon?.toFixed(5) ?? '-'} (${gnss.satellites ?? '-'} sats)`
                : '  Position:  no fix - last known position withheld here'
        )
    }
    if (snapshot.science) {
        lines.push(
            `  Science:   ${snapshot.science.temperature?.toFixed(1) ?? '-'} degC, ` +
                `${snapshot.science.humidity?.toFixed(0) ?? '-'}% RH, ` +
                `${snapshot.science.pressure?.toFixed(0) ?? '-'} hPa`
        )
    }
    if (snapshot.system) {
        lines.push(
            `  System:    cpu ${snapshot.system.cpuPercent?.toFixed(0) ?? '-'}%, ` +
                `ram ${snapshot.system.ramPercent?.toFixed(0) ?? '-'}%, ` +
                `disk ${snapshot.system.diskPercent?.toFixed(0) ?? '-'}%`
        )
    }
    return lines
}

/**
 * One typed line to one command, mirroring `comms/compact.py` case for case —
 * the same verbs, the same argument shapes, the optional `!`. Where the radio
 * answers a mistyped `!` line with a terse `err=unknown`, a console has room
 * to say what the arguments should have been, so bad arguments come back as a
 * usage line rather than a shrug.
 */
export const parseConsoleLine = (line: string): Parsed => {
    const words = line.replace(/^!/, '').split(/\s+/).filter(Boolean)
    if (words.length === 0) {
        return null
    }
    const [verb, ...args] = words
    const bare = (result: Parsed): Parsed => (args.length === 0 ? result : { usage: `${verb} takes no arguments` })
    switch (verb) {
        case 'ping':
        case 'pos':
        case 'sys':
        case 'env':
        case 'mission':
            return bare({ query: verb })
        case 'photo':
            return bare({ command: { command: 'take_photo' } })
        case 'safe':
            return bare({ command: { command: 'safe_mode' } })
        case 'recover':
            return bare({ command: { command: 'recover' } })
        case 'telemetry':
            return bare({ command: { command: 'get_telemetry' } })
        // Typed, so already deliberate: no confirmation here, exactly as over
        // the radio. The Quick Commands button is the one that asks twice.
        case 'reboot':
            return bare({ command: { command: 'reboot' } })
        case 'profile': {
            const name = args.join(' ').toUpperCase() as Profile
            // Profiles are data on the satellite, but a typo should fail here
            // rather than reach OBC and be refused there — one round trip
            // later, with the operator watching nothing happen.
            return PROFILES.includes(name)
                ? { command: { command: 'set_profile', params: { profile: name } } }
                : { usage: `Unknown profile. One of: ${PROFILES.join(', ')}` }
        }
        case 'restart':
            // The satellite gained the handler on 2026-09-01: OBC relays it,
            // HOSTD executes it against the allowlist. Which services exist is
            // the satellite's answer, so this only checks the shape.
            if (args.length === 1 && /^[a-z]+$/i.test(args[0])) {
                return { command: { command: 'restart_service', params: { service: args[0] } } }
            }
            return { usage: 'usage: restart <adcs|payload|dhs|comms>' }
        // `lora` is what this verb was called until 2026-09-01, kept accepted
        // because it may be in somebody's fingers. Renamed because it said the
        // wrong thing: turning it off never turned the radio off, and quiet-but-
        // listening is the way back into a satellite in SAFE. The parameter
        // carried the old lie a level down until 2026-09-03, when it became
        // `beacon_enabled` — off now rations the *schedule* alone, and the
        // satellite answers a command either way.
        case 'beacon':
        case 'lora':
            if (args.length === 1 && (args[0] === 'on' || args[0] === 'off')) {
                return { command: { command: 'set_comms_config', params: { beacon_enabled: args[0] === 'on' } } }
            }
            return { usage: 'usage: beacon on|off' }
        default:
            return null
    }
}

/**
 * What the radio is doing, in one line — and since 2026-09-03 the honest
 * version of it.
 *
 * This line used to read `listening only` with the beacon off, which said the
 * satellite would not speak. It does: a reply to an accepted command is gated
 * on listening, not on the beacon flag, so `beacon off` rations the *schedule*
 * — the telemetry the satellite sends unasked — and nothing else. The old
 * wording would have had an operator reading silence as the beacon's doing
 * when it was in fact a command that never arrived.
 *
 * The command channel rides along because this line is where somebody looks
 * when the satellite seems not to hear: a ground node one index out transmits
 * and receives perfectly and is never answered.
 */
const radioLine = (comms: LiveState['comms']): string => {
    if (!comms) {
        return '-'
    }
    if (!comms.loraListening) {
        // Nothing is transmitted and nothing is heard: the profile has taken
        // the radio away, and the beacon flag underneath is not the reason.
        return 'off for this profile'
    }
    const channel = comms.commandChannel != null ? `, commands on ch ${comms.commandChannel}` : ''
    return comms.beaconEnabled
        ? `beacon on, listening${channel}`
        : `beacon off - listening and still answering commands${channel}`
}

/** Whole seconds since an epoch-seconds timestamp, as the radio spells it. */
const ageOf = (timestamp: number | null | undefined): string =>
    timestamp != null ? String(Math.max(0, Math.round(Date.now() / 1000 - timestamp))) : '?'

/** `key=value` pairs with the absent ones omitted, never zeroed — the same
 *  withhold-rather-than-fabricate rule the radio reply follows. */
const replyLine = (re: QueryName, fields: Array<[string, string | null]>): string =>
    [`re=${re}`, ...fields.filter(([, value]) => value != null).map(([key, value]) => `${key}=${value}`)].join(' ')

const NO_DATA = (re: QueryName): string => `re=${re} ok=0 err=nodata`

/**
 * One command as it crossed the bus, in the field syntax the rest of this
 * console uses. `→` rather than the `>` of a typed line: this one is traffic,
 * and it may not have come from this page at all.
 */
const busLine = (echo: CommandEcho): string => {
    const params = Object.entries(echo.params ?? {})
        .filter(([, value]) => value != null)
        .map(([key, value]) => `${key}=${String(value)}`)
    return [`→ ${echo.command}`, ...params].join(' ')
}

/** `wifi=`, `ssid=` and `ip=`, as COMMS adds them to its `sys` reply. A name
 *  with a space in it is left out there, and so it is here. */
const networkFields = (live: LiveState): Array<[string, string | null]> => {
    const network = live.host?.network
    if (network == null) {
        return []
    }
    return [
        ['wifi', network.mode === 'ap' && network.fallback ? 'ap-fb' : network.mode],
        ['ssid', network.ssid && !/\s/.test(network.ssid) ? network.ssid : null],
        ['ip', network.address || null]
    ]
}

/**
 * The console's answers to the query verbs, printed in the radio reply's own
 * field syntax — over LoRa these come back as a beacon, and an operator who
 * has read one should recognise the other.
 */
const answerQuery = (query: QueryName, live: LiveState, latest: TelemetryRecord | null): string => {
    switch (query) {
        case 'ping': {
            if (!live.obc) {
                return NO_DATA('ping')
            }
            return replyLine('ping', [
                ['st', live.obc.status],
                ['pr', live.obc.profile],
                ['b', live.eps?.batteryPercent != null ? live.eps.batteryPercent.toFixed(1) : null],
                ['v', live.eps?.voltage != null ? live.eps.voltage.toFixed(2) : null],
                ['age', ageOf(live.obc.timestamp)]
            ])
        }
        case 'pos': {
            const gnss = live.adcs?.gnss
            if (gnss?.lat == null || gnss.lon == null) {
                return NO_DATA('pos')
            }
            return replyLine('pos', [
                ['lat', gnss.lat.toFixed(4)],
                ['lon', gnss.lon.toFixed(4)],
                ['fix', gnss.fix ? '1' : '0'],
                ['age', ageOf(live.adcs?.timestamp)],
                ['alt', gnss.alt != null ? gnss.alt.toFixed(0) : null],
                ['sat', gnss.satellites != null ? String(gnss.satellites) : null]
            ])
        }
        case 'sys': {
            if (latest?.cpuPercent == null) {
                return NO_DATA('sys')
            }
            return replyLine('sys', [
                ['cpu', latest.cpuPercent.toFixed(0)],
                ['ram', latest.ramPercent != null ? latest.ramPercent.toFixed(0) : null],
                ['disk', latest.diskPercent != null ? latest.diskPercent.toFixed(0) : null],
                ['up', latest.uptimeSeconds != null ? `${(latest.uptimeSeconds / 3600).toFixed(1)}h` : null],
                ['tc', latest.cpuTemperature != null ? latest.cpuTemperature.toFixed(1) : null],
                ...networkFields(live)
            ])
        }
        case 'env': {
            const science = live.science
            if (science?.temperature == null) {
                return NO_DATA('env')
            }
            return replyLine('env', [
                ['age', ageOf(science.timestamp)],
                ['tc', science.temperature.toFixed(1)],
                ['rh', science.humidity != null ? science.humidity.toFixed(0) : null],
                ['hpa', science.pressure != null ? science.pressure.toFixed(0) : null],
                ['lux', science.light != null ? science.light.toFixed(0) : null]
            ])
        }
        case 'mission': {
            if (live.dhs?.mission == null) {
                return NO_DATA('mission')
            }
            return replyLine('mission', [
                ['m', String(live.dhs.mission.id)],
                ['rows', live.dhs.mission.rows != null ? String(live.dhs.mission.rows) : null]
            ])
        }
    }
}

/** Enough to scroll back through a session, bounded so an all-day stand cannot
 *  grow it without end. */
const MAX_LINES = 400

/** How a line is coloured: the default green for what was typed and what the
 *  satellite said in the ordinary course, and three for an answer's outcome. */
type Tone = 'ok' | 'warn' | 'error' | 'muted'

interface Line {
    text: string
    tone?: Tone
}

const TONE_OF: Record<CommandResult['status'], Tone> = {
    accepted: 'muted',
    done: 'ok',
    refused: 'warn',
    failed: 'error'
}

/**
 * One answer from `cubesat/command/result`, printed under the command it
 * answers the way a shell prints a program's output: the service, the outcome,
 * the satellite's own sentence.
 */
const resultLine = (result: CommandResult): Line => ({
    text: `  ↳ ${result.service} ${result.status}: ${result.message}`,
    tone: TONE_OF[result.status]
})

/** How long a command may go unanswered before the console says so. Every
 *  handler answers at once, so silence this long means the service is not
 *  running, or the satellite did not hear. */
export const ANSWER_WAIT_MS = 15_000

/** After an `accepted`, how long the outcome may take: a profile switch runs
 *  systemd and the network, and a reboot waits 15 s before it starts. */
export const OUTCOME_WAIT_MS = 90_000

/** How many commands the console keeps track of at once. Answers to older
 *  ones still print; they just cannot time out. */
const MAX_TRACKED = 100

const MissionConsoleWidget: React.FC<Props> = ({ live, latest }) => {
    const [lines, setLines] = useState<Line[]>([
        { text: 'CubeSat Mission Console v1.0' },
        { text: 'Type "help" for a list of commands.' }
    ])
    const [input, setInput] = useState('')
    const source = getSource()
    const bodyRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (bodyRef.current) {
            bodyRef.current.scrollTop = bodyRef.current.scrollHeight
        }
    }, [lines])

    const print = (text: string | Line | Array<string | Line>) => {
        // Trimmed from the head: the transcript now carries the bus traffic as
        // well as what was typed, and a stand left open all day would
        // otherwise grow one array without limit. Oldest lines are the ones to
        // lose — this is a terminal, and the prompt is at the bottom.
        const added = (Array.isArray(text) ? text : [text]).map((line) =>
            typeof line === 'string' ? { text: line } : line
        )
        setLines((prev) => [...prev, ...added].slice(-MAX_LINES))
    }

    // Commands waiting for an answer, by request id. `final` marks one that has
    // had its last word, so a late echo does not start a wait that can only
    // end in a false "no answer".
    const tracked = useRef(new Map<string, { timer?: ReturnType<typeof setTimeout>; final: boolean }>())

    const track = (requestId: string, waitMs: number | null) => {
        const entries = tracked.current
        const previous = entries.get(requestId)
        if (previous?.timer) {
            clearTimeout(previous.timer)
        }
        entries.delete(requestId)
        if (waitMs == null) {
            entries.set(requestId, { final: true })
        } else {
            const timer = setTimeout(() => {
                entries.set(requestId, { final: true })
                print({
                    text: `  ↳ no ${previous ? 'further ' : ''}answer within ${waitMs / 1000} s`,
                    tone: 'warn'
                })
            }, waitMs)
            entries.set(requestId, { timer, final: false })
        }
        while (entries.size > MAX_TRACKED) {
            const [oldest, entry] = entries.entries().next().value as [
                string,
                { timer?: ReturnType<typeof setTimeout> }
            ]
            if (entry.timer) {
                clearTimeout(entry.timer)
            }
            entries.delete(oldest)
        }
    }

    useEffect(
        () => () => {
            tracked.current.forEach((entry) => {
                if (entry.timer) {
                    clearTimeout(entry.timer)
                }
            })
            tracked.current.clear()
        },
        []
    )

    // The `telemetry` command used to be write-only: the answer lands on
    // `cubesat/comms/data`, which nothing subscribed to, so the console
    // published a question and never heard the reply. Any snapshot is printed,
    // asked for here or not — this terminal is where the channel is watched.
    useEffect(
        () => getSource().subscribeSnapshots((snapshot) => print(snapshotLines(snapshot))),

        []
    )

    // Every command that crosses `cubesat/command`, whoever put it there: this
    // console, the Quick Commands panel beside it, a phone, the `cubesat` CLI,
    // or an uplink COMMS relayed off the radio. Printing the *traffic* rather
    // than each widget's own narration is what makes this a log of the satellite
    // instead of a log of this tab's intentions — and it is the visible form of
    // "every command works identically over MQTT and over LoRa".
    //
    // An echo carrying a request id starts the wait for its answer — unless
    // the answer got here first, which the broker does not rule out.
    useEffect(
        () =>
            getSource().subscribeCommands((echo) => {
                print(busLine(echo))
                if (echo.requestId != null && !tracked.current.has(echo.requestId)) {
                    track(echo.requestId, getSource().capabilities.answerWaitMs ?? ANSWER_WAIT_MS)
                }
            }),
        []
    )

    // What became of each command (contract 1.3.0), printed under it. Every
    // answer is printed, including ones to commands from a phone or the radio:
    // this console is the log of the satellite, not of this tab. A camera
    // refusal arrives here too, so it is no longer printed off
    // `payload_photo` as well.
    useEffect(
        () =>
            getSource().subscribeCommandResults((result) => {
                print(resultLine(result))
                if (result.requestId != null) {
                    // Over the radio one answer is all there is.
                    const more = result.status === 'accepted' && getSource().capabilities.answerWaitMs == null
                    track(result.requestId, more ? OUTCOME_WAIT_MS : null)
                }
            }),
        []
    )

    // What a widget could not say for itself: a publish that never reached the
    // broker has no echo above, and it is the failure most worth not missing.
    useEffect(() => subscribeNotices(print), [])

    const printFailure = (error: unknown) => print(error instanceof Error ? error.message : 'Command failed.')

    const runStatus = () => {
        if (!live.obc) {
            print('Nothing has been published yet.')
            return
        }
        // No "all systems nominal" line. The satellite has a state machine and
        // it is the authority on how it is doing; a console that announced
        // health on its own would be contradicting it about itself.
        print([
            'Satellite Status:',
            `  Mission state: ${live.obc.status}`,
            `  Profile:       ${live.host?.profile ?? live.obc.profile ?? 'unknown'}`,
            `  Battery:       ${live.eps?.voltage?.toFixed(3) ?? '-'} V (${live.eps?.batteryPercent?.toFixed(0) ?? '-'}%)`,
            `  Recording:     ${!live.dhs ? '-' : live.dhs.recording ? `mission ${live.dhs.mission?.id ?? '?'}` : 'no'}`,
            `  Radio:         ${radioLine(live.comms)}`,
            `  Uptime:        ${latest?.uptimeSeconds != null ? `${Math.floor(latest.uptimeSeconds / 3600)}h` : '-'}`
        ])
    }

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault()
        const raw = input.trim()
        if (!raw) {
            return
        }
        print(`> ${raw}`)
        setInput('')

        const cmd = raw.toLowerCase()

        if (cmd === 'clear') {
            setLines([])
            return
        }
        if (cmd === 'help') {
            print(helpText())
            return
        }
        if (cmd === 'status') {
            runStatus()
            return
        }

        const parsed = parseConsoleLine(cmd)
        if (parsed == null) {
            print(`Unknown command: "${raw}". Type "help" for a list of commands.`)
            return
        }
        if ('usage' in parsed) {
            print(parsed.usage)
            return
        }
        if ('query' in parsed) {
            // Answered locally, like COMMS answers them from its own caches
            // over the radio: the data being asked about is already here. On
            // the field dashboard it is not, and the question goes out.
            if (source.ask == null) {
                print(answerQuery(parsed.query, live, latest))
                return
            }
            await source.ask(parsed.query).catch(printFailure)
            return
        }
        const refusal = source.refuses?.(parsed.command)
        if (refusal != null) {
            print(refusal)
            return
        }

        try {
            await source.send(parsed.command)
            // Nothing printed on success: the command comes back off
            // `cubesat/command` a moment later and prints itself, once, however
            // it was sent. Printing here as well would double every line.
        } catch (error) {
            printFailure(error)
        }
    }

    return (
        <Container
            title='Mission Console'
            className={styles.panel}
        >
            <div
                ref={bodyRef}
                className={styles.body}
            >
                {lines.map((line, idx) => (
                    <div
                        key={idx}
                        className={line.tone ? `${styles.line} ${styles[line.tone]}` : styles.line}
                    >
                        {line.text}
                    </div>
                ))}
            </div>
            <form
                className={styles.form}
                onSubmit={handleSubmit}
            >
                <span className={styles.prompt}>{'>'}</span>
                <input
                    className={styles.input}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder='Type a command…'
                    autoComplete='off'
                />
            </form>
        </Container>
    )
}

export default MissionConsoleWidget
