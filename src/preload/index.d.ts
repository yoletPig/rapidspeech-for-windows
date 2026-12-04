import type { RapidSpeechBridge } from '../shared/ipc.js'

declare global {
  interface Window {
    readonly rapidspeech: RapidSpeechBridge
  }
}

export {}
