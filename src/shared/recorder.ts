/** Recording contract between the main process and the overlay window that owns the microphone. */

/** Capture options resolved from the settings for one session. */
export interface RecorderOptions {
  /** Microphone device id; empty selects the system default input. */
  readonly deviceId: string
  readonly echoCancellation: boolean
  readonly noiseSuppression: boolean
  /** Budget for opening the capture device before the session fails. */
  readonly startTimeoutMs: number
}

/** Main → overlay commands. A command for an unknown or stale session id is ignored. */
export type RecorderCommand =
  | { readonly type: 'start'; readonly sessionId: number; readonly options: RecorderOptions }
  | { readonly type: 'stop'; readonly sessionId: number }
  | { readonly type: 'cancel'; readonly sessionId: number }

/** Why a recording could not produce audio. */
export type RecorderError =
  | 'unavailable'
  | 'permission'
  | 'deviceMissing'
  | 'busy'
  | 'startTimeout'
  | 'cancelled'
  | 'empty'

/** Overlay → main reply to a `stop`; a `cancel` is answered with `cancelled`. */
export type RecorderResult =
  | {
    readonly sessionId: number
    readonly ok: true
    /** Canonical 16 kHz mono PCM16 WAV bytes. */
    readonly wav: Uint8Array
    readonly durationSeconds: number
  }
  | {
    readonly sessionId: number
    readonly ok: false
    readonly error: RecorderError
    readonly message?: string | undefined
  }
