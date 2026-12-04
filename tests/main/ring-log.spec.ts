/** Bounded byte ring buffer: wrapping, truncation, and UTF-8 decoding at both edges. */
import { describe, expect, it } from 'vitest'
import { RingLog } from '../../src/main/engine/ringLog.js'

describe('RingLog', () => {
  it('returns everything written while there is room', () => {
    const log = new RingLog(10)
    expect(log.read()).toBe('')
    log.write(Buffer.from('abc'))
    log.write(Buffer.from('def'))
    expect(log.read()).toBe('abcdef')
    expect(log.size).toBe(6)
    expect(log.dropped).toBe(0)
  })

  it('wraps around and keeps only the newest bytes', () => {
    const log = new RingLog(6)
    log.write(Buffer.from('abcdef'))
    expect(log.read()).toBe('abcdef')
    log.write(Buffer.from('gh'))
    expect(log.read()).toBe('cdefgh')
    log.write(Buffer.from('ijklmn'))
    expect(log.read()).toBe('ijklmn')
    expect(log.dropped).toBe(8)
    expect(log.size).toBe(6)
  })

  it('wraps in the middle of a chunk', () => {
    const log = new RingLog(10)
    log.write(Buffer.from('01234'))
    log.write(Buffer.from('56789abc'))
    // 'abcd' straddles the end of the buffer.
    expect(log.read()).toBe('3456789abc')
  })

  it('keeps only the tail of a chunk larger than the buffer', () => {
    const log = new RingLog(4)
    log.write(Buffer.from('abcdefgh'))
    expect(log.read()).toBe('efgh')
    expect(log.dropped).toBe(4)
  })

  it('accepts plain typed arrays and subarrays', () => {
    const log = new RingLog(8)
    const backing = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])
    log.write(backing.subarray(2, 6))
    expect([...log.read()]).toEqual(['\x02', '\x03', '\x04', '\x05'])
  })

  it('decodes multi-byte characters split across writes', () => {
    const log = new RingLog(64)
    const bytes = Buffer.from('你好', 'utf8')
    log.write(bytes.subarray(0, 2))
    log.write(bytes.subarray(2))
    expect(log.read()).toBe('你好')
  })

  it('hides the stray marker left by a cut at the oldest byte', () => {
    // '你a' is four bytes; a three-byte buffer keeps the tail of the character plus 'a'.
    const cut = new RingLog(3)
    cut.write(Buffer.from('你a', 'utf8'))
    expect(cut.read()).toBe('a')
    // An invalid sequence elsewhere stays visible as one replacement character.
    const middle = new RingLog(16)
    middle.write(Buffer.from('ab'))
    middle.write(Buffer.from([0xE4]))
    middle.write(Buffer.from('cd'))
    expect(middle.read()).toBe('ab\uFFFDcd')
  })

  it('forgets everything on clear', () => {
    const log = new RingLog(8)
    log.write(Buffer.from('abc'))
    log.clear()
    expect(log.read()).toBe('')
    expect(log.size).toBe(0)
    log.write(Buffer.from('z'))
    expect(log.read()).toBe('z')
  })
})
