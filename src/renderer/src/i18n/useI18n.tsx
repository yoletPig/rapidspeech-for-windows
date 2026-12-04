/** React access to the interface language, derived from the settings and applied to the document. */
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { resolveLocale, t as messageText, type Locale, type MessageKey, type MessageParams } from '../../../shared/i18n.js'
import { useSettings } from '../hooks.js'
import { translate, type UiKey, type UiParams } from './index.js'

export interface I18n {
  /** Interface language in use. */
  readonly locale: Locale
  /** Look up an interface string and fill its placeholders. */
  readonly t: (key: UiKey, params?: UiParams) => string
  /** Look up a shared status message (`session.*`, `engine.*`, `hotkey.*`) through `shared/i18n.ts`. */
  readonly msg: (key: MessageKey, params?: MessageParams) => string
}

const I18nContext = createContext<I18n | undefined>(undefined)

/**
 * Derives the interface language from the settings (`system` follows `navigator.language`)
 * and mirrors it onto the document element and title.
 * @param props - children that may call `useI18n`.
 * @returns a provider element.
 */
export function I18nProvider({ children }: { readonly children: ReactNode }): JSX.Element {
  const { settings } = useSettings()
  // Chinese is the default until the settings have been read.
  const locale: Locale = settings === undefined ? 'zh-CN' : resolveLocale(settings.locale, navigator.language)
  const t = useCallback((key: UiKey, params?: UiParams) => translate(locale, key, params), [locale])
  const msg = useCallback((key: MessageKey, params?: MessageParams) => messageText(locale, key, params), [locale])
  useEffect(() => {
    document.documentElement.lang = locale
    document.title = translate(locale, 'app.title')
  }, [locale])
  const value = useMemo(() => ({ locale, t, msg }), [locale, t, msg])
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

/** The interface language and its two lookup functions. */
export function useI18n(): I18n {
  const value = useContext(I18nContext)
  if (value === undefined) throw new Error('useI18n must be used inside an I18nProvider')
  return value
}
