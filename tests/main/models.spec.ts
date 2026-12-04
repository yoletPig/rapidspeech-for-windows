/** Model catalog: ids, per-origin sources, and the no-fallback source selection rule. */
import { describe, expect, it } from 'vitest'
import { assetBasename, manifestUrlFor, platformBinaryAsset, serverBinaryName } from '../../src/main/engine/manifest.js'
import { CATALOG_IDS, MODEL_CATALOG, catalogEntry, selectSource } from '../../src/main/engine/models.js'
import { stripControlTokens } from '../../src/main/engine/text.js'
import { MAX_TIMER_DELAY_MS } from '../../src/main/engine/limits.js'

describe('model catalog', () => {
  it('exposes the published ASR models with at least one source each', () => {
    expect(CATALOG_IDS).toEqual(['xasr-q8_0', 'sense-voice-small-q4_k', 'funasr-nano-q4_k_m'])
    for (const entry of MODEL_CATALOG) {
      expect(entry.sources.length).toBeGreaterThan(0)
      expect(entry.sha256).toMatch(/^[\da-f]{64}$/)
      for (const source of entry.sources) {
        expect(assetBasename(source.url)).toBe(entry.fileName)
      }
    }
  })

  it('serves X-ASR from ModelScope only', () => {
    const entry = catalogEntry('xasr-q8_0')!
    expect(selectSource(entry).url).toContain('modelscope.cn')
    expect(selectSource(entry, 'https://www.modelscope.cn').url).toContain('X-ASR')
    expect(() => selectSource(entry, 'https://huggingface.co')).toThrow('does not serve model xasr-q8_0')
  })

  it('offers mirrors for SenseVoice and pins the default source', () => {
    const entry = catalogEntry('sense-voice-small-q4_k')!
    expect(selectSource(entry).origin).toBe('https://huggingface.co')
    expect(selectSource(entry, 'https://hf-mirror.com').url).toContain('hf-mirror.com')
    expect(selectSource(entry, 'https://www.modelscope.cn').url).toContain('modelscope.cn')
  })

  it('carries model-specific languages', () => {
    expect(catalogEntry('sense-voice-small-q4_k')!.languages).toContain('yue')
    expect(catalogEntry('xasr-q8_0')!.languages).toEqual(['auto', 'zh', 'en'])
  })

  it('answers undefined for an unknown id', () => {
    expect(catalogEntry('nope')).toBeUndefined()
  })
})

describe('release helpers', () => {
  it('names the engine binary after the platform', () => {
    expect(serverBinaryName()).toBe(process.platform === 'win32' ? 'rs-server.exe' : 'rs-server')
  })

  it('derives the archive and manifest URLs from the release origin', () => {
    expect(platformBinaryAsset()).toBe(`rapidspeech-${process.platform}-${process.arch}.tar.gz`)
    const archive = 'https://github.com/yoletPig/rapidspeech-for-windows/releases/latest/download/rapidspeech-win32-x64.tar.gz?download=1'
    expect(manifestUrlFor(archive)).toBe(
      'https://github.com/yoletPig/rapidspeech-for-windows/releases/latest/download/engine-manifest.json?download=1',
    )
    expect(assetBasename('https://example.com/a%20b/x.tar.gz?token=1')).toBe('x.tar.gz')
    expect(() => assetBasename('https://example.com/')).toThrow('no file name')
  })
})

describe('stripControlTokens', () => {
  it('removes SenseVoice control tokens and trims', () => {
    expect(stripControlTokens('<|zh|><|NEUTRAL|>你好<|woitn|><|en|> world')).toBe('你好 world')
    expect(stripControlTokens('<|zh|><|NEUTRAL|>')).toBe('')
  })

  it('leaves ordinary text alone', () => {
    expect(stripControlTokens('a < b > c | d')).toBe('a < b > c | d')
  })
})

describe('timer ceiling', () => {
  it('stays inside the largest delay a timer can express', () => {
    expect(MAX_TIMER_DELAY_MS).toBeLessThanOrEqual(2 ** 31 - 1)
  })
})
