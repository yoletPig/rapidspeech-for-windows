/** How session snapshots and engine announcements are presented in the interface. */
import { describe, expect, it } from 'vitest'
import type { EngineState, ModelEntry } from '../../src/shared/engine.js'
import type { SessionOutcome } from '../../src/shared/session.js'
import {
  defaultSource, downloadRatio, enginePhaseKey, isDownloadingModel, languageKey,
} from '../../src/renderer/src/modelsView.js'
import { outcomeMessageKey, outcomeParams, outcomeTone, phaseTextKey } from '../../src/renderer/src/sessionText.js'
import { translate } from '../../src/renderer/src/i18n/index.js'

/** Resolve a status key in English so the expected strings stay readable. */
const text = (key: string): string => translate('en-US', key as never)

/** A catalog entry as `models:list` reports it. */
const MODEL: ModelEntry = {
  id: 'sense-voice-small-q4_k',
  displayName: 'SenseVoiceSmall (q4_k, 182 MB)',
  fileName: 'sense-voice-small-q4_k.gguf',
  bytes: 182_305_088,
  sha256: undefined,
  sources: [{ origin: 'https://huggingface.co', url: 'https://huggingface.co/x' }],
  languages: ['auto', 'zh', 'en'],
  state: 'absent',
  active: false,
}
const downloading = (resource: string): EngineState => ({ phase: 'downloading', resource, since: 0 })

describe('phaseTextKey', () => {
  it('describes every session phase', () => {
    expect(text(phaseTextKey('idle'))).toBe('Ready')
    expect(text(phaseTextKey('starting'))).toBe('Starting microphone…')
    expect(text(phaseTextKey('recording'))).toBe('Listening…')
    expect(text(phaseTextKey('injecting'))).toBe('Typing…')
  })

  it('reads finalizing and transcribing as the same step, as the design asks', () => {
    expect(phaseTextKey('finalizing')).toBe(phaseTextKey('transcribing'))
    expect(text(phaseTextKey('finalizing'))).toBe('Transcribing…')
  })
})

describe('outcomeTone', () => {
  it('treats text that reached its destination as success', () => {
    expect(outcomeTone('inserted')).toBe('success')
    expect(outcomeTone('copied')).toBe('success')
  })

  it('treats a cancellation the user asked for as neutral, not as an error', () => {
    expect(outcomeTone('cancelled')).toBe('neutral')
  })

  it('treats everything else as a failure', () => {
    for (const kind of ['empty', 'failed', 'busy'] as const) expect(outcomeTone(kind)).toBe('failure')
  })
})

describe('outcomeParams and outcomeMessageKey', () => {
  it('pass the character count to the shared message', () => {
    const outcome: SessionOutcome = { kind: 'inserted', code: 'inserted', chars: 12 }
    expect(outcomeParams(outcome)).toEqual({ chars: 12 })
    expect(outcomeMessageKey(outcome)).toBe('session.inserted')
  })

  it('give no parameters when there is nothing to interpolate', () => {
    const outcome: SessionOutcome = { kind: 'failed', code: 'micPermission' }
    expect(outcomeParams(outcome)).toBeUndefined()
    expect(outcomeMessageKey(outcome)).toBe('session.micPermission')
  })
})

describe('enginePhaseKey and languageKey', () => {
  it('name every engine phase and fall back to unprepared before anything was heard', () => {
    for (const phase of ['unprepared', 'checking', 'downloading', 'loading', 'ready', 'standby', 'failed'] as const) {
      expect(text(enginePhaseKey(phase))).not.toBe(`enginePhase.${phase}`)
    }
    expect(enginePhaseKey(undefined)).toBe('enginePhase.unprepared')
  })

  it('know the catalog languages and leave unknown codes unlabelled', () => {
    for (const code of ['auto', 'zh', 'en', 'yue', 'ja', 'ko']) expect(languageKey(code)).toBe(`lang.${code}`)
    expect(languageKey('fr')).toBeUndefined()
  })
})

describe('isDownloadingModel', () => {
  it('matches whichever label the main process uses for the asset', () => {
    expect(isDownloadingModel(downloading('sense-voice-small-q4_k'), MODEL)).toBe(true)
    expect(isDownloadingModel(downloading('sense-voice-small-q4_k.gguf'), MODEL)).toBe(true)
    expect(isDownloadingModel(downloading(MODEL.displayName), MODEL)).toBe(true)
    // A short label, or a sentence that contains the full display name.
    expect(isDownloadingModel(downloading('SenseVoiceSmall'), MODEL)).toBe(true)
    expect(isDownloadingModel(downloading(`Downloading ${MODEL.displayName} from the mirror`), MODEL)).toBe(true)
    expect(isDownloadingModel(downloading('SENSE-VOICE-SMALL-Q4_K.GGUF'), MODEL)).toBe(true)
  })

  it('does not match another model or a phase that is not a download', () => {
    expect(isDownloadingModel(downloading('xasr-q8_0'), MODEL)).toBe(false)
    expect(isDownloadingModel(downloading('xasr-q8_0.gguf'), MODEL)).toBe(false)
    expect(isDownloadingModel({ phase: 'loading', resource: MODEL.fileName, since: 0 }, MODEL)).toBe(false)
    expect(isDownloadingModel({ phase: 'downloading', since: 0 }, MODEL)).toBe(false)
    expect(isDownloadingModel(undefined, MODEL)).toBe(false)
  })

  it('requires a whole identifier, so an id contained in a longer one does not match', () => {
    const short: ModelEntry = { ...MODEL, id: 'asr', fileName: 'asr.gguf', displayName: 'ASR' }
    expect(isDownloadingModel(downloading('xasr-q8_0'), short)).toBe(false)
    expect(isDownloadingModel(downloading('funasr-nano-q4_k_m.gguf'), short)).toBe(false)
    expect(isDownloadingModel(downloading('asr'), short)).toBe(true)
    expect(isDownloadingModel(downloading('models/asr.gguf.part'), short)).toBe(true)
  })

  it('does not match on a two-letter fragment of the display name', () => {
    const shortName = { ...MODEL, displayName: 'ASR' }
    expect(isDownloadingModel(downloading('AS'), shortName)).toBe(false)
    // The display name itself is always enough, however short.
    expect(isDownloadingModel(downloading('ASR'), shortName)).toBe(true)
  })
})

describe('downloadRatio and defaultSource', () => {
  it('compute progress only when both byte counts are known', () => {
    expect(downloadRatio({ phase: 'downloading', completedBytes: 50, totalBytes: 200, since: 0 })).toBe(0.25)
    expect(downloadRatio({ phase: 'downloading', completedBytes: 50, since: 0 })).toBeUndefined()
    expect(downloadRatio({ phase: 'downloading', completedBytes: 50, totalBytes: 0, since: 0 })).toBeUndefined()
    expect(downloadRatio(undefined)).toBeUndefined()
  })

  it('pick the first advertised source and nothing when none is advertised', () => {
    expect(defaultSource(MODEL)).toBe('https://huggingface.co')
    expect(defaultSource({ ...MODEL, sources: [] })).toBe('')
  })
})
