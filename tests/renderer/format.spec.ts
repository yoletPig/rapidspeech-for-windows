/** Byte, clock, duration, exit-code, and list formatting used by both renderer windows. */
import { describe, expect, it } from 'vitest'
import {
  clamp, errorMessage, formatBytes, formatClock, formatExitCode, formatPercent, linesToText, shortHash,
  sourceLabel, splitDuration, textToLines,
} from '../../src/renderer/src/format.js'

describe('formatBytes', () => {
  it('uses decimal units so catalog sizes match their advertised labels', () => {
    expect(formatBytes(178_311_424)).toBe('178 MB')
    expect(formatBytes(182_305_088)).toBe('182 MB')
    expect(formatBytes(692_140_864)).toBe('692 MB')
  })

  it('keeps one decimal below a hundred of a unit and drops a trailing zero', () => {
    expect(formatBytes(1_234_567)).toBe('1.2 MB')
    expect(formatBytes(2_000_000)).toBe('2 MB')
    expect(formatBytes(1_500_000_000)).toBe('1.5 GB')
  })

  it('counts bytes and kilobytes without decimals', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(950)).toBe('950 B')
    expect(formatBytes(999)).toBe('999 B')
    expect(formatBytes(1_000)).toBe('1 KB')
    expect(formatBytes(999_400)).toBe('999 KB')
  })

  it('carries into the next unit once the rounded value reaches a thousand', () => {
    expect(formatBytes(999_999)).toBe('1 MB')
    expect(formatBytes(999_500_000)).toBe('1 GB')
    expect(formatBytes(99_960)).toBe('100 KB')
  })

  it('reads negative and non-finite input as zero', () => {
    expect(formatBytes(-5)).toBe('0 B')
    expect(formatBytes(Number.NaN)).toBe('0 B')
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B')
  })
})

describe('formatClock', () => {
  it('pads minutes and seconds to two digits', () => {
    expect(formatClock(0)).toBe('00:00')
    expect(formatClock(4)).toBe('00:04')
    expect(formatClock(65)).toBe('01:05')
    expect(formatClock(600)).toBe('10:00')
  })

  it('drops fractions and never grows past the maximum recording by wrapping', () => {
    expect(formatClock(59.9)).toBe('00:59')
    expect(formatClock(3600)).toBe('60:00')
    expect(formatClock(6000)).toBe('100:00')
  })

  it('treats negative and non-finite input as zero', () => {
    expect(formatClock(-3)).toBe('00:00')
    expect(formatClock(Number.NaN)).toBe('00:00')
  })
})

describe('splitDuration', () => {
  it('splits whole seconds into hours, minutes, and seconds', () => {
    expect(splitDuration(0)).toEqual({ hours: 0, minutes: 0, seconds: 0 })
    expect(splitDuration(45)).toEqual({ hours: 0, minutes: 0, seconds: 45 })
    expect(splitDuration(300)).toEqual({ hours: 0, minutes: 5, seconds: 0 })
    expect(splitDuration(3900)).toEqual({ hours: 1, minutes: 5, seconds: 0 })
    expect(splitDuration(3723)).toEqual({ hours: 1, minutes: 2, seconds: 3 })
  })

  it('floors fractions and clamps negatives to zero', () => {
    expect(splitDuration(59.9)).toEqual({ hours: 0, minutes: 0, seconds: 59 })
    expect(splitDuration(-10)).toEqual({ hours: 0, minutes: 0, seconds: 0 })
  })
})

describe('formatExitCode', () => {
  it('shows ordinary exit codes in decimal', () => {
    expect(formatExitCode(0)).toBe('0')
    expect(formatExitCode(1)).toBe('1')
    expect(formatExitCode(255)).toBe('255')
  })

  it('shows NTSTATUS crash codes in hex, as Windows tools do', () => {
    expect(formatExitCode(0xc000001d)).toBe('0xC000001D')
    expect(formatExitCode(0xc0000005)).toBe('0xC0000005')
  })

  it('returns null when a signal ended the process', () => {
    expect(formatExitCode(null)).toBeNull()
  })
})

describe('small helpers', () => {
  it('clamp bounds values and maps NaN to the minimum', () => {
    expect(clamp(5, 0, 10)).toBe(5)
    expect(clamp(-1, 0, 10)).toBe(0)
    expect(clamp(11, 0, 10)).toBe(10)
    expect(clamp(Number.NaN, 0, 10)).toBe(0)
  })

  it('formatPercent rounds and clamps', () => {
    expect(formatPercent(0)).toBe('0%')
    expect(formatPercent(0.426)).toBe('43%')
    expect(formatPercent(1.5)).toBe('100%')
    expect(formatPercent(-1)).toBe('0%')
  })

  it('shortHash shortens long digests and leaves short ones alone', () => {
    expect(shortHash('d3308e7f283f9e3403f5f787d48dbff57b335b6fbb05899074ce48d009d9de57')).toBe('d3308e7f283f…')
    expect(shortHash('abc')).toBe('abc')
    expect(shortHash(undefined)).toBe('')
  })

  it('sourceLabel reduces an origin to its host', () => {
    expect(sourceLabel('https://www.modelscope.cn')).toBe('www.modelscope.cn')
    expect(sourceLabel('https://hf-mirror.com')).toBe('hf-mirror.com')
    expect(sourceLabel('not a url')).toBe('not a url')
  })

  it('textToLines trims and drops blank lines; linesToText inverts it', () => {
    expect(textToLines('  --threads 2\r\n\n  --verbose  \n')).toEqual(['--threads 2', '--verbose'])
    expect(linesToText(['a', 'b'])).toBe('a\nb')
    expect(textToLines(linesToText(['--x', '--y']))).toEqual(['--x', '--y'])
  })

  it('errorMessage prefers the message of Error-like values', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom')
    expect(errorMessage('plain')).toBe('plain')
    expect(errorMessage({ code: 7 })).toBe('{"code":7}')
  })
})
