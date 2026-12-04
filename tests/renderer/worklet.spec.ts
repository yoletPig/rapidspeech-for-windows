/**
 * The AudioWorklet processor, executed in a sandbox that provides the worklet globals
 * (`sampleRate`, `currentFrame`, `AudioWorkletProcessor`, `registerProcessor`) the way
 * Chromium's audio thread does.
 */
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { rms } from '../../src/renderer/src/dsp.js'

const SOURCE = readFileSync(new URL('../../src/renderer/overlay/src/worklet/recorder-worklet.js', import.meta.url), 'utf8')
/** Chromium renders audio in blocks of 128 frames. */
const QUANTUM = 128

interface Captured {
  readonly type: string
  readonly rms?: number
  readonly samples?: Float32Array
}

interface PortMessageEvent {
  readonly data: unknown
}

interface PortStub {
  postMessage(message: unknown, transfer?: unknown[]): void
  onmessage?: ((event: PortMessageEvent) => void) | undefined
}

interface ProcessorInstance {
  readonly port: PortStub
  process(inputs: Float32Array[][]): boolean
}

type ProcessorConstructor = new () => ProcessorInstance

/** The worklet globals for one test; `currentFrame` is advanced as blocks are rendered. */
interface WorkletScope {
  sampleRate: number
  currentFrame: number
  Float32Array: Float32ArrayConstructor
  AudioWorkletProcessor: new () => { port: PortStub }
  registerProcessor(name: string, processor: ProcessorConstructor): void
}

/** A loaded processor plus the messages it posted, driven block by block. */
class Worklet {
  readonly posted: Captured[] = []
  readonly transferred: unknown[][] = []
  readonly registered: string[] = []
  private readonly processor: ProcessorInstance
  private readonly scope: WorkletScope

  constructor(readonly sampleRate: number) {
    const constructors: Record<string, ProcessorConstructor> = {}
    // Inside the sandbox the methods below run with the sandbox as `this`, so they
    // close over these aliases instead of reading fields off `this`.
    const posted = this.posted
    const transferred = this.transferred
    const registered = this.registered
    const scope: WorkletScope = {
      sampleRate,
      currentFrame: 0,
      // The outer realm's typed array, so results can be inspected with `instanceof`.
      Float32Array,
      AudioWorkletProcessor: class {
        port: PortStub = {
          postMessage: (message: unknown, transfer?: unknown[]) => {
            posted.push(message as Captured)
            if (transfer !== undefined) transferred.push(transfer)
          },
        }
      },
      registerProcessor: (name: string, processor: ProcessorConstructor): void => {
        registered.push(name)
        constructors[name] = processor
      },
    }
    runInNewContext(SOURCE, scope)
    const constructor = constructors['rapidspeech-recorder']
    if (constructor === undefined) throw new Error('the worklet registered no processor')
    this.processor = new constructor()
    this.scope = scope
  }

  /** Render one quantum; `channels` holds one array per input channel. */
  block(channels: Float32Array[] = [new Float32Array(QUANTUM).fill(0)]): boolean {
    const frames = channels[0]?.length ?? 0
    this.scope.currentFrame += frames
    return this.processor.process([channels])
  }

  /** Render `count` silent-signal quanta at a constant level on `channelCount` channels. */
  render(count: number, level = 0, channelCount = 1): void {
    for (let i = 0; i < count; i++) {
      this.block(Array.from({ length: channelCount }, () => new Float32Array(QUANTUM).fill(level)))
    }
  }

  capture(on: boolean): void { this.send({ type: 'capture', on }) }
  discard(): void { this.send({ type: 'discard' }) }
  send(message: unknown): void { this.processor.port.onmessage?.({ data: message }) }

  levels(): number[] {
    return this.posted.filter(message => message.type === 'level').map(message => message.rms ?? Number.NaN)
  }

  /** Post a flush and return the samples that come back. */
  take(): number[] {
    const before = this.posted.length
    this.send({ type: 'flush' })
    const samples = this.posted.slice(before).find(message => message.type === 'samples')?.samples
    return samples === undefined ? [] : Array.from(samples)
  }
}

describe('recorder worklet', () => {
  it('registers one processor under the name the recorder loads', () => {
    expect(new Worklet(48000).registered).toEqual(['rapidspeech-recorder'])
  })

  it('posts its first level right away and then about every 50 ms', () => {
    const worklet = new Worklet(48000)
    // 50 ms at 48 kHz is 2400 frames; the level fires on the first quantum at or past it.
    worklet.render(1)
    expect(worklet.levels()).toHaveLength(1)
    worklet.render(18)
    expect(worklet.levels()).toHaveLength(1)
    worklet.render(1)
    expect(worklet.levels()).toHaveLength(2)
    // At 16 kHz the same interval is 800 frames: the second window spans the next seven quanta.
    const slow = new Worklet(16000)
    slow.render(7)
    expect(slow.levels()).toHaveLength(1)
    slow.render(1)
    expect(slow.levels()).toHaveLength(2)
  })

  it('reports the RMS of each window, whether or not it is capturing', () => {
    const worklet = new Worklet(48000)
    worklet.render(1, 0.5)
    expect(worklet.levels().at(-1)).toBeCloseTo(0.5, 6)
    worklet.render(19, 0)
    expect(worklet.levels().at(-1)).toBe(0)
    // A window that straddles loud and quiet blocks reports their combined power:
    // at 48 kHz the first level covers the first quantum, the next one 19 quanta.
    const mixed = new Worklet(48000)
    mixed.render(1, 0.6)
    expect(mixed.levels().at(-1)).toBeCloseTo(0.6, 6)
    mixed.render(9, 0.6)
    mixed.render(10, 0.2)
    expect(mixed.levels().at(-1)).toBeCloseTo(
      rms([...new Array<number>(9 * QUANTUM).fill(0.6), ...new Array<number>(10 * QUANTUM).fill(0.2)]), 6)
  })

  it('keeps the graph alive and reports silence when no input is connected', () => {
    const worklet = new Worklet(48000)
    expect(worklet.block([])).toBe(true)
    expect(worklet.levels()).toEqual([0])
  })

  it('buffers nothing until capture is switched on', () => {
    const worklet = new Worklet(48000)
    worklet.render(20, 0.5)
    expect(worklet.take()).toEqual([])
  })

  it('returns exactly the audio captured since capture began, then starts over', () => {
    const worklet = new Worklet(48000)
    worklet.capture(true)
    worklet.render(20, 0.25)
    const samples = worklet.take()
    expect(samples).toHaveLength(20 * QUANTUM)
    expect(samples.every(value => value === 0.25)).toBe(true)
    // The buffer restarts empty, so a second flush hands back only newer audio.
    worklet.render(2, 0.5)
    expect(worklet.take()).toHaveLength(2 * QUANTUM)
    expect(worklet.take()).toEqual([])
  })

  it('grows its buffer past the initial one second without losing or reordering samples', () => {
    // A 1 kHz context starts with a 100-frame buffer, smaller than one quantum.
    const worklet = new Worklet(1000)
    worklet.capture(true)
    // Samples are stored as float32, so the expectation is rounded the same way.
    const expected: number[] = []
    for (let block = 0; block < 40; block++) {
      const level = block / 100
      worklet.block([new Float32Array(QUANTUM).fill(level)])
      expected.push(...new Array<number>(QUANTUM).fill(Math.fround(level)))
    }
    expect(worklet.take()).toEqual(expected)
  })

  it('discards buffered audio when capture is switched off or restarted', () => {
    const worklet = new Worklet(48000)
    worklet.capture(true)
    worklet.render(3, 0.5)
    worklet.capture(false)
    worklet.render(3, 0.5)
    expect(worklet.take()).toEqual([])
    // Levels keep flowing while idle, which the keep-warm window relies on.
    expect(worklet.levels().length).toBeGreaterThan(0)
    worklet.capture(true)
    worklet.render(2, 0.5)
    worklet.capture(true)
    expect(worklet.take()).toEqual([])
  })

  it('honours an explicit discard', () => {
    const worklet = new Worklet(48000)
    worklet.capture(true)
    worklet.render(3, 0.5)
    worklet.discard()
    worklet.render(1, 0.5)
    expect(worklet.take()).toHaveLength(QUANTUM)
  })

  it('averages several input channels into mono', () => {
    const worklet = new Worklet(48000)
    worklet.capture(true)
    worklet.block([new Float32Array(QUANTUM).fill(0.2), new Float32Array(QUANTUM).fill(0.6)])
    const mono = worklet.take()
    expect(mono).toHaveLength(QUANTUM)
    expect(mono.every(value => Math.abs(value - 0.4) < 1e-6)).toBe(true)
  })

  it('caps the buffer at ten minutes so a session that is never stopped cannot grow without bound', () => {
    // At 100 Hz the 600 s cap is 60,000 frames, reachable with a few hundred blocks.
    const worklet = new Worklet(100)
    worklet.capture(true)
    worklet.render(500, 0.5)
    expect(worklet.take()).toHaveLength(600 * 100)
  })

  it('transfers the buffer with the samples so the audio thread does not copy', () => {
    const worklet = new Worklet(48000)
    worklet.capture(true)
    worklet.render(2, 0.5)
    const transfersBefore = worklet.transferred.length
    worklet.send({ type: 'flush' })
    expect(worklet.transferred).toHaveLength(transfersBefore + 1)
    const transfer = worklet.transferred[transfersBefore]
    expect(transfer).toHaveLength(1)
    const samples = worklet.posted.filter(message => message.type === 'samples').at(-1)?.samples
    expect(samples).toBeInstanceOf(Float32Array)
    expect(samples?.buffer).toBe(transfer?.[0])
  })

  it('ignores malformed and unknown messages instead of throwing on the audio thread', () => {
    const worklet = new Worklet(48000)
    expect(() => {
      worklet.send(null)
      worklet.send('flush')
      worklet.send({ type: 'unknown' })
      worklet.send({})
    }).not.toThrow()
    worklet.capture(true)
    worklet.render(1, 0.5)
    expect(worklet.take()).toHaveLength(QUANTUM)
  })
})
