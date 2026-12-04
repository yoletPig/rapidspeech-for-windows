/** Translate captured keyboard events into Electron accelerators, and accelerators into display text. */

/**
 * The subset of `KeyboardEvent` the translator reads. It is plain data so the
 * logic stays testable in Node; a real `KeyboardEvent` is structurally compatible.
 */
export interface KeyCombo {
  /** Physical key, layout independent (`KeyR`, `Digit1`, `F5`, …). */
  readonly code: string
  /** Layout-dependent key name; only used to recognise modifier keys. */
  readonly key: string
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly metaKey: boolean
}

/** Default hotkey, mirroring the settings schema. */
export const DEFAULT_ACCELERATOR = 'CommandOrControl+Alt+R'

/** Keys that only modify another key and never complete a hotkey on their own. */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'Meta', 'OS', 'AltGraph', 'Dead'])

/** What a captured key press means for the hotkey recorder. */
export type CaptureResult =
  /** Only modifiers are held so far; keep listening. */
  | { readonly kind: 'partial' }
  /** The key cannot be bound at all. */
  | { readonly kind: 'unsupported' }
  /** A valid key without any modifier, which would swallow that key everywhere. */
  | { readonly kind: 'needsModifier'; readonly accelerator: string }
  /** A complete, bindable combination. */
  | { readonly kind: 'ready'; readonly accelerator: string }

/**
 * Classify one key press while the hotkey recorder is listening.
 * @param combo - captured key state.
 * @returns whether to keep waiting, refuse the key, or accept the combination.
 */
export function classifyCapture(combo: KeyCombo): CaptureResult {
  const accelerator = acceleratorFromKey(combo)
  if (accelerator === undefined) return { kind: MODIFIER_KEYS.has(combo.key) ? 'partial' : 'unsupported' }
  return hasModifier(combo) ? { kind: 'ready', accelerator } : { kind: 'needsModifier', accelerator }
}

/** Physical key codes that map one-to-one onto Electron key tokens. */
const CODE_TOKENS: Readonly<Record<string, string>> = {
  Space: 'Space',
  Tab: 'Tab',
  CapsLock: 'Capslock',
  NumLock: 'Numlock',
  ScrollLock: 'Scrolllock',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Enter: 'Return',
  NumpadEnter: 'Return',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Escape: 'Escape',
  PrintScreen: 'PrintScreen',
  AudioVolumeUp: 'VolumeUp',
  AudioVolumeDown: 'VolumeDown',
  AudioVolumeMute: 'VolumeMute',
  MediaTrackNext: 'MediaNextTrack',
  MediaTrackPrevious: 'MediaPreviousTrack',
  MediaStop: 'MediaStop',
  MediaPlayPause: 'MediaPlayPause',
  // Punctuation is named by its unshifted character, which Electron accepts as a key token.
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
}

/**
 * Name the Electron key token for a physical key code.
 * @param code - a `KeyboardEvent.code` value.
 * @returns the token, or undefined for modifier keys and codes that cannot be bound.
 */
export function keyTokenFromCode(code: string): string | undefined {
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter !== null) return letter[1]
  const digit = /^Digit(\d)$/.exec(code)
  if (digit !== null) return digit[1]
  const functionKey = /^F(\d{1,2})$/.exec(code)
  if (functionKey !== null) {
    const number = Number(functionKey[1])
    return number >= 1 && number <= 24 ? `F${number}` : undefined
  }
  const numpadDigit = /^Numpad(\d)$/.exec(code)
  if (numpadDigit !== null) return `num${numpadDigit[1]}`
  return CODE_TOKENS[code]
}

/**
 * Whether a key combination holds at least one modifier. A hotkey without one would
 * swallow that key in every application, so the settings page refuses to save it.
 * @param combo - captured key state.
 * @returns true when Ctrl, Alt, Shift, or the Windows key is held.
 */
export function hasModifier(combo: KeyCombo): boolean {
  return combo.ctrlKey || combo.altKey || combo.shiftKey || combo.metaKey
}

/**
 * Format a captured key combination as an Electron accelerator.
 * Modifiers come first in a fixed order and the key is last, so re-capturing the
 * default hotkey yields the identical string stored in the settings.
 * @param combo - captured key state.
 * @returns an accelerator such as `CommandOrControl+Alt+Shift+F5`, or undefined while
 * only a modifier is held or when the key cannot be bound.
 */
export function acceleratorFromKey(combo: KeyCombo): string | undefined {
  if (MODIFIER_KEYS.has(combo.key)) return undefined
  const key = keyTokenFromCode(combo.code)
  if (key === undefined) return undefined
  const parts: string[] = []
  if (combo.ctrlKey) parts.push('CommandOrControl')
  if (combo.altKey) parts.push('Alt')
  if (combo.shiftKey) parts.push('Shift')
  if (combo.metaKey) parts.push('Super')
  parts.push(key)
  return parts.join('+')
}

/** Display names for modifier tokens, matched case-insensitively. */
const MODIFIER_LABELS: Readonly<Record<string, string>> = {
  commandorcontrol: 'Ctrl',
  cmdorctrl: 'Ctrl',
  control: 'Ctrl',
  ctrl: 'Ctrl',
  alt: 'Alt',
  altgr: 'AltGr',
  shift: 'Shift',
  super: 'Win',
  meta: 'Win',
  command: 'Win',
  cmd: 'Win',
}

/** Display names for the few key tokens that are not self-explanatory. */
const KEY_LABELS: Readonly<Record<string, string>> = {
  return: 'Enter',
  escape: 'Esc',
  space: 'Space',
  plus: '+',
  numadd: 'Num +',
  numsub: 'Num -',
  nummult: 'Num *',
  numdiv: 'Num /',
  numdec: 'Num .',
  volumeup: 'Volume Up',
  volumedown: 'Volume Down',
  volumemute: 'Mute',
  medianexttrack: 'Next Track',
  mediaprevioustrack: 'Previous Track',
  mediastop: 'Stop',
  mediaplaypause: 'Play/Pause',
  printscreen: 'PrtScn',
}

/** Render one key token for display: `R`, `8`, `F5`, `Delete`, `Home`. */
function keyLabel(token: string): string {
  if (token.length === 1 || /^f\d{1,2}$/i.test(token)) return token.toUpperCase()
  return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase()
}

/**
 * Render an accelerator the way Windows users read it.
 * @param accelerator - an Electron accelerator such as `CommandOrControl+Alt+R`.
 * @returns display text such as `Ctrl+Alt+R`; an unparsable value is shown verbatim.
 */
export function describeAccelerator(accelerator: string): string {
  const tokens = accelerator.split('+')
  const last = tokens[tokens.length - 1] ?? ''
  if (tokens.length === 0 || last.trim() === '') return accelerator
  const parts = tokens.slice(0, -1).map(token => MODIFIER_LABELS[token.toLowerCase()] ?? token)
  const lower = last.toLowerCase()
  parts.push(MODIFIER_LABELS[lower] ?? KEY_LABELS[lower] ?? keyLabel(last))
  return parts.join('+')
}
