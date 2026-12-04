/** Managed download flow: the engine archive and catalog models are fetched, verified, and landed atomically. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { EngineManager } from '../../src/main/engine/lifecycle.js'
import { serverBinaryName } from '../../src/main/engine/manifest.js'
import type { EngineState } from '../../src/shared/engine.js'
import { encodeWave } from '../../src/shared/wav.js'
import {
  engineSettings, fakeSpawner, isAlive, makeTmp, packTarGz, tinyCatalog, until, writeFakeBinary, type FakeSpawner,
} from './engine-fixtures.js'

const modelBytes = Buffer.alloc(1024 * 1024, 9)
/** One second of silence. */
const silentWav = (): Uint8Array => encodeWave(new Float32Array(16_000))
const modelSha256 = createHash('sha256').update(modelBytes).digest('hex')
const archiveName = 'rapidspeech-test-x64.tar.gz'
const upstreamCommit = '9f2c1de4ab'

interface Route {
  readonly body: Buffer
  /** Milliseconds between 1 KiB slices; zero sends the body at once. */
  readonly trickleMs: number
}

let workspace = ''
let assetServer: Server | undefined
let base = ''
const routes = new Map<string, Route>()
const managers: EngineManager[] = []

/** Serve a fresh copy of every route; tests repoint them to simulate new releases. */
async function listen(): Promise<void> {
  const previous = assetServer
  if (previous !== undefined) {
    previous.closeAllConnections?.()
    await new Promise<void>(resolve => { previous.close(() => resolve()) })
  }
  assetServer = createServer((request, response) => {
    const route = routes.get(request.url ?? '')
    if (route === undefined) { response.writeHead(404); response.end(); return }
    response.writeHead(200, { 'content-length': String(route.body.length), etag: `"${createHash('sha256').update(route.body).digest('hex').slice(0, 16)}"` })
    if (route.trickleMs === 0) { response.end(route.body); return }
    let sent = 0
    const timer = setInterval(() => {
      if (sent >= route.body.length) { clearInterval(timer); response.end(); return }
      response.write(route.body.subarray(sent, sent + 1024))
      sent += 1024
    }, route.trickleMs)
    response.on('close', () => { clearInterval(timer) })
  })
  await new Promise<void>(resolve => { assetServer!.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${(assetServer.address() as AddressInfo).port}`
}

const route = (path: string, body: Buffer, trickleMs = 0): Route => {
  const entry: Route = { body, trickleMs }
  routes.set(path, entry)
  return entry
}

const manifestFor = (sha256: string): Buffer => Buffer.from(JSON.stringify({
  schemaVersion: 1,
  archiveUrl: `${base}/engine/${archiveName}`,
  archiveSha256: sha256,
  upstreamCommit,
  builtAt: '2026-12-05T00:00:00Z',
  fileName: archiveName,
}))

let archive: Buffer

beforeAll(async () => {
  workspace = await makeTmp('dl-src')
  const pkg = join(workspace, 'pkg')
  await writeFakeBinary(pkg)
  const archivePath = join(workspace, archiveName)
  await packTarGz(archivePath, pkg, serverBinaryName())
  archive = await readFile(archivePath)
  await listen()
  route(`/engine/${archiveName}`, archive)
  route(`/models/tiny-q8_0.gguf`, modelBytes)
})

afterAll(async () => {
  assetServer?.closeAllConnections?.()
  await new Promise<void>(resolve => { assetServer?.close(() => resolve()) })
})

interface Cache {
  readonly dir: string
  readonly manager: EngineManager
  readonly spawner: FakeSpawner
  readonly states: EngineState[]
}

/** A fresh data directory holding the model; the binary is placed when `withBinary` is set. */
async function cache(options: {
  withBinary?: boolean; manifestSha?: string | undefined; withoutModel?: boolean
} = {}): Promise<Cache> {
  const dir = await makeTmp('dl-cache')
  if (options.withBinary) await writeFakeBinary(join(dir, 'bin'))
  if (!options.withoutModel) {
    await mkdir(join(dir, 'models'), { recursive: true })
    await writeFile(join(dir, 'models', 'tiny-q8_0.gguf'), modelBytes)
  }
  if (options.manifestSha !== undefined) route('/engine/engine-manifest.json', manifestFor(options.manifestSha))
  const spawner = fakeSpawner()
  const settings = engineSettings()
  const manager = new EngineManager({
    dataDir: dir,
    bundledEngineDir: join(workspace, 'no-bundle'),
    settings: () => settings,
    spawner,
    catalog: tinyCatalog(modelSha256, `${base}/models/tiny-q8_0.gguf`),
    binaryUrl: `${base}/engine/${archiveName}`,
    limits: { healthIntervalMs: 20, graceMs: 500, downloadTimeoutMs: 10_000 },
  })
  managers.push(manager)
  const states: EngineState[] = []
  manager.subscribe(() => { states.push(manager.state) })
  return { dir, manager, spawner, states }
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

describe('engine archive download', () => {
  it('downloads the archive, verifies it against the manifest, extracts it, and reaches ready', async () => {
    const c = await cache({ manifestSha: createHash('sha256').update(archive).digest('hex') })
    expect(c.manager.info().binaryOrigin).toBe('missing')
    expect(await c.manager.prepare()).toBe(true)
    expect(c.manager.state).toMatchObject({ phase: 'ready' })
    // The binary download publishes byte progress.
    expect(c.states.some(state => state.phase === 'downloading' && state.resource === 'rs-server binary')).toBe(true)
    expect(c.manager.info()).toMatchObject({ binaryOrigin: 'updated', upstreamCommit })
    expect(c.manager.info().binaryPath).toBe(join(c.dir, 'bin', serverBinaryName()))
    // The manifest travels with the binary and the cache records where it came from.
    expect(JSON.parse(await readFile(join(c.dir, 'bin', 'engine-manifest.json'), 'utf8'))).toMatchObject({ upstreamCommit })
    expect(JSON.parse(await readFile(join(c.dir, 'cache-meta.json'), 'utf8'))).toMatchObject({ binaryUrl: `${base}/engine/${archiveName}` })
    // The archive itself is not kept.
    expect(await listDir(join(c.dir, 'bin'))).toEqual([serverBinaryName(), 'engine-manifest.json'].sort())
    expect((await c.manager.transcribe(silentWav())).text).toBe('fake transcript')
  })

  it('prefers the updated binary over the bundled one', async () => {
    const c = await cache({ withBinary: true })
    expect(await c.manager.prepare()).toBe(true)
    expect(c.manager.info().binaryOrigin).toBe('updated')
    expect(c.spawner.spawns[0]!.argv[0]).toBe(join(c.dir, 'bin', serverBinaryName()))
  })

  it('falls back to the bundled binary when the data directory has none', async () => {
    const dir = await makeTmp('dl-bundled')
    const bundled = join(dir, 'bundled')
    await writeFakeBinary(bundled)
    const manager = new EngineManager({
      dataDir: dir,
      bundledEngineDir: bundled,
      settings: () => engineSettings(),
      spawner: fakeSpawner(),
      catalog: tinyCatalog(modelSha256),
      limits: { healthIntervalMs: 20, graceMs: 500 },
    })
    managers.push(manager)
    await mkdir(join(dir, 'models'), { recursive: true })
    await writeFile(join(dir, 'models', 'tiny-q8_0.gguf'), modelBytes)
    expect(await manager.prepare()).toBe(true)
    expect(manager.info().binaryOrigin).toBe('bundled')
    expect(manager.info().binaryPath).toBe(join(bundled, serverBinaryName()))
  })

  it('fails with binaryDownloadFailed when the archive does not match the manifest', async () => {
    const c = await cache({ manifestSha: 'f'.repeat(64) })
    expect(await c.manager.prepare()).toBe(false)
    expect(c.manager.state).toMatchObject({ phase: 'failed', code: 'binaryDownloadFailed' })
    expect(c.manager.state.message).toContain('SHA-256 mismatch')
    expect(c.spawner.spawns).toHaveLength(0)
    expect(await listDir(join(c.dir, 'bin'))).toEqual([])
  })

  it('downloads without verification when no manifest is published', async () => {
    routes.delete('/engine/engine-manifest.json')
    const c = await cache()
    expect(await c.manager.prepare()).toBe(true)
    expect(c.manager.info().upstreamCommit).toBeUndefined()
    expect(c.manager.logs()).toContain('unverified')
  })

  it('fails with binaryDownloadFailed when the archive is gone', async () => {
    routes.delete(`/engine/${archiveName}`)
    try {
      const c = await cache()
      expect(await c.manager.prepare()).toBe(false)
      expect(c.manager.state).toMatchObject({ phase: 'failed', code: 'binaryDownloadFailed' })
    } finally {
      route(`/engine/${archiveName}`, archive)
    }
  })
})

describe('model download', () => {
  it('downloads a model on request, publishes progress, records its hash, and prepares afterwards', async () => {
    const c = await cache({ withBinary: true, withoutModel: true })
    // Without the model nothing can start.
    expect(await c.manager.prepare()).toBe(false)
    expect(c.manager.state).toMatchObject({ phase: 'failed', code: 'missingModel' })
    expect(c.manager.listModels()[0]).toMatchObject({ id: 'tiny-q8_0', state: 'absent', active: true })

    await c.manager.downloadModel({ id: 'tiny-q8_0' })
    expect(c.states.some(state => state.phase === 'downloading' && state.resource === 'Tiny (q8_0, 2 KB)')).toBe(true)
    // The missing-model failure is stale now that the file exists.
    expect(c.manager.state.phase).toBe('unprepared')
    expect(await readFile(join(c.dir, 'models', 'tiny-q8_0.gguf'))).toEqual(modelBytes)
    expect(JSON.parse(await readFile(join(c.dir, 'cache-meta.json'), 'utf8')).modelShas).toEqual({ 'tiny-q8_0.gguf': modelSha256 })
    expect(c.manager.listModels()[0]).toMatchObject({ state: 'ready', active: true })
    expect(await c.manager.prepare()).toBe(true)
  })

  it('rejects an unknown model and an origin that does not serve it', async () => {
    const c = await cache({ withBinary: true })
    await expect(() => c.manager.downloadModel({ id: 'nope' })).rejects.toThrow('Unknown RapidSpeech model')
    await expect(() => c.manager.downloadModel({ id: 'tiny-q8_0', source: 'https://elsewhere.test' }))
      .rejects.toThrow('does not serve model tiny-q8_0')
    expect(c.manager.state.phase).toBe('unprepared')
  })

  it('refuses a second download while one is running', async () => {
    const c = await cache({ withBinary: true })
    route('/models/tiny-q8_0.gguf', modelBytes, 20)
    const first = c.manager.downloadModel({ id: 'tiny-q8_0' })
    await until(() => c.manager.state.phase === 'downloading')
    await expect(() => c.manager.downloadModel({ id: 'tiny-q8_0' })).rejects.toThrow('already in progress')
    c.manager.cancelDownload()
    await first
  })

  it('cancels a model download without leaving anything behind', async () => {
    const c = await cache({ withBinary: true })
    route('/models/tiny-q8_0.gguf', modelBytes, 20)
    const pending = c.manager.downloadModel({ id: 'tiny-q8_0' })
    await until(() => (c.manager.state.completedBytes ?? 0) > 0)
    c.manager.cancelDownload()
    // A cancellation is not an error for the caller.
    await expect(pending).resolves.toBeUndefined()
    expect(c.manager.state.phase).toBe('unprepared')
    expect(await listDir(join(c.dir, 'models'))).toEqual([])
    expect(c.manager.listModels()[0]).toMatchObject({ state: 'absent' })
  })

  it('fails with modelDownloadFailed when the bytes are corrupt', async () => {
    const c = await cache({ withBinary: true })
    route('/models/tiny-q8_0.gguf', Buffer.alloc(4096, 1))
    await expect(() => c.manager.downloadModel({ id: 'tiny-q8_0' })).rejects.toMatchObject({ reason: 'integrity' })
    expect(c.manager.state).toMatchObject({ phase: 'failed', code: 'modelDownloadFailed' })
    expect(await listDir(join(c.dir, 'models'))).toEqual([])
  })

  it('deletes a model and reports missingModel for the active one', async () => {
    const c = await cache({ withBinary: true })
    route('/models/tiny-q8_0.gguf', modelBytes)
    await c.manager.downloadModel({ id: 'tiny-q8_0' })
    expect(await c.manager.prepare()).toBe(true)
    // The engine holds the file on Windows: deleting stops it first.
    const pid = c.spawner.spawns[0]!.pid
    await c.manager.deleteModel('tiny-q8_0')
    await until(() => !isAlive(pid))
    expect(c.manager.state).toMatchObject({ phase: 'failed', code: 'missingModel' })
    expect(await listDir(join(c.dir, 'models'))).toEqual([])
    expect(JSON.parse(await readFile(join(c.dir, 'cache-meta.json'), 'utf8')).modelShas).toEqual({})
    await expect(() => c.manager.deleteModel('nope')).rejects.toThrow('Unknown RapidSpeech model')
  })
})
