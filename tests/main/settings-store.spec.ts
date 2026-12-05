/** Settings persistence: defaults, merge semantics, atomic writes, corrupt-file recovery, and change side effects. */
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/shared/settings.js'
import { SettingsStore, applySettingsEffects } from '../../src/main/settings/store.js'

async function configPath(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), 'rapidspeech-settings-')), 'config.json')
}

describe('SettingsStore', () => {
  it('starts from defaults and writes them when no file exists', async () => {
    const file = await configPath()
    const store = new SettingsStore({ file })
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(DEFAULT_SETTINGS)
    expect(store.recovered).toBe(false)
    // No temp file survived the write.
    expect(await readdir(join(file, '..'))).toEqual(['config.json'])
  })

  it('loads a stored file and fills missing keys from defaults', async () => {
    const file = await configPath()
    await writeFile(file, JSON.stringify({ threads: 8, locale: 'en-US' }))
    const store = new SettingsStore({ file })
    expect(store.get()).toMatchObject({ threads: 8, locale: 'en-US', hotkey: DEFAULT_SETTINGS.hotkey })
    expect(store.recovered).toBe(false)
  })

  it('merges only the keys a patch sends and persists the whole result', async () => {
    const file = await configPath()
    const store = new SettingsStore({ file })
    const next = store.update({ threads: 8 })
    expect(next.threads).toBe(8)
    // Everything the patch did not mention keeps its value.
    expect(next).toEqual({ ...DEFAULT_SETTINGS, threads: 8 })
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(next)
    store.update({ threads: 2, idleTimeoutMs: 0, extraServerArgs: ['--foo'] })
    expect(store.get()).toEqual({ ...DEFAULT_SETTINGS, threads: 2, idleTimeoutMs: 0, extraServerArgs: ['--foo'] })
    expect(await readdir(join(file, '..'))).toEqual(['config.json'])
  })

  it('rejects an invalid patch and leaves disk and memory untouched', async () => {
    const file = await configPath()
    const store = new SettingsStore({ file })
    const before = await readFile(file, 'utf8')
    expect(() => store.update({ threads: 0 })).toThrow()
    expect(() => store.update({ threads: 65 })).toThrow()
    expect(() => store.update({ hotkey: '' })).toThrow()
    expect(() => store.update({ triggerMode: 'press' })).toThrow()
    expect(() => store.update({ clipboardRestoreDelayMs: 99 })).toThrow()
    expect(() => store.update('junk')).toThrow()
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(await readFile(file, 'utf8')).toBe(before)
  })

  it('drops unknown keys from a patch', async () => {
    const store = new SettingsStore({ file: await configPath() })
    expect(store.update({ threads: 3, nonsense: true } as never)).toMatchObject({ threads: 3 })
    expect(store.get()).not.toHaveProperty('nonsense')
  })

  it('notifies subscribers with the new and the previous settings', async () => {
    const store = new SettingsStore({ file: await configPath() })
    const listener = vi.fn()
    const unsubscribe = store.subscribe(listener)
    store.update({ sounds: 'subtle' })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenLastCalledWith(
      { ...DEFAULT_SETTINGS, sounds: 'subtle' }, DEFAULT_SETTINGS,
    )
    unsubscribe()
    store.update({ sounds: 'off' })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('moves a corrupt file aside and starts from defaults', async () => {
    const file = await configPath()
    await writeFile(file, '{ not json')
    const log = { info: vi.fn(), warn: vi.fn() }
    const store = new SettingsStore({ file, log, now: () => Date.UTC(2026, 11, 5, 6, 30, 0) })
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(store.recovered).toBe(true)
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Settings file is unusable'))
    const names = (await readdir(join(file, '..'))).sort()
    expect(names).toEqual(['config.json', 'config.json.bak-2026-12-05T06-30-00-000Z'])
    expect(await readFile(join(file, '..', names[0]!), 'utf8')).toBe(JSON.stringify(DEFAULT_SETTINGS, null, 2))
    expect(await readFile(join(file, '..', names[1]!), 'utf8')).toBe('{ not json')
  })

  it('moves an invalid file aside as well, keeping its valid-looking content in the backup', async () => {
    const file = await configPath()
    await writeFile(file, JSON.stringify({ threads: 8, idleTimeoutMs: -5 }))
    const store = new SettingsStore({ file })
    expect(store.recovered).toBe(true)
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    const [backup] = (await readdir(join(file, '..'))).filter(name => name.startsWith('config.json.bak-'))
    expect(JSON.parse(await readFile(join(file, '..', backup!), 'utf8'))).toEqual({ threads: 8, idleTimeoutMs: -5 })
  })

  it('keeps serving defaults when the disk cannot be written', async () => {
    // A regular file where the config directory should be makes the directory creation fail.
    const dir = await mkdtemp(join(tmpdir(), 'rapidspeech-settings-ro-'))
    await writeFile(join(dir, 'blocker'), 'not a directory')
    const log = { info: vi.fn(), warn: vi.fn() }
    const store = new SettingsStore({ file: join(dir, 'blocker', 'config.json'), log })
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Could not write the settings file'))
    expect(store.recovered).toBe(false)
  })
})

describe('applySettingsEffects', () => {
  // Deliberately un-annotated: the inferred type keeps the vi.fn members mockable while the
  // object itself stays assignable to SettingsEffectDeps.
  function effects() {
    return {
      registerHotkey: vi.fn((_accelerator: string, _triggerMode: AppSettings['triggerMode']): { valid: boolean; issue?: string | undefined } => ({ valid: true })),
      notifyHotkeyConflict: vi.fn((_accelerator: string) => undefined),
      engineSettingsChanged: vi.fn(() => undefined),
      syncOpenAtLogin: vi.fn((_openAtLogin: boolean) => undefined),
      prewarm: vi.fn(() => undefined),
    }
  }

  const previous = { ...DEFAULT_SETTINGS }

  it('registers the hotkey once at startup and prewarms when the settings ask for it', () => {
    const e = effects()
    applySettingsEffects(e, { ...previous, prewarm: true }, undefined)
    expect(e.registerHotkey).toHaveBeenCalledWith(previous.hotkey, 'hold')
    expect(e.syncOpenAtLogin).toHaveBeenCalledWith(false)
    expect(e.engineSettingsChanged).not.toHaveBeenCalled()
    expect(e.prewarm).toHaveBeenCalledTimes(1)
  })

  it('does not prewarm at startup when it is off', () => {
    const e = effects()
    applySettingsEffects(e, previous, undefined)
    expect(e.prewarm).not.toHaveBeenCalled()
  })

  it('tells the engine about model, threads, arguments, and idle changes only', () => {
    const e = effects()
    const patches: readonly Partial<AppSettings>[] = [
      { modelId: 'sense-voice-small-q4_k' }, { threads: 8 }, { extraServerArgs: ['--x'] }, { idleTimeoutMs: 1000 },
    ]
    for (const patch of patches) {
      e.engineSettingsChanged.mockClear()
      applySettingsEffects(e, { ...previous, ...patch }, previous)
      expect(e.engineSettingsChanged).toHaveBeenCalledTimes(1)
    }
    e.engineSettingsChanged.mockClear()
    applySettingsEffects(e, { ...previous, insertMode: 'type', sounds: 'subtle' }, previous)
    expect(e.engineSettingsChanged).not.toHaveBeenCalled()
  })

  it('re-registers the hotkey only when it or the trigger mode changed', () => {
    const e = effects()
    applySettingsEffects(e, { ...previous, locale: 'en-US' }, previous)
    expect(e.registerHotkey).not.toHaveBeenCalled()
    applySettingsEffects(e, { ...previous, hotkey: 'Ctrl+Alt+T' }, previous)
    expect(e.registerHotkey).toHaveBeenLastCalledWith('Ctrl+Alt+T', 'hold')
    applySettingsEffects(e, { ...previous, triggerMode: 'toggle' }, previous)
    expect(e.registerHotkey).toHaveBeenLastCalledWith(previous.hotkey, 'toggle')
    expect(e.notifyHotkeyConflict).not.toHaveBeenCalled()
  })

  it('shows the conflict notification when the new hotkey is taken', () => {
    const e = effects()
    e.registerHotkey.mockReturnValueOnce({ valid: false, issue: 'conflict' })
    applySettingsEffects(e, { ...previous, hotkey: 'Ctrl+C' }, previous)
    expect(e.notifyHotkeyConflict).toHaveBeenCalledWith('Ctrl+C')
    // A malformed accelerator is not announced as a conflict.
    e.registerHotkey.mockReturnValueOnce({ valid: false, issue: 'malformed' })
    e.notifyHotkeyConflict.mockClear()
    applySettingsEffects(e, { ...previous, hotkey: 'nope' }, previous)
    expect(e.notifyHotkeyConflict).not.toHaveBeenCalled()
  })

  it('syncs autostart when the setting moved and prewarms only on a rising edge', () => {
    const e = effects()
    applySettingsEffects(e, { ...previous, openAtLogin: true }, previous)
    expect(e.syncOpenAtLogin).toHaveBeenCalledWith(true)
    applySettingsEffects(e, { ...previous, openAtLogin: true }, { ...previous, openAtLogin: true })
    expect(e.syncOpenAtLogin).toHaveBeenCalledTimes(1)
    applySettingsEffects(e, { ...previous, prewarm: true }, previous)
    expect(e.prewarm).toHaveBeenCalledTimes(1)
    // Staying on, or turning off, does not prewarm again.
    applySettingsEffects(e, { ...previous, prewarm: true }, { ...previous, prewarm: true })
    applySettingsEffects(e, previous, { ...previous, prewarm: true })
    expect(e.prewarm).toHaveBeenCalledTimes(1)
  })
})

describe('settings effects wiring', () => {
  it('does not stop the engine when a fresh parse yields equal engine settings', async () => {
    const store = new SettingsStore({ file: await configPath() })
    const engineSettingsChanged = vi.fn()
    const registerHotkey = vi.fn((_accelerator: string, _triggerMode: AppSettings['triggerMode']): { valid: boolean; issue?: string | undefined } => ({ valid: true }))
    const notifyHotkeyConflict = vi.fn()
    const syncOpenAtLogin = vi.fn()
    const prewarm = vi.fn()
    store.subscribe((next, previous) => applySettingsEffects(
      { registerHotkey, notifyHotkeyConflict, engineSettingsChanged, syncOpenAtLogin, prewarm }, next, previous))
    // Any patch rebuilds the settings object, including a fresh (but equal) extraServerArgs array.
    store.update({ sounds: 'subtle', inputDeviceId: 'device-1' })
    store.update({ locale: 'en-US' })
    expect(engineSettingsChanged).not.toHaveBeenCalled()
    store.update({ threads: 8 })
    expect(engineSettingsChanged).toHaveBeenCalledTimes(1)
  })
})
