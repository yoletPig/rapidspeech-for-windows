/** Number, time, and text formatting shared by the overlay and the settings window. */

const DECIMAL_UNITS: readonly string[] = ['B', 'KB', 'MB', 'GB', 'TB']

/** Windows exit codes at or above this value are NTSTATUS crash codes, shown in hex. */
const NTSTATUS_FLOOR = 0x10000

/**
 * Clamp a number to a closed range.
 * @param value - number to bound.
 * @param min - lower bound.
 * @param max - upper bound.
 * @returns `value` limited to the range; NaN reads as `min`.
 */
export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/** Value shown for one unit: whole numbers, with a single decimal only below a hundred. */
function displayValue(value: number, unit: number): number {
  if (unit === 0 || value >= 100) return Math.round(value)
  return Number(value.toFixed(1))
}

/**
 * Format a byte count with decimal units, matching the sizes the model catalog advertises.
 * The unit follows the rounded value, so 999,999 bytes reads as `1 MB` rather than `1000 KB`.
 * @param bytes - byte count; negative or non-finite values read as zero.
 * @returns text such as `178 MB`, `1.2 GB`, or `950 B`.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  let value = bytes
  let unit = 0
  while (unit < DECIMAL_UNITS.length - 1 && displayValue(value, unit) >= 1000) {
    value /= 1000
    unit += 1
  }
  const shown = displayValue(value, unit)
  const suffix = DECIMAL_UNITS[unit] ?? 'B'
  const text = unit > 0 && shown < 100 ? shown.toFixed(1).replace(/\.0$/, '') : String(shown)
  return `${text} ${suffix}`
}

/**
 * Format an elapsed time as the `mm:ss` clock shown while recording.
 * @param totalSeconds - elapsed seconds; negative or non-finite values read as zero.
 * @returns text such as `00:04` or `12:05`; minutes keep growing past 99.
 */
export function formatClock(totalSeconds: number): string {
  const whole = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0
  const minutes = Math.floor(whole / 60)
  const seconds = whole % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

/** A duration split into the units the interface labels separately. */
export interface DurationParts {
  readonly hours: number
  readonly minutes: number
  readonly seconds: number
}

/**
 * Split a duration so each unit can be labelled in the interface language.
 * @param totalSeconds - duration in seconds; negative values read as zero.
 * @returns whole hours, remaining whole minutes, and remaining seconds.
 */
export function splitDuration(totalSeconds: number): DurationParts {
  const whole = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0
  return {
    hours: Math.floor(whole / 3600),
    minutes: Math.floor((whole % 3600) / 60),
    seconds: whole % 60,
  }
}

/**
 * Format a moment as date and time in the interface language.
 * @param epochMs - epoch milliseconds.
 * @param locale - interface language.
 * @returns localized text, or an empty string for a missing timestamp.
 */
export function formatDateTime(epochMs: number | null | undefined, locale: string): string {
  if (epochMs === null || epochMs === undefined || !Number.isFinite(epochMs)) return ''
  return new Date(epochMs).toLocaleString(locale, { hour12: false })
}

/**
 * Format a ratio as a percentage with no decimals.
 * @param ratio - value from 0 to 1; values outside are clamped.
 * @returns text such as `42%`.
 */
export function formatPercent(ratio: number): string {
  return `${Math.round(clamp(ratio, 0, 1) * 100)}%`
}

/**
 * Shorten a hash for compact display.
 * @param hash - full hex digest.
 * @param length - number of leading characters to keep.
 * @returns the shortened digest, or an empty string when there is none.
 */
export function shortHash(hash: string | null | undefined, length = 12): string {
  if (hash === null || hash === undefined) return ''
  return hash.length > length ? `${hash.slice(0, length)}…` : hash
}

/**
 * Describe a process exit code the way Windows tools do.
 * @param code - raw exit code, or `null` when the process was killed by a signal.
 * @returns `null` when there is no code, a `0x…` form for NTSTATUS crash codes such as
 * `0xC000001D` (illegal instruction), and plain digits otherwise.
 */
export function formatExitCode(code: number | null): string | null {
  if (code === null) return null
  const unsigned = code >>> 0
  if (unsigned >= NTSTATUS_FLOOR) return `0x${unsigned.toString(16).toUpperCase()}`
  return String(unsigned)
}

/**
 * Shorten a download origin to its host name.
 * @param origin - origin advertised by a model source, usually a bare URL.
 * @returns the host name, or the origin itself when it is not a URL.
 */
export function sourceLabel(origin: string): string {
  try {
    return new URL(origin).host || origin
  } catch {
    return origin
  }
}

/**
 * Split a multi-line text field into arguments, dropping blank lines.
 * @param text - text with one item per line.
 * @returns trimmed, non-empty lines.
 */
export function textToLines(text: string): string[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
}

/**
 * Join arguments back into the multi-line text field.
 * @param lines - items to show, one per line.
 * @returns the text field content.
 */
export function linesToText(lines: readonly string[]): string {
  return lines.join('\n')
}

/**
 * Describe an unknown failure for display and logging.
 * @param error - anything thrown or rejected.
 * @returns the error message when there is one, otherwise a string form.
 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}
