/** Settings schema: defaults, validation, and partial updates. */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS, engineSettingsChanged, parseSettings, parseSettingsPatch,
} from '../../src/shared/settings.js'

describe('settings schema', () => {
  it('matches the approved design defaults', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      hotkey: 'CommandOrControl+Alt+R', triggerMode: 'hold', maxDurationSeconds: 60, modelId: 'xasr-q8_0',
      insertMode: 'paste', restoreClipboard: true, clipboardRestoreDelayMs: 500, pasteShortcut: 'ctrlV',
      stripControlTokens: true, threads: 4, idleTimeoutMs: 300_000, prewarm: false, extraServerArgs: [],
      openAtLogin: false, startHidden: true, sounds: 'off', locale: 'system', wizardDone: false,
      echoCancellation: true, noiseSuppression: true, keepWarmSeconds: 0, inputDeviceId: '',
    })
  })

  it('applies defaults to missing and empty input', () => {
    expect(parseSettings({})).toEqual(DEFAULT_SETTINGS)
    expect(parseSettings(undefined)).toEqual(DEFAULT_SETTINGS)
    expect(parseSettings({ triggerMode: 'toggle' })).toMatchObject({ triggerMode: 'toggle', hotkey: DEFAULT_SETTINGS.hotkey })
  })

  it('rejects invalid values', () => {
    expect(() => parseSettings({ hotkey: '   ' })).toThrow()
    expect(() => parseSettings({ triggerMode: 'press' })).toThrow()
    expect(() => parseSettings({ clipboardRestoreDelayMs: 10 })).toThrow()
    expect(() => parseSettings({ maxDurationSeconds: 5_000 })).toThrow()
    expect(() => parseSettings({ threads: 0 })).toThrow()
    expect(() => parseSettings({ extraServerArgs: [''] })).toThrow()
  })

  it('drops unknown keys instead of storing them', () => {
    const settings = parseSettings({ triggerMode: 'toggle', notASetting: true })
    expect(settings).not.toHaveProperty('notASetting')
    expect(settings.triggerMode).toBe('toggle')
  })

  it('validates partial updates without requiring the rest', () => {
    expect(parseSettingsPatch({ threads: 8, wizardDone: true })).toEqual({ threads: 8, wizardDone: true })
    expect(parseSettingsPatch(undefined)).toEqual({})
    expect(() => parseSettingsPatch({ insertMode: 'telepathy' })).toThrow()
  })
})

describe('engineSettingsChanged', () => {
  const base = parseSettings({ extraServerArgs: ['--cpu', '-t', '2'] })

  it('ignores unrelated keys even when array instances are fresh', () => {
    // Every settings write produces a new settings object; the equal-content
    // extraServerArgs array must not count as an engine change.
    const next = parseSettings({ ...base, sounds: 'subtle' })
    expect(engineSettingsChanged(base, next)).toBe(false)
  })

  it('compares extraServerArgs by value', () => {
    // A fresh parse rebuilds the array; equal content must read as unchanged.
    const same = parseSettings({ ...base, extraServerArgs: ['--cpu', '-t', '2'] })
    expect(engineSettingsChanged(base, same)).toBe(false)
    expect(engineSettingsChanged(same, base)).toBe(false)
    const changed = parseSettings({ ...base, extraServerArgs: ['--cpu'] })
    expect(engineSettingsChanged(base, changed)).toBe(true)
    expect(engineSettingsChanged(changed, base)).toBe(true)
  })

  it('reports every scalar the engine consumes', () => {
    expect(engineSettingsChanged(base, parseSettings({ ...base, modelId: 'sense-voice-small-q4_k' }))).toBe(true)
    expect(engineSettingsChanged(base, parseSettings({ ...base, threads: 8 }))).toBe(true)
    expect(engineSettingsChanged(base, parseSettings({ ...base, idleTimeoutMs: 0 }))).toBe(true)
    expect(engineSettingsChanged(base, parseSettings({ ...base, hotkey: 'Ctrl+Alt+T' }))).toBe(false)
    expect(engineSettingsChanged(base, parseSettings({ ...base, insertMode: 'type' }))).toBe(false)
  })
})
