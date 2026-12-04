#!/usr/bin/env node
// Fills resources/engine/ with rs-server.exe before packaging. The directory is
// git-ignored; CI populates it from the freshly built archive, and a developer can take
// it from a local directory or download a GitHub release.
//
//   node scripts/fetch-engine.mjs --from-dir <dir>       # a directory holding the release archive
//   node scripts/fetch-engine.mjs [--repo owner/name] [--tag vX.Y.Z]
//
// Plain Node (22 or newer), no dependencies. The archive's SHA-256 is verified whenever a
// manifest is available, and an engine-manifest.json is always written next to the engine.

import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Asset name, shared with the reference project and the release workflow. */
const ARCHIVE_NAME = 'rapidspeech-win32-x64.tar.gz'
const MANIFEST_NAME = 'engine-manifest.json'
const EXE_NAME = 'rs-server.exe'
/** Everything an archive may contribute; the engine directory never receives other files. */
const ALLOWED_FILES = [EXE_NAME, 'NOTICE.txt', 'ggml-LICENSE', 'rapidspeech-LICENSE']
/** This project's releases carry a manifest; the reference project's carry none. */
const DEFAULT_REPO = 'yoletPig/rapidspeech-for-windows'
const FALLBACK_REPO = 'yoletPig/dsh-plugin-rapidspeech'
const DEFAULT_DEST = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'resources', 'engine')
const API_ROOT = 'https://api.github.com'
const API_TIMEOUT_MS = 30_000
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const EXTRACT_TIMEOUT_MS = 120_000

class FetchError extends Error {
  constructor(message) {
    super(message)
    this.name = 'FetchError'
  }
}

/**
 * Read the command line.
 * @param {string[]} argv - arguments after the script path.
 * @returns {{ fromDir: string | undefined, repo: string, tag: string | undefined, dest: string, help: boolean }} the options.
 */
function parseArguments(argv) {
  const options = { fromDir: undefined, repo: DEFAULT_REPO, tag: undefined, dest: DEFAULT_DEST, help: false }
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]
    const value = () => {
      const next = argv[index + 1]
      if (next === undefined || next.startsWith('--')) throw new FetchError(`${argument} needs a value`)
      index += 1
      return next
    }
    if (argument === '--from-dir') options.fromDir = resolve(value())
    else if (argument === '--repo') options.repo = value()
    else if (argument === '--tag') options.tag = value()
    else if (argument === '--dest') options.dest = resolve(value())
    else if (argument === '--help' || argument === '-h') options.help = true
    else throw new FetchError(`unknown option ${argument}`)
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(options.repo)) throw new FetchError('--repo must look like owner/name')
  return options
}

function usage() {
  return [
    'Usage: node scripts/fetch-engine.mjs [--from-dir <dir>] [--repo owner/name] [--tag <tag>] [--dest <dir>]',
    '',
    '  --from-dir <dir>   take the engine from a directory that holds',
    `                     ${ARCHIVE_NAME} (plus ${MANIFEST_NAME} when the release has one),`,
    `                     or from an already extracted directory that holds ${EXE_NAME}`,
    `  --repo owner/name   GitHub repository to download from (default: ${DEFAULT_REPO})`,
    '  --tag <tag>        release tag to download (default: the latest release)',
    '  --dest <dir>       where to install (default: resources/engine)',
  ].join('\n')
}

/**
 * @param {string} path - file to read.
 * @returns {Promise<any>} the parsed value, or undefined when the file does not exist.
 */
async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw new FetchError(`${path} is not valid JSON: ${error.message}`)
  }
}

/**
 * @param {string} path - path to test.
 * @returns {Promise<boolean>} true when the path exists.
 */
async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * Ask the GitHub API for one release.
 * @param {string} repo - `owner/name`.
 * @param {string | undefined} tag - a tag, or undefined for the latest release.
 * @returns {Promise<any>} the release, or undefined when there is none.
 */
async function fetchRelease(repo, tag) {
  const suffix = tag === undefined ? 'latest' : `tags/${encodeURIComponent(tag)}`
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'rapidspeech-for-windows fetch-engine' }
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN
  if (token !== undefined && token !== '') headers.Authorization = `Bearer ${token}`
  let response
  try {
    response = await fetch(`${API_ROOT}/repos/${repo}/releases/${suffix}`, { headers, signal: AbortSignal.timeout(API_TIMEOUT_MS) })
  } catch (error) {
    throw new FetchError(`could not reach ${API_ROOT}: ${error.message}`)
  }
  if (response.status === 404) return undefined
  if (!response.ok) throw new FetchError(`GitHub answered ${response.status} for ${repo} releases/${suffix}`)
  return await response.json()
}

/**
 * Pick an asset out of a release by name.
 * @param {any} release - GitHub release object.
 * @param {string} name - asset name.
 * @returns {{ browser_download_url: string } | undefined} the asset, or undefined.
 */
function findAsset(release, name) {
  return release?.assets?.find(asset => asset.name === name)
}

/**
 * Download a URL to a file while hashing it.
 * @param {string} url - asset URL.
 * @param {string} destination - file to write.
 * @returns {Promise<{ sha256: string, bytes: number }>} the lowercase SHA-256 and the size in bytes.
 */
async function download(url, destination) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
  if (!response.ok || response.body === null) throw new FetchError(`download failed: HTTP ${response.status} for ${url}`)
  const hash = createHash('sha256')
  let bytes = 0
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length
      hash.update(chunk)
      callback(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(destination, { mode: 0o600 }))
  return { sha256: hash.digest('hex'), bytes }
}

/**
 * Compute the SHA-256 of a file on disk.
 * @param {string} path - file to hash.
 * @returns {Promise<string>} the lowercase hex digest.
 */
async function sha256OfFile(path) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  return hash.digest('hex')
}

/**
 * Whether a tar member stays inside the extraction directory.
 * @param {string} entry - member name as tar prints it.
 * @returns {boolean} true when the entry is safe to extract.
 */
function isSafeEntry(entry) {
  const normalized = entry.replaceAll('\\', '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return false
  return !normalized.split('/').includes('..')
}

/**
 * Extract the archive into a fresh temporary directory and return its path. Members that
 * could escape the directory are refused first; nothing from the archive is executed.
 * @param {string} archive - the `.tar.gz` to extract.
 * @returns {Promise<string>} the directory the archive was extracted into.
 */
async function extractToTemp(archive) {
  const { stdout } = await execFileAsync('tar', ['-tzf', archive], { maxBuffer: 16 * 1024 * 1024 })
  const unsafe = stdout.split(/\r?\n/).filter(entry => entry !== '' && !isSafeEntry(entry))
  if (unsafe.length > 0) throw new FetchError(`archive has unsafe members: ${unsafe.slice(0, 3).join(', ')}`)
  const directory = await mkdtemp(join(tmpdir(), 'rapidspeech-engine-'))
  await execFileAsync('tar', ['-xzf', archive, '-C', directory, '--no-same-owner'], { timeout: EXTRACT_TIMEOUT_MS })
  return directory
}

/**
 * Find a file directly inside a directory.
 * @param {string} directory - directory that received an extraction.
 * @param {string} name - file name to look for.
 * @returns {Promise<string | undefined>} its path, or undefined.
 */
async function findFile(directory, name) {
  const path = join(directory, name)
  return await exists(path) ? path : undefined
}

/**
 * Read the upstream commit out of the NOTICE the release workflow writes.
 * @param {string} directory - directory that received an extraction.
 * @returns {Promise<string | undefined>} the commit hash, or undefined.
 */
async function commitFromNotice(directory) {
  const notice = await findFile(directory, 'NOTICE.txt')
  if (notice === undefined) return undefined
  const match = /RapidSpeech\.cpp @ ([0-9a-f]{7,40})/.exec(await readFile(notice, 'utf8'))
  return match?.[1]
}

/**
 * Fill in the fields a manifest may leave out.
 * @param {{ archiveUrl: unknown, archiveSha256: string, upstreamCommit: unknown, builtAt: unknown }} fields - what is known.
 * @returns {object} a complete `schemaVersion: 1` manifest.
 */
function buildManifest(fields) {
  const text = (value, fallback) => (typeof value === 'string' && value.trim() !== '' ? value : fallback)
  return {
    schemaVersion: 1,
    archiveUrl: text(fields.archiveUrl, 'unknown'),
    archiveSha256: fields.archiveSha256,
    upstreamCommit: text(fields.upstreamCommit, 'unknown'),
    builtAt: text(fields.builtAt, new Date().toISOString()),
    fileName: ARCHIVE_NAME,
  }
}

/**
 * Verify an archive against a manifest when the manifest declares a hash.
 * @param {string} archive - the archive on disk.
 * @param {any} manifest - the release manifest, when there is one.
 * @returns {Promise<string>} the archive's SHA-256.
 */
async function verifyArchive(archive, manifest) {
  const actual = await sha256OfFile(archive)
  const expected = manifest?.archiveSha256
  if (typeof expected === 'string' && /^[0-9a-f]{64}$/i.test(expected)) {
    if (expected.toLowerCase() !== actual) {
      throw new FetchError(`SHA-256 mismatch for ${ARCHIVE_NAME}\n  manifest: ${expected.toLowerCase()}\n  archive: ${actual}`)
    }
    console.log(`verified ${ARCHIVE_NAME} against the manifest (${actual})`)
  } else {
    console.log(`the manifest declares no SHA-256; computed ${actual}`)
  }
  return actual
}

/**
 * Replace the destination with the allowed files of an extracted directory and write the manifest.
 * @param {string} source - directory that received an extraction, or an extracted engine directory.
 * @param {object} manifest - the manifest to write alongside the engine.
 * @param {string} dest - directory to install into; replaced entirely.
 * @returns {Promise<string[]>} the installed file names.
 */
async function install(source, manifest, dest) {
  const present = []
  for (const name of ALLOWED_FILES) {
    const path = await findFile(source, name)
    if (path !== undefined) present.push([name, path])
  }
  if (!present.some(([name]) => name === EXE_NAME)) {
    throw new FetchError(`the source does not contain ${EXE_NAME} at its root`)
  }
  await rm(dest, { recursive: true, force: true })
  await mkdir(dest, { recursive: true })
  const installed = []
  for (const [name, path] of present) {
    await copyFile(path, join(dest, name))
    installed.push(name)
  }
  await writeFile(join(dest, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  installed.push(MANIFEST_NAME)
  return installed
}

async function report(installed, manifest, dest) {
  for (const name of installed) console.log(`installed ${join(dest, name)}`)
  console.log(`engine: upstream commit ${manifest.upstreamCommit}, built ${manifest.builtAt}`)
}

/**
 * Install from a local directory: one that holds the archive, or an already extracted one.
 * @param {string} directory - the source directory.
 * @param {string} dest - directory to install into.
 */
async function fromDirectory(directory, dest) {
  const archive = join(directory, ARCHIVE_NAME)
  if (await exists(archive)) {
    const manifest = await readJson(join(directory, MANIFEST_NAME))
    console.log(`using ${archive}`)
    const sha256 = await verifyArchive(archive, manifest)
    const extracted = await extractToTemp(archive)
    try {
      const complete = buildManifest({
        archiveUrl: manifest?.archiveUrl,
        archiveSha256: sha256,
        // A release manifest knows the commit; an ad-hoc archive only knows its NOTICE.
        upstreamCommit: manifest?.upstreamCommit ?? await commitFromNotice(extracted),
        builtAt: manifest?.builtAt,
      })
      await report(await install(extracted, complete, dest), complete, dest)
    } finally {
      await rm(extracted, { recursive: true, force: true })
    }
    return
  }
  if (await exists(join(directory, EXE_NAME))) {
    console.log(`using the extracted engine in ${directory}`)
    const manifest = await readJson(join(directory, MANIFEST_NAME))
    const complete = buildManifest({
      archiveUrl: manifest?.archiveUrl,
      archiveSha256: typeof manifest?.archiveSha256 === 'string' ? manifest.archiveSha256 : 'unknown',
      upstreamCommit: manifest?.upstreamCommit ?? await commitFromNotice(directory),
      builtAt: manifest?.builtAt,
    })
    await report(await install(directory, complete, dest), complete, dest)
    return
  }
  throw new FetchError(`${directory} holds neither ${ARCHIVE_NAME} nor ${EXE_NAME}`)
}

/**
 * Install from a GitHub release, falling back to the reference project's asset when this
 * project has no release yet.
 * @param {string} repo - `owner/name` to try first.
 * @param {string | undefined} tag - a tag, or undefined for the latest release.
 * @param {string} dest - directory to install into.
 */
async function fromRelease(repo, tag, dest) {
  let release = await fetchRelease(repo, tag)
  let asset = findAsset(release, ARCHIVE_NAME)
  if (asset === undefined && repo === DEFAULT_REPO && tag === undefined) {
    console.log(`${repo} has no ${ARCHIVE_NAME} release yet; falling back to ${FALLBACK_REPO}`)
    release = await fetchRelease(FALLBACK_REPO, undefined)
    asset = findAsset(release, ARCHIVE_NAME)
  }
  if (asset === undefined) throw new FetchError(`no release of ${repo} carries ${ARCHIVE_NAME}`)
  const manifestAsset = findAsset(release, MANIFEST_NAME)
  const folder = await mkdtemp(join(tmpdir(), 'rapidspeech-download-'))
  try {
    let manifest
    if (manifestAsset !== undefined) {
      const path = join(folder, MANIFEST_NAME)
      await download(manifestAsset.browser_download_url, path)
      manifest = await readJson(path)
    }
    const archive = join(folder, ARCHIVE_NAME)
    console.log(`downloading ${asset.browser_download_url}`)
    const { bytes } = await download(asset.browser_download_url, archive)
    console.log(`downloaded ${bytes} bytes`)
    const sha256 = await verifyArchive(archive, manifest)
    const extracted = await extractToTemp(archive)
    try {
      const complete = buildManifest({
        archiveUrl: manifest?.archiveUrl ?? asset.browser_download_url,
        archiveSha256: sha256,
        // Without a manifest the NOTICE inside the archive still names the commit.
        upstreamCommit: manifest?.upstreamCommit ?? await commitFromNotice(extracted),
        builtAt: manifest?.builtAt ?? release.published_at,
      })
      await report(await install(extracted, complete, dest), complete, dest)
    } finally {
      await rm(extracted, { recursive: true, force: true })
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }
  console.log(`installing the engine into ${options.dest}`)
  if (options.fromDir !== undefined) await fromDirectory(options.fromDir, options.dest)
  else await fromRelease(options.repo, options.tag, options.dest)
}

try {
  await main()
} catch (error) {
  console.error(`fetch-engine: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
