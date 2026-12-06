/** Verified downloads: hashing, atomicity, classified failures, and tarball extraction. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DownloadError, downloadFile, extractTarGz, findInDir, MAX_DOWNLOAD_BYTES, resetDir } from '../../src/main/engine/download.js'
import { serverBinaryName } from '../../src/main/engine/manifest.js'
import { makeTmp } from './engine-fixtures.js'

const body = Buffer.alloc(256 * 1024, 7)
const sha256 = createHash('sha256').update(body).digest('hex')
let assetServer: Server | undefined
let base = ''
let work = ''
/** Mutable asset routes; tests repoint them to simulate failures. */
const routes = new Map<string, { body: Buffer; headers: Record<string, string>; status?: number }>()

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'rapidspeech-dl-'))
  routes.set('/ok.bin', { body, headers: { 'content-length': String(body.length), etag: '"v1"' } })
  routes.set('/lying.bin', { body: Buffer.alloc(10, 1), headers: { 'content-length': String(MAX_DOWNLOAD_BYTES + 1) } })
  routes.set('/slow.bin', { body: Buffer.alloc(64 * 1024, 3), headers: {} })
  assetServer = createServer((request, response) => {
    if (request.url === '/truncated.bin') {
      // Announce the full length, send a slice, then drop the connection as a dead transfer does.
      response.writeHead(200, { 'content-length': String(body.length) })
      response.write(body.subarray(0, 1000))
      response.destroy()
      return
    }
    const route = routes.get(request.url ?? '')
    if (route === undefined) { response.writeHead(404); response.end(); return }
    response.writeHead(route.status ?? 200, route.headers)
    if (request.url === '/slow.bin') {
      // Trickled in small slices so a cancellation lands mid-transfer.
      let sent = 0
      const timer = setInterval(() => {
        if (sent >= route.body.length) { clearInterval(timer); response.end(); return }
        response.write(route.body.subarray(sent, sent + 1024))
        sent += 1024
      }, 20)
      response.on('close', () => { clearInterval(timer) })
      return
    }
    response.end(route.body)
  })
  const server = assetServer!
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  assetServer?.closeAllConnections?.()
  await new Promise<void>(resolve => { assetServer?.close(() => resolve()) })
})

const download = (path: string, destination: string, options: Partial<Parameters<typeof downloadFile>[2]> = {}) =>
  downloadFile(`${base}${path}`, destination, { signal: new AbortController().signal, timeoutMs: 60_000, ...options })

describe('downloadFile', () => {
  it('streams the asset to its destination and verifies its SHA-256', async () => {
    const destination = join(work, 'ok.bin')
    const progress: number[] = []
    const outcome = await download('/ok.bin', destination, { sha256, onProgress: ({ completedBytes }) => { progress.push(completedBytes) } })
    expect(outcome).toEqual({ bytes: body.length, tag: '"v1"' })
    expect(await readFile(destination)).toEqual(body)
    // Progress is monotonic and ends at the full length.
    expect(progress.at(-1)).toBe(body.length)
    expect([...progress].sort((a, b) => a - b)).toEqual(progress)
  })

  it('leaves no file behind when the hash differs', async () => {
    const sandbox = await makeTmp('dl-bad-hash')
    const destination = join(sandbox, 'bad.bin')
    await expect(() => download('/ok.bin', destination, { sha256: 'f'.repeat(64) }))
      .rejects.toMatchObject({ name: 'DownloadError', reason: 'integrity' })
    await expect(() => readFile(destination)).rejects.toThrow()
    // Nor the temp file it was streaming into.
    expect(await readdir(sandbox)).toEqual([])
  })

  it('classifies HTTP failures', async () => {
    const failure = await download('/missing.bin', join(work, 'x.bin')).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(DownloadError)
    expect(failure).toMatchObject({ reason: 'http', status: 404 })
  })

  it('uses the injected fetch implementation', async () => {
    const calls: string[] = []
    const destination = join(work, 'injected.bin')
    const outcome = await download('/irrelevant.bin', destination, {
      sha256,
      fetch: (async (input: unknown) => { calls.push(String(input)); return new Response(body) }) as typeof fetch,
    })
    expect(outcome.bytes).toBe(body.length)
    expect(calls[0]).toBe(`${base}/irrelevant.bin`)
    expect(await readFile(destination)).toEqual(body)
  })

  it('surfaces the undici cause chain instead of a bare "fetch failed"', async () => {
    const failing = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: new Error('getaddrinfo ENOTFOUND www.modelscope.cn') })
    }) as typeof fetch
    await expect(() => download('/x.bin', join(work, 'cause.bin'), { fetch: failing }))
      .rejects.toMatchObject({ name: 'DownloadError', reason: 'network', message: expect.stringContaining('getaddrinfo ENOTFOUND www.modelscope.cn') })
  })

  it('classifies a truncated stream as a network failure', async () => {
    const destination = join(work, 'truncated.bin')
    await expect(() => download('/truncated.bin', destination))
      .rejects.toMatchObject({ name: 'DownloadError', reason: 'network' })
    await expect(() => readFile(destination)).rejects.toThrow()
  })

  it('refuses an asset above the size cap before writing it', async () => {
    await expect(() => download('/lying.bin', join(work, 'huge.bin')))
      .rejects.toMatchObject({ name: 'DownloadError', reason: 'integrity' })
  })

  it('honors the deadline', async () => {
    const started = Date.now()
    await expect(() => download('/slow.bin', join(work, 'slow.bin'), { timeoutMs: 30 })).rejects.toBeInstanceOf(DownloadError)
    // A 64 KiB trickle would take well over a second; the deadline cut it short.
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('honors cancellation mid-transfer', async () => {
    const sandbox = await makeTmp('dl-cancel')
    const destination = join(sandbox, 'cancelled.bin')
    const controller = new AbortController()
    const pending = download('/slow.bin', destination, { signal: controller.signal })
    setTimeout(() => { controller.abort(new Error('enough')) }, 60)
    await expect(() => pending).rejects.toMatchObject({ name: 'DownloadError', reason: 'network' })
    await expect(() => readFile(destination)).rejects.toThrow()
    expect(await readdir(sandbox)).toEqual([])
  })

  it('refuses a pre-aborted signal without touching the network', async () => {
    const controller = new AbortController()
    controller.abort(new Error('nope'))
    await expect(() => download('/ok.bin', join(work, 'never.bin'), { signal: controller.signal })).rejects.toThrow('nope')
    await expect(() => readFile(join(work, 'never.bin'))).rejects.toThrow()
  })
})

describe('extractTarGz and cache helpers', () => {
  it('extracts a tarball into the destination directory', async () => {
    const source = await mkdtemp(join(tmpdir(), 'rapidspeech-pkg-'))
    const destination = await mkdtemp(join(tmpdir(), 'rapidspeech-unpack-'))
    await writeFile(join(source, serverBinaryName()), '#!/bin/sh\necho engine\n')
    await chmod(join(source, serverBinaryName()), 0o755)
    const archive = join(source, 'engine.tar.gz')
    await new Promise<void>((resolve, reject) => {
      execFile('tar', ['-czf', archive, '-C', source, serverBinaryName()], error => {
        if (error == null) resolve()
        else reject(error)
      })
    })
    await extractTarGz(archive, destination)
    expect(await readFile(join(destination, serverBinaryName()), 'utf8')).toContain('engine')
    expect(await findInDir(destination, serverBinaryName())).toBe(join(destination, serverBinaryName()))
  })

  it('rejects an unreadable archive with a storage error', async () => {
    const bogus = join(work, 'not-an-archive.tar.gz')
    await writeFile(bogus, 'definitely not gzip')
    await expect(() => extractTarGz(bogus, join(work, 'nowhere'))).rejects.toMatchObject({ reason: 'storage' })
  })

  it('resets a directory and reports missing files', async () => {
    const dir = join(work, 'reset-me')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'stale.bin'), 'x')
    await resetDir(dir)
    expect(await readdir(dir)).toEqual([])
    expect(await findInDir(dir, 'stale.bin')).toBeUndefined()
    expect(await findInDir(join(work, 'does-not-exist'), 'x')).toBeUndefined()
  })
})
