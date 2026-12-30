/**
 * The radio half of the build-time swap: the field dashboard. See `index.ts`.
 */

import type { TelemetrySource } from '../source'

import { RadioSource } from './radio'

export const createSource = (): TelemetrySource => new RadioSource()
