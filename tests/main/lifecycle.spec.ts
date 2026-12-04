/** Managed lifecycle: spawn → health → self-test → transcribe → idle/termination, plus every failure class. */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EngineError, EngineManager, formatExit, type EngineLimits, type EngineSettings } from '../../src/main/engine/lifecycle.js'
import type { EngineState } from '../../src/shared/engine.js'
import { encodeWave } from '../../src/shared/wav.js'
import {
  engineSettings, fakeSpawner, isAlive, makeTmp, tinyCatalog, until, wait, writeFakeBinary, type FakeSpawner,
} from './engine-fixtures.js'

const modelBytes = Buffer.alloc(2048, 7)
const modelSha256 = createHash('sha256').update(modelBytes).digest('hex')

interface Harness {
  readonly dataDir: string
  readonly manager: EngineManager
  readonly spawner: FakeSpawner
  readonly phases: string[]
  readonly states: EngineState[]
  readonly settings: EngineSettings
}

interface HarnessOptions {
  readonly extraServerArgs?: string[]
  /** Transcriptions the first engine process rejects, as a first run of a fresh exe does. */
  readonly firstRunFailures?: number
  readonly limits?: Partial<EngineLimits>
  readonly now?: () => number
  readonly avx2?: boolean
  /** Leave the binary out of `bin/` and disable the download. */
  readonly withoutBinary?: boolean
  readonly withoutModel?: boolean
  /** Hash the catalog expects for the model; the real one unless overridden. */
  readonly catalogSha256?: string
  readonly settings?: Partial<EngineSettings>
}

const managers: EngineManager[] = []

/** A data directory with the fake engine binary and a model file matching the test catalog. */
async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const dataDir = await makeTmp('lifecycle')
  if (!options.withoutBinary) await writeFakeBinary(join(dataDir, 'bin'))
  const spawner = fakeSpawner()
  const extraServerArgs = [
    ...(options.extraServerArgs ?? []),
    ...(options.firstRunFailures === undefined ? [] : ['--fail-first', String(options.firstRunFailures), '--fail-marker', join(dataDir, 'first-run')]),
  ]
  const settings = engineSettings({
    extraServerArgs,
    ...(options.settings ?? {}),
  })
  const manager = new EngineManager({
    dataDir,
    bundledEngineDir: join(dataDir, 'no-bundle'),
    settings: () => settings,
    spawner,
    catalog: tinyCatalog(options.catalogSha256 ?? modelSha256),
    limits: { healthIntervalMs: 20, graceMs: 500, ...(options.limits ?? {}) },
    now: options.now,
    avx2: options.avx2 ?? true,
    binaryUrl: undefined,
  })
  managers.push(manager)
  if (!options.withoutModel) {
    await mkdir(join(dataDir, 'models'), { recursive: true })
    await writeFile(join(dataDir, 'models', 'tiny-q8_0.gguf'), modelBytes)
  }
  const phases: string[] = []
  const states: EngineState[] = []
  manager.subscribe(() => {
    phases.push(manager.state.phase)
    states.push(manager.state)
  })
  return { dataDir, manager, spawner, phases, states, settings }
}

/** One second of silence, large enough for the fake server to accept. */
const silent = (seconds = 1): Uint8Array => encodeWave(new Float32Array(seconds * 16_000))

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.dispose()
})

describe('EngineManager preparation', () => {
  it('spawns, becomes healthy, passes the self-test, serves transcriptions, and terminates on dispose', async () => {
    const h = await harness()
    expect(h.manager.state.phase).toBe('unprepared')
    expect(await h.manager.prepare()).toBe(true)
    expect(h.manager.state).toMatchObject({ phase: 'ready' })
    expect(h.phases).toEqual(['checking', 'loading', 'ready'])
    expect(h.spawner.spawns).toHaveLength(1)

    const transcript = await h.manager.transcribe(silent())
    expect(transcript.text).toBe('fake transcript')
    expect(transcript.durationSeconds).toBeCloseTo(1)
    expect(transcript.inferenceSeconds).toBeGreaterThanOrEqual(0)
    // Lifecycle lines and the engine's own output end up in the same tail.
    expect(h.manager.logs()).toContain('engine ready at http://127.0.0.1:')
    expect(h.manager.logs()).toContain('rs-server listening on')

    const pid = h.manager.info().pid
    expect(h.manager.info()).toMatchObject({ pid, binaryOrigin: 'updated', avx2: true, modelId: 'tiny-q8_0' })
    expect(h.manager.info().port).toBeGreaterThan(0)
    await h.manager.dispose()
    expect(isAlive(pid)).toBe(false)
    // A disposed manager accepts no new work.
    expect(await h.manager.prepare()).toBe(false)
    await expect(() => h.manager.ensureReady()).rejects.toBeInstanceOf(EngineError)
  })

  it('passes threads and extra arguments on the command line', async () => {
    const h = await harness({ settings: { threads: 6, extraServerArgs: ['--text', 'second transcript'] } })
    await h.manager.prepare()
    const binary = h.spawner.spawns[0]!.argv[0]
    expect(h.spawner.spawns[0]!.argv).toEqual([
      binary, '--asr-model', join(h.dataDir, 'models', 'tiny-q8_0.gguf'),
      '--host', '127.0.0.1', '--port', expect.any(String), '-t', '6', '--text', 'second transcript',
    ])
    expect((await h.manager.transcribe(silent())).text).toBe('second transcript')
  })

  it('strips control tokens only when asked', async () => {
    const args = ['--text', '<|zh|><|NEUTRAL|>hello world']
    const stripping = await harness({ extraServerArgs: args })
    expect((await stripping.manager.transcribe(silent())).text).toBe('hello world')
    const raw = await harness({ extraServerArgs: args, settings: { stripControlTokens: false } })
    expect((await raw.manager.transcribe(silent())).text).toBe('<|zh|><|NEUTRAL|>hello world')
  })

  it('joins concurrent callers into one preparation', async () => {
    const h = await harness()
    const results = await Promise.all([h.manager.prepare(), h.manager.prepare(), h.manager.prepare()])
    expect(results).toEqual([true, true, true])
    expect(h.spawner.spawns).toHaveLength(1)
  })

  it('keeps preparing when one caller abandons its wait', async () => {
    const h = await harness()
    const controller = new AbortController()
    const impatient = h.manager.ensureReady(controller.signal)
    controller.abort(new Error('gave up'))
    await expect(() => impatient).rejects.toThrow('gave up')
    // The shared preparation belongs to nobody in particular and runs to completion.
    await until(() => h.manager.state.phase === 'ready')
    expect((await h.manager.transcribe(silent())).text).toBe('fake transcript')
  })

  it('marks failed with missingBinary when no binary exists and the download is disabled', async () => {
    const h = await harness({ withoutBinary: true })
    expect(await h.manager.prepare()).toBe(false)
    expect(h.manager.state).toMatchObject({ phase: 'failed', code: 'missingBinary' })
    expect(h.manager.info().binaryOrigin).toBe('missing')
    expect(h.spawner.spawns).toHaveLength(0)
    await expect(() => h.manager.ensureReady()).rejects.toMatchObject({ reason: 'unavailable', code: 'missingBinary' })
  })

  it('marks failed with missingModel when the model file is absent', async () => {
    const h = await harness({ withoutModel: true })
    expect(await h.manager.prepare()).toBe(false)
    expect(h.manager.state).toMatchObject({ phase: 'failed', code: 'missingModel' })
    expect(h.manager.info().modelPath).toBe(join(h.dataDir, 'models', 'tiny-q8_0.gguf'))
    expect(h.spawner.spawns).toHaveLength(0)
  })

  it('marks failed on model SHA-256 mismatch and passes on the correct hash', async () => {
    const wrong = await harness({ catalogSha256: 'f'.repeat(64) })
    expect(await wrong.manager.prepare()).toBe(false)
    expect(wrong.manager.state).toMatchObject({ phase: 'failed', code: 'modelMismatch' })
    expect(wrong.manager.state.message).toContain('SHA-256 mismatch')
    expect(wrong.spawner.spawns).toHaveLength(0)

    const right = await harness()
    expect(await right.manager.prepare()).toBe(true)
  })

  it('refuses to spawn on a CPU without AVX2', async () => {
    const h = await harness({ avx2: false })
    expect(await h.manager.prepare()).toBe(false)
    expect(h.manager.state).toMatchObject({ phase: 'failed', code: 'unsupportedCpu' })
    expect(h.manager.info().avx2).toBe(false)
    expect(h.spawner.spawns).toHaveLength(0)
  })

  it('announces the first-run delay once the loading phase drags on', async () => {
    let offset = 0
    const h = await harness({ extraServerArgs: ['--delay', '400'], now: () => Date.now() + offset })
    const preparing = h.manager.prepare()
    await until(() => h.manager.state.phase === 'loading')
    expect(h.manager.state.code).toBeUndefined()
    const loadingSince = h.manager.state.since
    // Ten seconds pass without the engine logging anything.
    offset = 10_500
    await until(() => h.manager.state.code === 'firstRunDelay')
    // The notice keeps the moment the loading began.
    expect(h.manager.state.phase).toBe('loading')
    expect(h.manager.state.since).toBe(loadingSince)
    offset = 0
    expect(await preparing).toBe(true)
    expect(h.manager.state).toMatchObject({ phase: 'ready' })
  })
})

describe('EngineManager startup failures', () => {
  it('restarts the engine when the self-test fails, then reaches ready', async () => {
    // Like a first run of a fresh exe: only the first process misbehaves.
    const h = await harness({ firstRunFailures: 1 })
    expect(await h.manager.prepare()).toBe(true)
    expect(h.manager.state).toMatchObject({ phase: 'ready' })
    expect(h.states.some(state => state.phase === 'loading' && state.code === 'probeFailed')).toBe(true)
    expect(h.spawner.spawns).toHaveLength(2)
    expect(h.manager.logs()).toContain('restarting, attempt 1 of 2')
    expect((await h.manager.transcribe(silent())).text).toBe('fake transcript')
  })

  it('gives up with probeFailed after two restarts and leaves no process behind', async () => {
    const h = await harness({ extraServerArgs: ['--fail-first', '9'] })
    expect(await h.manager.prepare()).toBe(false)
    expect(h.manager.state).toMatchObject({ phase: 'failed', code: 'probeFailed' })
    expect(h.manager.state.message).toContain('could not decode audio (expected WAV)')
    // The first attempt plus two retries.
    expect(h.spawner.spawns).toHaveLength(3)
    await until(() => h.spawner.spawns.every(spawn => !isAlive(spawn.pid)))
  })

  it('reports the exit code and the output tail when the server exits during startup', async () => {
    // POSIX reports exit codes modulo 256; the NTSTATUS spelling is covered by the formatExit tests.
    const h = await harness({ extraServerArgs: ['--crash', '77'] })
    expect(await h.manager.prepare()).toBe(false)
    expect(h.manager.state).toMatchObject({ phase: 'failed', code: 'exited' })
    expect(h.manager.state.message).toContain('exit code 77')
    expect(h.manager.state.message).toContain('fake rs-server crashed on purpose')
    expect(h.manager.lastExit?.exitCode).toBe(77)
  })

  it('treats a crash while answering the self-test as an exit, not a decode problem', async () => {
    const h = await harness({ extraServerArgs: ['--die-on-request', '1'] })
    expect(await h.manager.prepare()).toBe(false)
    expect(h.manager.state).toMatchObject({ phase: 'failed', code: 'exited' })
    expect(h.manager.state.message).toContain('exited during startup (exit code 3)')
    expect(h.spawner.spawns).toHaveLength(1)
  })

  it('marks timeout when the server never becomes healthy', async () => {
    const h = await harness({ extraServerArgs: ['--delay', '5000'], limits: { startTimeoutMs: 400 } })
    expect(await h.manager.prepare()).toBe(false)
    expect(h.manager.state).toMatchObject({ phase: 'failed', code: 'timeout' })
    expect(h.manager.state.message).toContain('did not become healthy within 400 ms')
    await until(() => !isAlive(h.spawner.spawns[0]!.pid))
  })

  it('retries from scratch after a failure once the cause is gone', async () => {
    const h = await harness({ withoutModel: true })
    expect(await h.manager.prepare()).toBe(false)
    await mkdir(join(h.dataDir, 'models'), { recursive: true })
    await writeFile(join(h.dataDir, 'models', 'tiny-q8_0.gguf'), modelBytes)
    expect(await h.manager.prepare()).toBe(true)
    expect(h.manager.state.phase).toBe('ready')
  })
})

describe('EngineManager while running', () => {
  it('cancels a slow prepare and can prepare again afterwards', async () => {
    const h = await harness({ extraServerArgs: ['--delay', '1500'] })
    void h.manager.prepare()
    await until(() => h.spawner.spawns.length === 1)
    await h.manager.stop()
    expect(h.manager.state.phase).toBe('standby')
    await until(() => !isAlive(h.spawner.spawns[0]!.pid))
    expect(await h.manager.prepare()).toBe(true)
    expect(h.spawner.spawns).toHaveLength(2)
  })

  it('publishes standby after an unexpected exit and respawns on the next use', async () => {
    const h = await harness({ extraServerArgs: ['--die-in', '150'] })
    const base = await h.manager.ensureReady()
    expect(h.manager.state.phase).toBe('ready')
    await until(() => h.manager.state.phase === 'standby')
    expect(h.phases).toContain('standby')
    const respawned = await h.manager.ensureReady()
    expect(respawned.port).not.toBe(base.port)
    expect(h.manager.state).toMatchObject({ phase: 'ready' })
    expect(h.spawner.spawns).toHaveLength(2)
  })

  it('reclaims the server after the idle timeout and respawns later', async () => {
    const h = await harness({ settings: { idleTimeoutMs: 200 } })
    await h.manager.ensureReady()
    const pid = h.spawner.spawns[0]!.pid
    await until(() => h.manager.state.phase === 'standby')
    expect(isAlive(pid)).toBe(false)
    await h.manager.ensureReady()
    expect(h.manager.state).toMatchObject({ phase: 'ready' })
    expect(h.spawner.spawns).toHaveLength(2)
  })

  it('stops the running engine when a respawn-relevant setting changes', async () => {
    const h = await harness()
    await h.manager.ensureReady()
    const pid = h.spawner.spawns[0]!.pid
    // A setting the engine never reads changes nothing.
    h.settings.stripControlTokens = false
    h.manager.settingsChanged()
    await wait(100)
    expect(h.manager.state.phase).toBe('ready')
    expect(isAlive(pid)).toBe(true)
    // A new thread count makes the running process obsolete.
    h.settings.threads = 8
    h.manager.settingsChanged()
    await until(() => h.manager.state.phase === 'standby')
    expect(isAlive(pid)).toBe(false)
    await h.manager.ensureReady()
    expect(h.spawner.spawns[1]!.argv).toContain('8')
  })

  it('restarts on request and rejects oversized or malformed audio as a request failure', async () => {
    const h = await harness({ limits: { maxAudioBytes: 1000 } })
    await h.manager.ensureReady()
    expect(await h.manager.restart()).toBe(true)
    expect(h.spawner.spawns).toHaveLength(2)
    await expect(() => h.manager.transcribe(silent())).rejects.toMatchObject({ reason: 'request' })
    await expect(() => h.manager.transcribe(new Uint8Array(64))).rejects.toMatchObject({ reason: 'request' })
  })

  it('returns empty text for a recording without a data chunk', async () => {
    const h = await harness()
    expect(await h.manager.transcribe(silent(0))).toEqual({ text: '', inferenceSeconds: 0, durationSeconds: 0 })
    // The engine was prepared on the way, as for any request.
    expect(h.manager.state.phase).toBe('ready')
  })

  it('lists catalog models with their local state', async () => {
    const h = await harness()
    const [entry] = h.manager.listModels()
    expect(entry).toMatchObject({ id: 'tiny-q8_0', state: 'ready', active: true, sha256: modelSha256 })
    await h.manager.deleteModel('tiny-q8_0')
    expect(h.manager.listModels()[0]).toMatchObject({ state: 'absent' })
  })
})

describe('formatExit', () => {
  const at = 0

  it('names Windows crash codes and their meaning', () => {
    expect(formatExit({ exitCode: 3221225501, signal: null, at }))
      .toBe('exit code 3221225501 (0xC000001D), illegal instruction, which means the CPU lacks AVX2')
    expect(formatExit({ exitCode: 3221225477, signal: null, at })).toBe('exit code 3221225477 (0xC0000005), access violation')
    expect(formatExit({ exitCode: 1, signal: null, at })).toBe('exit code 1')
    expect(formatExit({ exitCode: null, signal: 'SIGTERM', at })).toBe('signal SIGTERM')
    expect(formatExit({ exitCode: null, signal: null, at })).toBe('unknown cause')
  })

  it('prefers the spawn failure when the process never started', () => {
    expect(formatExit({ exitCode: null, signal: null, at }, new Error('spawn EACCES'))).toBe('could not start: spawn EACCES')
  })
})
