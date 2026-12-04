/**
 * Interface-language lookup for the renderer. Status codes deliberately stay in
 * `shared/i18n.ts` so the tray, the overlay, and the settings window never drift apart.
 */
import type { Locale } from '../../../shared/i18n.js'
import { enUS } from './en-US.js'
import { zhCN } from './zh-CN.js'

export type { UiKey } from './zh-CN.js'

/** Values substituted for `{name}` placeholders. */
export type UiParams = Readonly<Record<string, string | number>>

export const UI_DICTIONARIES: Readonly<Record<Locale, Readonly<Record<keyof typeof zhCN, string>>>> = {
  'zh-CN': zhCN,
  'en-US': enUS,
}

/** Every interface key, so completeness is testable at runtime. */
export const UI_KEYS: readonly (keyof typeof zhCN)[] = Object.freeze(Object.keys(zhCN)) as (keyof typeof zhCN)[]

const PLACEHOLDER = /\{(\w+)\}/g

/**
 * List the `{name}` placeholders a template declares.
 * @param template - dictionary string.
 * @returns placeholder names in order of appearance, without duplicates.
 */
export function placeholders(template: string): string[] {
  const names: string[] = []
  for (const match of template.matchAll(PLACEHOLDER)) {
    const name = match[1]
    if (name !== undefined && !names.includes(name)) names.push(name)
  }
  return names
}

/**
 * Look up an interface string and fill its `{name}` placeholders.
 * @param locale - interface language.
 * @param key - interface string key.
 * @param params - placeholder values.
 * @returns the rendered text; an unknown key renders as the key itself.
 */
export function translate(locale: Locale, key: keyof typeof zhCN, params?: UiParams): string {
  const template: string = UI_DICTIONARIES[locale][key] ?? key
  if (params === undefined) return template
  return template.replace(PLACEHOLDER, (match, name: string) => name in params ? String(params[name]) : match)
}

/**
 * Describe a duration in whole seconds using the interface language.
 * @param locale - interface language.
 * @param totalSeconds - duration; negative or non-finite values read as zero.
 * @returns text such as `45 秒`, `5 分钟`, or `1 小时 5 分钟`.
 */
export function durationText(locale: Locale, totalSeconds: number): string {
  const seconds = Number.isFinite(totalSeconds) ? Math.max(0, Math.round(totalSeconds)) : 0
  if (seconds < 60) return translate(locale, 'duration.s', { n: seconds })
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60)
    const rest = seconds % 60
    return rest === 0
      ? translate(locale, 'duration.min', { n: minutes })
      : `${translate(locale, 'duration.min', { n: minutes })} ${translate(locale, 'duration.s', { n: rest })}`
  }
  const hours = Math.floor(seconds / 3600)
  const rest = seconds % 3600
  return rest === 0
    ? translate(locale, 'duration.h', { n: hours })
    : `${translate(locale, 'duration.h', { n: hours })} ${durationText(locale, rest)}`
}
