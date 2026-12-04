/**
 * Typed IPC contract. Every channel name, payload, and reply lives here so the
 * main process, the preloads, and both renderers agree at compile time.
 */
import type {
  AppInfo, EngineInfo, EngineLogQuery, EngineLogTail, EngineState,
  ModelDownloadRequest, ModelEntry, ModelIdRequest,
} from './engine.js'
import type { RecorderCommand, RecorderResult } from './recorder.js'
import type { SessionOutcome, SessionSnapshot, SessionStartResult } from './session.js'
import type { AppSettings, SettingsPatch } from './settings.js'

/** Where the app should open for the user. */
export type OpenPathRequest =
  | { readonly kind: 'dataDir' | 'logsDir' | 'engineDir' }
  | { readonly kind: 'url'; readonly url: string }

/** Why an accelerator is unusable. */
export type HotkeyIssue = 'malformed' | 'conflict' | 'unsupportedKey'

/** Answer to an accelerator check. */
export interface HotkeyValidation {
  readonly valid: boolean
  readonly issue?: HotkeyIssue | undefined
  /** Raw detail for the diagnostics view. */
  readonly message?: string | undefined
}

/** Renderer → main requests (`ipcRenderer.invoke`). */
export const IPC_INVOKE = {
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  appInfo: 'app:info',
  openPath: 'app:open-path',
  setOpenAtLogin: 'app:set-open-at-login',
  wizardDone: 'app:wizard-done',
  hotkeyValidate: 'hotkey:validate',
  sessionStart: 'session:start',
  sessionStop: 'session:stop',
  sessionCancel: 'session:cancel',
  recordingStarted: 'recording:started',
  recordingResult: 'recording:result',
  overlayReady: 'overlay:ready',
  injectTest: 'inject:test',
  engineStatus: 'engine:status',
  engineLogs: 'engine:logs',
  engineRestart: 'engine:restart',
  modelsList: 'models:list',
  modelDownload: 'models:download',
  modelCancel: 'models:cancel',
  modelDelete: 'models:delete',
  modelSelect: 'models:select',
} as const

/** Main → renderer broadcasts (`webContents.send`). */
export const IPC_EVENTS = {
  sessionState: 'session:state',
  recorderCommand: 'recorder:command',
  engineState: 'engine:state',
  settingsChanged: 'settings:changed',
} as const

export interface InvokePayloads {
  [IPC_INVOKE.settingsGet]: undefined
  [IPC_INVOKE.settingsSet]: SettingsPatch
  [IPC_INVOKE.appInfo]: undefined
  [IPC_INVOKE.openPath]: OpenPathRequest
  [IPC_INVOKE.setOpenAtLogin]: boolean
  [IPC_INVOKE.wizardDone]: undefined
  [IPC_INVOKE.hotkeyValidate]: { readonly accelerator: string }
  [IPC_INVOKE.sessionStart]: undefined
  [IPC_INVOKE.sessionStop]: undefined
  [IPC_INVOKE.sessionCancel]: undefined
  [IPC_INVOKE.recordingStarted]: { readonly sessionId: number }
  [IPC_INVOKE.recordingResult]: RecorderResult
  [IPC_INVOKE.overlayReady]: undefined
  [IPC_INVOKE.injectTest]: { readonly text: string }
  [IPC_INVOKE.engineStatus]: undefined
  [IPC_INVOKE.engineLogs]: EngineLogQuery | undefined
  [IPC_INVOKE.engineRestart]: undefined
  [IPC_INVOKE.modelsList]: undefined
  [IPC_INVOKE.modelDownload]: ModelDownloadRequest
  [IPC_INVOKE.modelCancel]: undefined
  [IPC_INVOKE.modelDelete]: ModelIdRequest
  [IPC_INVOKE.modelSelect]: ModelIdRequest
}

export interface InvokeResults {
  [IPC_INVOKE.settingsGet]: AppSettings
  [IPC_INVOKE.settingsSet]: AppSettings
  [IPC_INVOKE.appInfo]: AppInfo
  [IPC_INVOKE.openPath]: void
  [IPC_INVOKE.setOpenAtLogin]: void
  [IPC_INVOKE.wizardDone]: AppSettings
  [IPC_INVOKE.hotkeyValidate]: HotkeyValidation
  [IPC_INVOKE.sessionStart]: SessionStartResult
  [IPC_INVOKE.sessionStop]: void
  [IPC_INVOKE.sessionCancel]: void
  [IPC_INVOKE.recordingStarted]: void
  [IPC_INVOKE.recordingResult]: void
  [IPC_INVOKE.overlayReady]: void
  [IPC_INVOKE.injectTest]: SessionOutcome
  [IPC_INVOKE.engineStatus]: EngineInfo
  [IPC_INVOKE.engineLogs]: EngineLogTail
  [IPC_INVOKE.engineRestart]: void
  [IPC_INVOKE.modelsList]: ModelEntry[]
  [IPC_INVOKE.modelDownload]: void
  [IPC_INVOKE.modelCancel]: void
  [IPC_INVOKE.modelDelete]: void
  [IPC_INVOKE.modelSelect]: AppSettings
}

export interface EventPayloads {
  [IPC_EVENTS.sessionState]: SessionSnapshot
  [IPC_EVENTS.recorderCommand]: RecorderCommand
  [IPC_EVENTS.engineState]: EngineState
  [IPC_EVENTS.settingsChanged]: AppSettings
}

export type InvokeChannel = keyof InvokePayloads
export type EventChannel = keyof EventPayloads

/** The single object each preload exposes as `window.rapidspeech`. */
export interface RapidSpeechBridge {
  invoke<C extends InvokeChannel>(channel: C, payload?: InvokePayloads[C]): Promise<InvokeResults[C]>
  /** Subscribe to a broadcast; returns a function that unsubscribes. */
  on<C extends EventChannel>(channel: C, listener: (payload: EventPayloads[C]) => void): () => void
}
