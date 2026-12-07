/**
 * This interface held against the satellite's wire contract.
 *
 * `satellite-contract.json` comes from the satellite's own code (see
 * `./index.ts`). Every test here fails when the two sides have drifted: a topic
 * spelled differently, a profile or state this page does not know, a command
 * the console cannot send, a payload field no decoder reads — or, the other way
 * round, a decoder reading a field the satellite never sends.
 *
 * When one fails after `yarn contract:update`, the fix is in this repository:
 * teach the page the change, or, for a field it has a reason to ignore, add it
 * to `IGNORED` below with that reason.
 */

import { parseConsoleLine } from '../components/MissionConsoleWidget/MissionConsoleWidget'
import {
    decodeAdcs,
    decodeCommandResult,
    decodeComms,
    decodeDeleteResult,
    decodeDhs,
    decodeEps,
    decodeHost,
    decodeMission,
    decodeObc,
    decodePayload,
    decodePhoto,
    decodePhotoRefusal,
    decodeRadio,
    decodeScience,
    decodeSnapshot,
    decodeTelemetry
} from '../features/telemetry/decode'
import { TOPICS } from '../features/telemetry/sources/live'
import type { CommandName } from '../features/telemetry/types'
import { COMMAND_NAMES, MISSION_STATES, PROFILES } from '../features/telemetry/types'

import type { JsonSchema } from '.'
import { compatibility, CONTRACT, CONTRACT_VERSION } from '.'

// ── topics, enums, commands ─────────────────────────────────────────────────

describe('the topics', () => {
    it('are the satellite’s, spelled the same way', () => {
        const contractTopics = Object.values(CONTRACT.topics).map((entry) => entry.topic)
        for (const topic of Object.values(TOPICS)) {
            expect(contractTopics).toContain(topic)
        }
    })
})

describe('the enums', () => {
    it('name the same profiles', () => {
        expect([...PROFILES]).toStrictEqual(CONTRACT.enums.profiles)
    })

    it('name the same mission states', () => {
        expect([...MISSION_STATES]).toStrictEqual(CONTRACT.enums.mission_states)
    })
})

// A compile-time check that COMMAND_NAMES lists every CommandName: if a name is
// added to the type and not to the list, this line stops type-checking.
const exhaustive: Exclude<CommandName, (typeof COMMAND_NAMES)[number]> extends never ? true : false = true

describe('the commands', () => {
    it('this page can send are exactly the satellite’s, less the ones COMMS answers itself', () => {
        expect(exhaustive).toBe(true)
        const relayed = CONTRACT.commands.filter((entry) => !entry.query).map((entry) => entry.command)
        expect([...COMMAND_NAMES].sort()).toStrictEqual([...relayed].sort())
    })

    it('typed into the console mean what they mean on the radio', () => {
        for (const entry of CONTRACT.commands) {
            for (const { line, json } of entry.lines) {
                const parsed = parseConsoleLine(line)
                if (entry.query) {
                    // Answered from the page's own state, exactly as COMMS
                    // answers it from its caches — nothing is published.
                    expect(parsed).toStrictEqual({ query: line.split(' ')[0] })
                } else {
                    expect(parsed).toStrictEqual({ command: json })
                }
            }
        }
    })
})

// ── decoders ────────────────────────────────────────────────────────────────

/**
 * Fields the satellite sends that this page reads nowhere, each with its
 * reason. Anything else unread fails the test below — which is the point: a
 * field added on the satellite should be a decision here, not an accident.
 * Keyed `<shape>:<field>`.
 */
const IGNORED: Record<string, string> = {
    'host_status:boot': 'Evidence for OBC’s resume decision; obc_status.boot is the verdict, and neither is shown yet.',
    'host_status:previous': 'As above: the last profile before this boot, evidence rather than state.',
    'obc_status:boot': 'How this run began (resumed or not, and why). Not shown yet.',
    'obc_status:mission_start_reason':
        'command or resume. The archive shows it from missions.start_reason once a mission is listed.',
    'payload_photo:status': 'A frame is told by `kind`; `status` is what decodePhotoRefusal branches on.',
    'payload_photo:request_id': 'This page does not correlate photographs with its own requests: it shows the newest.',
    'payload_photo:overlay.file': 'The same as the frame’s own `file`.',
    'payload_photo:overlay.mission_id': 'The same as the frame’s own `mission_id`.',
    'payload_photo:overlay.timestamp': 'The same as the frame’s own `timestamp`.',
    'comms_status:lora_enabled':
        'Deprecated spelling of beacon_enabled (2026-09-03). Read only when the new one is absent, which it never is now.',
    'mission:start_reason': 'command or resume. Not shown in the archive dialog yet.',
    'telemetry_row:raw_json': 'Every input of the tick, verbatim — for forensics, not for a chart.'
}

/** A value of the right shape for every field of a schema (first anyOf
 *  branch, first enum value — see `variants` for the rest). */
const sample = (schema: JsonSchema): unknown => {
    if (schema.anyOf) {
        return sample(schema.anyOf[0])
    }
    if (schema.enum) {
        return schema.enum.find((value) => value != null) ?? null
    }
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    const kind = types.find((type) => type !== 'null')
    switch (kind) {
        case 'number':
            return 1.5
        case 'integer':
            return 2
        case 'string':
            return 'text'
        case 'boolean':
            return true
        case 'array':
            return schema.items ? [sample(schema.items)] : []
        case 'object': {
            const out: Record<string, unknown> = {}
            for (const [key, property] of Object.entries(schema.properties ?? {})) {
                out[key] = sample(property)
            }
            return out
        }
        case 'null':
        case undefined:
        default:
            return null
    }
}

/** One sample per anyOf branch, and per value of each top-level enum in it —
 *  a decoder that branches on `kind` reads different fields for each. */
const variants = (schema: JsonSchema): Array<Record<string, unknown>> => {
    const branches = schema.anyOf ?? [schema]
    return branches.flatMap((branch) => {
        const base = sample(branch) as Record<string, unknown>
        const out = [base]
        for (const [key, property] of Object.entries(branch.properties ?? {})) {
            for (const value of property.enum ?? []) {
                if (value != null && value !== base[key]) {
                    out.push({ ...base, [key]: value })
                }
            }
        }
        return out
    })
}

/** Which dotted paths a decoder touched while reading `value`. */
const tracked = (value: unknown, path: string, read: Set<string>): unknown => {
    if (typeof value !== 'object' || value == null) {
        return value
    }
    const isArray = Array.isArray(value)
    return new Proxy(value as Record<string, unknown>, {
        get(target, key, receiver) {
            const inner = Reflect.get(target, key, receiver) as unknown
            if (isArray || typeof key !== 'string') {
                // An element of a list is the list's field, and `filter` or
                // `length` is not a field at all.
                return tracked(inner, path, read)
            }
            const here = path ? `${path}.${key}` : key
            read.add(here)
            return tracked(inner, here, read)
        },
        ownKeys(target) {
            // A spread or Object.keys copies everything: count it as read.
            if (!isArray) {
                for (const key of Object.keys(target)) {
                    read.add(path ? `${path}.${key}` : key)
                }
            }
            return Reflect.ownKeys(target)
        }
    })
}

/** Every field path a schema defines, as `a.b.c`, across all anyOf branches.
 *  Open objects (no `properties`) stop the walk: their keys are data. */
const fieldsOf = (schema: JsonSchema, path = ''): string[] => {
    const out = new Set<string>()
    for (const branch of schema.anyOf ?? [schema]) {
        const shape = branch.items?.properties ? branch.items : branch
        for (const [key, property] of Object.entries(shape.properties ?? {})) {
            const here = path ? `${path}.${key}` : key
            out.add(here)
            fieldsOf(property, here).forEach((field) => out.add(field))
        }
    }
    return [...out]
}

const topicSchema = (key: string): JsonSchema => CONTRACT.topics[key].schema

type Decoder = (raw: Record<string, unknown>) => unknown

/** Each contract shape and every decoder in this page that consumes it. */
const DECODED: Array<[string, JsonSchema, Decoder[]]> = [
    ['host_status', topicSchema('host_status'), [decodeHost]],
    ['obc_status', topicSchema('obc_status'), [decodeObc]],
    ['eps_status', topicSchema('eps_status'), [decodeEps]],
    ['adcs_status', topicSchema('adcs_status'), [decodeAdcs]],
    ['payload_status', topicSchema('payload_status'), [decodePayload]],
    ['payload_data', topicSchema('payload_data'), [decodeScience]],
    ['payload_photo', topicSchema('payload_photo'), [decodePhoto, decodePhotoRefusal]],
    // `last_delete` is settled by the live source, not by decodeDhs.
    ['dhs_status', topicSchema('dhs_status'), [decodeDhs, (raw) => decodeDeleteResult(raw.last_delete)]],
    ['comms_status', topicSchema('comms_status'), [decodeComms]],
    ['comms_data', topicSchema('comms_data'), [decodeSnapshot]],
    ['comms_radio', topicSchema('comms_radio'), [decodeRadio]],
    ['command_result', topicSchema('command_result'), [decodeCommandResult]],
    ['telemetry_row', CONTRACT.rest.telemetry_row, [decodeTelemetry]],
    ['mission', CONTRACT.rest.mission, [decodeMission]]
]

describe.each(DECODED)('the %s decoders', (name, schema, decoders) => {
    const read = new Set<string>()
    for (const variant of variants(schema)) {
        for (const decode of decoders) {
            decode(tracked(variant, '', read) as Record<string, unknown>)
        }
    }
    const fields = fieldsOf(schema)
    const ignored = (field: string): boolean =>
        Object.keys(IGNORED).some((entry) => {
            const [shape, path] = entry.split(':')
            return shape === name && (field === path || field.startsWith(`${path}.`))
        })

    it('read every field the satellite sends, or say why not', () => {
        expect(fields.filter((field) => !read.has(field) && !ignored(field))).toStrictEqual([])
    })

    it('read no field the satellite does not send', () => {
        const known = new Set(fields)
        expect([...read].filter((field) => !known.has(field))).toStrictEqual([])
    })
})

/** Topics this page does not decode, each with its reason. */
const UNDECODED: Record<string, string> = {
    command:
        'Echoed into the console by the live source as it is: command name, params and request id, nothing to decode.',
    heartbeat: 'OBC’s raw material. Its verdict arrives on obc_status.subsystems; see sources/live.ts.',
    dhs_telemetry: 'Read through the dashboard service’s ring at /api/telemetry (the telemetry_row shape), not live.'
}

it('decodes every topic the satellite publishes, or says why not', () => {
    const decoded = new Set(DECODED.map(([name]) => name))
    const missing = Object.keys(CONTRACT.topics).filter((key) => !decoded.has(key) && !(key in UNDECODED))
    expect(missing).toStrictEqual([])
})

it('ignores only fields the satellite actually sends', () => {
    const shapes = Object.fromEntries(DECODED.map(([name, schema]) => [name, new Set(fieldsOf(schema))]))
    for (const entry of Object.keys(IGNORED)) {
        const [shape, path] = entry.split(':')
        expect({ entry, known: shapes[shape]?.has(path) ?? false }).toStrictEqual({ entry, known: true })
    }
})

// ── versions ────────────────────────────────────────────────────────────────

describe('compatibility', () => {
    it('is a match for the version this build was tested against', () => {
        expect(compatibility(CONTRACT_VERSION)).toBe('match')
    })

    it('reads a newer minor as newer and a different major as incompatible', () => {
        expect(compatibility('1.4.0', '1.2.9')).toBe('newer-minor')
        expect(compatibility('1.1.0', '1.2.0')).toBe('match')
        expect(compatibility('2.0.0', '1.9.9')).toBe('incompatible')
        expect(compatibility('0.9.0', '1.0.0')).toBe('incompatible')
    })

    it('is unknown when the satellite does not say', () => {
        expect(compatibility(undefined)).toBe('unknown')
        expect(compatibility('soon')).toBe('unknown')
    })
})
