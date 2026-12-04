/** Audio math behind the level meters and the 16 kHz resample. */
import { describe, expect, it } from 'vitest'
import { levelFromRms, resampledLength, rms, scrollHistory, smoothLevel } from '../../src/renderer/src/dsp.js'

/** One full-amplitude sine over `count` samples. */
function sine(count: number): Float32Array {
  return Float32Array.from({ length: count }, (_, i) => Math.sin((2 * Math.PI * i) / count))
}

describe('rms', () => {
  it('returns zero for an empty block', () => {
    expect(rms(new Float32Array(0))).toBe(0)
  })

  it('returns the constant level of a constant signal', () => {
    expect(rms(new Float32Array(256).fill(0.5))).toBeCloseTo(0.5, 12)
    expect(rms(new Float32Array(256))).toBe(0)
  })

  it('is the root mean square of a sine: amplitude / sqrt(2)', () => {
    expect(rms(sine(1024))).toBeCloseTo(Math.SQRT1_2, 5)
  })
})

describe('smoothLevel', () => {
  const frame = 1 / 30

  it('rises fast towards a louder measurement', () => {
    const risen = smoothLevel(0, 1, frame)
    expect(risen).toBeCloseTo(1 - Math.exp(-frame / 0.012), 12)
    expect(risen).toBeGreaterThan(0.9)
  })

  it('falls slowly towards a quieter measurement', () => {
    const fallen = smoothLevel(1, 0, frame)
    expect(fallen).toBeCloseTo(Math.exp(-frame / 0.12), 12)
    expect(fallen).toBeGreaterThan(0.7)
    expect(fallen).toBeLessThan(0.8)
  })

  it('never overshoots and converges to the target', () => {
    let level = 0.2
    for (let i = 0; i < 200; i++) level = smoothLevel(level, 0.9, frame)
    expect(level).toBeCloseTo(0.9, 6)
    for (let i = 0; i < 200; i++) level = smoothLevel(level, 0.1, frame)
    expect(level).toBeCloseTo(0.1, 6)
  })

  it('does not move when no time has passed or the measurement is unchanged', () => {
    expect(smoothLevel(0.4, 1, 0)).toBe(0.4)
    expect(smoothLevel(0.4, 1, -1)).toBe(0.4)
    expect(smoothLevel(0.4, 0.4, frame)).toBe(0.4)
  })
})

describe('levelFromRms', () => {
  it('reads silence, negative, and non-finite input as zero', () => {
    expect(levelFromRms(0)).toBe(0)
    expect(levelFromRms(-0.5)).toBe(0)
    expect(levelFromRms(Number.NaN)).toBe(0)
    expect(levelFromRms(1e-9)).toBe(0)
  })

  it('maps the floor to zero, the ceiling to one, and clamps beyond', () => {
    expect(levelFromRms(10 ** (-60 / 20))).toBeCloseTo(0, 12)
    expect(levelFromRms(10 ** (-6 / 20))).toBeCloseTo(1, 6)
    expect(levelFromRms(1)).toBe(1)
    expect(levelFromRms(2)).toBe(1)
  })

  it('is linear in decibels and increases with loudness', () => {
    expect(levelFromRms(10 ** (-33 / 20))).toBeCloseTo(0.5, 6)
    const quiet = levelFromRms(0.005)
    const speech = levelFromRms(0.05)
    const loud = levelFromRms(0.5)
    expect(quiet).toBeLessThan(speech)
    expect(speech).toBeLessThan(loud)
    // Typical speech sits in the upper half of the meter, a noise floor near the bottom.
    expect(speech).toBeGreaterThan(0.5)
    expect(quiet).toBeLessThan(0.35)
  })
})

describe('resampledLength', () => {
  it('keeps one second of audio one second long at common native rates', () => {
    for (const rate of [8000, 16000, 22050, 32000, 44100, 48000, 96000, 192000]) {
      expect(resampledLength(rate, rate)).toBe(16000)
    }
  })

  it('scales by the rate ratio', () => {
    expect(resampledLength(22050, 44100)).toBe(8000)
    expect(resampledLength(24000, 48000)).toBe(8000)
    expect(resampledLength(16000, 44100)).toBe(Math.round((16000 * 16000) / 44100))
  })

  it('returns zero when there is no audio or a rate is invalid', () => {
    expect(resampledLength(0, 48000)).toBe(0)
    expect(resampledLength(-5, 48000)).toBe(0)
    expect(resampledLength(100, 0)).toBe(0)
    expect(resampledLength(100, Number.NaN)).toBe(0)
    expect(resampledLength(100, 48000, 0)).toBe(0)
  })

  it('never yields a zero-length render when audio exists, so OfflineAudioContext is valid', () => {
    expect(resampledLength(1, 192000)).toBe(1)
    expect(resampledLength(3, 48000)).toBe(1)
    expect(resampledLength(5, 48000)).toBe(2)
  })
})

describe('scrollHistory', () => {
  /** Values live in a Float32Array; six significant digits restore the intended numbers. */
  function bars(history: Float32Array): number[] {
    return Array.from(history, value => Number(value.toPrecision(6)))
  }

  it('shifts older bars left and appends the newest on the right', () => {
    const history = new Float32Array([0.1, 0.2, 0.3, 0.4])
    scrollHistory(history, 0.9)
    expect(bars(history)).toEqual([0.2, 0.3, 0.4, 0.9])
    scrollHistory(history, 0)
    expect(bars(history)).toEqual([0.3, 0.4, 0.9, 0])
  })

  it('tolerates an empty history', () => {
    expect(() => scrollHistory(new Float32Array(0), 1)).not.toThrow()
  })
})
