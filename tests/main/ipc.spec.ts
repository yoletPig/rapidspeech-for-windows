/** IPC surface: every channel registered, senders trusted, payloads validated, services called with parsed values. */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AppInfo, EngineInfo, EngineState, ModelEntry } from '../../src/shared/engine.js'
import { IPC_INVOKE, IPC_EVENTS } from '../../src/shared/ipc.js'
import type { SessionOutcome } from '../../src/shared/session.js'
import { DEFAULT_SETTINGS, parseSettings, type AppSettings, type SettingsPatch } from '../../src/shared/settings.js'
import {
  createIpcHandlers, isTrustedSender, registerIpc, type IpcDeps, type IpcMainPort, type IpcSender,
} from '../../src/main/ipc.js'
import { SettingsStore } from '../../src/main/settings/store.js'

const appInfo: AppInfo = {
  version: '0.1.0', electron: '44.0.0', chrome: '140.0.0.0', node: '22.0.0', platform: 'win32', arch: 'x64',
  avx2: true, dataDir: 'C:\\Data', logsDir: 'C:\\Data\\logs', modelsDir: 'C:\\Data\\models', bundledEngineDir: 'C:\\App\\resources\\engine',
}

const entry: ModelEntry = {
  id: 'xasr-q8_0', displayName: 'X-ASR', fileName: 'xasr-q8_0.gguf', bytes: 1, sha256: 'a'.repeat(64), sources: [],
  languages: ['auto'], state: 'ready', active: true,
}

/** Every service call is a spy; results are the ones the contract promises. */
function deps(overrides: Partial<IpcDeps> = {}): IpcDeps {
  let settings: AppSettings = { ...DEFAULT_SETTINGS }
  return {
    store: {
      get: vi.fn((): AppSettings => settings),
      update: vi.fn((patch: unknown) => { settings = parseSettings({ ...settings, ...(patch as SettingsPatch) }); return settings }),
    },
    engine: {
      state: { phase: 'ready', since: 0 } satisfies EngineState,
      info: vi.fn((): EngineInfo => ({
        state: { phase: 'ready', since: 0 }, binaryPath: 'C:/Data/bin/rs-server.exe', binaryOrigin: 'updated',
        upstreamCommit: 'abc', modelId: 'xasr-q8_0', modelPath: 'C:\\Data\\models\\xasr-q8_0.gguf', pid: 7, port: 8080,
        lastExit: undefined, avx2: true,
      })),
      logs: vi.fn(() => 'log tail'),
      listModels: vi.fn(() => [entry]),
      downloadModel: vi.fn(async () => undefined),
      cancelDownload: vi.fn(),
      deleteModel: vi.fn(async () => undefined),
      restart: vi.fn(async () => true),
    },
    session: {
      start: vi.fn(async () => ({ ok: true, sessionId: 4 })),
      stop: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
      handleRecordingStarted: vi.fn(),
      handleRecordingResult: vi.fn(),
      injectText: vi.fn(async (text: string): Promise<SessionOutcome> =>
        ({ kind: 'inserted', code: 'inserted', chars: text.length })),
    },
    hotkey: { validate: vi.fn(() => ({ valid: true })) },
    autostart: { setOpenAtLogin: vi.fn(() => true) },
    appInfo,
    openExternal: vi.fn(async () => undefined),
    openPath: vi.fn(async () => undefined),
    ...overrides,
  }
}

interface FakeIpc extends IpcMainPort {
  readonly handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown>
  readonly removed: string[]
}

/** An `ipcMain` that records handlers; `call` invokes one the way `ipcRenderer.invoke` would. */
function fakeIpc(): FakeIpc & {
  call(channel: string, payload?: unknown, sender?: Partial<IpcSender>): Promise<unknown>
} {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const removed: string[] = []
  const trusted: IpcSender = { frameUrl: 'file:///C:/App/out/renderer/settings/index.html' }
  return {
    handlers,
    removed,
    handle: (channel, listener) => { handlers.set(channel, listener) },
    removeHandler: (channel) => { handlers.delete(channel); removed.push(channel) },
    // Omitting the sender means a trusted frame; passing `{}` means "no frame URL", as a
    // hostile caller would produce, and must stay untrusted.
    call: async (channel, payload, sender) => {
      const frameUrl = sender === undefined ? trusted.frameUrl : sender.frameUrl
      return handlers.get(channel)!({ senderFrame: { url: frameUrl } }, payload) as Promise<unknown>
    },
  }
}

const wav = new Uint8Array(64)

describe('registerIpc', () => {
  it('registers one handler per contract channel and removes them all on dispose', () => {
    const ipc = fakeIpc()
    const dispose = registerIpc(ipc, deps(), () => true)
    const channels = Object.values(IPC_INVOKE)
    expect([...ipc.handlers.keys()].sort()).toEqual([...channels].sort())
    expect(Object.keys(createIpcHandlers(deps())).sort()).toEqual([...channels].sort())
    dispose()
    expect(ipc.handlers.size).toBe(0)
    expect(ipc.removed.sort()).toEqual([...channels].sort())
    // Broadcast channels are never invokable.
    for (const channel of Object.values(IPC_EVENTS)) expect(ipc.handlers.has(channel)).toBe(false)
  })

  it('rejects an untrusted sender before any service is touched', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, sender => isTrustedSender(sender, undefined))
    await expect(() => ipc.call(IPC_INVOKE.settingsGet, undefined, { frameUrl: 'https://evil.example/' }))
      .rejects.toThrow('Untrusted IPC sender')
    await expect(() => ipc.call(IPC_INVOKE.sessionStart, undefined, {})).rejects.toThrow('Untrusted IPC sender')
    expect(d.store.get).not.toHaveBeenCalled()
    expect(d.session.start).not.toHaveBeenCalled()
  })
})

describe('isTrustedSender', () => {
  const dev = 'http://localhost:5173'
  it('accepts our packaged pages and the dev server origin', () => {
    expect(isTrustedSender({ frameUrl: 'file:///C:/App/out/renderer/overlay/index.html' }, undefined)).toBe(true)
    expect(isTrustedSender({ frameUrl: 'http://localhost:5173/settings/index.html' }, dev)).toBe(true)
    expect(isTrustedSender({ frameUrl: dev }, dev)).toBe(true)
  })

  it('refuses everything else', () => {
    expect(isTrustedSender({ frameUrl: undefined }, dev)).toBe(false)
    expect(isTrustedSender({ frameUrl: 'https://evil.example/' }, dev)).toBe(false)
    expect(isTrustedSender({ frameUrl: 'http://localhost:5174/' }, dev)).toBe(false)
    expect(isTrustedSender({ frameUrl: 'http://localhost:5173/' }, undefined)).toBe(false)
    expect(isTrustedSender({ frameUrl: 'about:blank' }, dev)).toBe(false)
    expect(isTrustedSender({ frameUrl: 'not a url' }, dev)).toBe(false)
  })
})

describe('invoke handlers', () => {
  it('reads and writes settings through the store', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, () => true)
    expect(await ipc.call(IPC_INVOKE.settingsGet)).toEqual(DEFAULT_SETTINGS)
    expect(await ipc.call(IPC_INVOKE.settingsSet, { threads: 6 })).toEqual({ ...DEFAULT_SETTINGS, threads: 6 })
    expect(d.store.update).toHaveBeenCalledWith({ threads: 6 })
    expect(await ipc.call(IPC_INVOKE.wizardDone)).toEqual({ ...DEFAULT_SETTINGS, threads: 6, wizardDone: true })
  })

  it('validates a settings patch for real through a real store', async () => {
    const store = new SettingsStore({ file: join(await mkdtemp(join(tmpdir(), 'rapidspeech-ipc-')), 'config.json') })
    const ipc = fakeIpc()
    registerIpc(ipc, deps({ store }), () => true)
    expect(await ipc.call(IPC_INVOKE.settingsSet, { threads: 6, wizardDone: true })).toMatchObject({ threads: 6, wizardDone: true })
    await expect(() => ipc.call(IPC_INVOKE.settingsSet, { threads: 0 })).rejects.toThrow()
    expect(store.get().threads).toBe(6)
  })

  it('returns the app info and opens directories and allowed links', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, () => true)
    expect(await ipc.call(IPC_INVOKE.appInfo)).toEqual(appInfo)
    expect(await ipc.call(IPC_INVOKE.openPath, { kind: 'dataDir' })).toBeUndefined()
    expect(d.openPath).toHaveBeenLastCalledWith('C:\\Data')
    await ipc.call(IPC_INVOKE.openPath, { kind: 'logsDir' })
    expect(d.openPath).toHaveBeenLastCalledWith('C:\\Data\\logs')
    // The engine directory is the one of the binary in use, not the bundled one.
    // Forward slashes keep the expected dirname the same on Linux and Windows.
    await ipc.call(IPC_INVOKE.openPath, { kind: 'engineDir' })
    expect(d.openPath).toHaveBeenLastCalledWith('C:/Data/bin')
    await ipc.call(IPC_INVOKE.openPath, { kind: 'url', url: 'ms-settings:privacy-microphone' })
    await ipc.call(IPC_INVOKE.openPath, { kind: 'url', url: 'https://github.com/yoletPig/rapidspeech-for-windows' })
    expect(d.openExternal).toHaveBeenNthCalledWith(1, 'ms-settings:privacy-microphone')
    expect(d.openExternal).toHaveBeenNthCalledWith(2, 'https://github.com/yoletPig/rapidspeech-for-windows')
  })

  it('refuses links outside the allow-list and malformed open-path requests', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, () => true)
    for (const url of ['file:///C:/Windows/notepad.exe', 'javascript:alert(1)', 'cmd.exe /c calc', 'ftp://x/', 'https:///']) {
      await expect(() => ipc.call(IPC_INVOKE.openPath, { kind: 'url', url }), url).rejects.toThrow()
    }
    await expect(() => ipc.call(IPC_INVOKE.openPath, { kind: 'url' })).rejects.toThrow('Invalid payload')
    await expect(() => ipc.call(IPC_INVOKE.openPath, { kind: 'recycleBin' })).rejects.toThrow('Invalid payload')
    expect(d.openExternal).not.toHaveBeenCalled()
    expect(d.openPath).not.toHaveBeenCalled()
  })

  it('registers autostart and records the setting', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, () => true)
    expect(await ipc.call(IPC_INVOKE.setOpenAtLogin, true)).toBeUndefined()
    expect(d.autostart.setOpenAtLogin).toHaveBeenCalledWith(true)
    expect(d.store.update).toHaveBeenCalledWith({ openAtLogin: true })
    await expect(() => ipc.call(IPC_INVOKE.setOpenAtLogin, 'yes')).rejects.toThrow('Invalid payload')
    expect(d.autostart.setOpenAtLogin).toHaveBeenCalledTimes(1)
  })

  it('validates the hotkey against the current trigger mode', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, () => true)
    expect(await ipc.call(IPC_INVOKE.hotkeyValidate, { accelerator: 'Ctrl+Alt+T' })).toEqual({ valid: true })
    expect(d.hotkey.validate).toHaveBeenCalledWith('Ctrl+Alt+T', 'hold')
    await expect(() => ipc.call(IPC_INVOKE.hotkeyValidate, { accelerator: '' })).rejects.toThrow('accelerator')
    await expect(() => ipc.call(IPC_INVOKE.hotkeyValidate, {})).rejects.toThrow('accelerator')
  })

  it('drives sessions and relays recorder events', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, () => true)
    expect(await ipc.call(IPC_INVOKE.sessionStart)).toEqual({ ok: true, sessionId: 4 })
    expect(d.session.start).toHaveBeenCalledWith('manual')
    await ipc.call(IPC_INVOKE.sessionStop)
    await ipc.call(IPC_INVOKE.sessionCancel)
    expect(d.session.stop).toHaveBeenCalledTimes(1)
    expect(d.session.cancel).toHaveBeenCalledTimes(1)
    await ipc.call(IPC_INVOKE.overlayReady)

    await ipc.call(IPC_INVOKE.recordingStarted, { sessionId: 4 })
    expect(d.session.handleRecordingStarted).toHaveBeenCalledWith(4)
    await ipc.call(IPC_INVOKE.recordingResult, { sessionId: 4, ok: true, wav, durationSeconds: 1.5 })
    await ipc.call(IPC_INVOKE.recordingResult, { sessionId: 4, ok: false, error: 'permission', message: 'denied' })
    expect(d.session.handleRecordingResult).toHaveBeenNthCalledWith(1, { sessionId: 4, ok: true, wav, durationSeconds: 1.5 })
    expect(d.session.handleRecordingResult).toHaveBeenNthCalledWith(2, { sessionId: 4, ok: false, error: 'permission', message: 'denied' })
  })

  it('rejects malformed recorder payloads with a message naming the field', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, () => true)
    const bad: readonly [unknown, RegExp][] = [
      [{ sessionId: 0 }, /sessionId/],
      [{ sessionId: '4' }, /sessionId/],
      [{ sessionId: 4, ok: true, durationSeconds: 1 }, /wav/],
      [{ sessionId: 4, ok: true, wav: 'not bytes', durationSeconds: 1 }, /wav/],
      [{ sessionId: 4, ok: true, wav, durationSeconds: -1 }, /durationSeconds/],
      [{ sessionId: 4, ok: false }, /error/],
      [{ sessionId: 4, ok: false, error: 'explode' }, /error/],
      [{ sessionId: 4, ok: 'yes' }, /payload|ok/],
    ]
    for (const [payload, pattern] of bad) {
      await expect(() => ipc.call(IPC_INVOKE.recordingResult, payload), JSON.stringify(payload)).rejects.toThrow(pattern)
    }
    expect(d.session.handleRecordingResult).not.toHaveBeenCalled()
  })

  it('types test text, reports engine status, tails logs, and restarts', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, () => true)
    expect(await ipc.call(IPC_INVOKE.injectTest, { text: '试一试' })).toEqual({ kind: 'inserted', code: 'inserted', chars: 3 })
    await expect(() => ipc.call(IPC_INVOKE.injectTest, { text: 'x'.repeat(100_001) })).rejects.toThrow('text')
    expect(await ipc.call(IPC_INVOKE.engineStatus)).toMatchObject({ pid: 7, binaryOrigin: 'updated' })
    expect(await ipc.call(IPC_INVOKE.engineLogs)).toEqual({ tail: 'log tail' })
    expect(d.engine.logs).toHaveBeenLastCalledWith(undefined)
    await ipc.call(IPC_INVOKE.engineLogs, { maxChars: 500 })
    expect(d.engine.logs).toHaveBeenLastCalledWith(500)
    await expect(() => ipc.call(IPC_INVOKE.engineLogs, { maxChars: 0 })).rejects.toThrow('maxChars')
    await expect(() => ipc.call(IPC_INVOKE.engineLogs, { maxChars: 'many' })).rejects.toThrow('maxChars')
    await ipc.call(IPC_INVOKE.engineRestart)
    expect(d.engine.restart).toHaveBeenCalledTimes(1)
  })

  it('lists, downloads, cancels, deletes, and selects models', async () => {
    const ipc = fakeIpc()
    const d = deps()
    registerIpc(ipc, d, () => true)
    expect(await ipc.call(IPC_INVOKE.modelsList)).toEqual([entry])
    await ipc.call(IPC_INVOKE.modelDownload, { id: 'xasr-q8_0', source: 'https://www.modelscope.cn' })
    expect(d.engine.downloadModel).toHaveBeenCalledWith({ id: 'xasr-q8_0', source: 'https://www.modelscope.cn' })
    await expect(() => ipc.call(IPC_INVOKE.modelDownload, { id: '' })).rejects.toThrow('id')
    await expect(() => ipc.call(IPC_INVOKE.modelDownload, { id: 'x', source: '' })).rejects.toThrow('source')
    await ipc.call(IPC_INVOKE.modelCancel)
    expect(d.engine.cancelDownload).toHaveBeenCalledTimes(1)
    await ipc.call(IPC_INVOKE.modelDelete, { id: 'xasr-q8_0' })
    expect(d.engine.deleteModel).toHaveBeenCalledWith('xasr-q8_0')

    // Selecting a downloaded model updates the settings and restarts a live engine.
    expect(await ipc.call(IPC_INVOKE.modelSelect, { id: 'xasr-q8_0' })).toMatchObject({ modelId: 'xasr-q8_0' })
    expect(d.store.update).toHaveBeenCalledWith({ modelId: 'xasr-q8_0' })
    expect(d.engine.restart).toHaveBeenCalledTimes(1)

    // A model that was never downloaded is refused, and a stopped engine is not restarted.
    await expect(() => ipc.call(IPC_INVOKE.modelSelect, { id: 'funasr-nano-q4_k_m' })).rejects.toThrow('has not been downloaded')
    ;(d.engine.listModels as ReturnType<typeof vi.fn>).mockReturnValueOnce([{ ...entry, id: 'other' }])
    ;(d.engine.state as { phase: string }).phase = 'unprepared'
    await ipc.call(IPC_INVOKE.modelSelect, { id: 'other' })
    expect(d.engine.restart).toHaveBeenCalledTimes(1)
  })
})
