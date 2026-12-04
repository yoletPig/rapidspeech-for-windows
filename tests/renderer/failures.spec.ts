/** How microphone and recorder failures are classified before they reach the main process. */
import { describe, expect, it } from 'vitest'
import {
  RECORDER_ERRORS, RecorderFailure, classifyOpenError, failureOf, isRecorderError,
} from '../../src/renderer/overlay/src/failures.js'

describe('classifyOpenError', () => {
  it('maps denied access to permission', () => {
    for (const name of ['NotAllowedError', 'SecurityError', 'PermissionDeniedError', 'PermissionDismissedError']) {
      expect(classifyOpenError(new DOMException('no', name))).toEqual({ error: 'permission', message: 'no' })
    }
  })

  it('maps missing and unusable devices to deviceMissing', () => {
    for (const name of ['NotFoundError', 'OverconstrainedError', 'NotReadableError', 'TrackStartError', 'SourceUnavailableError', 'DevicesNotFoundError']) {
      expect(classifyOpenError(new DOMException('gone', name)).error).toBe('deviceMissing')
    }
  })

  it('maps anything else, including non-errors, to unavailable', () => {
    expect(classifyOpenError(new DOMException('odd', 'AbortError'))).toEqual({ error: 'unavailable', message: 'odd' })
    expect(classifyOpenError(new Error('boom'))).toEqual({ error: 'unavailable', message: 'boom' })
    expect(classifyOpenError('a string')).toEqual({ error: 'unavailable', message: 'a string' })
  })

  it('reads name and message from DOMException objects structurally', () => {
    // Chromium's DOMException does not have to inherit from Error; plain objects work too.
    expect(classifyOpenError({ name: 'NotAllowedError', message: 'denied' })).toEqual({ error: 'permission', message: 'denied' })
    expect(classifyOpenError({ name: 'NotFoundError' })).toEqual({ error: 'deviceMissing', message: '[object Object]' })
  })
})

describe('failureOf', () => {
  it('passes a RecorderFailure through', () => {
    const failure = new RecorderFailure('startTimeout', 'slow')
    expect(failureOf(failure)).toEqual({ error: 'startTimeout', message: 'slow' })
  })

  it('defaults the message to the error kind', () => {
    expect(failureOf(new RecorderFailure('empty'))).toEqual({ error: 'empty', message: 'empty' })
  })

  it('reads any thrown value that carries a valid error kind', () => {
    expect(failureOf({ error: 'cancelled', message: 'bye' })).toEqual({ error: 'cancelled', message: 'bye' })
    expect(failureOf({ error: 'busy' })).toEqual({ error: 'busy', message: undefined })
  })

  it('reads unknown values as unavailable', () => {
    expect(failureOf(new TypeError('boom'))).toEqual({ error: 'unavailable', message: 'boom' })
    expect(failureOf({ error: 'made-up' })).toEqual({ error: 'unavailable', message: '[object Object]' })
    expect(failureOf('oops')).toEqual({ error: 'unavailable', message: 'oops' })
    expect(failureOf(null)).toEqual({ error: 'unavailable', message: 'null' })
  })
})

describe('isRecorderError', () => {
  it('accepts exactly the contract error kinds', () => {
    for (const kind of RECORDER_ERRORS) expect(isRecorderError(kind)).toBe(true)
    expect(isRecorderError('nope')).toBe(false)
    expect(isRecorderError(undefined)).toBe(false)
  })

  it('lists every kind exactly once', () => {
    expect(new Set(RECORDER_ERRORS).size).toBe(RECORDER_ERRORS.length)
    expect([...RECORDER_ERRORS].sort()).toEqual(
      ['busy', 'cancelled', 'deviceMissing', 'empty', 'permission', 'startTimeout', 'unavailable'])
  })
})

describe('RecorderFailure', () => {
  it('is an Error with a stable name', () => {
    const failure = new RecorderFailure('permission', 'denied')
    expect(failure).toBeInstanceOf(Error)
    expect(failure.name).toBe('RecorderFailure')
    expect(failure.error).toBe('permission')
    expect(failure.message).toBe('denied')
  })
})
