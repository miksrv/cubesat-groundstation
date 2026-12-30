/**
 * The simulated half of the build-time swap: the public demo. See `index.ts`.
 */

import type { TelemetrySource } from '../source'

import { captureEarth } from './earthCamera'
import { SimulationSource } from './simulation'

export const createSource = (): TelemetrySource => new SimulationSource({ capture: captureEarth })
