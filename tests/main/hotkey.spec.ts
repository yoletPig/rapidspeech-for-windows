/** Global hotkey: accelerator parsing, virtual-key mapping, registration outcomes, and hold-release polling. */
import { describe, expect, it, vi } from 'vitest'
import {
  HOLD_UNSUPPORTED_KEYS, HotkeyController, KEY_TO_VK, KEY_POLL_INTERVAL_MS, VK_ESCAPE, keyToVirtualKey,
  parseAccelerator, waitForRelease, type ShortcutRegistrar,
} from '../../src/main/app/hotkey.js'

interface FakeShortcuts extends ShortcutRegistrar {
  readonly registered: Map<string, () => void>
  readonly unregistered: string[]
}

const KEY_CODES: readonly (readonly [string, number])[] = [
  ['space', 0x20], ['tab', 0x09], ['enter', 0x0D], ['return', 0x0D], ['backspace', 0x08], ['insert', 0x2D],
  ['delete', 0x2E], ['home', 0x24], ['end', 0x23], ['pageup', 0x21], ['pagedown', 0x22], ['up', 0x26],
  ['down', 0x28], ['left', 0x25], ['right', 0x27], ['num0', 0x60], ['num9', 0x69], ['numadd', 0x6B],
  ['numsub', 0x6D], ['nummult', 0x6A], ['numdiv', 0x6F], ['numdec', 0x6E], ['plus', 0xBB], ['`', 0xC0],
  ['-', 0xBD], ['=', 0xBB], ['[', 0xDB], [']', 0xDD], ['\\', 0xDC], [';', 0xBA], ["'", 0xDE], [',', 0xBC],
  ['.', 0xBE], ['/', 0xBF], ['volumeup', 0xAF], ['mediaplaypause', 0xB3], ['printscreen', 0x2C],
]

const SHIFTED_CODES: readonly (readonly [string, number])[] = [
  ['!', 0x31], ['@', 0x32], ['#', 0x33], ['$', 0x34], ['%', 0x35], ['^', 0x36], ['&', 0x37], ['*', 0x38],
  ['(', 0x39], [')', 0x30], ['_', 0xBD], ['{', 0xDB], ['}', 0xDD], ['|', 0xDC], [':', 0xBA], ['"', 0xDE],
  ['<', 0xBC], ['>', 0xBE], ['?', 0xBF], ['~', 0xC0],
]

/** A registrar that refuses everything listed in `taken`, as another application's hotkeys would. */
function fakeShortcuts(taken: readonly string[] = []): FakeShortcuts {
  const registered = new Map<string, () => void>()
  const unregistered: string[] = []
  return {
    registered,
    unregistered,
    register: (accelerator, callback) => {
      if (taken.includes(accelerator) || registered.has(accelerator)) return false
      registered.set(accelerator, callback)
      return true
    },
    unregister: (accelerator) => {
      registered.delete(accelerator)
      unregistered.push(accelerator)
    },
    isRegistered: (accelerator) => registered.has(accelerator),
  }
}

describe('parseAccelerator', () => {
  it('splits the default hotkey into canonical modifiers and a virtual-key code', () => {
    expect(parseAccelerator('CommandOrControl+Alt+R')).toEqual({
      modifiers: ['alt', 'cmdorctrl'], key: 'r', keyVk: 0x52, canonical: 'alt+cmdorctrl+r',
    })
  })

  it('is case- and whitespace-insensitive and ignores repeated modifiers', () => {
    expect(parseAccelerator(' ctrl + ALT + r ')?.canonical).toBe('alt+ctrl+r')
    expect(parseAccelerator('Ctrl+Control+Shift+Shift+A')?.canonical).toBe('ctrl+shift+a')
  })

  it('maps every key family Electron accepts to its Windows virtual-key code', () => {
    for (const [key, vk] of KEY_CODES) expect(keyToVirtualKey(key), key).toBe(vk)
    // Letters and digits are contiguous ranges, and every F key is covered.
    expect(KEY_TO_VK['a']).toBe(0x41)
    expect(KEY_TO_VK['z']).toBe(0x5A)
    expect(KEY_TO_VK['0']).toBe(0x30)
    expect(KEY_TO_VK['9']).toBe(0x39)
    for (let n = 1; n <= 24; n++) expect(KEY_TO_VK[`f${n}`]).toBe(0x6F + n)
  })

  it('maps shifted punctuation to the unshifted key', () => {
    for (const [key, vk] of SHIFTED_CODES) {
      expect(keyToVirtualKey(key), key).toBe(vk)
      expect(parseAccelerator(`Ctrl+${key}`)?.keyVk, key).toBe(vk)
    }
    // Every hold-unsupported key is a real key with a mapping.
    for (const key of HOLD_UNSUPPORTED_KEYS) expect(KEY_TO_VK[key], key).toBeDefined()
  })

  it('rejects what Electron would reject', () => {
    // Electron's parser splits on "+" and drops empty tokens, so a trailing "+" is fine.
    for (const malformed of ['', 'Ctrl', 'Ctrl+Alt', 'Ctrl+', '+', 'Ctrl+Foo', 'Ctr+l+R', 'R+é', 'x'.repeat(65)]) {
      expect(parseAccelerator(malformed), JSON.stringify(malformed)).toBeUndefined()
    }
    expect(parseAccelerator('Ctrl+R+')).toMatchObject({ key: 'r', canonical: 'ctrl+r' })
  })

  it('keeps the last non-modifier token as the main key, as Electron does', () => {
    expect(parseAccelerator('A+B')).toMatchObject({ key: 'b', keyVk: 0x42 })
  })
})

describe('HotkeyController', () => {
  it('registers a valid accelerator and exposes its main key', () => {
    const shortcuts = fakeShortcuts()
    const onPress = vi.fn()
    const hotkey = new HotkeyController({ shortcuts, isKeyDown: () => false, onPress })
    expect(hotkey.register('CommandOrControl+Alt+R')).toEqual({ valid: true })
    expect(hotkey.accelerator).toBe('CommandOrControl+Alt+R')
    expect(hotkey.mainKeyVk).toBe(0x52)
    expect(hotkey.valid).toBe(true)
    // The press reaches the owner.
    shortcuts.registered.get('CommandOrControl+Alt+R')!()
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('rejects a malformed accelerator without touching Electron', () => {
    const shortcuts = fakeShortcuts()
    const hotkey = new HotkeyController({ shortcuts, isKeyDown: () => false, onPress: () => undefined })
    const validation = hotkey.register('Ctrl+Banana')
    expect(validation).toMatchObject({ valid: false, issue: 'malformed' })
    expect(shortcuts.registered.size).toBe(0)
    expect(hotkey.valid).toBe(false)
    expect(hotkey.mainKeyVk).toBeUndefined()
  })

  it('refuses keys that cannot bound a hold, but accepts them in toggle mode', () => {
    for (const key of HOLD_UNSUPPORTED_KEYS) {
      const shortcuts = fakeShortcuts()
      const hotkey = new HotkeyController({ shortcuts, isKeyDown: () => false, onPress: () => undefined })
      expect(hotkey.register(`Ctrl+${key}`), key).toMatchObject({ valid: false, issue: 'unsupportedKey' })
      expect(shortcuts.registered.size).toBe(0)
      expect(hotkey.register(`Ctrl+${key}`, 'toggle'), key).toEqual({ valid: true })
    }
  })

  it('reports a conflict when another application owns the accelerator', () => {
    const shortcuts = fakeShortcuts(['Ctrl+Alt+R'])
    const hotkey = new HotkeyController({ shortcuts, isKeyDown: () => false, onPress: () => undefined })
    expect(hotkey.register('Ctrl+Alt+R')).toMatchObject({ valid: false, issue: 'conflict' })
    expect(hotkey.valid).toBe(false)
    expect(hotkey.validation.valid).toBe(false)
  })

  it('replaces the previous registration and releases it', () => {
    const shortcuts = fakeShortcuts()
    const hotkey = new HotkeyController({ shortcuts, isKeyDown: () => false, onPress: () => undefined })
    hotkey.register('Ctrl+Alt+R')
    hotkey.register('Ctrl+Alt+T')
    expect([...shortcuts.registered.keys()]).toEqual(['Ctrl+Alt+T'])
    expect(shortcuts.unregistered).toEqual(['Ctrl+Alt+R'])
    hotkey.unregister()
    expect(shortcuts.registered.size).toBe(0)
    expect(hotkey.accelerator).toBeUndefined()
  })

  it('validates without disturbing the live registration', () => {
    const shortcuts = fakeShortcuts()
    // Another shortcut of ours is registered, e.g. by a second feature.
    shortcuts.registered.set('Ctrl+Shift+X', () => undefined)
    const hotkey = new HotkeyController({ shortcuts, isKeyDown: () => false, onPress: () => undefined })
    hotkey.register('Ctrl+Alt+R')
    expect(hotkey.validate('Ctrl+Alt+R')).toEqual({ valid: true })
    // A differently spelled but identical accelerator is not a conflict either.
    expect(hotkey.validate(' ctrl+alt+r ')).toEqual({ valid: true })
    expect(hotkey.validate('Ctrl+Shift+X')).toMatchObject({ valid: false, issue: 'conflict' })
    expect(hotkey.validate('Ctrl+Alt+Y')).toEqual({ valid: true })
    expect(hotkey.validate('Nope')).toMatchObject({ valid: false, issue: 'malformed' })
    expect(hotkey.validate('VolumeUp')).toMatchObject({ valid: false, issue: 'unsupportedKey' })
    expect(hotkey.validate('VolumeUp', 'toggle')).toEqual({ valid: true })
    // Nothing above moved the live hotkey.
    expect(hotkey.accelerator).toBe('Ctrl+Alt+R')
    expect(shortcuts.unregistered).toEqual([])
  })
})

describe('waitForRelease', () => {
  /** A key-state source that reports `down` for the first `held` polls. */
  function keys(held: number, escapeAt: number = -1) {
    let polls = 0
    return {
      isKeyDown: vi.fn((vk: number) => {
        if (vk === VK_ESCAPE) return escapeAt >= 0 && polls > escapeAt
        return polls++ < held
      }),
    }
  }

  const immediate = async (): Promise<void> => undefined

  it('returns at once when the key is already up', async () => {
    const state = keys(0)
    expect(await waitForRelease(0x52, { isKeyDown: state.isKeyDown, sleep: immediate })).toBe('released')
    // Two probes per poll: Escape first, then the main key.
    expect(state.isKeyDown).toHaveBeenCalledTimes(2)
  })

  it('polls every 20 ms until the key is released', async () => {
    const state = keys(3)
    const sleep = vi.fn(immediate)
    expect(await waitForRelease(0x52, { isKeyDown: state.isKeyDown, sleep })).toBe('released')
    expect(sleep).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenLastCalledWith(KEY_POLL_INTERVAL_MS)
  })

  it('cancels on Escape even when the key is still held', async () => {
    const state = keys(100, 2)
    expect(await waitForRelease(0x52, { isKeyDown: state.isKeyDown, sleep: immediate })).toBe('cancelled')
  })

  it('lets Escape win over a release in the same poll', async () => {
    let polls = 0
    const isKeyDown = (vk: number): boolean => vk === VK_ESCAPE || polls++ < 1
    expect(await waitForRelease(0x52, { isKeyDown, sleep: immediate })).toBe('cancelled')
  })

  it('treats an Escape hotkey as released rather than cancelled', async () => {
    let down = true
    const isKeyDown = (): boolean => {
      const was = down
      down = false
      return was
    }
    expect(await waitForRelease(VK_ESCAPE, { isKeyDown, sleep: immediate })).toBe('released')
  })

  it('stops when aborted from the outside', async () => {
    const controller = new AbortController()
    const pending = waitForRelease(0x52, { isKeyDown: () => true, sleep: immediate }, controller.signal)
    controller.abort()
    expect(await pending).toBe('cancelled')
  })

  it('advances with real timers too', async () => {
    vi.useFakeTimers()
    try {
      let polls = 0
      const pending = waitForRelease(0x52, { isKeyDown: (vk) => vk !== VK_ESCAPE && polls++ < 2 })
      await vi.advanceTimersByTimeAsync(KEY_POLL_INTERVAL_MS * 3)
      expect(await pending).toBe('released')
    } finally {
      vi.useRealTimers()
    }
  })
})
