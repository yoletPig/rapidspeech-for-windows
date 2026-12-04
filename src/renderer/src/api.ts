/** Typed façade over the preload bridge; every renderer-to-main call goes through here. */
import type { AppSettings } from '../../shared/settings.js'
import type {
  EventChannel, EventPayloads, InvokeChannel, InvokePayloads, InvokeResults, OpenPathRequest, RapidSpeechBridge,
} from '../../shared/ipc.js'
import type { EngineState, ModelDownloadRequest } from '../../shared/engine.js'
import type { RecorderCommand, RecorderResult } from '../../shared/recorder.js'
import type { SessionOutcome, SessionSnapshot } from '../../shared/session.js'
import type { SettingsPatch } from '../../shared/settings.js'

/**
 * Return the preload bridge, failing loudly when the preload did not run.
 * @returns the `window.rapidspeech` bridge.
 */
export function getBridge(): RapidSpeechBridge {
  const bridge = window.rapidspeech
  if (bridge === undefined) throw new Error('window.rapidspeech is unavailable: the preload script did not run')
  return bridge
}

/**
 * Send a typed request to the main process.
 * @param channel - one of the declared invoke channels.
 * @param payload - the channel's payload, when it has one.
 * @returns the channel's reply.
 */
export function invoke<C extends InvokeChannel>(channel: C, payload?: InvokePayloads[C]): Promise<InvokeResults[C]> {
  return getBridge().invoke(channel, payload)
}

/**
 * Subscribe to a main-to-renderer broadcast.
 * @param channel - one of the declared event channels.
 * @param listener - called with the broadcast payload.
 * @returns a function that unsubscribes.
 */
export function on<C extends EventChannel>(channel: C, listener: (payload: EventPayloads[C]) => void): () => void {
  return getBridge().on(channel, listener)
}

/** Named wrappers so no page repeats a channel string. */
export const api = {
  getSettings: (): Promise<AppSettings> => invoke('settings:get'),
  setSettings: (patch: SettingsPatch): Promise<AppSettings> => invoke('settings:set', patch),
  getAppInfo: () => invoke('app:info'),
  openPath: (request: OpenPathRequest): Promise<void> => invoke('app:open-path', request),
  setOpenAtLogin: (open: boolean): Promise<void> => invoke('app:set-open-at-login', open),
  wizardDone: (): Promise<AppSettings> => invoke('app:wizard-done'),
  validateHotkey: (accelerator: string) => invoke('hotkey:validate', { accelerator }),
  startSession: () => invoke('session:start'),
  stopSession: (): Promise<void> => invoke('session:stop'),
  cancelSession: (): Promise<void> => invoke('session:cancel'),
  recordingStarted: (sessionId: number): Promise<void> => invoke('recording:started', { sessionId }),
  recordingResult: (result: RecorderResult): Promise<void> => invoke('recording:result', result),
  overlayReady: (): Promise<void> => invoke('overlay:ready'),
  injectTest: (text: string): Promise<SessionOutcome> => invoke('inject:test', { text }),
  getEngineStatus: () => invoke('engine:status'),
  getEngineLogs: (maxChars: number): Promise<string> => invoke('engine:logs', { maxChars }).then(tail => tail.tail),
  restartEngine: (): Promise<void> => invoke('engine:restart'),
  listModels: () => invoke('models:list'),
  downloadModel: (request: ModelDownloadRequest): Promise<void> => invoke('models:download', request),
  cancelModelDownload: (): Promise<void> => invoke('models:cancel'),
  deleteModel: (id: string): Promise<void> => invoke('models:delete', { id }),
  selectModel: (id: string): Promise<AppSettings> => invoke('models:select', { id }),
  onSessionState: (listener: (snapshot: SessionSnapshot) => void): (() => void) => on('session:state', listener),
  onRecorderCommand: (listener: (command: RecorderCommand) => void): (() => void) => on('recorder:command', listener),
  onEngineState: (listener: (state: EngineState) => void): (() => void) => on('engine:state', listener),
  onSettingsChanged: (listener: (settings: AppSettings) => void): (() => void) => on('settings:changed', listener),
} as const
