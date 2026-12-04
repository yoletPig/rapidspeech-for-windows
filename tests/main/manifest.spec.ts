/** Engine release manifest: schema, lookup beside the archive, persistence, and a missing manifest never blocking. */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  archiveShaFor, fetchEngineManifest, parseEngineManifest, readEngineManifest,
  readEngineManifestSync, writeEngineManifest, type EngineManifest,
} from '../../src/main/engine/manifest.js'

const valid: EngineManifest = {
  schemaVersion: 1,
  archiveUrl: 'https://github.com/yoletPig/rapidspeech-for-windows/releases/download/v0.1.0/rapidspeech-win32-x64.tar.gz',
  archiveSha256: `${'a'.repeat(63)}b`,
  upstreamCommit: '9f2c1de',
  builtAt: '2026-12-05T00:00:00Z',
  fileName: 'rapidspeech-win32-x64.tar.gz',
}

describe('engine manifest schema', () => {
  it('accepts a complete manifest and one without optional facts', () => {
    expect(parseEngineManifest(valid)).toEqual(valid)
    expect(parseEngineManifest({ schemaVersion: 1, archiveUrl: 'https://example.com/a.tar.gz', fileName: 'a.tar.gz' }))
      .toEqual({ schemaVersion: 1, archiveUrl: 'https://example.com/a.tar.gz', fileName: 'a.tar.gz' })
  })

  it('rejects a foreign schema version, a malformed hash, and a missing file name', () => {
    expect(() => parseEngineManifest({ ...valid, schemaVersion: 2 })).toThrow()
    expect(() => parseEngineManifest({ ...valid, archiveSha256: 'nothex' })).toThrow()
    expect(() => parseEngineManifest({ ...valid, fileName: '' })).toThrow()
    expect(() => parseEngineManifest({ schemaVersion: 1, archiveUrl: 'not a url', fileName: 'x' })).toThrow()
    expect(() => parseEngineManifest('junk')).toThrow()
  })
})

describe('archiveShaFor', () => {
  it('lends the hash only when the manifest describes that very archive', () => {
    expect(archiveShaFor(valid, valid.fileName)).toBe(valid.archiveSha256)
    expect(archiveShaFor(valid, 'other.tar.gz')).toBeUndefined()
    expect(archiveShaFor(undefined, valid.fileName)).toBeUndefined()
    expect(archiveShaFor({ ...valid, archiveSha256: undefined }, valid.fileName)).toBeUndefined()
  })
})

describe('manifest storage', () => {
  it('round-trips through a directory and reports a missing or malformed file as undefined', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rapidspeech-manifest-'))
    expect(readEngineManifestSync(dir)).toBeUndefined()
    expect(await readEngineManifest(dir)).toBeUndefined()
    await writeFile(join(dir, 'engine-manifest.json'), '{not json')
    expect(readEngineManifestSync(dir)).toBeUndefined()
    expect(await readEngineManifest(dir)).toBeUndefined()
    await writeEngineManifest(dir, valid)
    expect(readEngineManifestSync(dir)).toEqual(valid)
    expect(await readEngineManifest(dir)).toEqual(valid)
    // Nothing is written for an absent manifest.
    const empty = await mkdtemp(join(tmpdir(), 'rapidspeech-manifest-none-'))
    await writeEngineManifest(empty, undefined)
    expect(await readEngineManifest(empty)).toBeUndefined()
  })
})

describe('fetchEngineManifest', () => {
  let server: Server | undefined
  let base = ''

  afterAll(async () => {
    await new Promise<void>(resolve => { server?.close(() => resolve()) })
  })

  const listen = async (routes: Record<string, string | [number, string]>): Promise<string> => {
    server?.close()
    server = createServer((request, response) => {
      const route = routes[request.url ?? '']
      const [status, textBody] = Array.isArray(route) ? route : [200, route ?? '']
      response.writeHead(route === undefined ? 404 : status, { 'content-type': 'application/json' })
      response.end(textBody)
    })
    await new Promise<void>(resolve => { server!.listen(0, '127.0.0.1', resolve) })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    return base
  }

  it('fetches and validates a published manifest', async () => {
    const origin = await listen({ '/engine-manifest.json': JSON.stringify(valid) })
    expect(await fetchEngineManifest(`${origin}/engine-manifest.json`)).toEqual(valid)
  })

  it('reads a 404, a malformed body, and an unreachable host as "not available"', async () => {
    const origin = await listen({ '/broken.json': '{not json', '/wrong.json': JSON.stringify({ ...valid, schemaVersion: 7 }) })
    expect(await fetchEngineManifest(`${origin}/missing.json`)).toBeUndefined()
    expect(await fetchEngineManifest(`${origin}/broken.json`)).toBeUndefined()
    expect(await fetchEngineManifest(`${origin}/wrong.json`)).toBeUndefined()
    expect(await fetchEngineManifest('http://127.0.0.1:9/engine-manifest.json')).toBeUndefined()
  })

  it('gives up once its request budget passes', async () => {
    const hanging = createServer(() => { /* never answers */ })
    await new Promise<void>(resolve => { hanging.listen(0, '127.0.0.1', resolve) })
    try {
      const url = `http://127.0.0.1:${(hanging.address() as AddressInfo).port}/engine-manifest.json`
      expect(await fetchEngineManifest(url, { timeoutMs: 100 })).toBeUndefined()
    } finally {
      hanging.closeAllConnections?.()
      await new Promise<void>(resolve => { hanging.close(() => resolve()) })
    }
  })
})
