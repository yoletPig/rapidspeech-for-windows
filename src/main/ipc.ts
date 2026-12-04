/**
 * IPC surface: one `ipcMain.handle` per channel of the frozen contract, every
 * payload validated before it reaches the main-process services.
 */
import { dirname } from 'node:path'
import { z } from 'zod'
import {
  IPC_INVOKE,
  type HotkeyValidation, type InvokeChannel, type InvokeResults, type OpenPathRequest,
} from '../shared/ipc.js'
import type {
  AppInfo, EngineInfo, EngineState, ModelDownloadRequest, ModelEntry,
} from '../shared/engine.js'
import type { RecorderResult } from '../shared/recorder.js'
import type { SessionOutcome, SessionStartResult } from '../shared/session.js'
import type { AppSettings } from '../shared/settings.js'
import type { SessionTrigger } from './dictation/session.js'

const acceleratorSchema = z.object({ accelerator: z.string().min(1).max(64) })
const openPathSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['dataDir', 'logsDir', 'engineDir']) }),
  z.object({ kind: z.literal('url'), url: z.string().min(1).max(2048) }),
])
const sessionIdSchema = z.object({ sessionId: z.number().int().positive() })
const recordingResultSchema = z.discriminatedUnion('ok', [
  z.object({
    sessionId: z.number().int().positive(),
    ok: z.literal(true),
    wav: z.instanceof(Uint8Array),
    durationSeconds: z.number().nonnegative(),
  }),
  z.object({
    sessionId: z.number().int().positive(),
    ok: z.literal(false),
    error: z.enum(['unavailable', 'permission', 'deviceMissing', 'busy', 'startTimeout', 'cancelled', 'empty']),
    message: z.string().max(2000).optional(),
  }),
])
const injectTestSchema = z.object({ text: z.string().max(100_000) })
const engineLogsSchema = z.object({ maxChars: z.number().int().min(1).max(200_000) })
const modelDownloadSchema = z.object({ id: z.string().min(1), source: z.string().min(1).optional() })
const modelIdSchema = z.object({ id: z.string().min(1) })

/** Link schemes a renderer may ask to open; everything else, notably `file:`, is refused. */
export const OPEN_URL_PROTOCOLS: readonly string[] = ['https:', 'http:', 'ms-settings:']

/** The Electron `ipcMain` surface; a fake in tests. */
export interface IpcMainPort {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void
  removeHandler(channel: string): void
}

/** What a handler may learn about its caller. */
export interface IpcSender {
  /** URL of the frame that invoked; undefined when it cannot be determined. */
  readonly frameUrl: string | undefined
}

export type IpcHandler = (payload: unknown, sender: IpcSender) => unknown

/** One handler per invoke channel; the mapped type keeps the list complete at compile time. */
export type IpcHandlers = {
  readonly [K in InvokeChannel]: (payload: unknown, sender: IpcSender) => InvokeResults[K] | Promise<InvokeResults[K]>
}

/** Directory kinds of an open-path request. */
type OpenPathKind = Exclude<OpenPathRequest, { kind: 'url' }>['kind']

/** Structural ports of the main-process services; the real classes satisfy them without adapters. */
export interface IpcDeps {
  readonly store: {
    get(): AppSettings
    update(patch: unknown): AppSettings
  }
  readonly engine: {
    readonly state: EngineState
    info(): EngineInfo
    logs(maxChars?: number): string
    listModels(): ModelEntry[]
    downloadModel(request: ModelDownloadRequest): Promise<void>
    cancelDownload(): void
    deleteModel(id: string): Promise<void>
    restart(): Promise<boolean>
  }
  readonly session: {
    start(trigger: SessionTrigger): Promise<SessionStartResult>
    stop(): Promise<void>
    cancel(): Promise<void>
    handleRecordingStarted(sessionId: number): void
    handleRecordingResult(result: RecorderResult): void
    injectText(text: string): Promise<SessionOutcome>
  }
  readonly hotkey: {
    validate(accelerator: string, triggerMode: AppSettings['triggerMode']): HotkeyValidation
  }
  readonly autostart: { setOpenAtLogin(value: boolean): boolean }
  readonly appInfo: AppInfo
  readonly openExternal: (url: string) => Promise<void>
  readonly openPath: (path: string) => Promise<void>
}

function invalidPayload(channel: string, error: z.ZodError): Error {
  const issues = error.issues
    .map(issue => `${issue.path.join('.') || 'payload'}: ${issue.message}`)
    .join('; ')
  return new Error(`Invalid payload for "${channel}": ${issues}`)
}

function parse<T>(channel: string, schema: z.ZodType<T>, payload: unknown): T {
  const result = schema.safeParse(payload)
  if (result.success) return result.data
  throw invalidPayload(channel, result.error)
}

function urlProtocol(url: string): string {
  let protocol: string
  try {
    protocol = new URL(url).protocol.toLowerCase()
  } catch {
    throw new Error(`"${url}" is not a valid URL`)
  }
  if (!OPEN_URL_PROTOCOLS.includes(protocol)) {
    throw new Error(`Refusing to open a "${protocol}" link; only ${OPEN_URL_PROTOCOLS.join(' ')} links are allowed`)
  }
  return protocol
}

function toSender(event: unknown): IpcSender {
  const frame = (event as { senderFrame?: { url?: unknown } | null } | null)?.senderFrame
  return { frameUrl: typeof frame?.url === 'string' ? frame.url : undefined }
}

/**
 * Decide whether a frame may use the IPC bridge: our own `file:` pages, and the dev
 * server's origin during development. Remote pages never get one.
 * @param sender - the calling frame.
 * @param devRendererUrl - `ELECTRON_RENDERER_URL` in development, undefined otherwise.
 * @returns whether the frame is one of ours.
 */
export function isTrustedSender(sender: IpcSender, devRendererUrl: string | undefined): boolean {
  const url = sender.frameUrl
  if (url === undefined) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol === 'file:') return true
  if (devRendererUrl !== undefined && devRendererUrl !== '') {
    try {
      return parsed.origin === new URL(devRendererUrl).origin
    } catch {
      return false
    }
  }
  return false
}

/**
 * Build every invoke handler.
 * @param deps - the main-process services.
 * @returns handlers keyed by channel.
 */
export function createIpcHandlers(deps: IpcDeps): IpcHandlers {
  /** Resolve the directory of one open-path request at call time, so the engine in use decides. */
  const directoryOf = (kind: OpenPathKind): string => {
    if (kind !== 'engineDir') return kind === 'dataDir' ? deps.appInfo.dataDir : deps.appInfo.logsDir
    const binary = deps.engine.info().binaryPath
    return binary === undefined ? deps.appInfo.bundledEngineDir : dirname(binary)
  }
  return {
    [IPC_INVOKE.settingsGet]: () => deps.store.get(),
    [IPC_INVOKE.settingsSet]: (payload) => deps.store.update(payload),
    [IPC_INVOKE.appInfo]: () => deps.appInfo,
    [IPC_INVOKE.openPath]: async (payload) => {
      const request = parse(IPC_INVOKE.openPath, openPathSchema, payload)
      if (request.kind === 'url') {
        urlProtocol(request.url)
        await deps.openExternal(request.url)
        return
      }
      await deps.openPath(directoryOf(request.kind))
    },
    [IPC_INVOKE.setOpenAtLogin]: (payload) => {
      const value = parse(IPC_INVOKE.setOpenAtLogin, z.boolean(), payload)
      deps.autostart.setOpenAtLogin(value)
      // The store applies the login-item change itself when the value moved.
      deps.store.update({ openAtLogin: value })
    },
    [IPC_INVOKE.wizardDone]: () => deps.store.update({ wizardDone: true }),
    [IPC_INVOKE.hotkeyValidate]: (payload) => {
      const { accelerator } = parse(IPC_INVOKE.hotkeyValidate, acceleratorSchema, payload)
      return deps.hotkey.validate(accelerator, deps.store.get().triggerMode)
    },
    [IPC_INVOKE.sessionStart]: () => deps.session.start('manual'),
    [IPC_INVOKE.sessionStop]: () => deps.session.stop(),
    [IPC_INVOKE.sessionCancel]: () => deps.session.cancel(),
    [IPC_INVOKE.recordingStarted]: (payload) => {
      deps.session.handleRecordingStarted(parse(IPC_INVOKE.recordingStarted, sessionIdSchema, payload).sessionId)
    },
    [IPC_INVOKE.recordingResult]: (payload) => {
      // The session id is validated first: a missing `ok` in the union would otherwise
      // swallow this error's field name.
      const id = sessionIdSchema.safeParse(payload)
      if (id.success === false) throw invalidPayload(IPC_INVOKE.recordingResult, id.error)
      deps.session.handleRecordingResult(parse(IPC_INVOKE.recordingResult, recordingResultSchema, payload))
    },
    [IPC_INVOKE.overlayReady]: () => undefined,
    [IPC_INVOKE.injectTest]: (payload) => deps.session.injectText(parse(IPC_INVOKE.injectTest, injectTestSchema, payload).text),
    [IPC_INVOKE.engineStatus]: () => deps.engine.info(),
    [IPC_INVOKE.engineLogs]: (payload) => {
      const maxChars = payload === undefined ? undefined : parse(IPC_INVOKE.engineLogs, engineLogsSchema, payload).maxChars
      return { tail: deps.engine.logs(maxChars) }
    },
    [IPC_INVOKE.engineRestart]: async () => { await deps.engine.restart() },
    [IPC_INVOKE.modelsList]: () => deps.engine.listModels(),
    [IPC_INVOKE.modelDownload]: (payload) => deps.engine.downloadModel(parse(IPC_INVOKE.modelDownload, modelDownloadSchema, payload)),
    [IPC_INVOKE.modelCancel]: () => deps.engine.cancelDownload(),
    [IPC_INVOKE.modelDelete]: async (payload) => { await deps.engine.deleteModel(parse(IPC_INVOKE.modelDelete, modelIdSchema, payload).id) },
    [IPC_INVOKE.modelSelect]: async (payload) => {
      const { id } = parse(IPC_INVOKE.modelSelect, modelIdSchema, payload)
      if (!deps.engine.listModels().some(entry => entry.id === id && entry.state === 'ready')) {
        throw new Error(`Model "${id}" has not been downloaded`)
      }
      const before = deps.engine.state.phase
      deps.store.update({ modelId: id })
      // A running engine keeps the previous model loaded until it is restarted.
      if (before === 'ready' || before === 'standby') await deps.engine.restart()
      return deps.store.get()
    },
  }
}

/**
 * Register every handler with `ipcMain`.
 * @param port - `ipcMain`, or a fake.
 * @param deps - the main-process services.
 * @param isTrusted - decides whether a calling frame may use the bridge.
 * @returns a function that removes every handler.
 * @throws Error when the contract names a channel without a handler.
 */
export function registerIpc(port: IpcMainPort, deps: IpcDeps, isTrusted: (sender: IpcSender) => boolean): () => void {
  const handlers: Record<string, IpcHandler | undefined> = createIpcHandlers(deps)
  const channels = Object.values(IPC_INVOKE)
  for (const channel of channels) {
    const handler = handlers[channel]
    if (handler === undefined) throw new Error(`No handler for IPC channel "${channel}"`)
    port.handle(channel, (event: unknown, ...args: unknown[]) => {
      const sender = toSender(event)
      if (!isTrusted(sender)) throw new Error('Untrusted IPC sender')
      return handler(args[0], sender)
    })
  }
  return () => { for (const channel of channels) port.removeHandler(channel) }
}
