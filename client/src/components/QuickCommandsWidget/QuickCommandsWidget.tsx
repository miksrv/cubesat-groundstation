import React, { useEffect, useState } from 'react'
import { Container } from 'simple-react-ui-kit'

import { postNotice } from '../../features/console/notices'
import type { Command, CommandName, CommsStatus, Profile } from '../../features/telemetry/types'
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
 * These are exactly the commands the radio carries. They go onto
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
const COMMANDS: Array<{
    label: string
    command: Command
    destructive?: boolean
    beacon?: boolean
    /** Asks for a second press before it publishes. */
    confirm?: boolean
}> = [
    { label: 'Take Photo', command: { command: 'take_photo' } },
    // Start/Stop Timelapse were here until 2026-09-01. A mission photographs
    // itself now, and a button that publishes a verb the satellite answers
    // nothing to is worse than no button.
    // Science Start/Stop were here until 2026-09-02, when the satellite removed
    // the SCIENCE state: they changed a label and nothing a service could act on.
    { label: 'Get Telemetry', command: { command: 'get_telemetry' } },
    // The beacon starts off in GROUND (2026-09-01): the satellite is a metre
    // away with this page open, so beaconing at its operator over a shared
    // mesh channel is noise. These two put it back inside the profile's envelope
    // — the same command the radio and `cubesat beacon on` send.
    //
    // `beacon_enabled` is what the parameter has been called since 2026-09-03,
    // when the flag stopped meaning "the radio may transmit" and started
    // meaning only "the scheduled beacon runs": commands are answered either
    // way. The satellite still accepts `lora_enabled` as an alias, and this
    // build deliberately does not send it — an alias kept for old clients is
    // not a name a new one should be teaching.
    { label: 'Beacon On', command: { command: 'set_comms_config', params: { beacon_enabled: true } }, beacon: true },
    { label: 'Beacon Off', command: { command: 'set_comms_config', params: { beacon_enabled: false } }, beacon: false },
    { label: 'Safe Mode', command: { command: 'safe_mode' }, destructive: true },
    { label: 'Recover', command: { command: 'recover' }, destructive: true },
    // The satellite goes down about 15 s later and comes back in GROUND, so
    // this page loses the broker for as long as the boot takes. Two presses,
    // because a misclick here is a minute of an empty dashboard.
    { label: 'Reboot', command: { command: 'reboot' }, destructive: true, confirm: true }
]

/**
 * The profiles offered as buttons. `MAINTENANCE` is deliberately not one: it
 * stops every mission service and deafens the radio, which is a decision for
 * somebody at a shell about to update the OS or reflash the Heltec — not a
 * button next to `TAKE PHOTO`. The console and the CLI still accept it.
 */
const PROFILE_BUTTONS: Profile[] = ['GROUND', 'FLIGHT']

/** How long a first press on a confirming button stays armed. */
const CONFIRM_MS = 5000

interface Props {
    /** COMMS as it last reported, for the one pair of buttons with a state
     *  behind them. Null before the retained status arrives, and on a source
     *  with no satellite — in both cases neither beacon button is marked,
     *  which is honest: nothing here knows which one is current. */
    comms?: CommsStatus | null
    /** True while a recorded mission is being replayed: the buttons stay where
     *  they are — the widget set does not change with the mode — and refuse to
     *  publish, because the satellite's present is not what is on screen. */
    disabled?: boolean
}

const QuickCommandsWidget: React.FC<Props> = ({ comms = null, disabled = false }) => {
    const source = getSource()
    const [pending, setPending] = useState<CommandName | null>(null)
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
    const locked = !commandable || disabled || pending != null

    const send = async (command: Command) => {
        setPending(command.command)
        try {
            await source.send(command)
            // Said nothing, deliberately (2026-09-01). The command comes back
            // off `cubesat/command` and prints itself in the Mission Console —
            // one transcript, in the order the bus saw things, covering this
            // panel, the console, a phone, the CLI and an uplink alike. A panel
            // narrating its own button is a second log to read.
        } catch (error) {
            // Except this. A publish that never reached the broker produces no
            // echo, so without a line here the button looks like it worked.
            postNotice(
                `Quick command ${command.command} failed: ${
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
            <div className={styles.scroll}>
                <div className={styles.grid}>
                    {COMMANDS.map(({ label, command, destructive, beacon, confirm }) => {
                        // Which of the beacon pair is already true. The profile
                        // decides where the beacon starts — off in GROUND —
                        // so without this the panel offers two buttons
                        // and no way to tell which one would change anything.
                        const current = beacon != null && comms != null && comms.beaconEnabled === beacon
                        return (
                            <button
                                key={label}
                                type='button'
                                className={`${styles.button} ${destructive ? styles.destructive : ''} ${
                                    current ? styles.current : ''
                                }`}
                                disabled={locked}
                                aria-pressed={beacon != null && comms != null ? current : undefined}
                                onClick={() => {
                                    if (confirm && armed !== command.command) {
                                        setArmed(command.command)
                                        return
                                    }
                                    setArmed(null)
                                    void send(command)
                                }}
                            >
                                {pending === command.command
                                    ? '…'
                                    : armed === command.command
                                      ? `CONFIRM ${label.toUpperCase()}?`
                                      : label.toUpperCase()}
                            </button>
                        )
                    })}
                </div>
                <div className={`${styles.grid} ${styles.profiles}`}>
                    {PROFILE_BUTTONS.map((profile) => (
                        <button
                            key={profile}
                            type='button'
                            /*
                              set_profile is the one that can end a session: moving
                              to FLIGHT turns the Wi-Fi off, and with it the access
                              point or network this page reached the satellite over.
                              Marked destructive so it looks like what it is.
                            */
                            className={`${styles.button} ${styles.destructive}`}
                            disabled={locked}
                            onClick={() => send({ command: 'set_profile', params: { profile } })}
                        >
                            {profile}
                        </button>
                    ))}
                </div>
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
            {disabled && <div className={styles.feedback}>Replaying a recorded mission — commands are off</div>}
            {!disabled && !commandable && (
                <div className={styles.feedback}>This source has no satellite to command</div>
            )}
        </Container>
    )
}

export default QuickCommandsWidget
