/**
 * Real-engine end to end, opt-in: it spawns an actual rs-server and transcribes real
 * audio, so it only runs when the coordinator points it at local assets:
 *
 *   RS_E2E_ENGINE=<path to rs-server> \
 *   RS_E2E_MODEL=<path to a catalog .gguf> \
 *   [RS_E2E_WAV=<path to a speech WAV>] \
 *   npx vitest run tests/main/engine.e2e.spec.ts
 *
 * Without the variables the whole file is skipped; CI never sets them.
 */
import { copyFile, mkdir, mkdtemp, readFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EngineManager, type EngineSettings } from '../../src/main/engine/lifecycle.js'
import { serverBinaryName } from '../../src/main/engine/manifest.js'
import { silentWave } from '../../src/shared/wav.js'

const ENGINE = process.env.RS_E2E_ENGINE
const MODEL = process.env.RS_E2E_MODEL
const WAV = process.env.RS_E2E_WAV
const RUN = ENGINE !== undefined && MODEL !== undefined
/** Model load takes under a second warm; the budget also covers a cold AV scan. */
const TEST_TIMEOUT_MS = 180_000

describe.skipIf(!RUN)('real engine end to end', () => {
  it('spawns the real server, passes its self-test, and transcribes audio', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'rapidspeech-e2e-'))
    await mkdir(join(dataDir, 'bin'), { recursive: true })
    await mkdir(join(dataDir, 'models'), { recursive: true })
    // Both assets sit where the manager resolves them, so nothing is downloaded.
    await copyFile(ENGINE!, join(dataDir, 'bin', serverBinaryName()))
    await symlink(MODEL!, join(dataDir, 'models', 'xasr-q8_0.gguf'))

    const settings: EngineSettings = {
      modelId: 'xasr-q8_0', threads: 4, extraServerArgs: [], idleTimeoutMs: 0, stripControlTokens: true,
    }
    const manager = new EngineManager({
      dataDir,
      bundledEngineDir: join(dataDir, 'bin'),
      settings: () => settings,
      avx2: true,
      binaryUrl: undefined,
      log: line => { process.stdout.write(`[engine] ${line}\n`) },
    })

    expect(await manager.prepare()).toBe(true)
    const info = manager.info()
    expect(info.binaryOrigin).toBe('updated')
    expect(info.pid).toBeDefined()
    expect(info.port).toBeDefined()

    const wav = WAV === undefined ? silentWave(0.5) : new Uint8Array(await readFile(WAV))
    const result = await manager.transcribe(wav)
    if (WAV === undefined) expect(result.text).toBe('')
    else expect(result.text.trim().length).toBeGreaterThan(0)
    expect(result.durationSeconds).toBeGreaterThan(0)

    const pid = info.pid!
    await manager.dispose()
    // The engine process must be gone once the manager let go of it.
    let alive = true
    try { process.kill(pid, 0) } catch { alive = false }
    expect(alive, `engine pid ${pid} should have exited`).toBe(false)
  }, TEST_TIMEOUT_MS)
})
