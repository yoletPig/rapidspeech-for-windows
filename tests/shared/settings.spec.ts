/** Settings schema: defaults, validation, and partial updates. */
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, parseSettings, parseSettingsPatch } from '../../src/shared/settings.js'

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
