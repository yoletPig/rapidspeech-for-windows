/** Translating captured key presses into Electron accelerators and back into display text. */
import { describe, expect, it } from 'vitest'
import {
  acceleratorFromKey, classifyCapture, DEFAULT_ACCELERATOR, describeAccelerator, hasModifier, keyTokenFromCode,
  type KeyCombo,
} from '../../src/renderer/src/hotkey.js'

/** A key press with the given physical key and modifiers; `key` defaults to a letter. */
function press(code: string, modifiers: Partial<KeyCombo> = {}, key?: string): KeyCombo {
  return { code, key: key ?? 'x', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers }
}

const CTRL_ALT = { ctrlKey: true, altKey: true }

describe('keyTokenFromCode', () => {
  it('names letters, digits, and function keys', () => {
    expect(keyTokenFromCode('KeyR')).toBe('R')
    expect(keyTokenFromCode('KeyA')).toBe('A')
    expect(keyTokenFromCode('Digit0')).toBe('0')
    expect(keyTokenFromCode('Digit9')).toBe('9')
    expect(keyTokenFromCode('F1')).toBe('F1')
    expect(keyTokenFromCode('F24')).toBe('F24')
  })

  it('refuses function keys that do not exist', () => {
    expect(keyTokenFromCode('F0')).toBeUndefined()
    expect(keyTokenFromCode('F25')).toBeUndefined()
    expect(keyTokenFromCode('F123')).toBeUndefined()
  })

  it('names numpad keys and punctuation by their Electron tokens', () => {
    expect(keyTokenFromCode('Numpad0')).toBe('num0')
    expect(keyTokenFromCode('NumpadAdd')).toBe('numadd')
    expect(keyTokenFromCode('Minus')).toBe('-')
    expect(keyTokenFromCode('Backquote')).toBe('`')
    expect(keyTokenFromCode('Quote')).toBe("'")
    expect(keyTokenFromCode('Space')).toBe('Space')
    expect(keyTokenFromCode('Enter')).toBe('Return')
    expect(keyTokenFromCode('Escape')).toBe('Escape')
    expect(keyTokenFromCode('ArrowUp')).toBe('Up')
  })

  it('returns undefined for modifier and unknown codes', () => {
    expect(keyTokenFromCode('ShiftLeft')).toBeUndefined()
    expect(keyTokenFromCode('ControlLeft')).toBeUndefined()
    expect(keyTokenFromCode('MetaLeft')).toBeUndefined()
    expect(keyTokenFromCode('Fn')).toBeUndefined()
    expect(keyTokenFromCode('')).toBeUndefined()
  })
})

describe('acceleratorFromKey', () => {
  it('reproduces the default accelerator for its key combination', () => {
    expect(acceleratorFromKey(press('KeyR', CTRL_ALT, 'r'))).toBe(DEFAULT_ACCELERATOR)
    expect(acceleratorFromKey(press('KeyR', CTRL_ALT, 'R'))).toBe('CommandOrControl+Alt+R')
  })

  it('orders modifiers Ctrl, Alt, Shift, Win and puts the key last', () => {
    expect(acceleratorFromKey(press('F5', { shiftKey: true, metaKey: true, altKey: true, ctrlKey: true }, 'F5')))
      .toBe('CommandOrControl+Alt+Shift+Super+F5')
    expect(acceleratorFromKey(press('Digit1', { ctrlKey: true, shiftKey: true }, '!'))).toBe('CommandOrControl+Shift+1')
    expect(acceleratorFromKey(press('Period', { altKey: true }, '>'))).toBe('Alt+.')
  })

  it('waits while only a modifier is held', () => {
    expect(acceleratorFromKey(press('ShiftLeft', { shiftKey: true }, 'Shift'))).toBeUndefined()
    expect(acceleratorFromKey(press('ControlLeft', { ctrlKey: true }, 'Control'))).toBeUndefined()
    expect(acceleratorFromKey(press('AltLeft', { altKey: true }, 'Alt'))).toBeUndefined()
    expect(acceleratorFromKey(press('MetaLeft', { metaKey: true }, 'Meta'))).toBeUndefined()
    expect(acceleratorFromKey(press('AltRight', { altKey: true, ctrlKey: true }, 'AltGraph'))).toBeUndefined()
  })

  it('returns undefined for keys that cannot be bound', () => {
    expect(acceleratorFromKey(press('Fn', {}, 'Fn'))).toBeUndefined()
    expect(acceleratorFromKey(press('', {}, 'Unidentified'))).toBeUndefined()
  })
})

describe('hasModifier', () => {
  it('is true when any modifier is held', () => {
    expect(hasModifier(press('KeyR'))).toBe(false)
    expect(hasModifier(press('KeyR', { ctrlKey: true }))).toBe(true)
    expect(hasModifier(press('KeyR', { altKey: true }))).toBe(true)
    expect(hasModifier(press('KeyR', { shiftKey: true }))).toBe(true)
    expect(hasModifier(press('KeyR', { metaKey: true }))).toBe(true)
  })
})

describe('classifyCapture', () => {
  it('keeps listening while only modifiers are down', () => {
    expect(classifyCapture(press('ControlLeft', { ctrlKey: true }, 'Control'))).toEqual({ kind: 'partial' })
    expect(classifyCapture(press('AltLeft', { ctrlKey: true, altKey: true }, 'Alt'))).toEqual({ kind: 'partial' })
  })

  it('refuses a bare key, which would swallow that key in every application', () => {
    expect(classifyCapture(press('KeyR', {}, 'r'))).toEqual({ kind: 'needsModifier', accelerator: 'R' })
    expect(classifyCapture(press('Space', {}, ' '))).toEqual({ kind: 'needsModifier', accelerator: 'Space' })
  })

  it('refuses keys with no accelerator', () => {
    expect(classifyCapture(press('Fn', { ctrlKey: true }, 'Fn'))).toEqual({ kind: 'unsupported' })
  })

  it('accepts a complete combination', () => {
    expect(classifyCapture(press('KeyD', { ctrlKey: true, shiftKey: true }, 'D')))
      .toEqual({ kind: 'ready', accelerator: 'CommandOrControl+Shift+D' })
  })
})

describe('describeAccelerator', () => {
  it('reads the way Windows users write shortcuts', () => {
    expect(describeAccelerator('CommandOrControl+Alt+R')).toBe('Ctrl+Alt+R')
    expect(describeAccelerator('Ctrl+Shift+F5')).toBe('Ctrl+Shift+F5')
    expect(describeAccelerator('Control+Alt+Delete')).toBe('Ctrl+Alt+Delete')
    expect(describeAccelerator('AltGr+Q')).toBe('AltGr+Q')
    expect(describeAccelerator('CmdOrCtrl+Alt+Super')).toBe('Ctrl+Alt+Win')
  })

  it('spells out the keys that are not self-explanatory', () => {
    expect(describeAccelerator('CommandOrControl+Return')).toBe('Ctrl+Enter')
    expect(describeAccelerator('CommandOrControl+Escape')).toBe('Ctrl+Esc')
    expect(describeAccelerator('CommandOrControl+numadd')).toBe('Ctrl+Num +')
    expect(describeAccelerator('Alt+Plus')).toBe('Alt++')
    expect(describeAccelerator('CommandOrControl+PrintScreen')).toBe('Ctrl+PrtScn')
  })

  it('upper-cases letters, digits, and function keys but names other keys in title case', () => {
    expect(describeAccelerator('Alt+Home')).toBe('Alt+Home')
    expect(describeAccelerator('Alt+Backspace')).toBe('Alt+Backspace')
    expect(describeAccelerator('Alt+pageup')).toBe('Alt+Pageup')
    expect(describeAccelerator('Alt+tab')).toBe('Alt+Tab')
    expect(describeAccelerator('CommandOrControl+shift+q')).toBe('Ctrl+Shift+Q')
    expect(describeAccelerator('CommandOrControl+7')).toBe('Ctrl+7')
  })

  it('is case-insensitive about tokens and leaves malformed input visible', () => {
    expect(describeAccelerator('commandorcontrol+alt+r')).toBe('Ctrl+Alt+R')
    expect(describeAccelerator('ALT+SHIFT+q')).toBe('Alt+Shift+Q')
    expect(describeAccelerator('')).toBe('')
    expect(describeAccelerator('garbage')).toBe('Garbage')
  })
})
