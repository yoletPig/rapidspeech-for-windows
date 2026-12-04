/** Microphone picker with a live level test; shared by the General page and the first-run wizard. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../../src/api.js'
import { LevelMeter, type LevelMeterHandle } from '../../../src/components/LevelMeter.js'
import { failureOf, type RecorderFailureLike } from '../../../overlay/src/failures.js'
import {
  enumerateInputs, isMediaAvailable, Microphone, onDeviceChange as listenForDeviceChanges, type InputDevice, type MicrophoneOptions,
} from '../../../overlay/src/microphone.js'
import { useI18n } from '../../../src/i18n/useI18n.js'
import { Banner, Button, Select } from './ui.js'

/** Windows settings page for microphone privacy. */
const MICROPHONE_PRIVACY_URL = 'ms-settings:privacy-microphone'

export type MicrophoneStatus = 'closed' | 'opening' | 'open'

export interface MicrophonePanelProps {
  /** Selected device id; an empty string is the system default. */
  readonly deviceId: string
  readonly echoCancellation: boolean
  readonly noiseSuppression: boolean
  /** Called when the user picks another device. */
  readonly onDeviceChange?: ((deviceId: string) => void) | undefined
  /** Open the microphone as soon as the options are known, and again whenever they change. */
  readonly autoStart?: boolean
  /** Reports state changes, for a wizard step that waits for a working microphone. */
  readonly onStatusChange?: ((status: MicrophoneStatus, failure: RecorderFailureLike | undefined) => void) | undefined
}

/** What to say about a microphone that could not be opened. */
function MicrophoneFailure({ failure, onRetry }: {
  readonly failure: RecorderFailureLike
  readonly onRetry: () => void
}): JSX.Element {
  const { t, msg } = useI18n()
  if (failure.error === 'permission') {
    return (
      <Banner tone="warning" onDismiss={undefined}>
        <div className="stack">
          <strong>{t('mic.permission.title')}</strong>
          <p>{t('mic.permission.body')}</p>
          <div className="button-row">
            <Button onClick={() => { void api.openPath({ kind: 'url', url: MICROPHONE_PRIVACY_URL }).catch(() => undefined) }}>
              {t('mic.permission.openSettings')}
            </Button>
            <Button onClick={onRetry}>{t('common.retry')}</Button>
          </div>
        </div>
      </Banner>
    )
  }
  const text = failure.error === 'deviceMissing'
    ? t('mic.error.deviceMissing')
    : failure.error === 'startTimeout'
      ? msg('session.startTimeout')
      : t('mic.error.generic', { message: failure.message ?? failure.error })
  return (
    <Banner tone="danger" onDismiss={undefined}>
      <div className="stack">
        <p>{text}</p>
        <div className="button-row"><Button onClick={onRetry}>{t('common.retry')}</Button></div>
      </div>
    </Banner>
  )
}

/** Device picker, a start/stop button for the level test, and guidance when access is denied. */
export function MicrophonePanel(props: MicrophonePanelProps): JSX.Element {
  const { deviceId, echoCancellation, noiseSuppression, onDeviceChange, autoStart = false } = props
  const { t } = useI18n()
  const available = isMediaAvailable()
  const meterRef = useRef<LevelMeterHandle>(null)
  const microphone = useRef<Microphone | undefined>(undefined)
  // Bumped on every open and close so a slow open that was superseded is discarded.
  const generation = useRef(0)
  const [status, setStatus] = useState<MicrophoneStatus>('closed')
  const [failure, setFailure] = useState<RecorderFailureLike | undefined>(undefined)
  const [devices, setDevices] = useState<InputDevice[]>([])
  const onStatusChange = useRef(props.onStatusChange)

  const options = useCallback((): MicrophoneOptions => ({ deviceId, echoCancellation, noiseSuppression }),
    [deviceId, echoCancellation, noiseSuppression])

  const close = useCallback((): void => {
    generation.current += 1
    const current = microphone.current
    microphone.current = undefined
    meterRef.current?.setRunning(false)
    meterRef.current?.reset()
    setStatus('closed')
    setFailure(undefined)
    if (current !== undefined) void current.close()
  }, [])

  const open = useCallback((withOptions: MicrophoneOptions): void => {
    const mine = ++generation.current
    const previous = microphone.current
    microphone.current = undefined
    if (previous !== undefined) void previous.close()
    setStatus('opening')
    setFailure(undefined)
    void (async () => {
      try {
        const opened = await Microphone.open(withOptions, {
          onLevel: value => { if (generation.current === mine) meterRef.current?.setRms(value) },
          onEnded: () => { if (generation.current === mine) close() },
          onProcessorError: () => { if (generation.current === mine) close() },
        })
        if (generation.current !== mine) { await opened.close(); return }
        microphone.current = opened
        meterRef.current?.reset()
        meterRef.current?.setRunning(true)
        setStatus('open')
      } catch (error) {
        if (generation.current !== mine) return
        setFailure(failureOf(error))
        setStatus('closed')
      }
    })()
  }, [close])

  // Release the device when the panel goes away.
  useEffect(() => () => {
    generation.current += 1
    void microphone.current?.close()
  }, [])

  // Device labels only appear once access was granted, so re-list after every change.
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void enumerateInputs().then(list => { if (alive) setDevices(list) }, () => undefined)
    }
    load()
    const unsubscribe = listenForDeviceChanges(load)
    return () => { alive = false; unsubscribe() }
  }, [status])

  // The wizard opens the microphone by itself and follows every option change.
  useEffect(() => {
    if (autoStart) open(options())
  }, [autoStart, options, open])

  useEffect(() => {
    onStatusChange.current = props.onStatusChange
  })

  useEffect(() => {
    onStatusChange.current?.(status, failure)
  }, [status, failure])

  const choices = [{ value: '', label: t('general.microphone.systemDefault') }]
  devices.forEach((device, index) => {
    choices.push({ value: device.deviceId, label: device.label === '' ? t('general.microphone.unnamed', { n: index + 1 }) : device.label })
  })
  // Keep a stored device visible even while it is unplugged.
  if (deviceId !== '' && !devices.some(device => device.deviceId === deviceId)) {
    choices.push({ value: deviceId, label: t('general.microphone.missing') })
  }
  const live = status !== 'closed'

  return (
    <div className="mic-panel">
      <div className="mic-row">
        <Select
          label={t('general.microphone')}
          value={deviceId}
          choices={choices}
          disabled={!available}
          onChange={id => { onDeviceChange?.(id) }}
        />
        <Button
          className={status === 'open' ? 'btn-accent' : undefined}
          disabled={!available || status === 'opening'}
          onClick={() => { if (live) close(); else open(options()) }}
        >
          {live ? t('general.microphone.stopTest') : t('general.microphone.startTest')}
        </Button>
      </div>
      {!available && <p className="field-problem">{t('general.microphone.unavailable')}</p>}
      {live && (
        <div className="mic-test">
          <LevelMeter ref={meterRef} className="meter" />
          <span className="row-hint">{status === 'opening' ? t('app.loading') : t('general.microphone.testing')}</span>
        </div>
      )}
      {failure !== undefined && <MicrophoneFailure failure={failure} onRetry={() => { open(options()) }} />}
    </div>
  )
}
