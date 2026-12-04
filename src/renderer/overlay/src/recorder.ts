/**
 * Session recorder on top of `Microphone`: start, stop (resample to 16 kHz and encode a
 * WAV), cancel, and the optional window that keeps the microphone warm between sessions.
 */
import { TARGET_SAMPLE_RATE, resampledLength } from '../../src/dsp.js'
import type { RecorderOptions } from '../../../shared/recorder.js'
import { encodeWave } from '../../../shared/wav.js'
import { RecorderFailure } from './failures.js'
import { Microphone, type MicrophoneOptions } from './microphone.js'

/** Audio handed to the main process after a session. */
export interface RecordingResult {
  /** Canonical 16 kHz mono PCM16 WAV bytes. */
  readonly wav: Uint8Array<ArrayBuffer>
  /** Length of the recording in seconds. */
  readonly durationSeconds: number
}

/** Live notifications from the recorder. */
export interface RecorderHooks {
  /** RMS of the last window while a microphone is open, about every 50 ms. */
  readonly onLevel?: ((rms: number) => void) | undefined
  /**
   * The microphone died in the middle of a recording. The session is over; the caller
   * owes the main process one failed `recording:result` for `sessionId`.
   */
  readonly onInterrupted?: ((sessionId: number, failure: RecorderFailure) => void) | undefined
}

export type RecorderState = 'idle' | 'starting' | 'recording' | 'stopping'

/**
 * Resample mono samples to 16 kHz through an offline render, the same way the dsh host
 * does it: an `AudioBuffer` at the native rate is played into an `OfflineAudioContext`
 * whose rate is the target, so the browser's resampler does the work.
 * @param samples - mono samples at `sampleRate`, backed by a plain ArrayBuffer.
 * @param sampleRate - the native rate the samples were captured at.
 * @returns the encoded WAV and its duration.
 */
async function resampleToWav(samples: Float32Array<ArrayBuffer>, sampleRate: number): Promise<RecordingResult> {
  const buffer = new AudioBuffer({ length: samples.length, numberOfChannels: 1, sampleRate })
  buffer.copyToChannel(samples, 0)
  const offline = new OfflineAudioContext(1, resampledLength(samples.length, sampleRate), TARGET_SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = buffer
  source.connect(offline.destination)
  source.start(0)
  const rendered = await offline.startRendering()
  return { wav: encodeWave(rendered.getChannelData(0)), durationSeconds: rendered.length / TARGET_SAMPLE_RATE }
}

export class Recorder {
  private state: RecorderState = 'idle'
  private sessionId: number | undefined
  /** Lazily created and reused for as long as sessions keep the microphone warm. */
  private context: AudioContext | undefined
  private microphone: Microphone | undefined
  private warmTimer: ReturnType<typeof setTimeout> | undefined
  /** Set when the microphone or its processor died during the current session. */
  private interrupt: RecorderFailure | undefined
  private interruptReported = false
  private starting: Promise<void> | undefined

  /**
   * Seconds to keep the microphone open after a session so the next phrase starts
   * without the device spin-up; zero closes it at once. Mirrors the settings.
   */
  keepWarmSeconds = 0

  constructor(private readonly hooks: RecorderHooks = {}) {}

  /** Current state and the session it belongs to. */
  get current(): { readonly state: RecorderState; readonly sessionId: number | undefined } {
    return { state: this.state, sessionId: this.sessionId }
  }

  /**
   * Open (or reuse) the microphone and begin capturing for one session.
   * @param options - device, processing, and start budget resolved by the main process.
   * @param sessionId - the session this recording belongs to.
   * @returns once audio is being captured.
   * @throws a `RecorderFailure` naming the error kind; nothing is left open.
   */
  async start(options: RecorderOptions, sessionId: number): Promise<void> {
    if (this.state !== 'idle') throw new RecorderFailure('busy', 'A recording is already in progress')
    this.state = 'starting'
    this.sessionId = sessionId
    this.interrupt = undefined
    this.interruptReported = false
    const attempt = this.openSession(options)
    this.starting = attempt
    try {
      await attempt
      if (this.interrupt !== undefined) throw this.interrupt
      this.state = 'recording'
    } catch (error) {
      await this.release().catch(() => undefined)
      this.state = 'idle'
      this.sessionId = undefined
      throw error
    } finally {
      this.starting = undefined
    }
  }

  /**
   * Finish the session and return the audio, resampled and encoded.
   * A stop that arrives while the microphone is still starting waits for it first, so
   * the main process always receives exactly one result for the session.
   * @returns the WAV bytes and the duration.
   * @throws a `RecorderFailure` when the microphone failed or nothing was captured.
   */
  async stop(): Promise<RecordingResult> {
    if (this.state === 'starting') await this.starting
    const microphone = this.microphone
    if (this.state !== 'recording' || microphone === undefined) {
      throw new RecorderFailure('empty', 'No recording is in progress')
    }
    this.state = 'stopping'
    try {
      let samples: Float32Array<ArrayBuffer>
      try {
        samples = await microphone.requestSamples()
      } catch (error) {
        throw this.interrupt ?? error
      }
      if (this.interrupt !== undefined) throw this.interrupt
      microphone.setCapturing(false)
      if (samples.length === 0) throw new RecorderFailure('empty', 'No audio was captured')
      return await resampleToWav(samples, microphone.sampleRate)
    } finally {
      await this.finish()
    }
  }

  /**
   * Abandon the session and discard its audio.
   * A cancel that arrives while the microphone is still starting waits for it; when the
   * start fails, that failure is thrown so it can be reported instead of a cancellation.
   */
  async cancel(): Promise<void> {
    if (this.state === 'starting') await this.starting
    const microphone = this.microphone
    if (microphone !== undefined && (this.state === 'recording' || this.state === 'stopping')) {
      microphone.setCapturing(false)
      microphone.discard()
    }
    if (this.state === 'idle') return
    await this.finish()
  }

  /** Close the microphone and the context at once, whatever the keep-warm setting says. */
  async shutdown(): Promise<void> {
    await this.release()
  }

  private async openSession(options: RecorderOptions): Promise<void> {
    const wanted: MicrophoneOptions = {
      deviceId: options.deviceId,
      echoCancellation: options.echoCancellation,
      noiseSuppression: options.noiseSuppression,
    }
    const warm = this.microphone
    const context = this.context
    const reusable = warm !== undefined && context !== undefined && context.state === 'running' && warm.matches(wanted)
    if (reusable) {
      this.clearWarmTimer()
    } else {
      await this.release()
      this.context = createContext()
      this.microphone = await Microphone.open(wanted, {
        onLevel: this.hooks.onLevel,
        onEnded: this.handleEnded,
        onProcessorError: this.handleProcessorError,
      }, { context: this.context, timeoutMs: options.startTimeoutMs })
    }
    const microphone = this.microphone
    if (microphone === undefined) throw new RecorderFailure('unavailable', 'The microphone did not open')
    microphone.discard()
    microphone.setCapturing(true)
  }

  /** End the session, then keep the microphone warm or close everything. */
  private async finish(): Promise<void> {
    const microphone = this.microphone
    const keep = this.keepWarmSeconds > 0 && microphone !== undefined && microphone.alive
      && this.interrupt === undefined && this.context?.state === 'running'
    this.state = 'idle'
    this.sessionId = undefined
    if (keep) {
      microphone.setCapturing(false)
      this.armWarmTimer()
    } else {
      await this.release()
    }
  }

  private armWarmTimer(): void {
    this.clearWarmTimer()
    this.warmTimer = setTimeout(() => {
      this.warmTimer = undefined
      if (this.state === 'idle') void this.release()
    }, this.keepWarmSeconds * 1000)
  }

  private clearWarmTimer(): void {
    if (this.warmTimer !== undefined) clearTimeout(this.warmTimer)
    this.warmTimer = undefined
  }

  /** Stop tracks, tear the graph down, and close the context this recorder owns. */
  private async release(): Promise<void> {
    this.clearWarmTimer()
    const microphone = this.microphone
    const context = this.context
    this.microphone = undefined
    this.context = undefined
    if (microphone !== undefined) await microphone.close().catch(() => undefined)
    if (context !== undefined && context.state !== 'closed') await context.close().catch(() => undefined)
  }

  private readonly handleEnded = (): void => {
    this.interrupt ??= new RecorderFailure('deviceMissing', 'The microphone was unplugged')
    this.reportInterrupt()
  }

  private readonly handleProcessorError = (message: string): void => {
    this.interrupt ??= new RecorderFailure('unavailable', message)
    this.reportInterrupt()
  }

  /**
   * Tell the owner about a dead microphone. While starting or stopping the pending
   * `start()` / `stop()` call rejects by itself; only a running session needs a push.
   */
  private reportInterrupt(): void {
    const failure = this.interrupt
    const sessionId = this.sessionId
    if (failure === undefined || this.interruptReported || this.state !== 'recording' || sessionId === undefined) return
    this.interruptReported = true
    this.state = 'stopping'
    this.hooks.onInterrupted?.(sessionId, failure)
  }
}

function createContext(): AudioContext {
  try {
    return new AudioContext({ latencyHint: 'interactive' })
  } catch (error) {
    throw new RecorderFailure('unavailable', error instanceof Error ? error.message : String(error))
  }
}
