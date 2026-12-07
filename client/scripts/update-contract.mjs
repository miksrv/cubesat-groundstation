#!/usr/bin/env node
/**
 * Refresh `src/contract/satellite-contract.json`, the satellite's wire contract
 * this interface is tested against.
 *
 *   yarn contract:update v0.2.0              # from a cubesat-sim release
 *   yarn contract:update latest              # from its newest release
 *   yarn contract:update ../../cubesat-sim   # from a local checkout, unreleased
 *
 * A release is the ordinary source: cubesat-sim's CI attaches `contract.json`
 * to every one, generated from the code that release runs. A checkout is for
 * working on both sides at once; it runs the same generator there
 * (`python -m cubesat.contract`) with that checkout's own interpreter.
 *
 * After an update, `yarn test` says what in this interface no longer matches.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const RELEASES = 'https://github.com/miksrv/cubesat-sim/releases'
const TARGET = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'contract', 'satellite-contract.json')

const source = process.argv[2]
if (!source) {
    console.error('usage: yarn contract:update <vX.Y.Z | latest | path-to-cubesat-sim>')
    process.exit(2)
}

const fromCheckout = (path) => {
    const root = resolve(path)
    const venvPython = join(root, 'venv', 'bin', 'python')
    const python = existsSync(venvPython) ? venvPython : 'python3'
    return execFileSync(python, ['-m', 'cubesat.contract'], {
        cwd: root,
        env: { ...process.env, PYTHONPATH: join(root, 'src') },
        encoding: 'utf8'
    })
}

const fromRelease = async (tag) => {
    const url =
        tag === 'latest' ? `${RELEASES}/latest/download/contract.json` : `${RELEASES}/download/${tag}/contract.json`
    const response = await fetch(url)
    if (!response.ok) {
        throw new Error(`${url}: HTTP ${response.status}`)
    }
    return response.text()
}

const text = /^v\d+\.\d+\.\d+$|^latest$/.test(source) ? await fromRelease(source) : fromCheckout(source)
const document = JSON.parse(text)
if (typeof document.contract_version !== 'string') {
    throw new Error('not a contract document: no contract_version')
}
writeFileSync(TARGET, JSON.stringify(document, null, 2) + '\n')
console.log(`contract ${document.contract_version} (satellite ${document.satellite_version}) -> ${TARGET}`)
