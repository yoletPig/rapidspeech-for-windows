/** Pure helpers for presenting the model catalog and the engine's download announcements. */
import type { EnginePhase, EngineState, ModelEntry } from '../../shared/engine.js'
import type { UiKey } from './i18n/zh-CN.js'

const LANGUAGE_KEYS: Readonly<Record<string, UiKey>> = {
  auto: 'lang.auto',
  zh: 'lang.zh',
  en: 'lang.en',
  yue: 'lang.yue',
  ja: 'lang.ja',
  ko: 'lang.ko',
}

/**
 * Name the interface string for a language code; unknown codes read as themselves.
 * @param code - language advertised by a model.
 * @returns the key of the localized language name, or undefined for an unknown code.
 */
export function languageKey(code: string): UiKey | undefined {
  return LANGUAGE_KEYS[code]
}

/**
 * Name the interface string for an engine phase.
 * @param phase - engine phase, or undefined before anything was heard from the engine.
 * @returns the key of the phase label.
 */
export function enginePhaseKey(phase: EnginePhase | undefined): UiKey {
  return `enginePhase.${phase ?? 'unprepared'}`
}

/** Escape a literal for use inside a regular expression. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Whether `text` mentions `name` as a whole identifier. A dash, dot, or word character
 * next to it means a longer name was meant, so `asr` does not match `xasr-q8_0`.
 * @param text - haystack, compared case-insensitively.
 * @param name - identifier to look for.
 * @returns true when the identifier appears on its own.
 */
function mentions(text: string, name: string): boolean {
  if (name === '') return false
  const pattern = new RegExp(`(^|[^\\w.-])${escapeRegExp(name)}($|[^\\w-])`, 'i')
  return pattern.test(text)
}

/**
 * Whether the engine's download announcement refers to the given model.
 * The announcement names the asset it is fetching; match its id and file name as whole
 * identifiers, and match its display name in either direction (the announcement may be a
 * short label or a sentence containing the name), since the exact wording is the main
 * process's choice.
 * @param state - latest engine state.
 * @param model - the catalog entry to test.
 * @returns true while that model is being downloaded.
 */
export function isDownloadingModel(state: EngineState | undefined, model: ModelEntry): boolean {
  if (state === undefined || state.phase !== 'downloading' || state.resource === undefined) return false
  const resource = state.resource
  const fragment = resource.trim().toLowerCase()
  return mentions(resource, model.id)
    || mentions(resource, model.fileName)
    || mentions(resource, model.displayName)
    || (fragment.length >= 3 && model.displayName.toLowerCase().includes(fragment))
}

/**
 * Download progress as a ratio.
 * @param state - latest engine state while downloading.
 * @returns completed over total, or undefined while the total size is unknown.
 */
export function downloadRatio(state: EngineState | undefined): number | undefined {
  const completed = state?.completedBytes
  const total = state?.totalBytes
  if (completed === undefined || total === undefined || total <= 0) return undefined
  return completed / total
}

/**
 * The origin a model downloads from when the user made no choice.
 * @param model - the catalog entry.
 * @returns the first advertised origin, or an empty string when none is advertised.
 */
export function defaultSource(model: ModelEntry): string {
  return model.sources[0]?.origin ?? ''
}
