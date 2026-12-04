/** Pure audio math shared by the recorder, the level meters, and their tests. */

/** Sample rate every catalog model expects; the resampler's output rate. */
export const TARGET_SAMPLE_RATE = 16000

/**
 * Root mean square of a block of samples, the loudness measure the meters use.
 * @param samples - mono samples.
 * @returns the RMS in [0, 1]; zero for an empty block.
 */
export function rms(samples: ArrayLike<number>): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i] ?? 0
    sum += value * value
  }
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length)
}

/**
 * Advance a smoothed level one step towards a new measurement. Levels rise fast so the
 * meter feels live and fall slowly so it stays readable.
 * @param previous - the smoothed level so far.
 * @param target - the newly measured level.
 * @param dtSeconds - time since the previous step.
 * @param attackSeconds - time constant while rising.
 * @param releaseSeconds - time constant while falling.
 * @returns the next smoothed level.
 */
export function smoothLevel(previous: number, target: number, dtSeconds: number,
  attackSeconds = 0.012, releaseSeconds = 0.12): number {
  const tau = target > previous ? attackSeconds : releaseSeconds
  const alpha = 1 - Math.exp(-Math.max(0, dtSeconds) / tau)
  return previous + (target - previous) * alpha
}

/**
 * Map an RMS measurement onto a meter level, linear in decibels.
 * @param value - RMS in [0, 1].
 * @param floorDb - loudness that reads as silent.
 * @param ceilingDb - loudness that reads as full scale.
 * @returns a value in [0, 1].
 */
export function levelFromRms(value: number, floorDb = -60, ceilingDb = -6): number {
  if (!Number.isFinite(value) || value <= 1e-6) return 0
  const db = 20 * Math.log10(Math.min(1, value))
  return Math.min(1, Math.max(0, (db - floorDb) / (ceilingDb - floorDb)))
}

/**
 * Compute how many samples a resample produces.
 * @param sampleCount - samples captured at the native rate.
 * @param sampleRate - the native rate.
 * @param targetRate - the destination rate.
 * @returns the destination length; at least one sample whenever there is audio, so an
 * `OfflineAudioContext` is never created with length zero.
 */
export function resampledLength(sampleCount: number, sampleRate: number, targetRate = TARGET_SAMPLE_RATE): number {
  if (!(sampleCount > 0) || !(sampleRate > 0) || !(targetRate > 0)) return 0
  return Math.max(1, Math.round((sampleCount * targetRate) / sampleRate))
}

/**
 * Scroll a fixed-length level history one step to make room for a new measurement.
 * @param history - bar values in place; the newest bar is the last element.
 * @param level - the measurement to append.
 */
export function scrollHistory(history: Float32Array, level: number): void {
  if (history.length === 0) return
  history.copyWithin(0, 1)
  history[history.length - 1] = level
}
