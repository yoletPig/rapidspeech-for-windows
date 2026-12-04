/**
 * Recorder failures as plain data. This module touches no DOM so the session
 * controller and its tests can run in Node.
 */
import type { RecorderError } from '../../../shared/recorder.js'

/** Every recorder error kind, for validating values that cross a boundary. */
export const RECORDER_ERRORS: readonly RecorderError[] = [
  'unavailable', 'permission', 'deviceMissing', 'busy', 'startTimeout', 'cancelled', 'empty',
]

/** A recorder failure carrying one of the contract's error kinds plus a raw description. */
export class RecorderFailure extends Error {
  constructor(readonly error: RecorderError, message?: string | undefined) {
    super(message ?? error)
    this.name = 'RecorderFailure'
  }
}

/** The shape the controller reads from any thrown recorder failure. */
export interface RecorderFailureLike {
  readonly error: RecorderError
  readonly message: string | undefined
}

/**
 * Whether a value is one of the contract's recorder error kinds.
 * @param value - unknown value.
 * @returns true for a valid error kind.
 */
export function isRecorderError(value: unknown): value is RecorderError {
  return typeof value === 'string' && (RECORDER_ERRORS as readonly string[]).includes(value)
}

/**
 * Read a recorder failure out of anything thrown.
 * @param error - a thrown or rejected value.
 * @returns the failure's kind and description; unknown values read as `unavailable`.
 */
export function failureOf(error: unknown): RecorderFailureLike {
  if (typeof error === 'object' && error !== null && 'error' in error && isRecorderError(error.error)) {
    const message = 'message' in error && typeof error.message === 'string' ? error.message : undefined
    return { error: error.error, message }
  }
  return { error: 'unavailable', message: error instanceof Error ? error.message : String(error) }
}

/** Read a string property from any thrown value, DOMException and plain objects alike. */
function textProperty(error: unknown, key: 'name' | 'message'): string {
  if (typeof error !== 'object' || error === null) return ''
  const value = key === 'name'
    ? ('name' in error ? error.name : undefined)
    : ('message' in error ? error.message : undefined)
  return typeof value === 'string' ? value : ''
}

/**
 * Translate a `getUserMedia` rejection into a recorder error kind.
 * @param error - the rejected value, usually a `DOMException`.
 * @returns the kind plus the browser's description.
 */
export function classifyOpenError(error: unknown): RecorderFailureLike {
  // Property access is duck-typed: a `DOMException` need not inherit from `Error`.
  const name = textProperty(error, 'name')
  const message = textProperty(error, 'message') || (error instanceof Error ? error.message : String(error))
  const permission = new Set(['NotAllowedError', 'SecurityError', 'PermissionDeniedError', 'PermissionDismissedError'])
  const missing = new Set([
    'NotFoundError', 'OverconstrainedError', 'NotReadableError', 'TrackStartError', 'SourceUnavailableError', 'DevicesNotFoundError',
  ])
  if (permission.has(name)) return { error: 'permission', message }
  if (missing.has(name)) return { error: 'deviceMissing', message }
  return { error: 'unavailable', message }
}
