/** Status codes resolve to text in every language and placeholders are filled. */
import { describe, expect, it } from 'vitest'
import { MESSAGE_KEYS, resolveLocale, t } from '../../src/shared/i18n.js'

const LOCALES = ['zh-CN', 'en-US'] as const

describe('message catalog', () => {
  it('resolves every key in every locale', () => {
    for (const locale of LOCALES) {
      for (const key of MESSAGE_KEYS) {
        const text = t(locale, key)
        expect(text, `${locale} ${key}`).not.toBe(key)
        expect(text.trim().length, `${locale} ${key}`).toBeGreaterThan(0)
      }
    }
  })

  it('translates every key that carries a sentence', () => {
    // The product name is the same word in both languages by design.
    const TRANSLATED = MESSAGE_KEYS.filter((key) => key !== 'app.name')
    for (const key of TRANSLATED) {
      expect(t('en-US', key), key).not.toBe(t('zh-CN', key))
    }
    expect(t('zh-CN', 'app.name')).toBe('RapidSpeech')
  })

  it('keeps placeholders consistent across locales', () => {
    const names = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!)
    for (const key of MESSAGE_KEYS) {
      expect(names(t('en-US', key)).sort(), key).toEqual(names(t('zh-CN', key)).sort())
    }
  })

  it('fills placeholders and leaves unknown ones untouched', () => {
    expect(t('zh-CN', 'session.inserted', { chars: 12 })).toBe('已输入 12 字')
    expect(t('en-US', 'session.inserted', { chars: 12 })).toBe('Typed 12 characters')
    expect(t('en-US', 'session.inserted', {})).toBe('Typed {chars} characters')
  })

  it('falls back to the key itself for unknown input', () => {
    expect(t('en-US', 'nope.missing' as never)).toBe('nope.missing')
  })
})

describe('resolveLocale', () => {
  it('honours an explicit choice over the system language', () => {
    expect(resolveLocale('en-US', 'zh-CN')).toBe('en-US')
    expect(resolveLocale('zh-CN', 'en-US')).toBe('zh-CN')
  })

  it('follows the system language otherwise', () => {
    expect(resolveLocale('system', 'zh-CN')).toBe('zh-CN')
    expect(resolveLocale('system', 'zh-TW')).toBe('zh-CN')
    expect(resolveLocale('system', 'en-US')).toBe('en-US')
    expect(resolveLocale('system', 'ja')).toBe('en-US')
  })
})
