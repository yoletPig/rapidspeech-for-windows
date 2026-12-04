/** Canonical PCM16 WAV encoding used by the recorder and by the engine self-test. */

/** Sample rate every catalog model expects. */
export const WAV_SAMPLE_RATE = 16000
const WAV_CHANNELS = 1
const WAV_BYTES_PER_SAMPLE = 2

/**
 * Encode mono floating-point samples as the canonical PCM16 WAV accepted by rs-server.
 * @param samples - 16 kHz mono samples in [-1, 1].
 * @returns complete little-endian WAV bytes with a 16-byte `fmt ` chunk.
 */
export function encodeWave(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * WAV_BYTES_PER_SAMPLE)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string): void => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, WAV_CHANNELS, true)
  view.setUint32(24, WAV_SAMPLE_RATE, true); view.setUint32(28, WAV_SAMPLE_RATE * WAV_BYTES_PER_SAMPLE, true)
  view.setUint16(32, WAV_BYTES_PER_SAMPLE, true); view.setUint16(34, 16, true); text(36, 'data')
  view.setUint32(40, samples.length * WAV_BYTES_PER_SAMPLE, true)
  for (const [i, sample] of samples.entries()) {
    const value = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + i * WAV_BYTES_PER_SAMPLE, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/**
 * Build a silent WAV of the given length, used to probe the engine after it loads.
 * @param seconds - duration of silence.
 * @returns complete WAV bytes.
 */
export function silentWave(seconds: number): Uint8Array<ArrayBuffer> {
  return encodeWave(new Float32Array(Math.round(seconds * WAV_SAMPLE_RATE)))
}
