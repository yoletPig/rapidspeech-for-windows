/** Dictation session state machine: starting → recording → finalizing → transcribing → injecting → idle. */
import type { RecorderCommand, RecorderError, RecorderOptions, RecorderResult } from '../../shared/recorder.js'
import type {
  SessionMessageCode, SessionOutcome, SessionPhase, SessionSnapshot, SessionStartResult,
} from '../../shared/session.js'
import type { AppSettings } from '../../shared/settings.js'
import { EngineError, type Transcript } from '../engine/lifecycle.js'
import type { InsertSettings, WindowAnchor } from '../inject/textInjector.js'
import type { BigHandle } from '../native/win32.js'

/** Budget for the overlay to open the microphone before the session fails. */
export const RECORDER_START_BUDGET_MS = 5000
/** Budget for the overlay to deliver the recording after a stop or a cancel. */
export const RECORDER_STOP_BUDGET_MS = 5000

/** How long the overlay stays up after a session ended: briefly for a result, long enough to read a problem. */
export const OVERLAY_LINGER_MS: Readonly<Record<SessionOutcome['kind'], number>> = {
  inserted: 900,
  copied: 900,
  empty: 2000,
  cancelled: 2000,
  failed: 3000,
  busy: 2000,
}

/** What started the session; it decides how the session ends. */
export type SessionTrigger = 'hotkey' | 'manual'

/** The engine surface a session uses. */
export interface SessionEngine {
  /** Prepares the engine in the background; resolves false when it cannot become ready. */
  prepare(): Promise<boolean>
  transcribe(wav: Uint8Array, signal?: AbortSignal | undefined): Promise<Transcript>
}

/** Delivers commands to the overlay window that owns the microphone. */
export interface RecorderPort {
  /** False when no live overlay renderer can take the command. */
  send(command: RecorderCommand): boolean
}

/** Drives the overlay window without taking the focus away from the target application. */
export interface OverlayController {
  /** Shows the overlay and cancels a pending hide. */
  show(): void
  /** Hides the overlay after `delayMs`. */
  hide(delayMs: number): void
}

/** The hotkey surface a hold-mode session uses. */
export interface HoldWatcher {
  /** Resolves once the hotkey's main key is released, or `cancelled` on Escape or abort. */
  waitForRelease(signal?: AbortSignal | undefined): Promise<'released' | 'cancelled'>
}

export interface SessionDeps {
  /** Reads the settings a new session is built from. */
  readonly settings: () => AppSettings
  readonly engine: SessionEngine
  readonly recorder: RecorderPort
  readonly overlay: OverlayController
  readonly hotkey: HoldWatcher
  /** Types the transcript into the anchor window. */
  readonly inject: (text: string, anchor: WindowAnchor, settings: InsertSettings) => Promise<SessionOutcome>
  /** Window with the keyboard focus, recorded at session start as the paste target. */
  readonly foregroundWindow: () => BigHandle | undefined
  /** Escape is the universal way out of a recording for modes without a release poll. */
  readonly isEscapeDown?: (() => boolean) | undefined
  /** False on platforms without Win32; sessions are refused there. */
  readonly supportedPlatform: boolean
  readonly log?: ((line: string) => void) | undefined
}

/** Everything one session froze at its start. */
interface ActiveSession {
  readonly id: number
  readonly trigger: SessionTrigger
  readonly settings: AppSettings
  readonly anchor: BigHandle | undefined
}

type StartOutcome = 'started' | 'failed' | 'cancelled' | 'timeout' | 'undeliverable'

/**
 * Map a recorder failure to the message shown to the user.
 * @param error - failure reported by the overlay.
 * @returns the session message code.
 */
export function recorderErrorToMessage(error: RecorderError): SessionMessageCode {
  switch (error) {
    case 'permission': return 'micPermission'
    case 'unavailable': return 'micUnavailable'
    case 'busy': return 'micUnavailable'
    case 'deviceMissing': return 'deviceMissing'
    case 'startTimeout': return 'startTimeout'
    case 'cancelled': return 'cancelled'
    case 'empty': return 'empty'
    default: return 'recorderFailed'
  }
}

function recorderOutcome(result: Extract<RecorderResult, { ok: false }>): SessionOutcome {
  const code = recorderErrorToMessage(result.error)
  if (code === 'empty') return { kind: 'empty', code }
  if (code === 'cancelled') return { kind: 'cancelled', code }
  return { kind: 'failed', code, ...(result.message !== undefined ? { message: result.message } : {}) }
}

/**
 * Map an engine failure to the message shown to the user.
 * @param error - whatever `transcribe` threw.
 * @returns `engineUnavailable` when assets are missing, `engineFailed` when it could not start, else `requestFailed`.
 */
export function sessionFailureCode(error: unknown): SessionMessageCode {
  if (error instanceof EngineError) {
    if (error.reason === 'unavailable') return 'engineUnavailable'
    if (error.reason === 'startup') return 'engineFailed'
  }
  return 'requestFailed'
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function recorderOptions(settings: AppSettings): RecorderOptions {
  return {
    deviceId: settings.inputDeviceId,
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseSuppression,
    startTimeoutMs: RECORDER_START_BUDGET_MS,
  }
}

/**
 * Runs one dictation at a time and publishes every transition. Electron objects stay
 * behind the injected ports, so the whole machine is testable with fakes.
 */
export class SessionController {
  private readonly deps: SessionDeps
  private readonly listeners = new Set<(snapshot: SessionSnapshot) => void>()
  private sessionId = 0
  private phase: SessionPhase = 'idle'
  private recordingStartedAt: number | undefined
  private outcome: SessionOutcome | undefined
  private session: ActiveSession | undefined
  private lastTranscriptValue: string | undefined
  private startTimer: ReturnType<typeof setTimeout> | undefined
  private maxTimer: ReturnType<typeof setTimeout> | undefined
  private escapeTimer: ReturnType<typeof setInterval> | undefined
  private releaseAbort: AbortController | undefined
  private startWaiter: ((outcome: StartOutcome) => void) | undefined
  private resultWaiter: ((result: RecorderResult | undefined) => void) | undefined
  /** A stop requested before capture began; it finalizes the session the moment recording starts. */
  private stopWhenStarted = false
  private disposed = false

  constructor(deps: SessionDeps) {
    this.deps = deps
  }

  /** Current state, as broadcast to the overlay and the tray. */
  get snapshot(): SessionSnapshot {
    return {
      phase: this.phase,
      sessionId: this.sessionId,
      ...(this.recordingStartedAt !== undefined ? { recordingStartedAt: this.recordingStartedAt } : {}),
      ...(this.outcome !== undefined ? { outcome: this.outcome } : {}),
    }
  }

  /** Transcript of the last session that produced text, for the tray's re-insert action. */
  get lastTranscript(): string | undefined {
    return this.lastTranscriptValue
  }

  /**
   * Register a listener notified on every transition.
   * @param listener - receives the new snapshot.
   * @returns a function that unsubscribes.
   */
  subscribe(listener: (snapshot: SessionSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Start a session.
   * @param trigger - `hotkey` sessions end on release or on the next press; `manual` ones on the next hotkey press or an explicit stop.
   * @returns whether capture began; a refusal carries its reason.
   */
  async start(trigger: SessionTrigger): Promise<SessionStartResult> {
    // One session at a time: a second request is refused, never queued.
    if (this.disposed || this.phase !== 'idle') return { ok: false, sessionId: this.sessionId, code: 'busy' }
    if (!this.deps.supportedPlatform) {
      // Refusals are announced, never silent.
      this.announce({ kind: 'failed', code: 'unsupportedPlatform' })
      return { ok: false, sessionId: this.sessionId, code: 'unsupportedPlatform' }
    }
    const id = ++this.sessionId
    const settings = { ...this.deps.settings() }
    this.session = { id, trigger, settings, anchor: this.deps.foregroundWindow() }
    this.outcome = undefined
    this.recordingStartedAt = undefined
    this.stopWhenStarted = false
    this.setPhase('starting')
    this.deps.overlay.show()
    // The model loads while the user speaks; `prepare` publishes its own failures and never throws.
    void this.deps.engine.prepare().catch(() => false)

    const startOutcome = await this.awaitRecordingStart(id)
    if (startOutcome === 'timeout' || startOutcome === 'undeliverable') {
      const failure: SessionOutcome = startOutcome === 'timeout'
        ? { kind: 'failed', code: 'startTimeout', message: `The recorder did not start within ${RECORDER_START_BUDGET_MS} ms` }
        : { kind: 'failed', code: 'recorderFailed', message: 'The overlay window is not available to record' }
      await this.abortStart(id, failure)
    }
    if (startOutcome !== 'started') {
      const ended = this.endedOutcome()
      return {
        ok: false, sessionId: id, code: startOutcome === 'cancelled' ? 'cancelled' : (ended?.code ?? 'recorderFailed'),
        ...(startOutcome !== 'cancelled' && ended?.message !== undefined ? { message: ended.message } : {}),
      }
    }
    // Capture is live: the end triggers own the session from here. A stop requested during the
    // start may already have moved the phase on, which is why only the session identity is checked.
    if (this.session?.id !== id) return { ok: false, sessionId: id, code: this.endedOutcome()?.code ?? 'cancelled' }
    void this.awaitEnd(id)
    return { ok: true, sessionId: id }
  }

  /**
   * Route one press of the global hotkey.
   * @returns when the press started a session, its result.
   */
  async handleHotkeyPress(): Promise<SessionStartResult | undefined> {
    if (this.phase === 'idle') return await this.start('hotkey')
    const session = this.session
    // A hotkey-started hold session ends on release, which is polled; every other session ends on the next press.
    if (session !== undefined && (session.trigger !== 'hotkey' || session.settings.triggerMode !== 'hold')) {
      if (this.phase === 'starting') {
        this.stopWhenStarted = true
      } else if (this.phase === 'recording') {
        await this.stop()
      }
    }
    // While a recording is being finalized the press is ignored.
    return undefined
  }

  /** Finalize the recording and type the transcript. */
  async stop(): Promise<void> {
    if (this.phase === 'starting') {
      this.stopWhenStarted = true
      return
    }
    if (this.phase !== 'recording' || this.session === undefined) return
    const id = this.sessionId
    this.clearEndTriggers()
    this.setPhase('finalizing')
    const result = await this.awaitRecordingResult({ type: 'stop', sessionId: id })
    if (!this.isCurrent(id, 'finalizing')) return
    if (result === undefined) {
      // The recorder never answered: make sure a live capture is torn down before the next session.
      this.deps.recorder.send({ type: 'cancel', sessionId: id })
      await this.finish(id, {
        kind: 'failed', code: 'recorderFailed', message: `The recorder did not answer within ${RECORDER_STOP_BUDGET_MS} ms`,
      })
      return
    }
    if (!result.ok) {
      await this.finish(id, recorderOutcome(result))
      return
    }
    await this.deliver(id, result.wav)
  }

  /** Abandon the recording without transcribing it. */
  async cancel(): Promise<void> {
    if (this.phase !== 'recording' && this.phase !== 'starting') return
    const id = this.sessionId
    this.clearEndTriggers()
    this.stopWhenStarted = false
    const outcome: SessionOutcome = { kind: 'cancelled', code: 'cancelled' }
    if (this.phase === 'starting') {
      // Nothing to wait for: the cancel command tears down a capture that may still be starting.
      this.startWaiter?.('cancelled')
      this.deps.recorder.send({ type: 'cancel', sessionId: id })
      await this.finish(id, outcome)
      return
    }
    this.setPhase('finalizing')
    // The overlay answers a cancel with `cancelled`; the wait keeps a new session from colliding with the teardown.
    await this.awaitRecordingResult({ type: 'cancel', sessionId: id })
    await this.finish(id, outcome)
  }

  /** Called by the IPC layer when the overlay's microphone is live; stale ids are ignored. */
  handleRecordingStarted(sessionId: number): void {
    if (sessionId !== this.sessionId || this.phase !== 'starting') return
    this.recordingStartedAt = Date.now()
    this.setPhase('recording')
    this.resolveStart('started')
    this.armMaxDuration()
    if (this.stopWhenStarted) {
      this.stopWhenStarted = false
      void this.stop()
    }
  }

  /** Called by the IPC layer with the overlay's reply to a stop or a cancel; stale ids are ignored. */
  handleRecordingResult(result: RecorderResult): void {
    if (result.sessionId !== this.sessionId) return
    if (this.resultWaiter !== undefined) {
      this.resultWaiter(result)
      return
    }
    // A reply while capture is still starting is the recorder giving up.
    if (this.phase === 'starting' && !result.ok) {
      this.resolveStart('failed')
      void this.abortStart(this.sessionId, recorderOutcome(result))
    }
  }

  /**
   * Type the last transcript again into whatever window has focus now.
   * @returns the outcome, or undefined when there is nothing to re-insert or a session is running.
   */
  async reinsert(): Promise<SessionOutcome | undefined> {
    const text = this.lastTranscriptValue
    if (text === undefined || this.phase !== 'idle') return undefined
    const outcome = await this.deps.inject(text, this.deps.foregroundWindow(), this.deps.settings())
    this.announce(outcome)
    return outcome
  }

  /**
   * Type arbitrary text into the foreground window, for the settings window's test button.
   * @param text - text to deliver.
   * @returns the outcome.
   */
  async injectText(text: string): Promise<SessionOutcome> {
    return await this.deps.inject(text, this.deps.foregroundWindow(), this.deps.settings())
  }

  /** Release every waiter and stop the machine; nothing is published afterwards. */
  dispose(): void {
    this.disposed = true
    this.clearEndTriggers()
    if (this.phase !== 'idle') this.deps.recorder.send({ type: 'cancel', sessionId: this.sessionId })
    this.resolveStart('cancelled')
    if (this.resultWaiter !== undefined) {
      const waiter = this.resultWaiter
      this.resultWaiter = undefined
      waiter(undefined)
    }
    this.session = undefined
    this.phase = 'idle'
    this.listeners.clear()
  }

  // ---- internals ---------------------------------------------------------------------

  /** Read the last outcome; a method call keeps the type checker from assuming it is still the `undefined` a new session set. */
  private endedOutcome(): SessionOutcome | undefined {
    return this.outcome
  }

  private isCurrent(id: number, phase: SessionPhase): boolean {
    return this.session?.id === id && this.phase === phase
  }

  private publish(): void {
    const snapshot = this.snapshot
    for (const listener of [...this.listeners]) listener(snapshot)
  }

  private setPhase(phase: SessionPhase): void {
    this.phase = phase
    this.publish()
  }

  /** End a refused or standalone action with a visible notice. */
  private announce(outcome: SessionOutcome): void {
    this.outcome = outcome
    this.setPhase('idle')
    this.deps.overlay.show()
    this.deps.overlay.hide(OVERLAY_LINGER_MS[outcome.kind])
  }

  private finish(id: number, outcome: SessionOutcome): void {
    if (this.session?.id !== id) return
    this.clearEndTriggers()
    this.outcome = outcome
    this.session = undefined
    this.setPhase('idle')
    this.deps.overlay.hide(OVERLAY_LINGER_MS[outcome.kind])
  }

  private async deliver(id: number, wav: Uint8Array): Promise<void> {
    const session = this.session
    if (session === undefined || session.id !== id) return
    this.setPhase('transcribing')
    let text: string
    try {
      text = (await this.deps.engine.transcribe(wav)).text
    } catch (error) {
      this.deps.log?.(`transcription failed: ${describe(error)}`)
      await this.finish(id, { kind: 'failed', code: sessionFailureCode(error), message: describe(error) })
      return
    }
    if (this.session?.id !== id || this.phase !== 'transcribing') return
    // Empty audio or empty text ends the session with a notice; nothing is typed.
    if (text.trim() === '') {
      await this.finish(id, { kind: 'empty', code: 'empty' })
      return
    }
    this.lastTranscriptValue = text
    this.setPhase('injecting')
    const outcome = await this.deps.inject(text, session.anchor, session.settings)
    await this.finish(id, outcome)
  }

  /** Wait for the end trigger: key release in hold mode, a later press otherwise. */
  private async awaitEnd(id: number): Promise<void> {
    const session = this.session
    if (session === undefined || session.id !== id || this.phase !== 'recording') return
    if (session.trigger !== 'hotkey' || session.settings.triggerMode !== 'hold') {
      // Toggle and manual sessions end on the next press or an explicit stop; Escape is watched.
      this.armEscapeWatch()
      return
    }
    // RegisterHotKey reports presses only; the release is polled.
    this.releaseAbort = new AbortController()
    const end = await this.deps.hotkey.waitForRelease(this.releaseAbort.signal)
    if (!this.isCurrent(id, 'recording')) return
    if (end === 'cancelled') await this.cancel()
    else await this.stop()
  }

  /** Poll Escape for the modes whose end trigger is a key press rather than a release. */
  private armEscapeWatch(): void {
    const isEscapeDown = this.deps.isEscapeDown
    if (isEscapeDown === undefined) return
    const id = this.sessionId
    this.escapeTimer = setInterval(() => {
      if (!this.isCurrent(id, 'recording') && this.phase !== 'starting') {
        clearInterval(this.escapeTimer); this.escapeTimer = undefined
        return
      }
      if (isEscapeDown()) {
        clearInterval(this.escapeTimer); this.escapeTimer = undefined
        void this.cancel()
      }
    }, 20)
  }

  private armMaxDuration(): void {
    const settings = this.session?.settings
    if (settings === undefined) return
    this.maxTimer = setTimeout(() => { void this.stop() }, settings.maxDurationSeconds * 1000)
  }

  private clearEndTriggers(): void {
    clearTimeout(this.maxTimer)
    this.maxTimer = undefined
    clearInterval(this.escapeTimer)
    this.escapeTimer = undefined
    this.releaseAbort?.abort()
    this.releaseAbort = undefined
  }

  /** Send the start command and wait for `handleRecordingStarted` within the start budget. */
  private awaitRecordingStart(id: number): Promise<StartOutcome> {
    return new Promise<StartOutcome>((resolve) => {
      const settle = (outcome: StartOutcome): void => {
        clearTimeout(this.startTimer)
        this.startTimer = undefined
        this.startWaiter = undefined
        resolve(outcome)
      }
      this.startTimer = setTimeout(() => { settle('timeout') }, RECORDER_START_BUDGET_MS)
      this.startWaiter = settle
      const settings = this.session?.settings
      if (settings === undefined || !this.deps.recorder.send({ type: 'start', sessionId: id, options: recorderOptions(settings) })) {
        settle('undeliverable')
      }
    })
  }

  private resolveStart(outcome: StartOutcome): void {
    clearTimeout(this.startTimer)
    this.startTimer = undefined
    const waiter = this.startWaiter
    this.startWaiter = undefined
    waiter?.(outcome)
  }

  /** Send a stop or cancel command and wait for `handleRecordingResult` within the stop budget. */
  private awaitRecordingResult(command: RecorderCommand): Promise<RecorderResult | undefined> {
    return new Promise<RecorderResult | undefined>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = (result: RecorderResult | undefined): void => {
        clearTimeout(timer)
        this.resultWaiter = undefined
        resolve(result)
      }
      timer = setTimeout(() => { settle(undefined) }, RECORDER_STOP_BUDGET_MS)
      this.resultWaiter = settle
      if (!this.deps.recorder.send(command)) settle(undefined)
    })
  }

  /** End a session whose capture never started; the cancel tears down a late capture. */
  private async abortStart(id: number, outcome: SessionOutcome): Promise<void> {
    if (this.session?.id !== id || this.phase !== 'starting') return
    this.deps.recorder.send({ type: 'cancel', sessionId: id })
    await this.finish(id, outcome)
  }
}
