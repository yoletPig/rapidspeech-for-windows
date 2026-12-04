/** Subtle start, success, and failure tones for the overlay; opt-in through the "subtle" sound setting. */

export type Tone = 'start' | 'success' | 'failure'

interface Note {
  readonly frequency: number
  readonly seconds: number
  readonly delay: number
}

const NOTES: Readonly<Record<Tone, readonly Note[]>> = {
  start: [{ frequency: 660, seconds: 0.07, delay: 0 }],
  success: [{ frequency: 784, seconds: 0.08, delay: 0 }, { frequency: 1175, seconds: 0.1, delay: 0.09 }],
  failure: [{ frequency: 311, seconds: 0.14, delay: 0 }, { frequency: 233, seconds: 0.18, delay: 0.15 }],
}

/** Quiet on purpose: a notice, not an alert. */
const PEAK = 0.05

let context: AudioContext | undefined

/**
 * Play a short tone. Never throws: sound is optional and must not break a session.
 * @param tone - which cue to play.
 */
export function playTone(tone: Tone): void {
  try {
    context ??= new AudioContext()
    if (context.state === 'suspended') void context.resume().catch(() => undefined)
    const now = context.currentTime
    for (const { frequency, seconds, delay } of NOTES[tone]) {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      oscillator.type = 'sine'
      oscillator.frequency.value = frequency
      const at = now + delay
      gain.gain.setValueAtTime(0, at)
      gain.gain.linearRampToValueAtTime(PEAK, at + 0.006)
      gain.gain.exponentialRampToValueAtTime(0.0005, at + seconds)
      oscillator.connect(gain)
      gain.connect(context.destination)
      oscillator.start(at)
      oscillator.stop(at + seconds + 0.02)
    }
  } catch {
    // No audio output available; stay silent.
  }
}
