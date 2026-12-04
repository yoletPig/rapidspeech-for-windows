/**
 * Interface dictionaries: identical key sets, matching placeholders, and every shared
 * status message resolvable in both languages.
 */
import { describe, expect, it } from 'vitest'
import { MESSAGE_KEYS, resolveLocale, t, type Locale } from '../../src/shared/i18n.js'
import type { EngineMessageCode } from '../../src/shared/engine.js'
import type { SessionMessageCode } from '../../src/shared/session.js'
import { enUS } from '../../src/renderer/src/i18n/en-US.js'
import { durationText, placeholders, translate, UI_DICTIONARIES, UI_KEYS } from '../../src/renderer/src/i18n/index.js'
import { zhCN } from '../../src/renderer/src/i18n/zh-CN.js'

const LOCALES: readonly Locale[] = ['zh-CN', 'en-US']

/** Every session code of the frozen contract; the count check below fails if one is added. */
const SESSION_CODES: readonly SessionMessageCode[] = [
  'inserted', 'copied', 'focusChanged', 'empty', 'cancelled', 'busy', 'micPermission', 'micUnavailable',
  'deviceMissing', 'startTimeout', 'recorderFailed', 'engineUnavailable', 'engineFailed', 'requestFailed',
  'injectFailed', 'hotkeyConflict', 'unsupportedPlatform',
]

/** Every engine code of the frozen contract; the count check below fails if one is added. */
const ENGINE_CODES: readonly EngineMessageCode[] = [
  'firstRunDelay', 'missingBinary', 'binaryDownloadFailed', 'missingModel', 'modelDownloadFailed',
  'modelMismatch', 'unsupportedCpu', 'exited', 'timeout', 'probeFailed',
]

describe('interface dictionaries', () => {
  it('give zh-CN and en-US identical key sets', () => {
    const zh = Object.keys(zhCN).sort()
    const en = Object.keys(enUS).sort()
    expect(en).toEqual(zh)
    expect(zh.length).toBeGreaterThan(150)
  })

  it('export every dictionary key exactly once through UI_KEYS', () => {
    expect([...UI_KEYS].sort()).toEqual(Object.keys(zhCN).sort())
    expect(new Set(UI_KEYS).size).toBe(UI_KEYS.length)
    expect(Object.isFrozen(UI_KEYS)).toBe(true)
  })

  it('only hold non-empty, trimmed strings', () => {
    for (const locale of LOCALES) {
      for (const key of UI_KEYS) {
        const value = UI_DICTIONARIES[locale][key]
        expect(value, `${locale}:${key}`).toBeTypeOf('string')
        expect(value.trim(), `${locale}:${key}`).not.toBe('')
        expect(value, `${locale}:${key}`).toBe(value.trim())
      }
    }
  })

  it('declare the same placeholders in both languages', () => {
    for (const key of UI_KEYS) {
      expect(placeholders(enUS[key]).sort(), String(key)).toEqual(placeholders(zhCN[key]).sort())
    }
  })

  it('give the interface a Chinese and an English name for every navigation item and page title', () => {
    for (const key of ['nav.general', 'nav.output', 'nav.models', 'nav.engine', 'nav.about', 'app.title'] as const) {
      expect(zhCN[key], key).toMatch(/\p{Script=Han}/u)
      expect(enUS[key], key).toMatch(/[A-Za-z]/)
    }
  })
})

describe('translate', () => {
  it('fills placeholders in the requested language', () => {
    expect(translate('zh-CN', 'status.hint.hold', { hotkey: 'Ctrl+Alt+R' })).toBe('松开 Ctrl+Alt+R 结束')
    expect(translate('en-US', 'status.hint.hold', { hotkey: 'Ctrl+Alt+R' })).toBe('Release Ctrl+Alt+R to finish')
    expect(translate('en-US', 'wizard.step', { n: 2, total: 5 })).toBe('Step 2 of 5')
    expect(translate('en-US', 'enginePhase.ready')).toBe('Ready')
  })

  it('leaves placeholders that receive no value in place', () => {
    expect(translate('en-US', 'wizard.step')).toBe('Step {n} of {total}')
    expect(translate('en-US', 'wizard.step', { n: 3 })).toBe('Step 3 of {total}')
    expect(placeholders(zhCN['models.confirmDelete'])).toEqual(['size'])
  })

  it('renders an unknown key as the key itself', () => {
    expect(translate('en-US', 'no.such.key' as never)).toBe('no.such.key')
  })
})

describe('durationText', () => {
  it('uses one unit at a time and composes longer durations', () => {
    expect(durationText('en-US', 45)).toBe('45 s')
    expect(durationText('en-US', 300)).toBe('5 min')
    expect(durationText('en-US', 330)).toBe('5 min 30 s')
    expect(durationText('en-US', 3600)).toBe('1 h')
    expect(durationText('en-US', 3900)).toBe('1 h 5 min')
    expect(durationText('zh-CN', 3900)).toBe('1 小时 5 分钟')
    expect(durationText('zh-CN', 330)).toBe('5 分钟 30 秒')
  })

  it('rounds and clamps odd input', () => {
    expect(durationText('en-US', 44.6)).toBe('45 s')
    expect(durationText('en-US', -5)).toBe('0 s')
    expect(durationText('en-US', Number.NaN)).toBe('0 s')
  })
})

describe('shared status messages', () => {
  it('resolve every MESSAGE_KEYS entry in both languages', () => {
    expect(MESSAGE_KEYS.length).toBeGreaterThan(30)
    for (const locale of LOCALES) {
      for (const key of MESSAGE_KEYS) {
        const text = t(locale, key)
        expect(text, `${locale}:${key}`).not.toBe(key)
        expect(text.trim(), `${locale}:${key}`).not.toBe('')
      }
    }
  })

  it('have a message for every session code of the contract', () => {
    const shared = MESSAGE_KEYS.filter(key => key.startsWith('session.'))
    expect(shared).toHaveLength(SESSION_CODES.length)
    for (const code of SESSION_CODES) expect(MESSAGE_KEYS).toContain(`session.${code}`)
  })

  it('have a message for every engine code of the contract', () => {
    const shared = MESSAGE_KEYS.filter(key => key.startsWith('engine.'))
    expect(shared).toHaveLength(ENGINE_CODES.length)
    for (const code of ENGINE_CODES) expect(MESSAGE_KEYS).toContain(`engine.${code}`)
  })

  it('interpolate the character count and the hotkey', () => {
    expect(t('zh-CN', 'session.inserted', { chars: 12 })).toBe('已输入 12 字')
    expect(t('en-US', 'session.inserted', { chars: 12 })).toBe('Typed 12 characters')
    expect(t('en-US', 'notice.hotkeyConflict.body', { hotkey: 'Ctrl+Alt+R' })).toBe(
      'Ctrl+Alt+R is already taken by another app. Choose a different hotkey in Settings.',
    )
  })

  it('offer a localized explanation for each hotkey validation issue', () => {
    for (const issue of ['malformed', 'conflict', 'unsupportedKey'] as const) {
      expect(t('zh-CN', `hotkey.${issue}`)).not.toBe(`hotkey.${issue}`)
      expect(t('en-US', `hotkey.${issue}`)).not.toBe(`hotkey.${issue}`)
    }
  })
})

describe('resolveLocale', () => {
  it('lets an explicit choice win over the system language', () => {
    expect(resolveLocale('en-US', 'zh-CN')).toBe('en-US')
    expect(resolveLocale('zh-CN', 'en-US')).toBe('zh-CN')
  })

  it('follows a Chinese system language and defaults everything else to English', () => {
    expect(resolveLocale('system', 'zh-CN')).toBe('zh-CN')
    expect(resolveLocale('system', 'zh-Hans-CN')).toBe('zh-CN')
    expect(resolveLocale('system', 'ZH-tw')).toBe('zh-CN')
    expect(resolveLocale('system', 'en-US')).toBe('en-US')
    expect(resolveLocale('system', 'ja-JP')).toBe('en-US')
    expect(resolveLocale('system', '')).toBe('en-US')
  })
})
