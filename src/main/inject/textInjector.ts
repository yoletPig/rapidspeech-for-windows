/**
 * Types a transcript into the window that had focus when dictation began: by paste
 * with clipboard restore, by synthesized Unicode keystrokes, or by copy only.
 */
import type { SessionMessageCode, SessionOutcome } from '../../shared/session.js'
import type { AppSettings } from '../../shared/settings.js'
import type { BigHandle, Win32 } from '../native/win32.js'
import { replaceClipboardText, type ClipboardReplacement, type ClipboardWriter } from './clipboard.js'

/** The settings the injector reads; the full settings object is assignable to it. */
export type InsertSettings = Pick<
  AppSettings, 'insertMode' | 'restoreClipboard' | 'clipboardRestoreDelayMs' | 'pasteShortcut'
>

/** Keystroke that triggers the paste. */
export type PasteShortcut = AppSettings['pasteShortcut']

/** The window that had focus when the session began; undefined when none could be recorded. */
export type WindowAnchor = BigHandle | undefined

/** The Win32 surface the injector drives. */
export type InjectorPlatform = Pick<
  Win32,
  'isForeground' | 'getAsyncKeyState' | 'sendPaste' | 'sendUnicodeText'
  | 'snapshotClipboard' | 'restoreClipboard' | 'clipboardSequenceNumber'
>

export interface InjectDeps {
  readonly win32: InjectorPlatform
  readonly clipboard: ClipboardWriter
  readonly sleep: (ms: number) => Promise<void>
  /** Receases non-fatal problems such as a lost snapshot. */
  readonly warn?: ((message: string) => void) | undefined
}

/** How long the hotkey's modifiers get to be released before a keystroke is sent anyway. */
export const MODIFIER_RELEASE_BUDGET_MS = 600
const MODIFIER_POLL_MS = 20

const VK_SHIFT = 0x10
const VK_CONTROL = 0x11
const VK_MENU = 0x12
const VK_LSHIFT = 0xA0
const VK_RSHIFT = 0xA1
const VK_LCONTROL = 0xA2
const VK_RCONTROL = 0xA3
const VK_LMENU = 0xA4
const VK_RMENU = 0xA5
const VK_LWIN = 0x5B
const VK_RWIN = 0x5C

const ALT_KEYS: readonly number[] = [VK_MENU, VK_LMENU, VK_RMENU]
const CONTROL_KEYS: readonly number[] = [VK_CONTROL, VK_LCONTROL, VK_RCONTROL]
const SHIFT_KEYS: readonly number[] = [VK_SHIFT, VK_LSHIFT, VK_RSHIFT]
const WIN_KEYS: readonly number[] = [VK_LWIN, VK_RWIN]

/**
 * Modifiers that corrupt a paste chord when held: everything except the chord's own modifier.
 * @param shortcut - paste keystroke about to be sent.
 * @returns virtual-key codes that must be up first.
 */
export function blockingModifiers(shortcut: PasteShortcut): readonly number[] {
  return shortcut === 'ctrlV'
    ? [...ALT_KEYS, ...SHIFT_KEYS, ...WIN_KEYS]
    : [...ALT_KEYS, ...CONTROL_KEYS, ...WIN_KEYS]
}

/**
 * Wait for keys to be released, within a fixed budget.
 * @param deps - platform and sleep.
 * @param keys - virtual-key codes that must be up.
 * @returns whether every key was up when the wait ended.
 */
export async function waitForKeysUp(deps: Pick<InjectDeps, 'win32' | 'sleep'>, keys: readonly number[]): Promise<boolean> {
  const down = (): boolean => keys.some(vk => deps.win32.getAsyncKeyState(vk))
  for (let waited = 0; down(); waited += MODIFIER_POLL_MS) {
    if (waited >= MODIFIER_RELEASE_BUDGET_MS) return false
    await deps.sleep(MODIFIER_POLL_MS)
  }
  return true
}

function inserted(text: string): SessionOutcome {
  return { kind: 'inserted', code: 'inserted', chars: text.length }
}

function copied(code: SessionMessageCode, text: string): SessionOutcome {
  return { kind: 'copied', code, text }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Put one transcript in front of the user: in the focused field, or on the clipboard
 * when typing there would be unsafe or impossible.
 * @param text - transcript to deliver.
 * @param anchor - window that had focus when dictation began; typing anywhere else is refused.
 * @param settings - insert mode, clipboard restore, and paste keystroke.
 * @param deps - platform calls, clipboard writer, and sleep.
 * @returns the outcome; `text` rides along whenever it ended up on the clipboard.
 * Never rejects: every failure degrades to a clipboard copy.
 */
export async function insertText(
  text: string, anchor: WindowAnchor, settings: InsertSettings, deps: InjectDeps,
): Promise<SessionOutcome> {
  /** Copy as the fallback; the outcome only becomes a failure when even the copy fails. */
  const copy = async (outcome: SessionOutcome): Promise<SessionOutcome> => {
    try {
      await deps.clipboard.writeText(text)
      return outcome
    } catch (error) {
      return { ...outcome, kind: 'failed', code: 'injectFailed', message: `Clipboard write failed: ${describe(error)}` }
    }
  }

  if (text.trim() === '') return { kind: 'empty', code: 'empty' }
  if (settings.insertMode === 'copyOnly') return await copy(copied('copied', text))

  try {
    // Without a recorded anchor there is no way to tell where the text would land.
    if (anchor === undefined) return await copy(copied('focusChanged', text))
    // A hold-mode user may still hold the hotkey's modifiers right after speaking; a chord sent
    // with Alt or Shift down is not a paste, so give them a moment to let go.
    const blockers = settings.insertMode === 'type'
      ? [...ALT_KEYS, ...CONTROL_KEYS, ...SHIFT_KEYS, ...WIN_KEYS]
      : blockingModifiers(settings.pasteShortcut)
    await waitForKeysUp(deps, blockers)
    // Never type into another window: the check sits as close to the keystroke as possible.
    if (!deps.win32.isForeground(anchor)) return await copy(copied('focusChanged', text))

    if (settings.insertMode === 'type') {
      deps.win32.sendUnicodeText(text)
      return inserted(text)
    }

    const replacement = await replaceClipboardText(text, deps.win32, deps.clipboard, {
      restore: settings.restoreClipboard,
      warn: deps.warn,
    })
    deps.win32.sendPaste(settings.pasteShortcut)
    // The target application reads the clipboard asynchronously; restoring at once would paste the old content.
    await deps.sleep(settings.clipboardRestoreDelayMs)
    restoreQuietly(replacement, deps.warn)
    return inserted(text)
  } catch (error) {
    deps.warn?.(`Text injection failed: ${describe(error)}`)
    return await copy({ kind: 'failed', code: 'injectFailed', text, message: describe(error) })
  }
}

/** A failed restore is a lost convenience, not a failed insertion; it never changes the outcome. */
function restoreQuietly(replacement: ClipboardReplacement, warn: InjectDeps['warn']): void {
  try {
    replacement.restoreIfUntouched()
  } catch (error) {
    warn?.(`Clipboard restore failed: ${describe(error)}`)
  }
}
