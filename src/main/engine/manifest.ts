/** Engine release manifest: pins the archive hash and the upstream commit the engine was built from. */
import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

/** File name of the manifest shipped next to rs-server and published next to the release archive. */
export const ENGINE_MANIFEST_FILE = 'engine-manifest.json'

/** Request budget for fetching a manifest; a slow answer reads as "not available". */
export const MANIFEST_TIMEOUT_MS = 10_000

/** Shape of `engine-manifest.json`; every optional fact is simply absent when the publisher lacks it. */
export const engineManifestSchema = z.object({
  schemaVersion: z.literal(1),
  /** Release asset the facts belong to. */
  archiveUrl: z.url(),
  archiveSha256: z.string().regex(/^[\da-f]{64}$/).optional(),
  upstreamCommit: z.string().min(1).optional(),
  builtAt: z.string().min(1).optional(),
  fileName: z.string().min(1),
})

export type EngineManifest = z.infer<typeof engineManifestSchema>

/** Releases origin of the prebuilt engine archive. */
export const ENGINE_RELEASE_ORIGIN = 'https://github.com/yoletPig/rapidspeech-for-windows/releases/latest/download'

/** File name of the server executable for this platform; the Windows build ships rs-server.exe. */
export function serverBinaryName(): string {
  return process.platform === 'win32' ? 'rs-server.exe' : 'rs-server'
}

/** CI asset name for this platform. */
export function platformBinaryAsset(): string {
  return `rapidspeech-${process.platform}-${process.arch}.tar.gz`
}

/** Complete platform asset URL used when neither the data directory nor the bundle has the binary. */
export function platformBinaryUrl(): string {
  return `${ENGINE_RELEASE_ORIGIN}/${platformBinaryAsset()}`
}

/** File name of a download URL, query stripped. */
export function assetBasename(url: string): string {
  const path = new URL(url).pathname
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (name.length === 0) throw new Error(`Download URL has no file name: ${url}`)
  return decodeURIComponent(name)
}

/**
 * Validate raw manifest data.
 * @param input - parsed JSON from disk or a release server.
 * @returns the manifest.
 * @throws a ZodError naming the offending keys.
 */
export function parseEngineManifest(input: unknown): EngineManifest {
  return engineManifestSchema.parse(input)
}

/**
 * Locate the manifest published beside an archive.
 * @param archiveUrl - asset URL.
 * @returns the manifest URL at the same base URL.
 */
export function manifestUrlFor(archiveUrl: string): string {
  const url = new URL(archiveUrl)
  url.pathname = `${url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1)}${ENGINE_MANIFEST_FILE}`
  url.hash = ''
  return url.toString()
}

/**
 * Read the manifest stored inside a directory.
 * @param dir - directory holding `engine-manifest.json`.
 * @returns the manifest, or undefined when the file is absent or malformed.
 */
export function readEngineManifestSync(dir: string): EngineManifest | undefined {
  try {
    return parseEngineManifest(JSON.parse(readFileSync(join(dir, ENGINE_MANIFEST_FILE), 'utf8')))
  } catch {
    return undefined
  }
}

/**
 * Read the manifest stored inside a directory.
 * @param dir - directory holding `engine-manifest.json`.
 * @returns the manifest, or undefined when the file is absent or malformed.
 */
export async function readEngineManifest(dir: string): Promise<EngineManifest | undefined> {
  try {
    return parseEngineManifest(JSON.parse(await readFile(join(dir, ENGINE_MANIFEST_FILE), 'utf8')))
  } catch {
    return undefined
  }
}

/**
 * Fetch the manifest published next to an engine archive.
 * @param url - manifest URL.
 * @param options - network access, cancellation, and the request budget.
 * @returns the manifest, or undefined when it cannot be fetched or parsed; a missing manifest never blocks a download.
 */
export async function fetchEngineManifest(url: string, options: {
  readonly fetch?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
} = {}): Promise<EngineManifest | undefined> {
  const fetchImpl = options.fetch ?? fetch
  const timeout = AbortSignal.timeout(options.timeoutMs ?? MANIFEST_TIMEOUT_MS)
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  let response: Response
  try {
    response = await fetchImpl(url, { signal, redirect: 'follow' })
  } catch {
    return undefined
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  try {
    return parseEngineManifest(await response.json())
  } catch {
    return undefined
  }
}

/**
 * Pick the integrity hash for one archive, when the manifest really describes it.
 * @param manifest - fetched or stored manifest.
 * @param fileName - archive file name about to be downloaded.
 * @returns the pinned SHA-256, or undefined when there is nothing to verify against.
 */
export function archiveShaFor(manifest: EngineManifest | undefined, fileName: string): string | undefined {
  if (manifest === undefined || manifest.fileName !== fileName) return undefined
  return manifest.archiveSha256
}

/**
 * Store a manifest next to a downloaded binary so its upstream commit stays known.
 * @param dir - directory holding the binary.
 * @param manifest - manifest to persist; undefined leaves any existing file alone.
 */
export async function writeEngineManifest(dir: string, manifest: EngineManifest | undefined): Promise<void> {
  if (manifest === undefined) return
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, ENGINE_MANIFEST_FILE), JSON.stringify(manifest, null, 1))
}
