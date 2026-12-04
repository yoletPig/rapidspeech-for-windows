/**
 * One open microphone: the capture graph, the buffering worklet, and a live level feed.
 * The overlay's `Recorder` and the settings window's level preview both build on it.
 */
import { RecorderFailure, classifyOpenError } from './failures.js'

/** Every worklet module is loaded once per context; a failed load is not cached. */
const workletModules = new WeakMap<AudioContext, Promise<void>>()

/**
 * Vite emits the worklet verbatim as an asset. The `?no-inline` marker keeps a small
 * file from being turned into a `data:` URL, which the page's `script-src 'self'`
 * policy would block when `addModule` fetches it.
 */
const WORKLET_URL = new URL('./worklet/recorder-worklet.js?no-inline', import.meta.url)
const PROCESSOR_NAME = 'rapidspeech-recorder'

/** How long the audio thread may take to answer a flush before capture counts as lost. */
const FLUSH_TIMEOUT_MS = 1500

/** Capture settings for one open microphone. */
export interface MicrophoneOptions {
  /** Device id; an empty string selects the system default input. */
  readonly deviceId: string
  readonly echoCancellation: boolean
  readonly noiseSuppression: boolean
}

/** How to open the microphone. */
export interface OpenOptions {
  /** Context to build the graph in; when omitted a new one is created and owned. */
  readonly context?: AudioContext | undefined
  /** Budget for opening the device and the graph. */
  readonly timeoutMs?: number | undefined
}

/** Live notifications from an open microphone; every hook is optional. */
export interface MicrophoneHooks {
  /** RMS of the last ~50 ms window, whether or not audio is being kept. */
  readonly onLevel?: ((rms: number) => void) | undefined
  /** The capture track ended (device unplugged or disabled); audio is over. */
  readonly onEnded?: (() => void) | undefined
  /** The processor threw inside the audio thread; audio is over. */
  readonly onProcessorError?: ((message: string) => void) | undefined
}

type WorkletRequest =
  | { readonly type: 'flush' }
  | { readonly type: 'discard' }
  | { readonly type: 'capture'; readonly on: boolean }

interface FlushWaiter {
  readonly resolve: (samples: Float32Array<ArrayBuffer>) => void
  readonly reject: (failure: RecorderFailure) => void
  readonly timer: ReturnType<typeof setTimeout>
}

/** One audio input device as the picker lists it. */
export interface InputDevice {
  readonly deviceId: string
  readonly label: string
  readonly groupId: string
}

/**
 * Whether microphone capture exists in this context at all.
 * @returns true when `getUserMedia` is available.
 */
export function isMediaAvailable(): boolean {
  return typeof navigator !== 'undefined' && navigator.mediaDevices !== undefined
    && typeof navigator.mediaDevices.getUserMedia === 'function'
}

/**
 * List audio input devices. Labels stay empty until the page has been granted access once.
 * @returns the inputs, or an empty list when capture is unavailable.
 */
export async function enumerateInputs(): Promise<InputDevice[]> {
  if (!isMediaAvailable()) return []
  const devices = await navigator.mediaDevices.enumerateDevices()
  return devices
    .filter(device => device.kind === 'audioinput')
    .map(device => ({ deviceId: device.deviceId, label: device.label, groupId: device.groupId }))
}

/**
 * Be told when input devices come and go.
 * @param listener - called after any device change.
 * @returns a function that unsubscribes.
 */
export function onDeviceChange(listener: () => void): () => void {
  if (!isMediaAvailable()) return () => undefined
  navigator.mediaDevices.addEventListener('devicechange', listener)
  return () => { navigator.mediaDevices.removeEventListener('devicechange', listener) }
}

/**
 * Race a promise against a deadline.
 * @param work - the operation to bound.
 * @param ms - milliseconds to allow.
 * @param expired - builds the failure thrown when time runs out.
 * @param onLate - handles a value that arrives after the deadline, so it can be released.
 * @returns the operation's result.
 */
function withTimeout<T>(work: Promise<T>, ms: number, expired: () => RecorderFailure,
  onLate?: ((value: T) => void) | undefined): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(expired())
    }, Math.max(0, ms))
    work.then(value => {
      clearTimeout(timer)
      if (settled) { onLate?.(value); return }
      settled = true
      resolve(value)
    }, error => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      reject(error)
    })
  })
}

/** Remaining time in a budget that started at `startMs`. */
function remaining(startMs: number, timeoutMs: number): number {
  return Math.max(0, timeoutMs - (Date.now() - startMs))
}

/** The `getUserMedia` constraints for one set of capture options. */
function constraints(options: MicrophoneOptions): MediaStreamConstraints {
  return {
    audio: {
      channelCount: 1,
      echoCancellation: options.echoCancellation,
      noiseSuppression: options.noiseSuppression,
      ...(options.deviceId === '' ? {} : { deviceId: { exact: options.deviceId } }),
    },
    video: false,
  }
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    if (track.readyState === 'live') track.stop()
  }
}

function disconnect(node: AudioNode): void {
  try {
    node.disconnect()
  } catch {
    // A node that is already disconnected, or whose context closed, is fine.
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/** Load the recorder worklet into a context, at most once per context. */
function ensureWorklet(context: AudioContext): Promise<void> {
  let loading = workletModules.get(context)
  if (loading === undefined) {
    loading = context.audioWorklet.addModule(WORKLET_URL).catch((error: unknown) => {
      workletModules.delete(context)
      throw error
    })
    workletModules.set(context, loading)
  }
  return loading
}

export class Microphone {
  private pending: FlushWaiter | undefined
  private ended = false
  private closed = false

  private constructor(
    readonly options: MicrophoneOptions,
    private readonly context: AudioContext,
    private readonly ownedContext: boolean,
    private readonly stream: MediaStream,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly node: AudioWorkletNode,
    private readonly sink: GainNode,
    private readonly hooks: MicrophoneHooks,
  ) {
    this.bind()
  }

  /**
   * Open the microphone and start its processing graph.
   * @param options - device and processing settings.
   * @param hooks - level and failure notifications.
   * @param open - context to reuse and time budget.
   * @returns the open microphone; nothing is kept open when this rejects.
   */
  static async open(options: MicrophoneOptions, hooks: MicrophoneHooks = {}, open: OpenOptions = {}): Promise<Microphone> {
    if (!isMediaAvailable()) throw new RecorderFailure('unavailable', 'navigator.mediaDevices is unavailable')
    const timeoutMs = open.timeoutMs ?? 10_000
    const startedAt = Date.now()
    // A stream that arrives after the deadline is released at once instead of leaking.
    const stream = await withTimeout(
      navigator.mediaDevices.getUserMedia(constraints(options)),
      timeoutMs,
      () => new RecorderFailure('startTimeout', `The microphone did not open within ${timeoutMs} ms`),
      stopTracks,
    ).catch((error: unknown) => {
      throw error instanceof RecorderFailure ? error : openFailure(error)
    })
    let context = open.context
    let owned = false
    try {
      if (context === undefined) {
        context = new AudioContext({ latencyHint: 'interactive' })
        owned = true
      }
      if (context.state === 'suspended') {
        await withTimeout(context.resume(), remaining(startedAt, timeoutMs),
          () => new RecorderFailure('startTimeout', 'The audio context did not start in time'))
      }
      await withTimeout(ensureWorklet(context), remaining(startedAt, timeoutMs),
        () => new RecorderFailure('startTimeout', 'The audio worklet did not load in time'))
      const source = context.createMediaStreamSource(stream)
      const node = new AudioWorkletNode(context, PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      })
      // A zero-gain path to the destination keeps the graph pulled so `process()` runs.
      const sink = context.createGain()
      sink.gain.value = 0
      source.connect(node)
      node.connect(sink)
      sink.connect(context.destination)
      return new Microphone(options, context, owned, stream, source, node, sink, hooks)
    } catch (error) {
      stopTracks(stream)
      if (owned && context !== undefined) void context.close().catch(() => undefined)
      throw error instanceof RecorderFailure ? error : new RecorderFailure('unavailable', describe(error))
    }
  }

  /** Native sample rate of the graph, the rate buffered samples are captured at. */
  get sampleRate(): number {
    return this.context.sampleRate
  }

  /** Whether audio is still flowing: the track has not ended and the microphone is open. */
  get alive(): boolean {
    return !this.ended && !this.closed
  }

  /** True once the capture track ended, for example because the device was unplugged. */
  get trackEnded(): boolean {
    return this.ended
  }

  /**
   * Whether this microphone already captures with the given settings, so it can be reused.
   * @param other - settings a new session asks for.
   * @returns true when the device and processing match and audio still flows.
   */
  matches(other: MicrophoneOptions): boolean {
    return this.alive
      && this.options.deviceId === other.deviceId
      && this.options.echoCancellation === other.echoCancellation
      && this.options.noiseSuppression === other.noiseSuppression
  }

  /**
   * Start or stop keeping audio. While stopped the level feed continues but nothing
   * accumulates, which is what the keep-warm window relies on.
   * @param capturing - true to buffer incoming audio.
   */
  setCapturing(capturing: boolean): void {
    this.post({ type: 'capture', on: capturing })
  }

  /** Throw away everything buffered so far. */
  discard(): void {
    this.post({ type: 'discard' })
  }

  /**
   * Take everything buffered since capture began; the buffer starts empty afterwards.
   * @returns the buffered mono samples at the native rate.
   */
  requestSamples(): Promise<Float32Array<ArrayBuffer>> {
    if (this.pending !== undefined) {
      return Promise.reject(new RecorderFailure('busy', 'A flush is already waiting for the audio thread'))
    }
    if (!this.alive) {
      return Promise.reject(new RecorderFailure('unavailable', 'The microphone is not open'))
    }
    return new Promise<Float32Array<ArrayBuffer>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = undefined
        reject(new RecorderFailure('unavailable', 'The audio thread did not answer the flush request'))
      }, FLUSH_TIMEOUT_MS)
      this.pending = { resolve, reject, timer }
      this.post({ type: 'flush' })
    })
  }

  /**
   * Release the device and tear the graph down; safe to call more than once.
   * @returns a promise that settles once a context this microphone owns is closed.
   */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const track of this.stream.getAudioTracks()) track.removeEventListener('ended', this.handleEnded)
    this.failPending(new RecorderFailure('cancelled', 'The microphone was closed'))
    this.node.port.onmessage = null
    this.node.onprocessorerror = null
    stopTracks(this.stream)
    disconnect(this.source)
    disconnect(this.node)
    disconnect(this.sink)
    if (this.ownedContext) await this.context.close().catch(() => undefined)
  }

  private post(message: WorkletRequest): void {
    if (this.closed) return
    try {
      this.node.port.postMessage(message)
    } catch (error) {
      this.hooks.onProcessorError?.(describe(error))
    }
  }

  private failPending(failure: RecorderFailure): void {
    const waiter = this.pending
    this.pending = undefined
    if (waiter === undefined) return
    clearTimeout(waiter.timer)
    waiter.reject(failure)
  }

  private readonly handlePortMessage = (event: MessageEvent<unknown>): void => {
    const data = event.data as Partial<{ type: unknown; rms: unknown; samples: unknown }> | null
    if (data === null || typeof data !== 'object') return
    if (data.type === 'level') {
      if (typeof data.rms === 'number' && Number.isFinite(data.rms)) this.hooks.onLevel?.(data.rms)
      return
    }
    if (data.type === 'samples') {
      // The worklet transfers a freshly allocated array and structured clone always
      // backs the copy with a plain ArrayBuffer, never a SharedArrayBuffer.
      const samples = data.samples instanceof Float32Array
        ? data.samples as Float32Array<ArrayBuffer>
        : new Float32Array(0)
      this.resolvePending(samples)
    }
  }

  private resolvePending(samples: Float32Array<ArrayBuffer>): void {
    const waiter = this.pending
    this.pending = undefined
    if (waiter === undefined) return
    clearTimeout(waiter.timer)
    waiter.resolve(samples)
  }

  private readonly handleEnded = (): void => {
    if (this.ended || this.closed) return
    this.ended = true
    this.failPending(new RecorderFailure('unavailable', 'The microphone stopped before the audio arrived'))
    this.hooks.onEnded?.()
  }

  private readonly handleProcessorError = (event: Event): void => {
    if (this.closed) return
    this.failPending(new RecorderFailure('unavailable', 'The audio processor failed'))
    this.hooks.onProcessorError?.(describeEvent(event))
  }

  private bind(): void {
    const tracks = this.stream.getAudioTracks()
    for (const track of tracks) track.addEventListener('ended', this.handleEnded)
    this.node.port.onmessage = this.handlePortMessage
    this.node.onprocessorerror = this.handleProcessorError
    // A device that vanished while the graph was built never fires `ended` for us.
    if (tracks.every(track => track.readyState === 'ended')) this.handleEnded()
  }
}

function describeEvent(event: Event): string {
  const message = 'message' in event && typeof event.message === 'string' ? event.message : ''
  return message === '' ? 'The audio processor failed' : message
}

/**
 * Turn a `getUserMedia` rejection into a recorder failure.
 * @param error - the rejected value.
 * @returns the failure to report to the main process.
 */
function openFailure(error: unknown): RecorderFailure {
  const classified = classifyOpenError(error)
  return new RecorderFailure(classified.error, classified.message)
}
