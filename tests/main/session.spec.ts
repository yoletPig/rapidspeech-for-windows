/** Dictation state machine with fakes: hold and toggle paths, cancellation, recorder and engine failures, busy refusals. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EngineError } from '../../src/main/engine/lifecycle.js'
import type { RecorderCommand } from '../../src/shared/recorder.js'
import type { SessionOutcome, SessionPhase } from '../../src/shared/session.js'
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/shared/settings.js'
import { encodeWave } from '../../src/shared/wav.js'
import {
  OVERLAY_LINGER_MS, RECORDER_START_BUDGET_MS, RECORDER_STOP_BUDGET_MS, SessionController,
  recorderErrorToMessage, sessionFailureCode, type SessionEngine, type SessionTrigger,
} from '../../src/main/dictation/session.js'

const wav = encodeWave(new Float32Array(16_000))
const anchor = 0x1234n

/** Let every pending microtask run. */
const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

interface Harness {
  readonly session: SessionController
  readonly settings: AppSettings
  readonly phases: SessionPhase[]
  readonly snapshots: { phase: SessionPhase; outcome?: SessionOutcome }[]
  readonly recorder: { sent: RecorderCommand[]; send: ReturnType<typeof vi.fn> }
  readonly overlay: { show: ReturnType<typeof vi.fn>; hide: ReturnType<typeof vi.fn> }
  readonly hotkey: { waitForRelease: ReturnType<typeof vi.fn> }
  readonly release: (end: 'released' | 'cancelled') => void
  readonly engine: SessionEngine
  readonly inject: ReturnType<typeof vi.fn>
}

function build(options: {
  settings?: Partial<AppSettings>
  supportedPlatform?: boolean
  foreground?: bigint | undefined
  injectResult?: SessionOutcome
  /** Escape state polled during toggle and manual sessions. */
  isEscapeDown?: () => boolean
} = {}): Harness {
  const settings: AppSettings = { ...DEFAULT_SETTINGS, ...options.settings }
  const recorder = {
    sent: [] as RecorderCommand[],
    send: vi.fn((command: RecorderCommand) => {
      recorder.sent.push(command)
      return true
    }),
  }
  const overlay = { show: vi.fn(), hide: vi.fn() }
  let release: (end: 'released' | 'cancelled') => void = () => undefined
  const hotkey = {
    waitForRelease: vi.fn(() => new Promise<'released' | 'cancelled'>(resolve => { release = resolve })),
  }
  const engine: SessionEngine = {
    prepare: vi.fn(async () => true),
    transcribe: vi.fn(async () => ({ text: 'hello world', inferenceSeconds: 0.1, durationSeconds: 1 })),
  }
  const inject = vi.fn(async (text: string): Promise<SessionOutcome> =>
    options.injectResult ?? { kind: 'inserted', code: 'inserted', chars: text.length })
  const session = new SessionController({
    settings: () => settings,
    engine,
    recorder,
    overlay,
    hotkey,
    inject,
    foregroundWindow: () => options.foreground === undefined ? anchor : options.foreground,
    isEscapeDown: options.isEscapeDown,
    supportedPlatform: options.supportedPlatform ?? true,
  })
  const phases: SessionPhase[] = []
  const snapshots: { phase: SessionPhase; outcome?: SessionOutcome }[] = []
  session.subscribe(snapshot => {
    phases.push(snapshot.phase)
    snapshots.push({ phase: snapshot.phase, ...(snapshot.outcome !== undefined ? { outcome: snapshot.outcome } : {}) })
  })
  return { session, settings, phases, snapshots, recorder, overlay, hotkey, release: end => { release(end) }, engine, inject }
}

/** Start a hold session and bring it to the recording phase, as the overlay would. */
async function recording(h: Harness, trigger: SessionTrigger = 'hotkey'): Promise<void> {
  const started = h.session.start(trigger)
  h.session.handleRecordingStarted(h.session.snapshot.sessionId)
  expect(await started).toMatchObject({ ok: true })
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('SessionController hold sessions', () => {
  it('walks starting → recording → finalizing → transcribing → injecting → idle', async () => {
    const h = build()
    const startOptions = { deviceId: '', echoCancellation: true, noiseSuppression: true, startTimeoutMs: RECORDER_START_BUDGET_MS }

    const starting = h.session.start('hotkey')
    expect(h.session.snapshot).toEqual({ phase: 'starting', sessionId: 1 })
    expect(h.phases).toEqual(['starting'])
    expect(h.overlay.show).toHaveBeenCalledTimes(1)
    expect(h.recorder.sent).toEqual([{ type: 'start', sessionId: 1, options: startOptions }])
    // The engine loads while the user speaks; its result is not awaited.
    expect(h.engine.prepare).toHaveBeenCalledTimes(1)
    await flush()
    expect(h.overlay.hide).not.toHaveBeenCalled()

    h.session.handleRecordingStarted(1)
    expect(await starting).toEqual({ ok: true, sessionId: 1 })
    expect(h.session.snapshot).toMatchObject({ phase: 'recording', sessionId: 1 })
    expect(typeof h.session.snapshot.recordingStartedAt).toBe('number')
    // RegisterHotKey only reports presses: the release is polled once capture is live.
    expect(h.hotkey.waitForRelease).toHaveBeenCalledTimes(1)

    h.release('released')
    await flush()
    expect(h.session.snapshot.phase).toBe('finalizing')
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'stop', sessionId: 1 })

    h.session.handleRecordingResult({ sessionId: 1, ok: true, wav, durationSeconds: 1 })
    await flush()
    expect(h.engine.transcribe).toHaveBeenCalledWith(wav)
    expect(h.inject).toHaveBeenCalledWith('hello world', anchor, h.settings)
    expect(h.session.snapshot).toEqual({
      phase: 'idle', sessionId: 1,
      recordingStartedAt: expect.any(Number),
      outcome: { kind: 'inserted', code: 'inserted', chars: 11 },
    })
    expect(h.phases).toEqual(['starting', 'recording', 'finalizing', 'transcribing', 'injecting', 'idle'])
    // The overlay stays long enough to read the result.
    expect(h.overlay.hide).toHaveBeenCalledWith(OVERLAY_LINGER_MS.inserted)
    expect(h.session.lastTranscript).toBe('hello world')
  })

  it('cancels on Escape instead of transcribing', async () => {
    const h = build()
    await recording(h)
    h.release('cancelled')
    await flush()
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'cancel', sessionId: 1 })
    h.session.handleRecordingResult({ sessionId: 1, ok: false, error: 'cancelled' })
    await flush()
    expect(h.session.snapshot.outcome).toEqual({ kind: 'cancelled', code: 'cancelled' })
    expect(h.engine.transcribe).not.toHaveBeenCalled()
    expect(h.inject).not.toHaveBeenCalled()
    expect(h.overlay.hide).toHaveBeenCalledWith(OVERLAY_LINGER_MS.cancelled)
  })

  it('stops at the maximum duration', async () => {
    const h = build({ settings: { maxDurationSeconds: 5 } })
    await recording(h)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(h.recorder.sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'stop', sessionId: 1 })
  })

  it('refuses a second session while one is running, without disturbing the first', async () => {
    const h = build()
    await recording(h)
    expect(await h.session.start('manual')).toEqual({ ok: false, sessionId: 1, code: 'busy' })
    // A press during the hold is the gesture itself, not a new session.
    expect(await h.session.handleHotkeyPress()).toBeUndefined()
    expect(h.session.snapshot.phase).toBe('recording')
    expect(h.recorder.sent).toHaveLength(1)
    expect(h.phases).toEqual(['starting', 'recording'])
  })

  it('ignores a press while the previous recording is being processed', async () => {
    const h = build()
    await recording(h)
    h.release('released')
    await flush()
    expect(await h.session.handleHotkeyPress()).toBeUndefined()
    expect(h.session.snapshot.phase).toBe('finalizing')
    h.session.handleRecordingResult({ sessionId: 1, ok: true, wav, durationSeconds: 1 })
    await flush()
    expect(h.session.snapshot.phase).toBe('idle')
    expect(h.recorder.sent.filter(command => command.type === 'start')).toHaveLength(1)
  })
})

describe('SessionController toggle and manual sessions', () => {
  it('ends a toggle session on the next press', async () => {
    const h = build({ settings: { triggerMode: 'toggle' } })
    await recording(h)
    // Nothing is polled in toggle mode.
    expect(h.hotkey.waitForRelease).not.toHaveBeenCalled()
    h.session.handleHotkeyPress()
    await flush()
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'stop', sessionId: 1 })
    h.session.handleRecordingResult({ sessionId: 1, ok: true, wav, durationSeconds: 1 })
    await flush()
    expect(h.session.snapshot.outcome).toMatchObject({ kind: 'inserted', chars: 11 })
  })

  it('ends a tray-started session on the next hotkey press', async () => {
    const h = build()
    await recording(h, 'manual')
    expect(h.hotkey.waitForRelease).not.toHaveBeenCalled()
    h.session.handleHotkeyPress()
    await flush()
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'stop', sessionId: 1 })
  })

  it('ends a toggle session started from the tray on the next press too', async () => {
    const h = build({ settings: { triggerMode: 'toggle' } })
    await recording(h, 'manual')
    h.session.handleHotkeyPress()
    await flush()
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'stop', sessionId: 1 })
  })

  it('cancels a toggle session when Escape goes down', async () => {
    let escape = false
    const h = build({ settings: { triggerMode: 'toggle' }, isEscapeDown: () => escape })
    await recording(h, 'manual')
    escape = true
    await vi.advanceTimersByTimeAsync(100)
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'cancel', sessionId: 1 })
    // The overlay answers the cancel command the way the recorder contract promises.
    h.session.handleRecordingResult({ sessionId: 1, ok: false, error: 'cancelled' })
    await flush()
    expect(h.session.snapshot).toMatchObject({ phase: 'idle', outcome: { kind: 'cancelled', code: 'cancelled' } })
    // The watcher stops with the session: a later Escape sends nothing.
    await vi.advanceTimersByTimeAsync(100)
    expect(h.recorder.sent.filter(command => command.type === 'cancel')).toHaveLength(1)
  })

  it('finalizes as soon as capture begins when a stop was requested during starting', async () => {
    const h = build()
    const started = h.session.start('manual')
    await h.session.stop()
    expect(h.recorder.sent).toHaveLength(1)
    h.session.handleRecordingStarted(1)
    expect(await started).toEqual({ ok: true, sessionId: 1 })
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'stop', sessionId: 1 })
    h.session.handleRecordingResult({ sessionId: 1, ok: true, wav, durationSeconds: 1 })
    await flush()
    expect(h.session.snapshot.phase).toBe('idle')
  })
})

describe('SessionController start failures', () => {
  it('fails with startTimeout when the overlay never reports capture', async () => {
    const h = build()
    const started = h.session.start('hotkey')
    await vi.advanceTimersByTimeAsync(RECORDER_START_BUDGET_MS - 1)
    expect(h.session.snapshot.phase).toBe('starting')
    await vi.advanceTimersByTimeAsync(1)
    expect(await started).toMatchObject({ ok: false, sessionId: 1, code: 'startTimeout' })
    expect(h.session.snapshot).toMatchObject({
      phase: 'idle', outcome: { kind: 'failed', code: 'startTimeout' },
    })
    // A capture that starts late is torn down.
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'cancel', sessionId: 1 })
    expect(h.overlay.hide).toHaveBeenCalledWith(OVERLAY_LINGER_MS.failed)
  })

  it('maps recorder failures to actionable messages', async () => {
    const cases: readonly (readonly [Parameters<typeof recorderErrorToMessage>[0], SessionOutcome['code']])[] = [
      ['permission', 'micPermission'],
      ['unavailable', 'micUnavailable'],
      ['deviceMissing', 'deviceMissing'],
      ['busy', 'micUnavailable'],
      ['startTimeout', 'startTimeout'],
    ]
    for (const [error, code] of cases) {
      const h = build()
      const started = h.session.start('hotkey')
      h.session.handleRecordingResult({ sessionId: 1, ok: false, error })
      expect(await started, error).toMatchObject({ ok: false, code })
      expect(h.session.snapshot.outcome, error).toMatchObject({ kind: 'failed', code })
      expect(h.session.snapshot.phase).toBe('idle')
      expect(h.recorder.sent.at(-1), error).toEqual({ type: 'cancel', sessionId: 1 })
    }
    expect(recorderErrorToMessage('cancelled')).toBe('cancelled')
    expect(recorderErrorToMessage('empty')).toBe('empty')
  })

  it('fails at once when no overlay can take the command', async () => {
    const h = build()
    h.recorder.send.mockReturnValue(false)
    expect(await h.session.start('hotkey')).toMatchObject({ ok: false, code: 'recorderFailed' })
    expect(h.session.snapshot.outcome).toMatchObject({ kind: 'failed', code: 'recorderFailed' })
    expect(h.overlay.hide).toHaveBeenCalledWith(OVERLAY_LINGER_MS.failed)
  })

  it('refuses to start on an unsupported platform and says so', async () => {
    const h = build({ supportedPlatform: false })
    expect(await h.session.start('hotkey')).toEqual({ ok: false, sessionId: 0, code: 'unsupportedPlatform' })
    expect(h.session.snapshot).toMatchObject({ phase: 'idle', outcome: { kind: 'failed', code: 'unsupportedPlatform' } })
    expect(h.overlay.show).toHaveBeenCalledTimes(1)
    expect(h.recorder.send).not.toHaveBeenCalled()
  })

  it('cancels a session whose capture has not started yet', async () => {
    const h = build()
    const started = h.session.start('hotkey')
    await h.session.cancel()
    expect(await started).toEqual({ ok: false, sessionId: 1, code: 'cancelled' })
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'cancel', sessionId: 1 })
    expect(h.session.snapshot.outcome).toEqual({ kind: 'cancelled', code: 'cancelled' })
    // A late capture report for that session is ignored.
    h.session.handleRecordingStarted(1)
    expect(h.session.snapshot.phase).toBe('idle')
  })

  it('lets a new session start right after a failed one', async () => {
    const h = build()
    h.recorder.send.mockReturnValue(false)
    await h.session.start('hotkey')
    h.recorder.send.mockReturnValue(true)
    await recording(h)
    expect(h.session.snapshot).toMatchObject({ phase: 'recording', sessionId: 2 })
  })
})

describe('SessionController result handling', () => {
  const finish = async (h: Harness, result: Parameters<SessionController['handleRecordingResult']>[0]): Promise<void> => {
    h.release('released')
    await flush()
    h.session.handleRecordingResult(result)
    await flush()
  }

  it('maps engine failures to user-facing codes and keeps the raw message', async () => {
    const cases: readonly (readonly [unknown, SessionOutcome['code']])[] = [
      [new EngineError('model file is missing', 'missingModel', 'unavailable'), 'engineUnavailable'],
      [new EngineError('server exited', 'exited', 'startup'), 'engineFailed'],
      [new Error('ASR HTTP 500'), 'requestFailed'],
    ]
    for (const [failure, code] of cases) {
      const h = build()
      vi.mocked(h.engine.transcribe).mockRejectedValueOnce(failure)
      await recording(h)
      await finish(h, { sessionId: 1, ok: true, wav, durationSeconds: 1 })
      expect(h.session.snapshot.outcome, code).toMatchObject({ kind: 'failed', code })
      expect(h.inject).not.toHaveBeenCalled()
      expect(h.overlay.hide).toHaveBeenCalledWith(OVERLAY_LINGER_MS.failed)
    }
    expect(sessionFailureCode('x')).toBe('requestFailed')
  })

  it('ends with empty when nothing was recognized, without typing', async () => {
    const h = build()
    vi.mocked(h.engine.transcribe).mockResolvedValueOnce({ text: '   ', inferenceSeconds: 0, durationSeconds: 1 })
    await recording(h)
    await finish(h, { sessionId: 1, ok: true, wav, durationSeconds: 1 })
    expect(h.session.snapshot.outcome).toEqual({ kind: 'empty', code: 'empty' })
    expect(h.inject).not.toHaveBeenCalled()
    expect(h.session.lastTranscript).toBeUndefined()
    expect(h.phases).toEqual(['starting', 'recording', 'finalizing', 'transcribing', 'idle'])
  })

  it('passes injector outcomes through unchanged', async () => {
    const focusChanged: SessionOutcome = { kind: 'copied', code: 'focusChanged', text: 'hello world' }
    const h = build({ injectResult: focusChanged })
    await recording(h)
    await finish(h, { sessionId: 1, ok: true, wav, durationSeconds: 1 })
    expect(h.session.snapshot.outcome).toEqual(focusChanged)
    expect(h.session.lastTranscript).toBe('hello world')
  })

  it('turns a recorder error after the stop into a failure and an empty recording into empty', async () => {
    const failed = build()
    await recording(failed)
    await finish(failed, { sessionId: 1, ok: false, error: 'unavailable' })
    expect(failed.session.snapshot.outcome).toMatchObject({ kind: 'failed', code: 'micUnavailable' })

    const empty = build()
    await recording(empty)
    await finish(empty, { sessionId: 1, ok: false, error: 'empty' })
    expect(empty.session.snapshot.outcome).toEqual({ kind: 'empty', code: 'empty' })
  })

  it('fails when the recorder never answers the stop, and tears it down', async () => {
    const h = build()
    await recording(h)
    h.release('released')
    await flush()
    await vi.advanceTimersByTimeAsync(RECORDER_STOP_BUDGET_MS)
    await flush()
    expect(h.session.snapshot).toMatchObject({
      phase: 'idle', outcome: { kind: 'failed', code: 'recorderFailed', message: expect.stringContaining('did not answer') },
    })
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'cancel', sessionId: 1 })
    expect(h.engine.transcribe).not.toHaveBeenCalled()
  })

  it('ignores stale session ids and unsolicited results', async () => {
    const h = build()
    await recording(h)
    // A result for a session that never existed, and one delivered before any stop.
    h.session.handleRecordingResult({ sessionId: 7, ok: true, wav, durationSeconds: 1 })
    h.session.handleRecordingResult({ sessionId: 1, ok: true, wav, durationSeconds: 1 })
    expect(h.session.snapshot.phase).toBe('recording')
    h.session.handleRecordingStarted(1)
    h.session.handleRecordingStarted(99)
    expect(h.phases).toEqual(['starting', 'recording'])

    h.release('released')
    await flush()
    h.session.handleRecordingResult({ sessionId: 1, ok: true, wav, durationSeconds: 1 })
    await flush()
    // The session is over: its id is now stale.
    h.session.handleRecordingStarted(1)
    h.session.handleRecordingResult({ sessionId: 1, ok: true, wav, durationSeconds: 1 })
    expect(h.session.snapshot.phase).toBe('idle')
    expect(h.engine.transcribe).toHaveBeenCalledTimes(1)
  })
})

describe('SessionController re-insertion and shutdown', () => {
  it('re-inserts the last transcript into the current foreground window and announces it', async () => {
    const h = build()
    await recording(h)
    h.release('released')
    await flush()
    h.session.handleRecordingResult({ sessionId: 1, ok: true, wav, durationSeconds: 1 })
    await flush()
    h.overlay.show.mockClear()
    expect(await h.session.reinsert()).toEqual({ kind: 'inserted', code: 'inserted', chars: 11 })
    expect(h.inject).toHaveBeenLastCalledWith('hello world', anchor, h.settings)
    expect(h.overlay.show).toHaveBeenCalledTimes(1)
    expect(h.session.snapshot.outcome).toMatchObject({ kind: 'inserted', chars: 11 })
  })

  it('has nothing to re-insert before a transcript exists or while a session runs', async () => {
    const h = build()
    expect(await h.session.reinsert()).toBeUndefined()
    await recording(h)
    expect(await h.session.reinsert()).toBeUndefined()
  })

  it('types arbitrary text for the settings window test', async () => {
    const h = build()
    expect(await h.session.injectText('试一试')).toEqual({ kind: 'inserted', code: 'inserted', chars: 3 })
    expect(h.inject).toHaveBeenCalledWith('试一试', anchor, h.settings)
  })

  it('releases pending waits on dispose and stops publishing', async () => {
    const h = build()
    const started = h.session.start('hotkey')
    h.session.dispose()
    expect(await started).toMatchObject({ ok: false, code: 'cancelled' })
    expect(h.recorder.sent.at(-1)).toEqual({ type: 'cancel', sessionId: 1 })
    expect(h.phases).toEqual(['starting'])
    expect(await h.session.start('hotkey')).toMatchObject({ ok: false, code: 'busy' })
  })
})
