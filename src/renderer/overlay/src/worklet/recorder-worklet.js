// AudioWorklet processor that accumulates mono Float32 samples and posts an RMS level.
//
// Plain JavaScript on purpose: Vite emits this file verbatim as an asset, and a worklet
// module runs in its own scope where nothing can be imported. The RMS computed here
// mirrors `src/renderer/src/dsp.ts`.
//
// Messages in:  { type: 'flush' }                 -> posts the buffered samples and resets
//                { type: 'discard' }               -> resets
//                { type: 'capture', on: boolean }  -> starts or stops buffering
// Messages out: { type: 'samples', samples }      buffer transferred, answers 'flush'
//                { type: 'level', rms }            about every 50 ms

const LEVEL_INTERVAL_SECONDS = 0.05
const INITIAL_SECONDS = 1
const MAX_SECONDS = 600

class RecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(Math.round(sampleRate * INITIAL_SECONDS))
    this.length = 0
    this.capturing = false
    this.windowSum = 0
    this.windowCount = 0
    this.levelInterval = Math.max(1, Math.round(sampleRate * LEVEL_INTERVAL_SECONDS))
    this.nextLevelFrame = 0
    this.port.onmessage = (event) => { this.handle(event.data) }
  }

  handle(message) {
    const type = message !== null && typeof message === 'object' ? message.type : undefined
    if (type === 'flush') {
      const samples = this.buffer.slice(0, this.length)
      this.reset()
      this.port.postMessage({ type: 'samples', samples }, [samples.buffer])
    } else if (type === 'discard') {
      this.reset()
    } else if (type === 'capture') {
      // Always start from an empty buffer so stale audio never leaks into a session.
      this.reset()
      this.capturing = message.on === true
    }
  }

  reset() {
    this.length = 0
  }

  // Copy the current block into the growing buffer, averaging channels when there are several.
  append(channels) {
    const frames = channels[0].length
    const room = Math.max(0, Math.round(sampleRate * MAX_SECONDS) - this.length)
    const count = Math.min(frames, room)
    if (count === 0) return
    if (this.length + count > this.buffer.length) {
      let size = this.buffer.length * 2
      while (size < this.length + count) size *= 2
      const grown = new Float32Array(size)
      grown.set(this.buffer.subarray(0, this.length))
      this.buffer = grown
    }
    const offset = this.length
    if (channels.length === 1) {
      this.buffer.set(channels[0].subarray(0, count), offset)
    } else {
      const scale = 1 / channels.length
      const out = this.buffer
      for (let i = 0; i < count; i++) {
        let sum = 0
        for (let channel = 0; channel < channels.length; channel++) sum += channels[channel][i]
        out[offset + i] = sum * scale
      }
    }
    this.length = offset + count
  }

  process(inputs) {
    const channels = inputs[0]
    if (channels !== undefined && channels.length > 0) {
      if (this.capturing) this.append(channels)
      const first = channels[0]
      let sum = 0
      for (let i = 0; i < first.length; i++) {
        const value = first[i]
        sum += value * value
      }
      this.windowSum += sum
      this.windowCount += first.length
    }
    if (currentFrame >= this.nextLevelFrame) {
      const mean = this.windowCount > 0 ? this.windowSum / this.windowCount : 0
      this.port.postMessage({ type: 'level', rms: Math.sqrt(mean) })
      this.windowSum = 0
      this.windowCount = 0
      this.nextLevelFrame = currentFrame + this.levelInterval
    }
    return true
  }
}

registerProcessor('rapidspeech-recorder', RecorderProcessor)
