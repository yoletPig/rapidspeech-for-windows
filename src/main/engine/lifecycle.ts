/** Managed rs-server lifecycle: owned spawn, health, self-test, idle reclamation, deterministic termination. */
import { createHash } from 'node:crypto'
import { accessSync, constants as fsConstants, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { mkdir, open, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import type {
  EngineExit, EngineInfo, EngineMessageCode, EnginePhase, EngineState, ModelDownloadRequest, ModelEntry,
} from '../../shared/engine.js'
import type { AppSettings } from '../../shared/settings.js'
import { silentWave } from '../../shared/wav.js'
import { RapidspeechClient } from './client.js'
import { downloadFile, extractTarGz, type DownloadOutcome } from './download.js'
import {
  archiveShaFor, assetBasename, fetchEngineManifest, manifestUrlFor, platformBinaryUrl, readEngineManifestSync,
  serverBinaryName, writeEngineManifest, type EngineManifest,
} from './manifest.js'
import { MODEL_CATALOG, selectSource, type ModelCatalogEntry } from './models.js'
import { RingLog } from './ringLog.js'
import { createNodeSpawner, type EngineHandle, type EngineSpawner } from './spawner.js'
import { stripControlTokens } from './text.js'
import { MAX_TIMER_DELAY_MS } from './limits.js'
import { engineSettingsChanged } from '../../shared/settings.js'
import { parseWave, type WaveInfo } from './wav.js'

/** Poll interval between health probes while the server loads its model. */
const HEALTH_INTERVAL_MS = 250
/** Request timeout of one health probe; rs-server answers 200 with an empty body when ready. */
const HEALTH_TIMEOUT_MS = 1000
/** Time a crash gets to surface after a failed self-test before the process is declared alive. */
const EXIT_SETTLE_MS = 50
/** Characters of engine output quoted in a startup failure message. */
const OUTPUT_TAIL_CHARS = 400
/** Duration, in seconds, of the silent WAV posted as the self-test probe. */
const PROBE_SECONDS = 0.3
/** Model field posted alongside the recording; rs-server ignores it today but keeps it for compatibility. */
const MODEL_FIELD = 'rapidspeech-asr'
/** Times `ensureReady` joins a superseded prepare instead of reporting the cancellation. */
const ENSURE_RETRIES = 3

/** Default characters returned by `logs()`. */
export const DEFAULT_LOG_CHARS = 8000

/** Timing and size ceilings of the managed engine; tests lower them. */
export interface EngineLimits {
  /** Startup budget: validate, spawn, reach health, and pass the self-test. */
  readonly startTimeoutMs: number
  /** Deadline for one transcription request, including server queueing and inference. */
  readonly requestTimeoutMs: number
  /** Deadline for one asset download (engine archive or model). */
  readonly downloadTimeoutMs: number
  /** Managed server termination grace period. */
  readonly graceMs: number
  /** Maximum collected stdout/stderr tail bytes kept for diagnostics. */
  readonly maxLogBytes: number
  /** Maximum accepted recording size before it is handed to the HTTP client. */
  readonly maxAudioBytes: number
  /** Gap between two health probes. */
  readonly healthIntervalMs: number
  /** Age of the loading phase at which the first-run antivirus delay is announced. */
  readonly firstRunDelayMs: number
  /** Engine restarts after a failed self-test before the engine is declared broken. */
  readonly probeRetries: number
}

/** The shipped ceilings; the first-run antivirus scan is why the startup budget is two minutes. */
export const DEFAULT_ENGINE_LIMITS: EngineLimits = {
  startTimeoutMs: 120_000,
  requestTimeoutMs: 120_000,
  downloadTimeoutMs: 1_800_000,
  graceMs: 1000,
  maxLogBytes: 64 * 1024,
  maxAudioBytes: 32 * 1024 * 1024,
  healthIntervalMs: HEALTH_INTERVAL_MS,
  firstRunDelayMs: 10_000,
  probeRetries: 2,
}

/** The settings the engine reads; the full settings object is assignable to it. */
export type EngineSettings = Pick<
  AppSettings, 'modelId' | 'threads' | 'extraServerArgs' | 'idleTimeoutMs' | 'stripControlTokens'
>

/** Where an engine failure sits; the session maps it to a user-facing code. */
export type EngineFailureReason = 'unavailable' | 'startup' | 'request'

/** Failure with a classified cause; the lifecycle publishes it instead of throwing at callers of `prepare`. */
export class EngineError extends Error {
  constructor(message: string, readonly code: EngineMessageCode | undefined, readonly reason: EngineFailureReason) {
    super(message)
    this.name = 'EngineError'
  }
}

/** One finished transcription. */
export interface Transcript {
  readonly text: string
  /** Wall-clock seconds of the request, including upload, queueing, and inference. */
  readonly inferenceSeconds: number
  /** Seconds of audio measured from the recording's data chunk. */
  readonly durationSeconds: number
}

/** Persisted download facts for the managed cache. */
interface CacheMeta {
  readonly binaryUrl?: string
  /** ETag/Last-Modified captured at download time; detects new releases at the same URL. */
  readonly binaryTag?: string
  /** SHA-256 per cached model file name, so several model instances share one cache. */
  readonly modelShas?: Record<string, string>
  readonly updatedAt?: string
}

/** A resolved engine binary. */
interface ResolvedBinary {
  readonly path: string
  readonly origin: 'bundled' | 'updated'
}

/** A resolved model file. */
interface ModelTarget {
  readonly path: string
  readonly sha256: string | undefined
}

/** State detail other than the phase itself. */
interface EngineStateDetail {
  readonly code?: EngineMessageCode | undefined
  readonly message?: string | undefined
  readonly resource?: string | undefined
  readonly completedBytes?: number | undefined
  readonly totalBytes?: number | undefined
}

/** A model download in progress; it owns the published state until it ends. */
interface RunningDownload {
  readonly controller: AbortController
  /** State to fall back to once the download is over. */
  readonly saved: EngineState
}

/** Binary download facts kept in the cache metadata. */
interface BinaryDownload {
  readonly url: string
  readonly tag: string | undefined
}

export interface EngineManagerOptions {
  /** User-writable root holding `bin/`, `models/`, and `cache-meta.json`. */
  readonly dataDir: string
  /** Directory of the rs-server shipped with the installer. */
  readonly bundledEngineDir: string
  /** Reads the live settings slice. */
  readonly settings: () => EngineSettings
  /** Spawns the engine; tests substitute the fake server. */
  readonly spawner?: EngineSpawner | undefined
  /** Assigns a freshly spawned pid to a kill-on-close job (win32 Job Object). */
  readonly contain?: ((pid: number) => void) | undefined
  /** Network access for health and manifest probes; tests point it at a local server. */
  readonly fetch?: typeof fetch | undefined
  /** Sleep between health polls. */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
  /** Clock stamping state transitions and deadlines. */
  readonly now?: (() => number) | undefined
  /** Limits; every field defaults to the shipped value. */
  readonly limits?: Partial<EngineLimits> | undefined
  /** Whether the CPU reports AVX2; false refuses to spawn at all. */
  readonly avx2?: boolean | undefined
  /**
   * URL of the engine archive. An absent option falls back to the platform release
   * asset; an explicit undefined disables the download.
   */
  readonly binaryUrl?: string | undefined
  /** Downloadable models; tests substitute a catalog of small files. */
  readonly catalog?: readonly ModelCatalogEntry[] | undefined
  /** Receives lifecycle log lines. */
  readonly log?: ((line: string) => void) | undefined
}

/**
 * Owns at most one rs-server process: it resolves the binary and model, waits for
 * health, self-tests the engine, reclaims it when idle, and publishes every transition.
 */
export class EngineManager {
  private readonly binDir: string
  private readonly modelsDir: string
  private readonly metaPath: string
  private readonly spawner: EngineSpawner
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private readonly limits: EngineLimits
  private readonly catalog: readonly ModelCatalogEntry[]
  private readonly binaryUrl: string | undefined
  private readonly avx2: boolean
  private readonly options: EngineManagerOptions
  /** Lifecycle messages plus the output of engines that already exited. */
  private readonly journal: RingLog
  private readonly listeners = new Set<() => void>()
  private readonly active = new Set<Promise<unknown>>()
  /** Aborted by `dispose()` so in-flight requests end promptly. */
  private readonly lifetime = new AbortController()
  /** Manifests read so far, by directory; undefined models a missing or malformed file. */
  private readonly manifests = new Map<string, EngineManifest | undefined>()

  private stateValue: EngineState
  private handle: EngineHandle | undefined
  private base: URL | undefined
  private task: Promise<boolean> | undefined
  private controller: AbortController | undefined
  private generation = 0
  /** Generation of the last prepare that was cancelled rather than failed. */
  private cancelledAt = -1
  private lastFailure: EngineError | undefined
  private stopping: Promise<void> | undefined
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private lastExitValue: EngineExit | undefined
  private download: RunningDownload | undefined
  /** The latest transition withheld while a model download owns the published state. */
  private deferred: EngineState | undefined
  /** Settings slice the running (or last attempted) engine was built from. */
  private applied: EngineSettings | undefined
  private disposed = false

  constructor(options: EngineManagerOptions) {
    this.options = options
    this.limits = { ...DEFAULT_ENGINE_LIMITS, ...options.limits }
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? ((ms) => { return new Promise(resolve => { setTimeout(resolve, ms) }) })
    this.fetchImpl = options.fetch ?? fetch
    this.catalog = options.catalog ?? MODEL_CATALOG
    this.binaryUrl = 'binaryUrl' in options ? options.binaryUrl : platformBinaryUrl()
    this.avx2 = options.avx2 ?? true
    this.spawner = options.spawner ?? createNodeSpawner({ contain: options.contain, now: this.now })
    this.binDir = join(options.dataDir, 'bin')
    this.modelsDir = join(options.dataDir, 'models')
    this.metaPath = join(options.dataDir, 'cache-meta.json')
    this.journal = new RingLog(this.limits.maxLogBytes)
    this.stateValue = { phase: 'unprepared', since: this.now() }
  }

  /** Current lifecycle state. */
  get state(): EngineState {
    return this.stateValue
  }

  /** Exit of the last engine process that ended, for diagnostics. */
  get lastExit(): EngineExit | undefined {
    return this.lastExitValue
  }

  /**
   * Register a listener notified on every state transition.
   * @param listener - called without arguments; read the new state through `state`.
   * @returns a function that unsubscribes.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Engine, binary, and model facts for the settings window. */
  info(): EngineInfo {
    const settings = this.settings()
    const binary = this.resolveBinary()
    return {
      state: this.stateValue,
      binaryPath: binary?.path,
      binaryOrigin: binary === undefined ? 'missing' : binary.origin,
      upstreamCommit: binary === undefined ? undefined : this.manifestOf(dirname(binary.path))?.upstreamCommit,
      modelId: settings.modelId,
      modelPath: join(this.modelsDir, catalogEntry(settings.modelId, this.catalog)?.fileName ?? settings.modelId),
      pid: this.handle?.pid,
      port: this.base === undefined ? undefined : Number(this.base.port),
      lastExit: this.lastExitValue,
      avx2: this.avx2,
    }
  }

  /**
   * Read the engine log tail.
   * @param maxChars - maximum characters returned from the end; zero or negative returns everything.
   * @returns lifecycle messages and engine output, newest last.
   */
  logs(maxChars: number = DEFAULT_LOG_CHARS): string {
    const text = this.journal.read() + (this.handle?.output.read() ?? '')
    return maxChars > 0 ? text.slice(-maxChars) : text
  }

  /**
   * Bring the engine up in the background, starting or joining the running preparation.
   * Concurrent callers share one task; a failure is published, never thrown.
   * @returns whether the engine is ready.
   */
  prepare(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    if (this.base !== undefined) return Promise.resolve(true)
    return this.task ?? this.startPrepare()
  }

  /**
   * Return a healthy base URL, preparing the engine on demand.
   * @param signal - caller cancellation; it abandons this caller's wait, not the shared preparation.
   * @returns the loopback base URL.
   * @throws EngineError when the engine failed, was cancelled, or exceeded its startup budget.
   */
  async ensureReady(signal?: AbortSignal | undefined): Promise<URL> {
    if (this.disposed) throw new EngineError('RapidSpeech engine is disposed', undefined, 'startup')
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      if (this.base !== undefined) return this.base
      const task = this.prepare()
      // Read after prepare(): a task started here has bumped the generation.
      const generation = this.generation
      const ready = await this.raceAbort(task, signal)
      if (ready && this.base !== undefined) return this.base
      // A prepare cancelled by stop(), restart(), or a settings change is superseded: join its successor.
      if (attempt < ENSURE_RETRIES
        && (this.cancelledAt === generation || this.generation !== generation || this.task !== undefined)) continue
      throw this.lastFailure ?? new EngineError('RapidSpeech engine is not ready', undefined, 'startup')
    }
  }

  /**
   * Upload one complete recording to the ready engine and read back plain text.
   * @param wav - complete WAV bytes.
   * @param signal - caller cancellation.
   * @returns transcript text and timings; empty text for a recording without a data chunk.
   * @throws EngineError when the engine cannot serve the request or the audio is unusable.
   */
  async transcribe(wav: Uint8Array, signal?: AbortSignal | undefined): Promise<Transcript> {
    const base = await this.ensureReady(signal)
    let wave: WaveInfo
    try {
      if (wav.byteLength > this.limits.maxAudioBytes) throw new Error('Speech audio exceeds the configured byte limit')
      // A header without a data chunk still parses; nothing reaches the server.
      wave = parseWave(wav)
    } catch (error) {
      throw new EngineError(describe(error), undefined, 'request')
    }
    if (wave.dataBytes === 0) return { text: '', inferenceSeconds: 0, durationSeconds: 0 }
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
    const work = new RapidspeechClient(base, MODEL_FIELD, this.limits.requestTimeoutMs).transcribe(wav, combined)
    this.active.add(work)
    try {
      const { text: raw, elapsedSeconds } = await work
      const text = this.settings().stripControlTokens ? stripControlTokens(raw) : raw
      return { text, inferenceSeconds: elapsedSeconds, durationSeconds: wave.durationSeconds }
    } catch (error) {
      signal?.throwIfAborted()
      throw new EngineError(`Transcription failed: ${describe(error)}`, undefined, 'request')
    } finally {
      this.active.delete(work)
      this.armIdle()
    }
  }

  /** Stop the managed server once idle for the configured period; a no-op while requests are in flight. */
  armIdle(): void {
    this.clearIdle()
    const timeoutMs = Math.min(this.settings().idleTimeoutMs, MAX_TIMER_DELAY_MS)
    if (timeoutMs === 0 || this.handle === undefined || this.active.size > 0) return
    this.idleTimer = setTimeout(() => {
      void this.stop().catch((error: unknown) => { this.log(`idle stop failed: ${describe(error)}`) })
    }, timeoutMs)
  }

  /**
   * Terminate the running engine and cancel any preparation; the next use respawns.
   * Idle reclamation and explicit stops both land in `standby`.
   */
  async stop(): Promise<void> {
    const run = this.stopEngine()
    this.stopping = run
    try {
      await run
    } finally {
      if (this.stopping === run) this.stopping = undefined
    }
  }

  /** Terminate the owned engine and bring it up again. */
  async restart(): Promise<boolean> {
    await this.stop()
    return await this.prepare()
  }

  /** Terminate the owned engine once tracked work settles and stop accepting new work. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.lifetime.abort(new Error('RapidSpeech engine disposed'))
    this.download?.controller.abort(new Error('Model download cancelled'))
    await Promise.allSettled([...this.active])
    await this.stop()
    this.listeners.clear()
  }

  /**
   * Stop the running engine when a setting it was started with has changed, so the
   * next use respawns with the new arguments.
   */
  settingsChanged(): void {
    const next = this.settings()
    const previous = this.applied
    if (previous === undefined) {
      this.applied = { ...next }
      return
    }
    // engineSettingsChanged compares by value; an identity compare on extraServerArgs
    // would stop the engine after every unrelated settings write.
    if (!engineSettingsChanged(previous, next)) return
    void this.stop().catch((error: unknown) => { this.log(`stop after a settings change failed: ${describe(error)}`) })
  }

  /** Catalog models with their local state. */
  listModels(): ModelEntry[] {
    const active = this.settings().modelId
    return this.catalog.map(entry => ({
      id: entry.id,
      displayName: entry.displayName,
      fileName: entry.fileName,
      bytes: entry.bytes,
      sha256: entry.sha256,
      sources: entry.sources,
      languages: entry.languages,
      state: existsSync(join(this.modelsDir, entry.fileName)) ? 'ready' : 'absent',
      active: entry.id === active,
    }))
  }

  /**
   * Download one catalog model, publishing byte progress.
   * @param request - model id and an optional origin; an origin that does not serve the model fails without fallback.
   * @throws Error for an unknown model, a download already in progress, or a failed download.
   * Resolves normally when `cancelDownload()` interrupted the transfer.
   */
  async downloadModel(request: ModelDownloadRequest): Promise<void> {
    const entry = catalogEntry(request.id, this.catalog)
    if (entry === undefined) {
      throw new Error(`Unknown RapidSpeech model "${request.id}"; available: ${this.catalog.map(candidate => candidate.id).join(', ')}`)
    }
    const source = selectSource(entry, request.source)
    if (this.download !== undefined) throw new Error('A model download is already in progress')
    const running: RunningDownload = { controller: new AbortController(), saved: this.stateValue }
    this.download = running
    const path = join(this.modelsDir, entry.fileName)
    let cancelled = false
    try {
      // Windows refuses to delete a file the engine has mapped: stop it first.
      if (this.usesModel(entry.fileName)) await this.stop()
      if (existsSync(path)) await rm(path, { force: true })
      const outcome = await this.downloadAsset(source.url, path, entry.displayName, running.controller.signal, entry.sha256)
      await this.writeMeta(entry, { url: source.url, tag: outcome.tag })
      this.log(`model ${entry.id} downloaded from ${source.origin} (${outcome.bytes} bytes)`)
    } catch (error) {
      if (!running.controller.signal.aborted) {
        this.log(`model download failed: ${describe(error)}`)
        this.download = undefined
        this.publish(this.phaseState('failed', { code: 'modelDownloadFailed', message: describe(error) }))
        throw error
      }
      cancelled = true
    }
    // Publish only after `download` is cleared, so the transition is not withheld as deferred.
    this.download = undefined
    if (cancelled) {
      this.publish(running.saved)
    } else if (entry.id === this.settings().modelId && this.base === undefined && running.saved.phase === 'failed') {
      // The model that was reported missing has just arrived; the next use prepares normally.
      this.deferred = undefined
      this.publish(this.phaseState('unprepared'))
    } else {
      this.publish(this.deferred ?? (this.base !== undefined ? this.phaseState('ready') : running.saved))
      this.deferred = undefined
    }
  }

  /** Abort the running model download; nothing lands on disk and the previous state returns. */
  cancelDownload(): void {
    this.download?.controller.abort(new Error('Model download cancelled'))
  }

  /**
   * Delete a downloaded model.
   * @param id - catalog model id.
   * @throws Error for an unknown model.
   */
  async deleteModel(id: string): Promise<void> {
    const entry = catalogEntry(id, this.catalog)
    if (entry === undefined) {
      throw new Error(`Unknown RapidSpeech model "${id}"; available: ${this.catalog.map(candidate => candidate.id).join(', ')}`)
    }
    const path = join(this.modelsDir, entry.fileName)
    if (this.usesModel(entry.fileName)) await this.stop()
    await rm(path, { force: true })
    await this.dropMeta(entry.fileName)
    if (entry.id === this.settings().modelId && this.base === undefined) {
      this.publish(this.phaseState('failed', {
        code: 'missingModel', message: `RapidSpeech model file is missing: ${path}`,
      }))
    }
  }

  // ---- preparation -------------------------------------------------------------------

  private startPrepare(): Promise<boolean> {
    const controller = new AbortController()
    const generation = ++this.generation
    this.controller = controller
    const gate = this.stopping
    const task: Promise<boolean> = (async () => {
      // A teardown requested just before this prepare owns the process until it finishes.
      if (gate !== undefined) await gate.catch(() => undefined)
      if (controller.signal.aborted) return false
      return await this.runPrepare(controller.signal, generation)
    })()
    this.task = task
    const release = (): void => {
      if (this.task !== task) return
      this.task = undefined
      if (this.controller === controller) this.controller = undefined
    }
    void task.then(release, release)
    return task
  }

  /** Walk checking → loading → ready; every failure is published, none is thrown. */
  private async runPrepare(signal: AbortSignal, generation: number): Promise<boolean> {
    const started = this.now()
    this.applied = { ...this.settings() }
    let spawned: EngineHandle | undefined
    try {
      if (!this.avx2) {
        throw new EngineError('This CPU does not report AVX2 support, which rs-server requires', 'unsupportedCpu', 'startup')
      }
      this.publish(this.phaseState('checking'))
      const binary = await this.ensureBinary(signal)
      const model = this.resolveModel()
      await this.validateFiles(binary.path, model)
      signal.throwIfAborted()
      // A fresh OS-assigned port removes conflict handling; the probe-bind window is local and brief.
      const port = await freePort()
      this.publish(this.phaseState('loading'))
      const candidate = new URL(`http://127.0.0.1:${port}`)
      spawned = await this.spawnHealthy(candidate, binary.path, model, port, started, signal)
      this.handle = spawned
      signal.throwIfAborted()
      this.base = candidate
      this.log(`engine ready at ${candidate.origin} (pid ${spawned.pid ?? '?'}, ${binary.origin} binary)`)
      this.publish(this.phaseState('ready'))
      // The idle clock starts even without a first transcription; a prepared
      // server that nobody uses must still be reclaimed.
      this.armIdle()
      // An unexpected exit (crash, OOM) becomes standby so the next use respawns.
      const owned = spawned
      void owned.done.then(exit => { this.onExit(owned, exit) })
      return true
    } catch (error) {
      const failure = error instanceof EngineError ? error : new EngineError(describe(error), 'exited', 'startup')
      this.clearIdle()
      if (this.handle === spawned) this.handle = undefined
      this.base = undefined
      if (spawned !== undefined) await this.retire(spawned, 'preparation cancelled')
      if (signal.aborted) {
        // Cancelled by stop(), dispose(), or a settings change; not a failure.
        this.cancelledAt = generation
        if (!this.disposed) this.publish(this.phaseState('standby'))
        return false
      }
      this.lastFailure = failure
      this.log(`engine prepare failed: ${failure.message}`)
      if (!this.disposed) this.publish(this.phaseState('failed', { code: failure.code ?? 'exited', message: failure.message }))
      return false
    }
  }

  /** Spawn, wait for health, and self-test; a server that rejects audio is restarted a bounded number of times. */
  private async spawnHealthy(
    candidate: URL, binary: string, model: ModelTarget, port: number, started: number, signal: AbortSignal,
  ): Promise<EngineHandle> {
    const deadline = started + this.limits.startTimeoutMs
    for (let attempt = 0; ; attempt++) {
      const spawned = this.spawnEngine(binary, model, port)
      try {
        await this.waitHealthy(candidate, spawned, deadline, signal)
      } catch (error) {
        await this.retire(spawned, 'engine failed to start')
        throw error
      }
      try {
        await this.selfTest(candidate, deadline, signal)
        return spawned
      } catch (error) {
        if (signal.aborted || !(error instanceof EngineError)) {
          await this.retire(spawned, 'engine aborted during the self-test')
          throw error
        }
        // A crash while decoding the probe is an exit, not a decode problem.
        await this.sleep(EXIT_SETTLE_MS)
        const exit = await this.settledExit(spawned)
        if (exit !== undefined) {
          this.lastExitValue = exit
          this.archive(spawned, `engine exited during the self-test: ${formatExit(exit, spawned.failure())}`)
          throw new EngineError(
            `RapidSpeech server ${describeExit(exit, spawned.failure())}: ${this.tail(spawned)}`, 'exited', 'startup',
          )
        }
        await this.retire(spawned, 'engine failed its self-test')
        if (attempt >= this.limits.probeRetries) throw error
        // The first run of an unsigned exe can answer /health yet reject audio until it is restarted.
        this.log(`engine self-test failed (${error.message}); restarting, attempt ${attempt + 1} of ${this.limits.probeRetries}`)
        this.publish(this.phaseState('loading', { code: 'probeFailed', message: error.message }))
      }
    }
  }

  private spawnEngine(binary: string, model: ModelTarget, port: number): EngineHandle {
    const settings = this.applied ?? this.settings()
    const argv = [
      binary, '--asr-model', model.path, '--host', '127.0.0.1', '--port', String(port),
      '-t', String(settings.threads), ...settings.extraServerArgs,
    ]
    this.log(`spawning ${argv.join(' ')}`)
    return this.spawner.spawn(argv, {
      cwd: dirname(binary),
      maxLogBytes: this.limits.maxLogBytes,
      graceMs: this.limits.graceMs,
    })
  }

  /** Poll /health until it answers, the server exits, or the deadline passes. */
  private async waitHealthy(
    candidate: URL, spawned: EngineHandle, deadline: number, signal: AbortSignal,
  ): Promise<void> {
    for (;;) {
      signal.throwIfAborted()
      if (this.now() > deadline) {
        throw new EngineError(
          `RapidSpeech server did not become healthy within ${this.limits.startTimeoutMs} ms`, 'timeout', 'startup',
        )
      }
      const settled = await Promise.race([
        probeHealth(candidate, this.fetchImpl).then(healthy => ({ healthy }), () => ({ healthy: false })),
        spawned.done.then(exit => ({ exit })),
      ])
      if ('exit' in settled) {
        // Windows crashes report as NTSTATUS exit codes (0xC0000005 access violation,
        // 0xC000001D illegal instruction); surface them next to the output tail.
        this.lastExitValue = settled.exit
        throw new EngineError(
          `RapidSpeech server ${describeExit(settled.exit, spawned.failure())}: ${this.tail(spawned)}`, 'exited', 'startup',
        )
      }
      if (settled.healthy) return
      this.announceFirstRunDelay()
      await this.sleep(this.limits.healthIntervalMs)
    }
  }

  /** A fresh unsigned exe can sit for a minute before it logs anything: say so once the loading phase drags on. */
  private announceFirstRunDelay(): void {
    const current = this.stateValue
    if (current.phase !== 'loading' || current.code !== undefined) return
    if (this.now() - current.since < this.limits.firstRunDelayMs) return
    this.log(`engine still loading after ${this.limits.firstRunDelayMs} ms; announcing the first-run delay`)
    this.publish(this.phaseState('loading', { code: 'firstRunDelay' }))
  }

  /** Post a short silent WAV once the server answers /health. */
  private async selfTest(candidate: URL, deadline: number, signal: AbortSignal): Promise<void> {
    const timeoutMs = Math.max(HEALTH_TIMEOUT_MS, Math.min(this.limits.requestTimeoutMs, deadline - this.now()))
    try {
      await new RapidspeechClient(candidate, MODEL_FIELD, timeoutMs).transcribe(silentWave(PROBE_SECONDS), signal)
    } catch (error) {
      signal.throwIfAborted()
      throw new EngineError(`RapidSpeech server rejected the self-test audio: ${describe(error)}`, 'probeFailed', 'startup')
    }
  }

  /** Find the binary, downloading and verifying the release archive when neither copy exists. */
  private async ensureBinary(signal: AbortSignal): Promise<ResolvedBinary> {
    const present = this.resolveBinary()
    if (present !== undefined) return present
    const url = this.binaryUrl
    if (url === undefined) {
      throw new EngineError(
        `RapidSpeech server binary is missing: no ${serverBinaryName()} in ${this.binDir} or `
        + `${this.options.bundledEngineDir}, and the download is disabled`, 'missingBinary', 'unavailable',
      )
    }
    try {
      const archiveName = assetBasename(url)
      // The release manifest at the same base URL pins the archive hash when the publisher wrote one.
      const manifest = await fetchEngineManifest(manifestUrlFor(url), { fetch: this.fetchImpl, signal })
      const archive = join(this.binDir, archiveName)
      const sha256 = archiveShaFor(manifest, archiveName)
      const outcome = await this.downloadAsset(url, archive, 'rs-server binary', signal, sha256)
      await extractTarGz(archive, this.binDir)
      await rm(archive, { force: true })
      if (!existsSync(join(this.binDir, serverBinaryName()))) {
        throw new Error(`Downloaded archive did not contain the server executable ${serverBinaryName()} at its root: ${url}`)
      }
      this.manifests.delete(this.binDir)
      await writeEngineManifest(this.binDir, manifest)
      await this.writeMeta(undefined, { url, tag: outcome.tag })
      this.log(`engine binary downloaded to ${this.binDir} (sha256 ${sha256 ?? 'unverified'})`)
      return { path: join(this.binDir, serverBinaryName()), origin: 'updated' }
    } catch (error) {
      if (signal.aborted) throw error
      throw new EngineError(`RapidSpeech server binary could not be downloaded: ${describe(error)}`, 'binaryDownloadFailed', 'unavailable')
    }
  }

  /** The binary a prepare would use right now, without starting one: updated copy first, then the bundled one. */
  private resolveBinary(): ResolvedBinary | undefined {
    const name = serverBinaryName()
    const updated = join(this.binDir, name)
    if (existsSync(updated)) return { path: updated, origin: 'updated' }
    const bundled = join(this.options.bundledEngineDir, name)
    if (existsSync(bundled)) return { path: bundled, origin: 'bundled' }
    return undefined
  }

  private manifestOf(dir: string): EngineManifest | undefined {
    if (!this.manifests.has(dir)) this.manifests.set(dir, readEngineManifestSync(dir))
    return this.manifests.get(dir)
  }

  private resolveModel(): ModelTarget {
    const modelId = (this.applied ?? this.settings()).modelId
    const entry = catalogEntry(modelId, this.catalog)
    if (entry === undefined) {
      throw new EngineError(
        `Unknown RapidSpeech modelId: ${modelId}; available: ${this.catalog.map(candidate => candidate.id).join(', ')}`,
        'missingModel', 'unavailable',
      )
    }
    const path = join(this.modelsDir, entry.fileName)
    if (!existsSync(path)) throw new EngineError(`RapidSpeech model file is missing: ${path}`, 'missingModel', 'unavailable')
    return { path, sha256: entry.sha256 }
  }

  /** Verify the binary is executable and the model exists (and matches, when a hash is configured). */
  private async validateFiles(binary: string, model: ModelTarget): Promise<void> {
    try {
      accessSync(binary, fsConstants.X_OK)
      if (!statSync(binary).isFile()) throw new Error('not a file')
    } catch {
      throw new EngineError(`RapidSpeech server binary is missing or not executable: ${binary}`, 'missingBinary', 'unavailable')
    }
    let modelStat
    try {
      modelStat = statSync(model.path)
    } catch {
      throw new EngineError(`RapidSpeech model file is missing: ${model.path}`, 'missingModel', 'unavailable')
    }
    if (!modelStat.isFile() || modelStat.size === 0) {
      throw new EngineError(`RapidSpeech model is not a file: ${model.path}`, 'missingModel', 'unavailable')
    }
    if (model.sha256 === undefined) return
    const hash = createHash('sha256')
    const file = await open(model.path, 'r')
    try {
      const chunk = Buffer.alloc(1024 * 1024)
      for (;;) {
        const { bytesRead } = await file.read(chunk, 0, chunk.length, null)
        if (bytesRead === 0) break
        hash.update(chunk.subarray(0, bytesRead))
      }
    } finally {
      await file.close()
    }
    const actual = hash.digest('hex')
    if (actual !== model.sha256) {
      throw new EngineError(`RapidSpeech model SHA-256 mismatch: expected ${model.sha256}, got ${actual}`, 'modelMismatch', 'unavailable')
    }
  }

  // ---- teardown ----------------------------------------------------------------------

  private onExit(spawned: EngineHandle, exit: EngineExit): void {
    if (this.handle !== spawned) return
    this.handle = undefined
    this.base = undefined
    this.clearIdle()
    this.lastExitValue = exit
    this.archive(spawned, `engine exited (${formatExit(exit, spawned.failure())})`)
    if (!this.disposed) this.publish(this.phaseState('standby'))
  }

  private async stopEngine(): Promise<void> {
    this.clearIdle()
    this.controller?.abort(new Error('RapidSpeech engine preparation cancelled'))
    const task = this.task
    if (task !== undefined) await task.catch(() => undefined)
    const owned = this.handle
    this.handle = undefined
    this.base = undefined
    if (owned === undefined) return
    await this.retire(owned, 'engine stopped')
    // Idle reclamation and cancellation both land here; the roster must show the gap.
    if (!this.disposed && this.stateValue.phase !== 'standby') this.publish(this.phaseState('standby'))
  }

  /** Terminate one engine process and keep its exit and output for diagnostics. */
  private async retire(spawned: EngineHandle, reason: string): Promise<void> {
    await spawned.terminate()
    const exit = await spawned.done
    this.lastExitValue = exit
    this.archive(spawned, `${reason}: ${formatExit(exit, spawned.failure())}`)
  }

  private async settledExit(spawned: EngineHandle): Promise<EngineExit | undefined> {
    return await Promise.race([spawned.done, this.sleep(EXIT_SETTLE_MS).then(() => undefined)])
  }

  private archive(spawned: EngineHandle, line: string): void {
    this.log(line)
    this.journal.write(Buffer.from(`${spawned.output.read()}\n`))
  }

  private clearIdle(): void {
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
  }

  private tail(spawned: EngineHandle): string {
    const output = spawned.output.read().trim()
    return output.length > 0 ? output.slice(-OUTPUT_TAIL_CHARS) : '(no output)'
  }

  // ---- publishing, logging, and cache metadata ---------------------------------------

  private settings(): EngineSettings {
    return this.options.settings()
  }

  private publish(next: EngineState): void {
    // A model download owns the published state while it runs; other transitions wait for it.
    if (this.download !== undefined && next.phase !== 'downloading') {
      this.deferred = next
      return
    }
    // Progress updates and the first-run notice stay anchored to the moment the phase began.
    if ((next.phase === 'downloading' || next.phase === 'loading') && next.phase === this.stateValue.phase) {
      next = { ...next, since: this.stateValue.since }
    }
    this.stateValue = next
    for (const listener of [...this.listeners]) listener()
  }

  private phaseState(phase: EnginePhase, detail: EngineStateDetail = {}): EngineState {
    const { code, message, resource, completedBytes, totalBytes } = detail
    return {
      phase,
      since: this.now(),
      ...(code !== undefined ? { code } : {}),
      ...(message !== undefined ? { message } : {}),
      ...(resource !== undefined ? { resource } : {}),
      ...(completedBytes !== undefined ? { completedBytes } : {}),
      ...(totalBytes !== undefined ? { totalBytes } : {}),
    }
  }

  private log(line: string): void {
    this.journal.write(Buffer.from(`${new Date(this.now()).toISOString()} ${line}\n`))
    this.options.log?.(line)
  }

  /** Download one asset, publishing byte progress; verified and atomic inside downloadFile. */
  private async downloadAsset(
    url: string, destination: string, resource: string, signal: AbortSignal, sha256?: string | undefined,
  ): Promise<DownloadOutcome> {
    this.publish(this.phaseState('downloading', { resource, completedBytes: 0 }))
    return await downloadFile(url, destination, {
      signal,
      timeoutMs: this.limits.downloadTimeoutMs,
      sha256,
      fetch: this.fetchImpl,
      onProgress: ({ completedBytes, totalBytes }) => {
        this.publish(this.phaseState('downloading', { resource, completedBytes, totalBytes }))
      },
    })
  }

  /** Whether the running engine was started with this model file. */
  private usesModel(fileName: string): boolean {
    if (this.handle === undefined) return false
    const active = catalogEntry((this.applied ?? this.settings()).modelId, this.catalog)
    return active?.fileName === fileName
  }

  private readMeta(): CacheMeta | undefined {
    if (!existsSync(this.metaPath)) return undefined
    try {
      return JSON.parse(readFileSync(this.metaPath, 'utf8')) as CacheMeta
    } catch {
      return undefined
    }
  }

  /** Record the verified model SHA-256 and, when an archive was just fetched, the binary's change tag. */
  private async writeMeta(model: ModelCatalogEntry | undefined, binary: BinaryDownload | undefined): Promise<void> {
    await mkdir(dirname(this.metaPath), { recursive: true })
    const previous = this.readMeta()
    const modelShas = { ...previous?.modelShas }
    if (model?.sha256 !== undefined) modelShas[model.fileName] = model.sha256
    const binaryUrl = binary?.url ?? previous?.binaryUrl
    const binaryTag = binary?.tag ?? previous?.binaryTag
    const meta: CacheMeta = {
      ...(binaryUrl !== undefined ? { binaryUrl } : {}),
      ...(binaryTag !== undefined ? { binaryTag } : {}),
      ...(Object.keys(modelShas).length > 0 ? { modelShas } : {}),
      updatedAt: new Date(this.now()).toISOString(),
    }
    await writeFile(this.metaPath, JSON.stringify(meta, null, 1))
  }

  private async dropMeta(fileName: string): Promise<void> {
    const previous = this.readMeta()
    if (previous?.modelShas === undefined || !(fileName in previous.modelShas)) return
    const modelShas = { ...previous.modelShas }
    delete modelShas[fileName]
    await writeFile(this.metaPath, JSON.stringify({ ...previous, modelShas, updatedAt: new Date(this.now()).toISOString() }, null, 1))
  }

  /** Await a task, but give up as soon as the caller's signal aborts. */
  private async raceAbort(task: Promise<boolean>, signal: AbortSignal | undefined): Promise<boolean> {
    if (signal === undefined) return await task
    signal.throwIfAborted()
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => { reject(signal.reason) }, { once: true })
      }),
    ])
  }
}

/** Known NTSTATUS exit codes worth naming next to the number. */
const CRASH_HINTS: Readonly<Record<number, string>> = {
  0xC0000005: 'access violation',
  0xC000001D: 'illegal instruction, which means the CPU lacks AVX2',
  0xC00000FD: 'stack overflow',
  0xC000013A: 'terminated by Ctrl+C or Ctrl+Break',
  0xC0000409: 'fast-fail, such as a stack buffer overrun or an abort',
}

/**
 * Render one exit for a diagnostic message.
 * @param exit - the process exit.
 * @param failure - the spawn error when the process never started.
 * @returns `exit code N (0xHEX), hint`, the signal, or the spawn failure.
 */
export function formatExit(exit: EngineExit, failure?: Error | undefined): string {
  if (failure !== undefined) return `could not start: ${failure.message}`
  if (exit.exitCode !== null) {
    const hint = CRASH_HINTS[exit.exitCode >>> 0]
    return `exit code ${exit.exitCode}`
      + (exit.exitCode < 0 || exit.exitCode > 0xFFFF ? ` (0x${(exit.exitCode >>> 0).toString(16).toUpperCase()})` : '')
      + (hint !== undefined ? `, ${hint}` : '')
  }
  return exit.signal !== null ? `signal ${exit.signal}` : 'unknown cause'
}

/** The exit in sentence position: `exited during startup (…)`. */
function describeExit(exit: EngineExit, failure?: Error | undefined): string {
  return failure === undefined ? `exited during startup (${formatExit(exit)})` : formatExit(exit, failure)
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function catalogEntry(id: string, catalog: readonly ModelCatalogEntry[]): ModelCatalogEntry | undefined {
  return catalog.find(entry => entry.id === id)
}

/** Bind an ephemeral loopback listener to let the OS pick a free port, then release it. */
async function freePort(): Promise<number> {
  const server: Server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  const port = (server.address() as AddressInfo).port
  await new Promise<void>(resolve => { server.close(() => resolve()) })
  return port
}

/** Probe /health once; rs-server answers 200 with an empty body when ready. */
async function probeHealth(base: URL, fetchImpl: typeof fetch): Promise<boolean> {
  const response = await fetchImpl(new URL('/health', base), { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
  await response.body?.cancel()
  return response.ok
}
