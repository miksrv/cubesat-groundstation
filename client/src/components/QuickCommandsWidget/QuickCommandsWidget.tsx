import React, { useEffect, useState } from 'react'
import { Container } from 'simple-react-ui-kit'

import { postNotice } from '../../features/console/notices'
import type { Command, CommandName, CommsStatus, Profile, QueryName } from '../../features/telemetry/types'
import { getSource } from '../../features/telemetry/useSource'

import styles from './QuickCommandsWidget.module.scss'

/**
 * The satellite's own command vocabulary, and nothing else — and since
 * 2026-09-01 this panel does not report what it sent.
 *
 * A command that goes out reappears in the `Mission Console` a moment later,
 * because the console prints what crosses `cubesat/command`. That is one
 * transcript instead of two, in the order the bus saw things, and it covers a
 * phone, the `cubesat` CLI and an uplink relayed off the radio as well as these
 * buttons. What still surfaces — via `postNotice`, into that same console — is a
 * publish that *failed*: it produces no echo, and a silent button would be a lie.
 *
 * The radio carries all of these but `get_telemetry`. They go onto
 * `cubesat/command` — the same topic a laptop, the `cubesat` CLI and an uplink
 * relayed off the radio all use — so nothing downstream knows or cares that
 * this one came from a browser. One vocabulary, whatever the channel.
 *
 * The previous list (`REBOOT_OBC`, `RESET_ADCS`, `REFRESH_TELEMETRY`) was the
 * PHP API's, and the satellite implements none of it. `reboot` is not that
 * button come back: it is the satellite's own verb for the whole host, and it
 * asks twice, because it takes this page's connection away. `poweroff` is deliberately
 * absent from the vocabulary altogether: `CRITICAL` is the only thing permitted
 * to power the host down, and it decides that from the battery rather than from
 * a button.
 */
interface QuickButton {
    /** What the button says. Short, because the row's label names the group. */
    label: string
    /** The accessible name, where the short label alone would be ambiguous. */
    name?: string
    command: Command
    destructive?: boolean
    /** The beacon state this button sets, for marking the current one. */
    beacon?: boolean
    /** The profile this button sets, for marking the current one. */
    profile?: Profile
    /** Asks for a second press before it publishes. */
    confirm?: boolean
}

/**
 * The buttons in labelled rows, two to a row: what each pair is about is
 * written beside it, and the two buttons of a pair are the two directions of
 * one thing (on and off, into SAFE and out of it, one profile or the other).
 * Until 2026-12-06 these were nine buttons in one grid, with REBOOT alone at
 * the end and nothing saying which ones belonged together.
 */
const ROWS: Array<{ label: string; buttons: QuickButton[] }> = [
    {
        label: 'Data',
        buttons: [
            // Start/Stop Timelapse were here until 2026-09-01. A mission
            // photographs itself now, and a button that publishes a verb the
            // satellite answers nothing to is worse than no button.
            { label: 'Take Photo', command: { command: 'take_photo' } },
            { label: 'Get Telemetry', command: { command: 'get_telemetry' } }
        ]
    },
    {
        // The beacon starts off in GROUND (2026-09-01): the satellite is a
        // metre away with this page open, so beaconing at its operator over a
        // shared mesh channel is noise. `beacon_enabled` is the parameter's
        // name since 2026-09-03; the satellite still accepts `lora_enabled` as
        // an alias, and this build deliberately does not send it.
        label: 'Beacon',
        buttons: [
            {
                label: 'On',
                name: 'Beacon On',
                command: { command: 'set_comms_config', params: { beacon_enabled: true } },
                beacon: true
            },
            {
                label: 'Off',
                name: 'Beacon Off',
                command: { command: 'set_comms_config', params: { beacon_enabled: false } },
                beacon: false
            }
        ]
    },
    {
        label: 'State',
        buttons: [
            { label: 'Safe Mode', command: { command: 'safe_mode' }, destructive: true },
            { label: 'Recover', command: { command: 'recover' }, destructive: true }
        ]
    },
    {
        // `MAINTENANCE` is deliberately not a button: it stops every mission
        // service and deafens the radio, which is a decision for somebody at a
        // shell — not a button next to TAKE PHOTO. The console and the CLI
        // still accept it. Destructive, because FLIGHT turns the Wi-Fi off and
        // with it the network this page reached the satellite over.
        label: 'Profile',
        buttons: (['GROUND', 'FLIGHT'] as const).map((profile) => ({
            label: profile,
            command: { command: 'set_profile', params: { profile } },
            destructive: true,
            profile
        }))
    },
    {
        // The satellite goes down about 15 s later and comes back in GROUND,
        // so this page loses the broker for as long as the boot takes. Two
        // presses, because a misclick here is a minute of an empty dashboard.
        // `poweroff` is absent from the vocabulary altogether: CRITICAL is the
        // only thing permitted to power the host down.
        label: 'Host',
        buttons: [{ label: 'Reboot', command: { command: 'reboot' }, destructive: true, confirm: true }]
    }
]

/** Asked over the radio, one line each. Only where the page cannot know: see
 *  {@link TelemetrySource.ask}. */
const QUESTIONS: Array<{ label: string; buttons: Array<{ label: string; query: QueryName }> }> = [
    {
        label: 'Ask',
        buttons: [
            { label: 'Environment', query: 'env' },
            { label: 'System', query: 'sys' }
        ]
    },
    {
        label: 'Find',
        buttons: [
            { label: 'Position', query: 'pos' },
            { label: 'Ping', query: 'ping' }
        ]
    }
]

/** How long a first press on a confirming button stays armed. */
const CONFIRM_MS = 5000

interface Props {
    /** COMMS as it last reported, for the one pair of buttons with a state
     *  behind them. Null before the retained status arrives, and on a source
     *  with no satellite — in both cases neither beacon button is marked,
     *  which is honest: nothing here knows which one is current. */
    comms?: CommsStatus | null
    /** The profile OBC reports, for marking the current profile button. Null
     *  marks neither, for the same reason as the beacon pair. */
    profile?: string | null
}

const QuickCommandsWidget: React.FC<Props> = ({ comms = null, profile = null }) => {
    const source = getSource()
    const [pending, setPending] = useState<CommandName | QueryName | null>(null)
    // The confirming command whose first press is waiting for a second.
    const [armed, setArmed] = useState<CommandName | null>(null)

    useEffect(() => {
        if (armed == null) {
            return
        }
        const timer = setTimeout(() => setArmed(null), CONFIRM_MS)
        return () => clearTimeout(timer)
    }, [armed])

    // A recording cannot be commanded. The vocabulary still renders — the
    // panel shows what an operator of the live satellite could do — but every
    // button is disabled. Disabled is honest where hidden was mute and enabled
    // would be a button that quietly does nothing.
    const commandable = source.capabilities.commands
    const locked = !commandable || pending != null

    const rows = ROWS.map((row) => ({
        ...row,
        buttons: row.buttons.filter((button) => source.refuses?.(button.command) == null)
    })).filter((row) => row.buttons.length > 0)

    const publish = async (name: CommandName | QueryName, go: () => Promise<void> | undefined) => {
        setPending(name)
        try {
            await go()
            // Said nothing, deliberately (2026-09-01). The command comes back
            // off `cubesat/command` and prints itself in the Mission Console —
            // one transcript, in the order the bus saw things, covering this
            // panel, the console, a phone, the CLI and an uplink alike. A panel
            // narrating its own button is a second log to read.
        } catch (error) {
            // Except this. A publish that never reached the broker produces no
            // echo, so without a line here the button looks like it worked.
            postNotice(
                `Quick command ${name} failed: ${
                    error instanceof Error ? error.message : 'the broker did not accept it'
                }`
            )
        } finally {
            setPending(null)
        }
    }

    return (
        <Container
            title='Quick Commands'
            className={styles.panel}
        >
            <div className={styles.rows}>
                {(source.ask != null ? QUESTIONS : []).map((row) => (
                    <div
                        key={row.label}
                        className={styles.row}
                        role='group'
                        aria-label={row.label}
                    >
                        <span className={styles.rowLabel}>{row.label}</span>
                        {row.buttons.map(({ label, query }) => (
                            <button
                                key={query}
                                type='button'
                                className={styles.button}
                                disabled={locked}
                                onClick={() => void publish(query, () => source.ask?.(query))}
                            >
                                {pending === query ? '…' : label.toUpperCase()}
                            </button>
                        ))}
                    </div>
                ))}
                {rows.map((row) => (
                    <div
                        key={row.label}
                        className={styles.row}
                        role='group'
                        aria-label={row.label}
                    >
                        <span className={styles.rowLabel}>{row.label}</span>
                        {row.buttons.map((button) => {
                            const { command, confirm } = button
                            // Which of a pair the satellite is already at. Marked
                            // rather than disabled: pressing it is harmless, and
                            // disabled would read as "unavailable" where the truth
                            // is "already so". Unknown marks neither.
                            const known =
                                (button.beacon != null && comms != null) || (button.profile != null && profile != null)
                            const current =
                                (button.beacon != null && comms != null && comms.beaconEnabled === button.beacon) ||
                                (button.profile != null && profile === button.profile)
                            const text =
                                pending === command.command
                                    ? '…'
                                    : armed === command.command
                                      ? `CONFIRM ${button.label.toUpperCase()}?`
                                      : button.label.toUpperCase()
                            return (
                                <button
                                    key={button.label}
                                    type='button'
                                    className={`${styles.button} ${button.destructive ? styles.destructive : ''} ${
                                        current ? styles.current : ''
                                    } ${row.buttons.length === 1 ? styles.wide : ''}`}
                                    disabled={locked}
                                    aria-label={
                                        button.name != null && text === button.label.toUpperCase()
                                            ? button.name.toUpperCase()
                                            : undefined
                                    }
                                    aria-pressed={known ? current : undefined}
                                    onClick={() => {
                                        if (confirm && armed !== command.command) {
                                            setArmed(command.command)
                                            return
                                        }
                                        setArmed(null)
                                        void publish(command.command, () => source.send(command))
                                    }}
                                >
                                    {text}
                                </button>
                            )
                        })}
                    </div>
                ))}
            </div>
            {/* The only thing this panel still says, and it is about the panel
                rather than about a command. What a command did shows up in the
                Mission Console, off the bus. */}
            {armed === 'reboot' && !locked && (
                <div
                    className={`${styles.feedback} ${styles.warning}`}
                    role='alert'
                >
                    Press again to reboot. The satellite comes back in GROUND and this page loses it meanwhile.
                </div>
            )}
            {!commandable && <div className={styles.feedback}>This source has no satellite to command</div>}
        </Container>
    )
}

export default QuickCommandsWidget
