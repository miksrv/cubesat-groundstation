/**
 * The satellite's wire contract, as this build of the interface knows it.
 *
 * `satellite-contract.json` is generated on the satellite's side (cubesat-sim,
 * `python -m cubesat.contract`) from the code that publishes the messages, and
 * every cubesat-sim release carries it. A copy lives here, refreshed with
 * `yarn contract:update <tag>`, and two things use it:
 *
 * - **the tests** (`contract.test.ts`), which hold this interface's topics,
 *   enums, command names, console vocabulary and decoders against it — so a
 *   field the satellite renamed fails `yarn test` here instead of showing up as
 *   a blank widget on the desk;
 * - **the live source**, which asks the satellite for its own copy
 *   (`/api/contract`) and warns when the two cannot be trusted to agree.
 *
 * The contract has a semver of its own, separate from either package: a major
 * bump on the satellite means a field, topic, value or command this interface
 * may rely on was removed or changed.
 */

import document from './satellite-contract.json'

export interface JsonSchema {
    type?: string | string[]
    enum?: unknown[]
    properties?: Record<string, JsonSchema>
    required?: string[]
    additionalProperties?: boolean | JsonSchema
    items?: JsonSchema
    anyOf?: JsonSchema[]
}

export interface ContractCommand {
    command: string
    handler: string
    params: JsonSchema | null
    /** Answered by COMMS from its own caches; a console answers it locally. */
    query: boolean
    /** Has a compact spelling, and therefore a radio path. */
    radio: boolean
    lines: Array<{ line: string; json: { command: string; params?: Record<string, unknown> } }>
}

export interface Contract {
    contract_version: string
    satellite_version: string
    topics: Record<string, { topic: string; retained: boolean; schema: JsonSchema }>
    enums: Record<string, string[]>
    commands: ContractCommand[]
    rest: Record<string, JsonSchema>
}

export const CONTRACT = document as unknown as Contract

/** The contract version this build was tested against. */
export const CONTRACT_VERSION = CONTRACT.contract_version

export type Compatibility =
    /** Same major version, and the satellite's is not newer in any part. */
    | 'match'
    /** Same major, satellite newer: it may send fields this page does not show. */
    | 'newer-minor'
    /** Different major: something this page relies on may be gone or changed. */
    | 'incompatible'
    /** The satellite did not say (older than the contract, or unreachable). */
    | 'unknown'

const parse = (version: unknown): [number, number, number] | null => {
    const match = typeof version === 'string' ? /^(\d+)\.(\d+)\.(\d+)$/.exec(version) : null
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

/** How far the satellite's contract is from the one this build knows. */
export const compatibility = (satellite: unknown, ours: string = CONTRACT_VERSION): Compatibility => {
    const theirs = parse(satellite)
    const mine = parse(ours)
    if (!theirs || !mine) {
        return 'unknown'
    }
    if (theirs[0] !== mine[0]) {
        return 'incompatible'
    }
    return theirs[1] > mine[1] ? 'newer-minor' : 'match'
}
