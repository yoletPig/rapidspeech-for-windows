/**
 * Drives the recorder from the main process's commands and reports back. Exactly one
 * session runs at a time; stale, duplicate, and overlapping commands are sorted out
 * here so the recorder only ever sees a clean start → stop sequence, and every session
 * ends with exactly one `recording:result`.
 *
 * This module touches no DOM, so its behaviour is covered by tests in Node.
 */
import type { RecorderCommand, RecorderOptions, RecorderResult } from '../../../shared/recorder.js'
import { failureOf, type RecorderFailureLike } from './failures.js'

/** What the controller needs from the recorder; the real `Recorder` satisfies it. */
export interface RecorderPort {
  start(options: RecorderOptions, sessionId: number): Promise<void>
  stop(): Promise<{ readonly wav: Uint8Array; readonly durationSeconds: number }>
  cancel(): Promise<void>
}

/** Where the controller reports to the main process. */
export interface ControllerSink {
  started(sessionId: number): Promise<void>
  result(result: RecorderResult): Promise<void>
}

export interface ControllerOptions {
  /** Highest session id seen before this controller existed. */
  readonly initialSessionId?: number | undefined
  /** Receives IPC failures; the default logs to the console. */
  readonly onError?: ((error: unknown) => void) | undefined
}

/** What to do with an incoming command. */
export type CommandDecision = 'start' | 'finish' | 'busy' | 'ignore'

/**
 * Decide how a command relates to the running session.
 * @param lastSeenSessionId - highest session id this window has handled.
 * @param activeSessionId - the session currently starting, recording, or finishing.
 * @param command - the incoming command.
 * @returns the action to take; `busy` only applies to a start that overlaps another
 * session, and `ignore` covers stale ids, duplicate starts, and stops of finished sessions.
 */
export function decideCommand(lastSeenSessionId: number, activeSessionId: number | undefined,
  command: RecorderCommand): CommandDecision {
  const { sessionId } = command
  // The running session always owns its own stop, even when a newer id was already
  // refused as busy: ignoring it would leave the microphone recording forever.
  if (activeSessionId === sessionId) return command.type === 'start' ? 'ignore' : 'finish'
  // A lower id belongs to a session that already ended or was refused.
  if (sessionId < lastSeenSessionId) return 'ignore'
  if (activeSessionId === undefined) return command.type === 'start' ? 'start' : 'ignore'
  return command.type === 'start' ? 'busy' : 'ignore'
}

export class RecorderController {
  private activeSessionId: number | undefined
  private lastSeenSessionId: number
  /** True while `recorder.start()` is in flight, so stops are deferred instead of dropped. */
  private starting = false
  /** True while a result for the active session is being produced. */
  private finishing = false
  /** A stop or cancel that arrived during the start; it runs once the start settles. */
  private followUp: 'stop' | 'cancel' | undefined
  /** Teardown still in progress after a session ended; a new start waits for it. */
  private settling: Promise<void> | undefined
  private readonly onError: (error: unknown) => void

  constructor(private readonly recorder: RecorderPort, private readonly sink: ControllerSink,
    options: ControllerOptions = {}) {
    this.lastSeenSessionId = options.initialSessionId ?? 0
    this.onError = options.onError ?? ((error: unknown) => { console.error('recorder controller', error) })
  }

  /** The session currently starting, recording, or finishing, if any. */
  get active(): number | undefined {
    return this.activeSessionId
  }

  /**
   * Apply one command from the main process. Never rejects.
   * @param command - the command to apply.
   * @returns once the command has been handled; a start resolves after `recording:started`.
   */
  handle(command: RecorderCommand): Promise<void> {
    const sessionId = command.sessionId
    const decision = decideCommand(this.lastSeenSessionId, this.activeSessionId, command)
    if (command.type === 'start') {
      if (decision === 'ignore') return Promise.resolve()
      if (decision === 'busy') {
        this.lastSeenSessionId = Math.max(this.lastSeenSessionId, sessionId)
        return this.report({
          sessionId, ok: false, error: 'busy', message: 'Another recording is in progress',
        })
      }
      this.lastSeenSessionId = sessionId
      // Claim the session synchronously so a stop that arrives while a previous
      // teardown finishes is deferred, not dropped.
      this.activeSessionId = sessionId
      this.starting = true
      this.followUp = undefined
      return this.runStart(command.options, sessionId)
    }
    if (decision !== 'finish') return Promise.resolve()
    this.lastSeenSessionId = Math.max(this.lastSeenSessionId, sessionId)
    // True while `recorder.start()` is in flight, so the stop is deferred instead of dropped.
    if (this.starting) { this.followUp = command.type; return Promise.resolve() }
    if (this.finishing) return Promise.resolve()
    return this.runFinish(sessionId, command.type)
  }

  /**
   * The recorder reports that the microphone died during the active session. The
   * session is ended with a failure and the microphone is released.
   * @param sessionId - the session that was interrupted.
   * @param failure - why it ended.
   * @returns once the failure has been reported and the recorder is idle again.
   */
  interrupt(sessionId: number, failure: RecorderFailureLike): Promise<void> {
    if (this.activeSessionId !== sessionId || this.starting || this.finishing) return Promise.resolve()
    // The session is over the moment the failure is sent, so a follow-up session is not refused as busy.
    this.activeSessionId = undefined
    this.finishing = true
    const teardown = (async () => {
      try {
        await this.report(failedResult(sessionId, failure))
      } finally {
        await this.recorder.cancel().catch(error => { this.onError(error) })
        this.finishing = false
        this.settling = undefined
      }
    })()
    this.settling = teardown
    return teardown
  }

  private async runStart(options: RecorderOptions, sessionId: number): Promise<void> {
    // A previous session may still be releasing its microphone.
    if (this.settling !== undefined) await this.settling
    let failure: RecorderFailureLike | undefined
    try {
      await this.recorder.start(options, sessionId)
    } catch (error) {
      failure = failureOf(error)
    }
    this.starting = false
    if (failure !== undefined) {
      this.followUp = undefined
      this.activeSessionId = undefined
      await this.report(failedResult(sessionId, failure))
      return
    }
    await this.sink.started(sessionId).catch(error => { this.onError(error) })
    const followUp = this.followUp
    this.followUp = undefined
    if (followUp !== undefined && this.activeSessionId === sessionId && !this.finishing) {
      await this.runFinish(sessionId, followUp)
    }
  }

  private async runFinish(sessionId: number, kind: 'stop' | 'cancel'): Promise<void> {
    this.finishing = true
    const teardown = (async () => {
      try {
        if (kind === 'cancel') {
          await this.recorder.cancel().catch(error => { this.onError(error) })
          await this.report({ sessionId, ok: false, error: 'cancelled' })
        } else {
          let result: RecorderResult
          try {
            const recording = await this.recorder.stop()
            result = { sessionId, ok: true, wav: recording.wav, durationSeconds: recording.durationSeconds }
          } catch (error) {
            result = failedResult(sessionId, failureOf(error))
          }
          await this.report(result)
        }
      } finally {
        this.finishing = false
        this.activeSessionId = undefined
        this.followUp = undefined
        this.settling = undefined
      }
    })()
    this.settling = teardown
    return teardown
  }

  /** Send a result to the main process; an IPC failure is logged, never thrown. */
  private report(result: RecorderResult): Promise<void> {
    return this.sink.result(result).catch(error => { this.onError(error) })
  }
}

function failedResult(sessionId: number, failure: RecorderFailureLike): RecorderResult {
  return { sessionId, ok: false, error: failure.error, message: failure.message }
}
