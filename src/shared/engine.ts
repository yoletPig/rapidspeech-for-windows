/** Engine, model, and application facts the settings window displays. */

/** Managed engine lifecycle, published to every window. */
export type EnginePhase =
  | 'unprepared'
  | 'checking'
  | 'downloading'
  | 'loading'
  | 'ready'
  | 'standby'
  | 'failed'

/** Machine-readable explanation of `loading` and `failed`, localized through `shared/i18n.ts`. */
export type EngineMessageCode =
  | 'firstRunDelay'
  | 'missingBinary'
  | 'binaryDownloadFailed'
  | 'missingModel'
  | 'modelDownloadFailed'
  | 'modelMismatch'
  | 'unsupportedCpu'
  | 'exited'
  | 'timeout'
  | 'probeFailed'

export interface EngineState {
  readonly phase: EnginePhase
  readonly code?: EngineMessageCode | undefined
  /** Raw detail for the logs and the diagnostics view. */
  readonly message?: string | undefined
  /** Asset being fetched while `downloading`. */
  readonly resource?: string | undefined
  readonly completedBytes?: number | undefined
  readonly totalBytes?: number | undefined
  /** Epoch milliseconds of the current phase transition. */
  readonly since: number
}

export type EngineBinaryOrigin = 'bundled' | 'updated' | 'missing'

/** One engine exit, kept for diagnostics. */
export interface EngineExit {
  readonly exitCode: number | null
  readonly signal: string | null
  readonly at: number
}

export interface EngineInfo {
  readonly state: EngineState
  readonly binaryPath: string | undefined
  readonly binaryOrigin: EngineBinaryOrigin
  /** Commit of RapidAI/RapidSpeech.cpp the binary was built from, when the manifest declares it. */
  readonly upstreamCommit: string | undefined
  readonly modelId: string
  readonly modelPath: string
  readonly pid: number | undefined
  readonly port: number | undefined
  readonly lastExit: EngineExit | undefined
  /** The CPU reports AVX2, which the engine build requires. */
  readonly avx2: boolean
}

export interface EngineLogQuery {
  /** Maximum characters to return from the tail. */
  readonly maxChars?: number | undefined
}

export interface EngineLogTail {
  /** Combined engine stdout/stderr and lifecycle messages, newest last. */
  readonly tail: string
}

export interface ModelSource {
  readonly origin: string
  readonly url: string
}

/** One catalog model with its local state. */
export interface ModelEntry {
  readonly id: string
  readonly displayName: string
  readonly fileName: string
  readonly bytes: number
  readonly sha256: string | undefined
  readonly sources: readonly ModelSource[]
  readonly languages: readonly string[]
  /** `ready` once a verified file sits in the models directory. */
  readonly state: 'absent' | 'ready'
  /** The settings select this model. */
  readonly active: boolean
}

export interface ModelDownloadRequest {
  readonly id: string
  /** Chosen origin; undefined uses the first (default) source. */
  readonly source?: string | undefined
}

export interface ModelIdRequest {
  readonly id: string
}

export interface AppInfo {
  readonly version: string
  readonly electron: string
  readonly chrome: string
  readonly node: string
  readonly platform: string
  readonly arch: string
  readonly avx2: boolean
  readonly dataDir: string
  readonly logsDir: string
  readonly modelsDir: string
  readonly bundledEngineDir: string
}
