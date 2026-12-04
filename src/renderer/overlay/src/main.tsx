/** Overlay renderer entry: wires the recorder to the main process, then mounts the status pill. */
import { useSyncExternalStore, type RefObject } from 'react'
import { createRoot } from 'react-dom/client'
import { resolveLocale, t as messageText } from '../../../shared/i18n.js'
import type { SessionSnapshot } from '../../../shared/session.js'
import '../../src/styles/base.css'
import './overlay.css'
import { api } from '../../src/api.js'
import type { LevelMeterHandle } from '../../src/components/LevelMeter.js'
import { DEFAULT_ACCELERATOR } from '../../src/hotkey.js'
import { errorMessage } from '../../src/format.js'
import { translate } from '../../src/i18n/index.js'
import { Signal } from '../../src/signal.js'
import { SettingsStore } from '../../src/settingsStore.js'
import { RecorderController } from './controller.js'
import { Overlay, useOverlayText } from './Overlay.js'
import { Recorder } from './recorder.js'

interface OverlayAppProps {
  readonly session: Signal<SessionSnapshot | undefined>
  readonly settings: SettingsStore
  readonly meterRef: RefObject<LevelMeterHandle>
}

/** Bridges the stores to the presentational pill and derives the interface language. */
function OverlayApp({ session, settings, meterRef }: OverlayAppProps): JSX.Element {
  const snapshot = useSyncExternalStore(session.subscribe, session.get, session.get)
  const state = useSyncExternalStore(settings.subscribe, settings.getSnapshot, settings.getSnapshot)
  const current = state.settings
  // Chinese is the default until the settings have been read.
  const locale = current === undefined ? 'zh-CN' : resolveLocale(current.locale, navigator.language)
  const text = useOverlayText(locale)
  return (
    <Overlay
      snapshot={snapshot}
      hotkey={current?.hotkey ?? DEFAULT_ACCELERATOR}
      triggerMode={current?.triggerMode ?? 'hold'}
      maxDurationSeconds={current?.maxDurationSeconds ?? 60}
      sounds={current?.sounds === 'subtle'}
      text={text}
      meterRef={meterRef}
      error={undefined}
    />
  )
}

async function bootstrap(): Promise<void> {
  const container = document.getElementById('root')
  if (container === null) return
  const root = createRoot(container)
  const meterRef: { current: LevelMeterHandle | null } = { current: null }
  try {
    const settings = new SettingsStore({ get: api.getSettings, set: api.setSettings })
    const session = new Signal<SessionSnapshot | undefined>(undefined)
    const recorder = new Recorder({
      onLevel: value => { meterRef.current?.setRms(value) },
      onInterrupted: (sessionId, failure) => { void controller.interrupt(sessionId, failure) },
    })
    const controller = new RecorderController(recorder, {
      started: sessionId => api.recordingStarted(sessionId),
      result: result => api.recordingResult(result),
    })
    // Subscribe before announcing readiness so no command or broadcast can be missed.
    api.onRecorderCommand(command => { void controller.handle(command) })
    api.onSessionState(snapshot => { session.set(snapshot) })
    api.onSettingsChanged(next => {
      settings.accept(next)
      recorder.keepWarmSeconds = next.keepWarmSeconds
    })
    // Reading the settings first means the very first session already knows its keep-warm window.
    await settings.load()
    recorder.keepWarmSeconds = settings.getSnapshot().settings?.keepWarmSeconds ?? 0
    await api.overlayReady()
    root.render(<OverlayApp session={session} settings={settings} meterRef={meterRef} />)
  } catch (failure) {
    // Without the bridge nothing else can work; show why instead of a blank window.
    const locale = 'zh-CN'
    root.render(
      <Overlay
        snapshot={undefined}
        hotkey={DEFAULT_ACCELERATOR}
        triggerMode="hold"
        maxDurationSeconds={60}
        sounds={false}
        meterRef={meterRef}
        error={window.rapidspeech === undefined ? translate(locale, 'app.bridgeMissing') : errorMessage(failure)}
        text={{ locale, t: (key, params) => translate(locale, key, params), msg: (key, params) => messageText(locale, key, params) }}
      />,
    )
  }
}

void bootstrap()
