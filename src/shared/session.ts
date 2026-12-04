/** Dictation session state published to the overlay, the tray, and the settings window. */

export type SessionPhase = 'idle' | 'starting' | 'recording' | 'finalizing' | 'transcribing' | 'injecting'

/** How the last session ended. */
export type OutcomeKind = 'inserted' | 'copied' | 'empty' | 'cancelled' | 'failed' | 'busy'

/** Machine-readable explanation, localized by each process through `shared/i18n.ts`. */
export type SessionMessageCode =
  | 'inserted'
  | 'copied'
  | 'focusChanged'
  | 'empty'
  | 'cancelled'
  | 'busy'
  | 'micPermission'
  | 'micUnavailable'
  | 'deviceMissing'
  | 'startTimeout'
  | 'recorderFailed'
  | 'engineUnavailable'
  | 'engineFailed'
  | 'requestFailed'
  | 'injectFailed'
  | 'hotkeyConflict'
  | 'unsupportedPlatform'

export interface SessionOutcome {
  readonly kind: OutcomeKind
  readonly code: SessionMessageCode
  /** The transcript for `inserted` / `copied`. */
  readonly text?: string | undefined
  readonly chars?: number | undefined
  /** Raw error text for the logs and the diagnostics view; never shown as the primary message. */
  readonly message?: string | undefined
}

export interface SessionSnapshot {
  readonly phase: SessionPhase
  /** Session counter; zero until the first session and never reused. */
  readonly sessionId: number
  /** Epoch milliseconds of the moment capture actually began, while recording or later. */
  readonly recordingStartedAt?: number | undefined
  /** Set once the session has ended; cleared when the next session starts. */
  readonly outcome?: SessionOutcome | undefined
}

/** Reply to a start request. */
export interface SessionStartResult {
  readonly ok: boolean
  readonly sessionId: number | undefined
  /** Why the request was refused. */
  readonly code?: SessionMessageCode | undefined
  readonly message?: string | undefined
}
