/**
 * Global hotkey: Electron accelerator parsing, Windows virtual-key mapping,
 * registration, and the key-state polling that turns RegisterHotKey's press-only
 * notification into a hold-to-talk gesture.
 */
import type { HotkeyIssue, HotkeyValidation } from '../../shared/ipc.js'
import type { AppSettings } from '../../shared/settings.js'

/** How the hotkey bounds a recording. */
export type TriggerMode = AppSettings['triggerMode']

/** Longest accelerator accepted; anything longer is a malformed paste. */
const MAX_ACCELERATOR_LENGTH = 64
/** Gap between two key-state polls while a hold-mode hotkey is down. */
export const KEY_POLL_INTERVAL_MS = 20
/** Escape is polled alongside the main key as the universal way out of a recording. */
export const VK_ESCAPE = 0x1B

/** Electron modifier tokens (lower-cased) mapped to one canonical spelling each. */
const MODIFIER_TOKENS: Readonly<Record<string, string>> = {
  ctrl: 'ctrl', control: 'ctrl',
  cmd: 'cmd', command: 'cmd', super: 'cmd', meta: 'cmd',
  cmdorctrl: 'cmdorctrl', commandorcontrol: 'cmdorctrl',
  alt: 'alt', option: 'alt',
  altgr: 'altgr',
  shift: 'shift',
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const DIGITS = '0123456789'

/**
 * Main key token → Windows virtual-key code, covering every key Electron accepts
 * (`shell/common/keyboard_util.cc`); shifted characters map to their unshifted key.
 */
export const KEY_TO_VK: Readonly<Record<string, number>> = {
  ...Object.fromEntries([...LETTERS].map((letter, index) => [letter, 0x41 + index])),
  ...Object.fromEntries([...DIGITS].map((digit, index) => [digit, 0x30 + index])),
  ...Object.fromEntries(Array.from({ length: 24 }, (_, index) => [`f${index + 1}`, 0x70 + index])),
  ...Object.fromEntries([...DIGITS].map((digit, index) => [`num${digit}`, 0x60 + index])),
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0D,
  return: 0x0D,
  escape: VK_ESCAPE,
  esc: VK_ESCAPE,
  space: 0x20,
  pageup: 0x21,
  pagedown: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  printscreen: 0x2C,
  insert: 0x2D,
  delete: 0x2E,
  capslock: 0x14,
  numlock: 0x90,
  scrolllock: 0x91,
  numadd: 0x6B,
  numsub: 0x6D,
  nummult: 0x6A,
  numdiv: 0x6F,
  numdec: 0x6E,
  plus: 0xBB,
  '=': 0xBB,
  '-': 0xBD,
  _: 0xBD,
  ',': 0xBC,
  '<': 0xBC,
  '.': 0xBE,
  '>': 0xBE,
  '/': 0xBF,
  '?': 0xBF,
  '`': 0xC0,
  '~': 0xC0,
  '[': 0xDB,
  '{': 0xDB,
  ']': 0xDD,
  '}': 0xDD,
  '\\': 0xDC,
  '|': 0xDC,
  ';': 0xBA,
  ':': 0xBA,
  "'": 0xDE,
  '"': 0xDE,
  '!': 0x31,
  '@': 0x32,
  '#': 0x33,
  '$': 0x34,
  '%': 0x35,
  '^': 0x36,
  '&': 0x37,
  '*': 0x38,
  '(': 0x39,
  ')': 0x30,
  volumeup: 0xAF,
  volumedown: 0xAE,
  volumemute: 0xAD,
  medianexttrack: 0xB0,
  mediaprevioustrack: 0xB1,
  mediastop: 0xB2,
  mediaplaypause: 0xB3,
}

/**
 * Keys that register fine but cannot bound a hold: lock keys toggle state on every
 * press, and media keys are consumer controls whose down state GetAsyncKeyState may not see.
 */
export const HOLD_UNSUPPORTED_KEYS: ReadonlySet<string> = new Set([
  'capslock', 'numlock', 'scrolllock',
  'volumeup', 'volumedown', 'volumemute',
  'medianexttrack', 'mediaprevioustrack', 'mediastop', 'mediaplaypause',
])

/** An accelerator split into its parts, following Electron's parser. */
export interface ParsedAccelerator {
  /** Modifier tokens, canonical and sorted, so equal accelerators compare equal. */
  readonly modifiers: readonly string[]
  /** Main key token, lower-cased; the last non-modifier token wins, as in Electron. */
  readonly key: string
  /** Windows virtual-key code of the main key; undefined for keys without one. */
  readonly keyVk: number | undefined
  /** `mod+mod+key` in canonical form. */
  readonly canonical: string
}

/**
 * Parse an Electron accelerator into modifiers and a main key.
 * @param accelerator - string as stored in the settings, e.g. `CommandOrControl+Alt+R`.
 * @returns the parts, or undefined when Electron would reject the string.
 */
export function parseAccelerator(accelerator: string): ParsedAccelerator | undefined {
  // Electron accepts ASCII only and splits on `+`, trimming and dropping empty tokens.
  if (accelerator.length === 0 || accelerator.length > MAX_ACCELERATOR_LENGTH) return undefined
  if (!/^[ -~]+$/.test(accelerator)) return undefined
  const tokens = accelerator.split('+').map(token => token.trim().toLowerCase()).filter(token => token.length > 0)
  const modifiers = new Set<string>()
  let key: string | undefined
  for (const token of tokens) {
    const modifier = MODIFIER_TOKENS[token]
    if (modifier !== undefined) {
      modifiers.add(modifier)
    } else if (token in KEY_TO_VK) {
      key = token
    } else {
      return undefined
    }
  }
  // An accelerator made of modifiers alone has no key to press.
  if (key === undefined) return undefined
  const sorted = [...modifiers].sort()
  return { modifiers: sorted, key, keyVk: KEY_TO_VK[key], canonical: [...sorted, key].join('+') }
}

/**
 * Look up the Windows virtual-key code of a main key token.
 * @param key - key token, case-insensitive.
 * @returns the virtual-key code, or undefined for tokens without one.
 */
export function keyToVirtualKey(key: string): number | undefined {
  return KEY_TO_VK[key.trim().toLowerCase()]
}

export interface ReleasePollDeps {
  /** True while the virtual key is down. */
  readonly isKeyDown: (vk: number) => boolean
  /** Sleep between two polls; defaults to a real timer. */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
}

const defaultSleep = (ms: number): Promise<void> => { return new Promise(resolve => { setTimeout(resolve, ms) }) }

/**
 * Wait until a held key is released.
 * @param mainKeyVk - virtual-key code of the hotkey's main key.
 * @param deps - key-state source and sleep.
 * @param signal - aborts the poll from the outside, e.g. when the session ended another way.
 * @returns `released` once the key is up, or `cancelled` on Escape or abort.
 */
export async function waitForRelease(
  mainKeyVk: number, deps: ReleasePollDeps, signal?: AbortSignal | undefined,
): Promise<'released' | 'cancelled'> {
  const sleep = deps.sleep ?? defaultSleep
  for (;;) {
    if (signal?.aborted) return 'cancelled'
    // Escape wins over a release in the same poll: cancelling is the clearer intent.
    if (mainKeyVk !== VK_ESCAPE && deps.isKeyDown(VK_ESCAPE)) return 'cancelled'
    if (!deps.isKeyDown(mainKeyVk)) return 'released'
    await sleep(KEY_POLL_INTERVAL_MS)
  }
}

/** `globalShortcut`, or a fake in tests. */
export interface ShortcutRegistrar {
  /** Registers `accelerator`; false when another application already owns it. */
  register(accelerator: string, callback: () => void): boolean
  unregister(accelerator: string): void
  /** Whether this application has registered `accelerator`. */
  isRegistered(accelerator: string): boolean
}

export interface HotkeyControllerOptions {
  readonly shortcuts: ShortcutRegistrar
  /** Key-state source for the hold-mode poll. */
  readonly isKeyDown: (vk: number) => boolean
  /** Invoked on every press of the registered accelerator. */
  readonly onPress: () => void
  readonly sleep?: ((ms: number) => Promise<void>) | undefined
}

interface ActiveHotkey {
  /** Accelerator exactly as handed to Electron. */
  readonly accelerator: string
  readonly canonical: string
  readonly keyVk: number | undefined
  readonly callback: () => void
}

interface Evaluation {
  readonly validation: HotkeyValidation
  readonly parsed: ParsedAccelerator | undefined
}

function invalid(issue: HotkeyIssue, message: string): HotkeyValidation {
  return { valid: false, issue, message }
}

/**
 * Owns the single global shortcut: it validates accelerators before Electron sees them,
 * maps the main key for the hold-mode poll, and reports conflicts.
 */
export class HotkeyController {
  private readonly options: HotkeyControllerOptions
  private active: ActiveHotkey | undefined
  private status: HotkeyValidation = { valid: false, issue: 'malformed', message: 'No hotkey has been registered yet' }

  constructor(options: HotkeyControllerOptions) {
    this.options = options
  }

  /** The accelerator currently registered, if any. */
  get accelerator(): string | undefined {
    return this.active?.accelerator
  }

  /** Result of the latest registration; valid once a hotkey is live. */
  get validation(): HotkeyValidation {
    return this.status
  }

  /** Whether a hotkey is registered and working. */
  get valid(): boolean {
    return this.active !== undefined
  }

  /** Virtual-key code of the registered hotkey's main key; undefined when it cannot be polled. */
  get mainKeyVk(): number | undefined {
    return this.active?.keyVk
  }

  /**
   * Replace the registered hotkey.
   * @param accelerator - Electron accelerator.
   * @param triggerMode - hold mode needs a main key whose state can be polled.
   * @returns whether the hotkey is live, and why not otherwise.
   */
  register(accelerator: string, triggerMode: TriggerMode = 'hold'): HotkeyValidation {
    this.unregister()
    const { validation, parsed } = this.evaluate(accelerator, triggerMode)
    if (!validation.valid || parsed === undefined) {
      this.status = validation
      return validation
    }
    const callback = (): void => { this.options.onPress() }
    if (!this.options.shortcuts.register(accelerator, callback)) {
      this.status = invalid('conflict', `${accelerator} is already taken by another application`)
      return this.status
    }
    this.active = { accelerator, canonical: parsed.canonical, keyVk: parsed.keyVk, callback }
    this.status = { valid: true }
    return this.status
  }

  /**
   * Check an accelerator without disturbing the live registration.
   * @param accelerator - Electron accelerator.
   * @param triggerMode - hold mode needs a main key whose state can be polled.
   * @returns whether the accelerator could be registered right now, and why not otherwise.
   */
  validate(accelerator: string, triggerMode: TriggerMode = 'hold'): HotkeyValidation {
    const { validation, parsed } = this.evaluate(accelerator, triggerMode)
    if (!validation.valid || parsed === undefined) return validation
    // Our own live registration is not a conflict; anything else that is registered is.
    if (this.active?.canonical !== parsed.canonical && this.options.shortcuts.isRegistered(accelerator)) {
      return invalid('conflict', `${accelerator} is already registered`)
    }
    return validation
  }

  /** Release the registered hotkey; the last validation stays available for display. */
  unregister(): void {
    const active = this.active
    if (active === undefined) return
    this.active = undefined
    this.options.shortcuts.unregister(active.accelerator)
  }

  /**
   * Wait for the registered main key to be released.
   * @param signal - aborts the poll, e.g. when the session ended another way.
   * @returns `released` once the key is up, or `cancelled` on Escape or abort.
   */
  waitForRelease(signal?: AbortSignal | undefined): Promise<'released' | 'cancelled'> {
    const keyVk = this.active?.keyVk
    // Nothing to poll: the session ends at once rather than waiting on a key that cannot be read.
    if (keyVk === undefined) return Promise.resolve('released')
    return waitForRelease(keyVk, { isKeyDown: this.options.isKeyDown, sleep: this.options.sleep }, signal)
  }

  private evaluate(accelerator: string, triggerMode: TriggerMode): Evaluation {
    const parsed = parseAccelerator(accelerator)
    if (parsed === undefined) {
      return { validation: invalid('malformed', `"${accelerator}" is not a valid accelerator`), parsed: undefined }
    }
    if (triggerMode === 'hold' && (parsed.keyVk === undefined || HOLD_UNSUPPORTED_KEYS.has(parsed.key))) {
      return {
        validation: invalid('unsupportedKey', `Hold mode cannot watch the "${parsed.key}" key`),
        parsed: undefined,
      }
    }
    return { validation: { valid: true }, parsed }
  }
}
