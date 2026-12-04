/** Shared fixtures for the engine tests: a fake engine binary, a spawner that retargets the managed argv, and a tiny catalog. */
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_SETTINGS } from '../../src/shared/settings.js'
import type { ModelCatalogEntry } from '../../src/main/engine/models.js'
import type { EngineSettings } from '../../src/main/engine/lifecycle.js'
import { createNodeSpawner, type EngineHandle, type EngineSpawner } from '../../src/main/engine/spawner.js'
import { serverBinaryName } from '../../src/main/engine/manifest.js'

/** The stand-in engine, started with process.execPath so the suite runs on Linux and on Windows CI. */
export const FAKE_SERVER = fileURLToPath(new URL('./fixtures/fake-server.mjs', import.meta.url))

/** One spawn as the test observed it. */
export interface SpawnRecord {
  readonly argv: readonly string[]
  readonly handle: EngineHandle
  readonly pid: number | undefined
}

export interface FakeSpawner extends EngineSpawner {
  readonly spawns: readonly SpawnRecord[]
}

/**
 * Build a spawner that keeps the lifecycle's argv, cwd, and logging but runs the fake
 * server in place of the engine binary, exactly like a shell wrapper did in the reference.
 */
export function fakeSpawner(): FakeSpawner {
  const real = createNodeSpawner()
  const spawns: SpawnRecord[] = []
  return {
    spawns,
    spawn(argv, options) {
      const [binary, ...rest] = argv
      if (binary === undefined) throw new Error('Engine argv must name the binary to run')
      const handle = real.spawn([process.execPath, FAKE_SERVER, ...rest], options)
      spawns.push({ argv, handle, pid: handle.pid })
      return handle
    },
  }
}

/** Create a temporary directory with a recognizable prefix. */
export async function makeTmp(prefix: string): Promise<string> {
  return await mkdtemp(join(tmpdir(), `rapidspeech-${prefix}-`))
}

/**
 * Write a stand-in engine executable: a script on POSIX, any file on Windows, where the
 * executable check is satisfied by existence alone.
 */
export async function writeFakeBinary(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const path = join(dir, serverBinaryName())
  await writeFile(path, `#!/bin/sh\nexec node ${JSON.stringify(FAKE_SERVER)} "$@"\n`)
  await chmod(path, 0o755)
  return path
}

/** Build a tar.gz holding `name` at its root, the way the engine release is packaged. */
export async function packTarGz(archive: string, dir: string, name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile('tar', ['-czf', archive, '-C', dir, name], error => {
      if (error == null) resolve()
      else reject(error)
    })
  })
}

/** A one-model catalog whose hash matches `sha256`, so tests can fabricate the model file. */
export function tinyCatalog(sha256: string | undefined, url = 'https://example.test/models/tiny-q8_0.gguf'): ModelCatalogEntry[] {
  return [{
    id: 'tiny-q8_0',
    displayName: 'Tiny (q8_0, 2 KB)',
    fileName: 'tiny-q8_0.gguf',
    bytes: 2048,
    sha256,
    sources: [{ origin: new URL(url).origin, url }],
    languages: ['auto', 'en'],
  }]
}

/** Engine settings for tests; every field defaults to the shipped value except the model. */
export function engineSettings(overrides: Partial<EngineSettings> = {}): EngineSettings {
  return { ...DEFAULT_SETTINGS, ...overrides, modelId: overrides.modelId ?? 'tiny-q8_0' }
}

/** Whether a process with this pid still exists. */
export function isAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** Wait until `predicate` holds, polling every 20 ms. */
export async function until(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Condition was not met in time')
    await new Promise(resolve => { setTimeout(resolve, 20) })
  }
}

/** Milliseconds of real time. */
export function wait(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}
