/** The overlay's command gating: stale, busy, duplicate, deferred, and interrupted sessions. */
import { describe, expect, it } from 'vitest'
import type { RecorderCommand, RecorderOptions, RecorderResult } from '../../src/shared/recorder.js'
import { RecorderController, decideCommand, type ControllerSink, type RecorderPort } from '../../src/renderer/overlay/src/controller.js'
import { RecorderFailure } from '../../src/renderer/overlay/src/failures.js'

const OPTIONS: RecorderOptions = { deviceId: '', echoCancellation: true, noiseSuppression: true, startTimeoutMs: 5000 }
const AUDIO = { wav: new Uint8Array([0x52, 0x49, 0x46, 0x46]), durationSeconds: 1.25 }

/** A promise settled from outside, for driving the recorder's timing. */
function gate(): { readonly promise: Promise<void>; resolve(): void } {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve: () => { resolve() } }
}

/** Let every pending promise callback run before continuing. */
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

class FakeRecorder implements RecorderPort {
  readonly calls: string[] = []
  startGate: Promise<void> = Promise.resolve()
  cancelGate: Promise<void> = Promise.resolve()
  startError: unknown = undefined
  stopError: unknown = undefined

  async start(_options: RecorderOptions, sessionId: number): Promise<void> {
    this.calls.push(`start:${sessionId}`)
    await this.startGate
    if (this.startError !== undefined) throw this.startError
  }

  async stop(): Promise<{ readonly wav: Uint8Array; readonly durationSeconds: number }> {
    this.calls.push('stop')
    if (this.stopError !== undefined) throw this.stopError
    return AUDIO
  }

  async cancel(): Promise<void> {
    this.calls.push('cancel')
    await this.cancelGate
  }
}

class FakeSink implements ControllerSink {
  readonly events: string[] = []
  failResults = false

  async started(sessionId: number): Promise<void> {
    this.events.push(`started:${sessionId}`)
  }

  async result(result: RecorderResult): Promise<void> {
    this.events.push(result.ok ? `ok:${result.sessionId}` : `${result.error}:${result.sessionId}`)
    if (this.failResults) throw new Error('ipc closed')
  }
}

function setup(options: { readonly initialSessionId?: number | undefined } = {}): {
  readonly recorder: FakeRecorder
  readonly sink: FakeSink
  readonly errors: unknown[]
  readonly controller: RecorderController
} {
  const recorder = new FakeRecorder()
  const sink = new FakeSink()
  const errors: unknown[] = []
  const controller = new RecorderController(recorder, sink, { initialSessionId: options.initialSessionId, onError: error => { errors.push(error) } })
  return { recorder, sink, errors, controller }
}

const start = (sessionId: number): RecorderCommand => ({ type: 'start', sessionId, options: OPTIONS })
const stop = (sessionId: number): RecorderCommand => ({ type: 'stop', sessionId })
const cancel = (sessionId: number): RecorderCommand => ({ type: 'cancel', sessionId })

describe('decideCommand', () => {
  it('accepts a start when nothing runs', () => {
    expect(decideCommand(0, undefined, start(1))).toBe('start')
    expect(decideCommand(5, undefined, start(9))).toBe('start')
  })

  it('ignores anything below the highest session id already seen, once that session is over', () => {
    expect(decideCommand(5, undefined, start(4))).toBe('ignore')
    expect(decideCommand(5, 6, stop(4))).toBe('ignore')
    expect(decideCommand(5, undefined, cancel(3))).toBe('ignore')
  })

  it('finishes the active session on its own stop or cancel', () => {
    expect(decideCommand(5, 5, stop(5))).toBe('finish')
    expect(decideCommand(5, 5, cancel(5))).toBe('finish')
  })

  it('still finishes the active session after a newer id was refused as busy', () => {
    // Regression: session 7 keeps recording after session 8 is answered busy, so its
    // own stop must not be mistaken for stale.
    expect(decideCommand(8, 7, stop(7))).toBe('finish')
    expect(decideCommand(8, 7, cancel(7))).toBe('finish')
  })

  it('answers busy only to a start that overlaps another session', () => {
    expect(decideCommand(5, 5, start(6))).toBe('busy')
    expect(decideCommand(5, 5, start(50))).toBe('busy')
  })

  it('ignores a repeated start and a stop for a session that is not running', () => {
    expect(decideCommand(5, 5, start(5))).toBe('ignore')
    expect(decideCommand(5, undefined, stop(5))).toBe('ignore')
    expect(decideCommand(5, undefined, cancel(6))).toBe('ignore')
  })
})

describe('RecorderController', () => {
  it('runs a clean session: recording:started, then one successful result', async () => {
    const { recorder, sink, controller } = setup()
    await controller.handle(start(1))
    expect(sink.events).toEqual(['started:1'])
    expect(controller.active).toBe(1)
    await controller.handle(stop(1))
    expect(sink.events).toEqual(['started:1', 'ok:1'])
    expect(recorder.calls).toEqual(['start:1', 'stop'])
    expect(controller.active).toBeUndefined()
  })

  it('reports a failed start once, without recording:started', async () => {
    const { recorder, sink, controller } = setup()
    recorder.startError = new RecorderFailure('permission', 'denied')
    await controller.handle(start(2))
    expect(sink.events).toEqual(['permission:2'])
    expect(recorder.calls).toEqual(['start:2'])
    expect(controller.active).toBeUndefined()
    // The window is free again, so the next session is not refused as busy.
    recorder.startError = undefined
    await controller.handle(start(3))
    expect(sink.events.at(-1)).toBe('started:3')
  })

  it('defers a stop that arrives while the microphone is still starting', async () => {
    const { recorder, sink, controller } = setup()
    const opening = gate()
    recorder.startGate = opening.promise
    const starting = controller.handle(start(4))
    await controller.handle(stop(4))
    expect(recorder.calls).toEqual(['start:4'])
    opening.resolve()
    await starting
    await settle()
    expect(sink.events).toEqual(['started:4', 'ok:4'])
    expect(recorder.calls).toEqual(['start:4', 'stop'])
  })

  it('defers a cancel the same way and answers cancelled', async () => {
    const { recorder, sink, controller } = setup()
    const opening = gate()
    recorder.startGate = opening.promise
    const starting = controller.handle(start(5))
    await controller.handle(cancel(5))
    opening.resolve()
    await starting
    await settle()
    expect(sink.events).toEqual(['started:5', 'cancelled:5'])
    expect(recorder.calls).toEqual(['start:5', 'cancel'])
  })

  it('reports the start failure, not a cancellation, when the start fails under a pending cancel', async () => {
    const { recorder, sink, controller } = setup()
    const opening = gate()
    recorder.startGate = opening.promise
    recorder.startError = new RecorderFailure('deviceMissing', 'gone')
    const starting = controller.handle(start(6))
    await controller.handle(cancel(6))
    opening.resolve()
    await starting
    await settle()
    expect(sink.events).toEqual(['deviceMissing:6'])
    expect(recorder.calls).toEqual(['start:6'])
  })

  it('answers busy to an overlapping start and ignores its later stop', async () => {
    const { sink, controller } = setup()
    await controller.handle(start(7))
    await controller.handle(start(8))
    expect(sink.events).toEqual(['started:7', 'busy:8'])
    await controller.handle(stop(8))
    expect(sink.events).toEqual(['started:7', 'busy:8'])
    expect(controller.active).toBe(7)
    await controller.handle(stop(7))
    expect(sink.events.at(-1)).toBe('ok:7')
  })

  it('ignores stale commands from sessions that already ended', async () => {
    const { recorder, sink, controller } = setup()
    await controller.handle(start(9))
    await controller.handle(stop(9))
    await controller.handle(stop(8))
    await controller.handle(start(2))
    await controller.handle(cancel(3))
    expect(sink.events).toEqual(['started:9', 'ok:9'])
    expect(recorder.calls).toEqual(['start:9', 'stop'])
  })

  it('honours the session counter it was created with', async () => {
    const { recorder, sink, controller } = setup({ initialSessionId: 100 })
    await controller.handle(stop(41))
    expect(sink.events).toEqual([])
    expect(recorder.calls).toEqual([])
    await controller.handle(start(101))
    expect(sink.events).toEqual(['started:101'])
  })

  it('sends exactly one result for a repeated stop', async () => {
    const { recorder, sink, controller } = setup()
    await controller.handle(start(10))
    await Promise.all([controller.handle(stop(10)), controller.handle(stop(10)), controller.handle(cancel(10))])
    expect(sink.events).toEqual(['started:10', 'ok:10'])
    expect(recorder.calls).toEqual(['start:10', 'stop'])
  })

  it('reports a failed stop with the recorder error kind', async () => {
    const { recorder, sink, controller } = setup()
    recorder.stopError = new RecorderFailure('empty', 'No audio was captured')
    await controller.handle(start(11))
    await controller.handle(stop(11))
    expect(sink.events).toEqual(['started:11', 'empty:11'])
    expect(controller.active).toBeUndefined()
  })

  it('turns an unexpected exception from the recorder into an unavailable result', async () => {
    const { recorder, sink, controller } = setup()
    recorder.stopError = new TypeError('boom')
    await controller.handle(start(12))
    await controller.handle(stop(12))
    expect(sink.events).toEqual(['started:12', 'unavailable:12'])
  })

  it('ends the session with deviceMissing when the microphone is unplugged mid-recording', async () => {
    const { recorder, sink, controller } = setup()
    await controller.handle(start(13))
    await controller.interrupt(13, { error: 'deviceMissing', message: 'unplugged' })
    expect(sink.events).toEqual(['started:13', 'deviceMissing:13'])
    expect(recorder.calls).toEqual(['start:13', 'cancel'])
    expect(controller.active).toBeUndefined()
    // A stop that the main process had already queued changes nothing.
    await controller.handle(stop(13))
    expect(sink.events).toHaveLength(2)
    await controller.handle(start(14))
    expect(sink.events.at(-1)).toBe('started:14')
  })

  it('waits for the unplugged microphone to be released before starting the next session', async () => {
    const { recorder, sink, controller } = setup()
    await controller.handle(start(15))
    const releasing = gate()
    recorder.cancelGate = releasing.promise
    const interrupted = controller.interrupt(15, { error: 'deviceMissing', message: 'unplugged' })
    // The next session arrives while the old microphone is still being released.
    const next = controller.handle(start(16))
    await settle()
    expect(sink.events).toEqual(['started:15', 'deviceMissing:15'])
    expect(recorder.calls).toEqual(['start:15', 'cancel'])
    releasing.resolve()
    await interrupted
    await next
    expect(recorder.calls).toEqual(['start:15', 'cancel', 'start:16'])
    expect(sink.events.at(-1)).toBe('started:16')
  })

  it('defers a stop that arrives while the previous microphone is still being released', async () => {
    const { recorder, sink, controller } = setup()
    await controller.handle(start(17))
    const releasing = gate()
    recorder.cancelGate = releasing.promise
    const interrupted = controller.interrupt(17, { error: 'deviceMissing', message: 'unplugged' })
    const next = controller.handle(start(18))
    await settle()
    await controller.handle(stop(18))
    releasing.resolve()
    await interrupted
    await next
    await settle()
    expect(recorder.calls).toEqual(['start:17', 'cancel', 'start:18', 'stop'])
    expect(sink.events).toEqual(['started:17', 'deviceMissing:17', 'started:18', 'ok:18'])
  })

  it('ignores an interruption for a session that is not running', async () => {
    const { recorder, sink, controller } = setup()
    await controller.interrupt(20, { error: 'deviceMissing', message: 'unplugged' })
    expect(sink.events).toEqual([])
    await controller.handle(start(20))
    await controller.interrupt(19, { error: 'deviceMissing', message: 'unplugged' })
    expect(sink.events).toEqual(['started:20'])
    expect(recorder.calls).toEqual(['start:20'])
  })

  it('keeps working when reporting to the main process fails', async () => {
    const { recorder, sink, errors, controller } = setup()
    sink.failResults = true
    await controller.handle(start(21))
    await controller.handle(stop(21))
    expect(errors).toHaveLength(1)
    expect(controller.active).toBeUndefined()
    expect(recorder.calls).toEqual(['start:21', 'stop'])
  })

  it('still reports cancelled when cancelling the recorder throws', async () => {
    const { recorder, sink, errors, controller } = setup()
    recorder.cancelGate = Promise.reject(new Error('already closed'))
    await controller.handle(start(22))
    await controller.handle(cancel(22))
    expect(sink.events).toEqual(['started:22', 'cancelled:22'])
    expect(errors).toHaveLength(1)
    expect(controller.active).toBeUndefined()
  })
})
