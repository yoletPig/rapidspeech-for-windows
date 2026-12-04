/** Text injection: sequencing of the clipboard snapshot, the paste keystroke, the restore guard, and every fallback. */
import { describe, expect, it, vi } from 'vitest'
import type { SessionOutcome } from '../../src/shared/session.js'
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/shared/settings.js'
import { replaceClipboardText, type ClipboardWriter } from '../../src/main/inject/clipboard.js'
import { MODIFIER_RELEASE_BUDGET_MS, blockingModifiers, insertText, type InjectDeps, type InjectorPlatform } from '../../src/main/inject/textInjector.js'
import type { ClipboardSnapshot } from '../../src/main/native/win32.js'

type InsertSettings = Pick<AppSettings, 'insertMode' | 'restoreClipboard' | 'clipboardRestoreDelayMs' | 'pasteShortcut'>

const anchor = 0x1234n
const VK_SHIFT = 0x10
const VK_CONTROL = 0x11
const VK_MENU = 0x12
const VK_LMENU = 0xA4

/** Keys polled before a Ctrl+V: everything but Ctrl. */
const CTRL_V_POLLS = ['key12', 'keya4', 'keya5', 'key10', 'keya0', 'keya1', 'key5b', 'key5c']

interface Fakes {
  readonly deps: InjectDeps
  readonly win32: InjectorPlatform
  readonly events: string[]
  readonly clipboard: ClipboardWriter & { writeText: ReturnType<typeof vi.fn> }
  readonly sleep: ReturnType<typeof vi.fn>
  readonly warn: ReturnType<typeof vi.fn>
  /** Reports these keys as held down from now on. */
  hold(...vks: number[]): void
  /** Reports the key as down for the next `polls` reads only. */
  holdFor(vk: number, polls: number): void
  /** Makes the next snapshot return `value`. */
  setSnapshot(value: ClipboardSnapshot | undefined): void
}

function fakes(options: { foreground?: bigint | undefined; settings?: Partial<InsertSettings> } = {}): Fakes {
  const events: string[] = []
  const down = new Set<number>()
  const countdown = new Map<number, number>()
  let snapshot: ClipboardSnapshot | undefined = { formats: [{ format: 13, data: new Uint8Array([1, 2, 3]) }] }
  let sequence = 100
  const win32: InjectorPlatform = {
    isForeground: vi.fn((handle: bigint) => handle === (options.foreground ?? anchor)),
    getAsyncKeyState: vi.fn((vk: number) => {
      events.push(`key${vk.toString(16)}`)
      const remaining = countdown.get(vk)
      if (remaining !== undefined) {
        if (remaining > 0) {
          countdown.set(vk, remaining - 1)
          return true
        }
        countdown.delete(vk)
      }
      return down.has(vk)
    }),
    sendPaste: vi.fn((shortcut: string) => { events.push(`paste:${shortcut}`) }),
    sendUnicodeText: vi.fn((text: string) => { events.push(`type:${text}`) }),
    snapshotClipboard: vi.fn(() => { events.push('snapshot'); return snapshot }),
    restoreClipboard: vi.fn(() => { events.push('restore'); return true }),
    clipboardSequenceNumber: vi.fn(() => { events.push('sequence'); return sequence }),
  }
  const clipboard = {
    writeText: vi.fn(async (text: string) => {
      events.push(`write:${text}`)
      sequence += 1
    }),
  }
  const sleep = vi.fn(async (ms: number) => { events.push(`sleep:${ms}`) })
  const warn = vi.fn((message: string) => { events.push(`warn:${message}`) })
  return {
    deps: { win32, clipboard, sleep, warn },
    win32,
    events,
    clipboard,
    sleep,
    warn,
    hold: (...vks) => { for (const vk of vks) down.add(vk) },
    holdFor: (vk, polls) => { countdown.set(vk, polls) },
    setSnapshot: value => { snapshot = value },
  }
}

const defaults = (overrides: Partial<InsertSettings> = {}): InsertSettings => ({ ...DEFAULT_SETTINGS, ...overrides })

describe('insertText', () => {
  it('copies without touching the target window in copyOnly mode', async () => {
    const f = fakes()
    const outcome = await insertText('hello', anchor, defaults({ insertMode: 'copyOnly' }), f.deps)
    expect(outcome).toEqual({ kind: 'copied', code: 'copied', text: 'hello' } satisfies SessionOutcome)
    expect(f.events).toEqual(['write:hello'])
  })

  it('snapshots, writes, pastes, waits, and restores while the clipboard is untouched', async () => {
    const f = fakes()
    const outcome = await insertText('hello', anchor, defaults(), f.deps)
    expect(outcome).toEqual({ kind: 'inserted', code: 'inserted', chars: 5 })
    expect(f.events).toEqual([
      ...CTRL_V_POLLS, 'snapshot', 'write:hello', 'sequence', 'paste:ctrlV', 'sleep:500', 'sequence', 'restore',
    ])
    expect(f.win32.isForeground).toHaveBeenCalledWith(anchor)
  })

  it('sends Shift+Insert with the second shortcut and waits the configured delay', async () => {
    const f = fakes()
    await insertText('x', anchor, defaults({ pasteShortcut: 'shiftInsert', clipboardRestoreDelayMs: 1200 }), f.deps)
    expect(f.events.filter(event => event.startsWith('paste:') || event.startsWith('sleep:'))).toEqual(['paste:shiftInsert', 'sleep:1200'])
    // Ctrl is foreign to this chord and Shift belongs to it.
    expect(f.events).toContain(`key${VK_CONTROL.toString(16)}`)
    expect(f.events).not.toContain(`key${VK_SHIFT.toString(16)}`)
  })

  it('leaves the clipboard alone when something else was copied during the delay', async () => {
    const f = fakes()
    await insertText('hello', anchor, defaults(), {
      ...f.deps,
      sleep: async () => { await f.clipboard.writeText('other app') },
    })
    expect(f.events).toContain('paste:ctrlV')
    expect(f.events).not.toContain('restore')
  })

  it('skips the snapshot and the restore when restoreClipboard is off', async () => {
    const f = fakes()
    const outcome = await insertText('hello', anchor, defaults({ restoreClipboard: false }), f.deps)
    expect(outcome).toMatchObject({ kind: 'inserted' })
    expect(f.events).not.toContain('snapshot')
    expect(f.events).not.toContain('restore')
    expect(f.events).toContain('paste:ctrlV')
  })

  it('still pastes, but warns and cannot restore, when the clipboard cannot be opened for a snapshot', async () => {
    const f = fakes()
    f.setSnapshot(undefined)
    const outcome = await insertText('hello', anchor, defaults(), f.deps)
    expect(outcome).toMatchObject({ kind: 'inserted' })
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('could not be opened'))
    expect(f.events).toContain('paste:ctrlV')
    expect(f.events).not.toContain('restore')
  })

  it('never types into another window: copies and reports focusChanged instead', async () => {
    const f = fakes({ foreground: 0x9999n })
    const outcome = await insertText('hello', anchor, defaults(), f.deps)
    expect(outcome).toEqual({ kind: 'copied', code: 'focusChanged', text: 'hello' })
    expect(f.events).toEqual([...CTRL_V_POLLS, 'write:hello'])
  })

  it('refuses without an anchor, since there is no telling where the text would land', async () => {
    const f = fakes()
    const outcome = await insertText('hello', undefined, defaults(), f.deps)
    expect(outcome).toEqual({ kind: 'copied', code: 'focusChanged', text: 'hello' })
    expect(f.events).toEqual(['write:hello'])
    expect(f.win32.isForeground).not.toHaveBeenCalled()
  })

  it('waits for the hotkey modifiers to be released before pasting', async () => {
    const f = fakes()
    // Alt stays down for two polls, as it does right after a Ctrl+Alt+R hold.
    f.holdFor(VK_LMENU, 2)
    await insertText('hello', anchor, defaults(), f.deps)
    expect(f.events.filter(event => event.startsWith('sleep:'))).toEqual(['sleep:20', 'sleep:20', 'sleep:500'])
    expect(f.events.lastIndexOf('paste:ctrlV')).toBeGreaterThan(f.events.lastIndexOf('sleep:20'))
  })

  it('pastes anyway once the modifier budget runs out', async () => {
    const f = fakes()
    f.hold(VK_MENU)
    await insertText('hello', anchor, defaults(), f.deps)
    expect(f.events.filter(event => event === 'sleep:20')).toHaveLength(MODIFIER_RELEASE_BUDGET_MS / 20)
    expect(f.events).toContain('paste:ctrlV')
  })

  it('types the text as Unicode keystrokes without touching the clipboard', async () => {
    const f = fakes()
    const outcome = await insertText('你好 😀', anchor, defaults({ insertMode: 'type' }), f.deps)
    expect(outcome).toEqual({ kind: 'inserted', code: 'inserted', chars: 5 })
    expect(f.win32.sendUnicodeText).toHaveBeenCalledWith('你好 😀')
    expect(f.clipboard.writeText).not.toHaveBeenCalled()
    expect(f.win32.snapshotClipboard).not.toHaveBeenCalled()
  })

  it('copies when the focus changed in type mode', async () => {
    const f = fakes({ foreground: 0x9999n })
    const outcome = await insertText('hello', anchor, defaults({ insertMode: 'type' }), f.deps)
    expect(outcome).toEqual({ kind: 'copied', code: 'focusChanged', text: 'hello' })
    expect(f.win32.sendUnicodeText).not.toHaveBeenCalled()
  })

  it('degrades to a copy when the keystroke is blocked', async () => {
    const f = fakes()
    vi.mocked(f.win32.sendPaste).mockImplementation(() => { throw new Error('SendInput inserted 0 of 4 events') })
    const outcome = await insertText('hello', anchor, defaults(), f.deps)
    expect(outcome).toEqual({
      kind: 'failed', code: 'injectFailed', text: 'hello', message: 'SendInput inserted 0 of 4 events',
    })
    expect(f.clipboard.writeText).toHaveBeenLastCalledWith('hello')
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('Text injection failed'))
  })

  it('does nothing for empty text', async () => {
    const f = fakes()
    expect(await insertText('  ', anchor, defaults(), f.deps)).toEqual({ kind: 'empty', code: 'empty' })
    expect(f.events).toEqual([])
  })

  it('reports injectFailed when even the copy fails', async () => {
    const f = fakes()
    vi.mocked(f.clipboard.writeText).mockRejectedValue(new Error('clipboard busy'))
    const outcome = await insertText('hello', anchor, defaults({ insertMode: 'copyOnly' }), f.deps)
    expect(outcome).toEqual({
      kind: 'failed', code: 'injectFailed', text: 'hello', message: 'Clipboard write failed: clipboard busy',
    })
  })

  it('treats a failed restore as a lost convenience, not a failed insertion', async () => {
    const f = fakes()
    vi.mocked(f.win32.restoreClipboard).mockImplementation(() => { throw new Error('clipboard locked') })
    const outcome = await insertText('hello', anchor, defaults(), f.deps)
    expect(outcome).toMatchObject({ kind: 'inserted', chars: 5 })
    expect(f.warn).toHaveBeenCalledWith('Clipboard restore failed: clipboard locked')
  })
})

describe('blockingModifiers', () => {
  it('spares only the modifier of the chord itself', () => {
    const ctrlV = blockingModifiers('ctrlV')
    const shiftInsert = blockingModifiers('shiftInsert')
    expect(ctrlV).toContain(VK_MENU)
    expect(ctrlV).not.toContain(VK_CONTROL)
    expect(ctrlV).toContain(VK_SHIFT)
    expect(shiftInsert).toContain(VK_CONTROL)
    expect(shiftInsert).not.toContain(VK_SHIFT)
    expect(shiftInsert).toContain(0x5B)
  })
})

describe('replaceClipboardText', () => {
  /** A platform whose clipboard changes only through `bump`. */
  function platform(): {
    events: string[]
    bump(): void
    snapshotClipboard(): ClipboardSnapshot | undefined
    restoreClipboard(): boolean
    clipboardSequenceNumber(): number
  } {
    const events: string[] = []
    const snapshot: ClipboardSnapshot = { formats: [{ format: 1, data: new Uint8Array([9]) }] }
    let sequence = 0
    return {
      events,
      bump: () => { sequence += 1 },
      snapshotClipboard: () => { events.push('snapshot'); return snapshot },
      restoreClipboard: () => { events.push('restore'); return true },
      clipboardSequenceNumber: () => { events.push('sequence'); return sequence },
    }
  }

  it('snapshots before writing and restores while the sequence number is unchanged', async () => {
    const p = platform()
    const clipboard: ClipboardWriter = { writeText: () => { p.events.push('write') } }
    const replacement = await replaceClipboardText('x', p, clipboard, { restore: true })
    expect(p.events).toEqual(['snapshot', 'write', 'sequence'])
    expect(replacement).toMatchObject({ sequence: 0, restorable: true })
    expect(replacement.restoreIfUntouched()).toBe(true)
    expect(p.events.at(-1)).toBe('restore')
  })

  it('refuses to restore after any other clipboard change', async () => {
    const p = platform()
    const clipboard: ClipboardWriter = { writeText: () => { p.events.push('write'); p.bump() } }
    const replacement = await replaceClipboardText('x', p, clipboard, { restore: true })
    expect(replacement.sequence).toBe(1)
    p.bump()
    expect(replacement.restoreIfUntouched()).toBe(false)
    expect(p.events).not.toContain('restore')
  })

  it('has nothing to restore when the snapshot could not be taken or was not requested', async () => {
    const missing = platform()
    missing.snapshotClipboard = () => undefined
    const warned = vi.fn()
    const none = await replaceClipboardText('x', missing, { writeText: () => undefined }, { restore: true, warn: warned })
    expect(none.restorable).toBe(false)
    expect(none.restoreIfUntouched()).toBe(false)
    expect(warned).toHaveBeenCalledTimes(1)

    const plain = platform()
    const skipped = await replaceClipboardText('x', plain, { writeText: () => undefined }, { restore: false })
    expect(plain.events).not.toContain('snapshot')
    expect(skipped.restorable).toBe(false)
  })
})
