/** Sandbox-safe bridge: exposes only the channels declared in `shared/ipc.ts`. */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC_EVENTS, IPC_INVOKE, type EventChannel, type InvokeChannel, type RapidSpeechBridge } from '../shared/ipc.js'

const INVOKE_CHANNELS: ReadonlySet<string> = new Set(Object.values(IPC_INVOKE))
const EVENT_CHANNELS: ReadonlySet<string> = new Set(Object.values(IPC_EVENTS))

function assertInvoke(channel: string): void {
  if (!INVOKE_CHANNELS.has(channel)) throw new Error(`Unknown invoke channel: ${channel}`)
}

function assertEvent(channel: string): void {
  if (!EVENT_CHANNELS.has(channel)) throw new Error(`Unknown event channel: ${channel}`)
}

const bridge: RapidSpeechBridge = {
  invoke(channel, payload) {
    assertInvoke(channel)
    return ipcRenderer.invoke(channel, payload)
  },
  on(channel, listener) {
    assertEvent(channel)
    const subscription = (_event: IpcRendererEvent, payload: unknown): void => {
      listener(payload as never)
    }
    ipcRenderer.on(channel, subscription)
    return () => { ipcRenderer.removeListener(channel, subscription) }
  },
}

export type { InvokeChannel, EventChannel }

contextBridge.exposeInMainWorld('rapidspeech', bridge)
