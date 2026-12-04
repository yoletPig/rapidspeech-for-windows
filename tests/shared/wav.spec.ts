/** Canonical WAV bytes for the recorder and the engine self-test. */
import { describe, expect, it } from 'vitest'
import { encodeWave, silentWave, WAV_SAMPLE_RATE } from '../../src/shared/wav.js'

const ascii = (wav: Uint8Array, at: number): string =>
  String.fromCharCode(...wav.subarray(at, at + 4))

describe('encodeWave', () => {
  it('writes a canonical 44-byte PCM header for 16 kHz mono', () => {
    const wav = encodeWave(new Float32Array(1600))
    const view = new DataView(wav.buffer)
    expect(ascii(wav, 0)).toBe('RIFF'); expect(ascii(wav, 8)).toBe('WAVE')
    expect(ascii(wav, 12)).toBe('fmt '); expect(ascii(wav, 36)).toBe('data')
    expect(view.getUint32(4, true)).toBe(wav.length - 8)
    expect(view.getUint32(16, true)).toBe(16)
    expect(view.getUint16(20, true)).toBe(1)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(WAV_SAMPLE_RATE)
    expect(view.getUint32(28, true)).toBe(WAV_SAMPLE_RATE * 2)
    expect(view.getUint16(32, true)).toBe(2)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(3200)
  })

  it('converts samples to PCM16 and clamps out-of-range input', () => {
    const wav = encodeWave(new Float32Array([0, 1, -1, 0.5, -0.5, 2, -2]))
    const view = new DataView(wav.buffer)
    const samples = Array.from({ length: 7 }, (_, i) => view.getInt16(44 + i * 2, true))
    expect(samples).toEqual([0, 32767, -32768, 16384, -16384, 32767, -32768])
  })

  it('produces the header alone for no samples', () => {
    expect(encodeWave(new Float32Array(0))).toHaveLength(44)
  })

  it('builds silence of the requested length', () => {
    const wav = silentWave(0.3)
    expect(wav).toHaveLength(44 + 0.3 * WAV_SAMPLE_RATE * 2)
    expect(wav.subarray(44).every((byte) => byte === 0)).toBe(true)
  })
})
