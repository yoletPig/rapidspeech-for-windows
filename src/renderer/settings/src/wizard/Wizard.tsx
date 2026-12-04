/**
 * First-run wizard: welcome, model download, microphone check, a test dictation, and done.
 * The settings window shows it until `settings.wizardDone` is true.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ModelEntry } from '../../../../shared/engine.js'
import type { SessionOutcome, SessionPhase } from '../../../../shared/session.js'
import { api } from '../../../src/api.js'
import { errorMessage, formatBytes, sourceLabel } from '../../../src/format.js'
import { DEFAULT_ACCELERATOR, describeAccelerator } from '../../../src/hotkey.js'
import { useEngineState, useModels, useSessionSnapshot, useSettings, useSettingsStore } from '../../../src/hooks.js'
import { useI18n } from '../../../src/i18n/useI18n.js'
import { defaultSource, downloadRatio, isDownloadingModel, languageKey } from '../../../src/modelsView.js'
import { phaseTextKey } from '../../../src/sessionText.js'
import { MicrophonePanel, type MicrophoneStatus } from '../components/MicrophonePanel.js'
import { OutcomeLine } from '../components/OutcomeLine.js'
import { Banner, Button, ProgressBar, Select } from '../components/ui.js'

const STEP_COUNT = 5
/** How often the model list is re-read while waiting for a download to land. */
const POLL_MS = 1500

/** Reports a step's readiness to the wizard without re-running the effect when the parent re-renders. */
function useReportReady(report: (ready: boolean) => void, ready: boolean): void {
  const latest = useRef(report)
  useEffect(() => { latest.current = report })
  useEffect(() => { latest.current(ready) }, [ready])
}

// ── 1. Welcome ───────────────────────────────────────────────────────────────

function WelcomeStep({ hotkey }: { readonly hotkey: string }): JSX.Element {
  const { t } = useI18n()
  return (
    <div className="wizard-body">
      <h2 className="wizard-heading">{t('welcome.title')}</h2>
      <p className="prose">{t('welcome.body')}</p>
      <p className="prose">
        <strong>{t('welcome.hotkey', { hotkey: describeAccelerator(hotkey) })}</strong>
      </p>
      <div className="callout">
        <strong>{t('wizard.privacy.title')}</strong>
        <p>{t('welcome.privacy.body')}</p>
      </div>
    </div>
  )
}

// ── 2. Model ─────────────────────────────────────────────────────────────────

function ModelStep({ reportReady }: { readonly reportReady: (ready: boolean) => void }): JSX.Element {
  const { t, msg } = useI18n()
  const store = useSettingsStore()
  const { settings } = useSettings()
  const engine = useEngineState()
  const phase = engine.state?.phase
  const engineCode = engine.state?.code
  const activeId = settings?.modelId
  const { models, error: listError, refresh } = useModels([phase])
  const [chosenId, setChosenId] = useState<string | undefined>(undefined)
  const [source, setSource] = useState('')
  // The model this step asked to download.
  const [requested, setRequested] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)

  const selected = models?.find(model => model.id === (chosenId ?? activeId)) ?? models?.[0]
  const ready = selected !== undefined && selected.state === 'ready' && activeId === selected.id
  useReportReady(reportReady, ready)

  // While the engine announces a download the model it names is the one in progress;
  // before the announcement arrives, the model this step asked for is.
  const downloadingId = phase === 'downloading'
    ? models?.find(model => isDownloadingModel(engine.state, model))?.id ?? requested
    : requested

  // The catalog only changes when the engine changes phase, so poll while a download lands.
  useEffect(() => {
    if (requested === undefined) return
    const timer = setInterval(refresh, POLL_MS)
    return () => { clearInterval(timer) }
  }, [requested, refresh])

  useEffect(() => {
    if (requested === undefined) return
    const entry = models?.find(model => model.id === requested)
    if (entry?.state === 'ready') {
      // Make the fresh model the active one so dictation works straight away.
      const id = requested
      setRequested(undefined)
      if (activeId !== id) {
        void api.selectModel(id).then(saved => { store.accept(saved) }, error => { setActionError(errorMessage(error)) })
      }
    } else if (phase === 'failed') {
      setRequested(undefined)
    }
  }, [requested, models, phase, activeId, store])

  const activate = (model: ModelEntry): void => {
    if (activeId !== model.id) {
      void api.selectModel(model.id).then(saved => { store.accept(saved) }, error => { setActionError(errorMessage(error)) })
    }
  }
  const choose = (model: ModelEntry): void => {
    setChosenId(model.id)
    setSource(defaultSource(model))
    if (model.state === 'ready') activate(model)
  }
  const startDownload = (): void => {
    if (selected === undefined) return
    const id = selected.id
    const origin = source === '' ? defaultSource(selected) : source
    setBusy(true)
    setActionError(undefined)
    void api.downloadModel({ id, source: origin })
      .then(() => { setRequested(id) }, error => { setActionError(errorMessage(error)) })
      .finally(() => { setBusy(false) })
  }
  const cancelDownload = (): void => {
    setBusy(true)
    void api.cancelModelDownload()
      .catch(error => { setActionError(errorMessage(error)) })
      .finally(() => { setBusy(false); setRequested(undefined) })
  }

  const downloading = selected !== undefined && downloadingId === selected.id
  return (
    <div className="wizard-body">
      <h2 className="wizard-heading">{t('model.title')}</h2>
      <p className="prose">{t('model.body')}</p>

      {listError !== undefined && <Banner tone="danger" onDismiss={undefined}>{t('models.listFailed', { message: listError })}</Banner>}
      {actionError !== undefined && <Banner tone="danger" onDismiss={undefined}>{t('app.actionFailed', { message: actionError })}</Banner>}

      {models === undefined && listError === undefined && <p className="page-intro">{t('app.loading')}</p>}

      {models !== undefined && (
        <div className="radio-group wizard-models" role="radiogroup" aria-label={t('model.title')}>
          {models.map(model => {
            const checked = selected !== undefined && model.id === selected.id
            return (
              <label key={model.id} className={checked ? 'radio radio-checked' : 'radio'}>
                <input type="radio" name="wizard-model" value={model.id} checked={checked} onChange={() => { choose(model) }} />
                <span className="radio-text">
                  <span className="radio-label">
                    {model.displayName}
                    <span className={`badge ${model.state === 'ready' ? 'badge-ok' : 'badge-muted'}`}>
                      {model.state === 'ready' ? t('models.state.ready') : formatBytes(model.bytes)}
                    </span>
                  </span>
                  <span className="row-hint">
                    {model.languages.map(code => { const key = languageKey(code); return key === undefined ? code : t(key) }).join(', ')}
                  </span>
                </span>
              </label>
            )
          })}
        </div>
      )}

      {selected !== undefined && ready && <p className="ok-text" role="status">{t('model.ready')}</p>}

      {selected !== undefined && !ready && downloading && (
        <div className="stack">
          {phase === 'downloading' && <ProgressBar ratio={downloadRatio(engine.state)} label={t('enginePhase.downloading')} />}
          <div className="panel-foot">
            <span className="row-hint">
              {phase === 'downloading' ? `${formatBytes(engine.state?.completedBytes ?? 0)}${engine.state?.totalBytes !== undefined ? ` / ${formatBytes(engine.state.totalBytes)}` : ''}` : t('models.preparing')}
            </span>
            <Button disabled={busy} onClick={cancelDownload}>{t('models.cancelDownload')}</Button>
          </div>
        </div>
      )}

      {selected !== undefined && !ready && !downloading && (
        <div className="stack">
          {selected.sources.length > 1 && (
            <div className="panel-row">
              <span className="panel-label">{t('models.source')}</span>
              <Select<string>
                label={t('models.source')}
                value={source === '' ? defaultSource(selected) : source}
                choices={selected.sources.map(entry => ({ value: entry.origin, label: sourceLabel(entry.origin) }))}
                onChange={setSource}
              />
            </div>
          )}
          {/* Consent is shown before anything is downloaded. */}
          <p className="consent">{t('models.consent')}</p>
          <div className="button-row">
            <Button variant="primary" disabled={busy || selected.sources.length === 0} onClick={startDownload}>
              {t('models.startDownload')}
            </Button>
          </div>
        </div>
      )}

      {phase === 'failed' && engineCode !== undefined && (
        <Banner tone="danger" onDismiss={undefined}>
          <div className="stack">
            <p>{msg(`engine.${engineCode}`)}</p>
            <p className="row-hint">{t('model.downloadFailed')}</p>
          </div>
        </Banner>
      )}
    </div>
  )
}

// ── 3. Microphone ────────────────────────────────────────────────────────────

function MicStep({ reportReady }: { readonly reportReady: (ready: boolean) => void }): JSX.Element {
  const { t } = useI18n()
  const store = useSettingsStore()
  const { settings } = useSettings()
  const [status, setStatus] = useState<MicrophoneStatus>('closed')
  useReportReady(reportReady, status === 'open')
  return (
    <div className="wizard-body">
      <h2 className="wizard-heading">{t('mic.title')}</h2>
      <p className="prose">{t('mic.body')}</p>
      {settings !== undefined && (
        <MicrophonePanel
          autoStart
          deviceId={settings.inputDeviceId}
          echoCancellation={settings.echoCancellation}
          noiseSuppression={settings.noiseSuppression}
          onDeviceChange={inputDeviceId => { void store.update({ inputDeviceId }) }}
          onStatusChange={setStatus}
        />
      )}
    </div>
  )
}

// ── 4. Test dictation ────────────────────────────────────────────────────────

function DictationStep(): JSX.Element {
  const { t, msg } = useI18n()
  const snapshot = useSessionSnapshot()
  const [text, setText] = useState(t('dictation.testText'))
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | undefined>(undefined)
  // The session this step started; broadcasts for other sessions are not ours.
  const [ownSession, setOwnSession] = useState<number | undefined>(undefined)
  const [testOutcome, setTestOutcome] = useState<SessionOutcome | undefined>(undefined)
  const [testError, setTestError] = useState<string | undefined>(undefined)
  const [testing, setTesting] = useState(false)

  const ours = snapshot !== undefined && snapshot.sessionId === ownSession
  const phase: SessionPhase = ours && snapshot !== undefined ? snapshot.phase : 'idle'
  const outcome: SessionOutcome | undefined = ours && snapshot?.phase === 'idle' ? snapshot.outcome : undefined
  const live = phase !== 'idle'

  const start = (): void => {
    setStarting(true)
    setStartError(undefined)
    setOwnSession(undefined)
    void api.startSession().then(result => {
      if (!result.ok) {
        setStartError(result.code === undefined ? result.message ?? '' : msg(`session.${result.code}`))
        return
      }
      setOwnSession(result.sessionId)
    }, error => { setStartError(errorMessage(error)) })
      .finally(() => { setStarting(false) })
  }
  const runTest = (): void => {
    if (testing || text.trim() === '') return
    setTesting(true)
    setTestError(undefined)
    void api.injectTest(text).then(setTestOutcome, error => { setTestError(errorMessage(error)) })
      .finally(() => { setTesting(false) })
  }

  return (
    <div className="wizard-body">
      <h2 className="wizard-heading">{t('dictation.title')}</h2>
      <p className="prose">{t('dictation.body')}</p>

      <div className="button-row">
        <Button variant="primary" keepFocus disabled={live || starting} onClick={start}>
          {starting ? t('status.starting') : t('dictation.start')}
        </Button>
        {live && (
          <>
            <Button keepFocus onClick={() => { void api.stopSession().catch(() => undefined) }}>{t('dictation.stop')}</Button>
            <Button keepFocus onClick={() => { void api.cancelSession().catch(() => undefined) }}>{t('dictation.cancel')}</Button>
          </>
        )}
      </div>

      <div className="session-line" role="status">
        {live && <><span className="spinner" /><span>{t(phaseTextKey(phase))}</span></>}
        {outcome !== undefined && <OutcomeLine outcome={outcome} />}
      </div>
      {startError !== undefined && startError !== '' && <Banner tone="danger" onDismiss={undefined}>{t('wizard.startFailed', { message: startError })}</Banner>}

      <textarea
        className="input test-input"
        aria-label={t('dictation.title')}
        placeholder={t('dictation.placeholder')}
        value={text}
        onChange={event => { setText(event.target.value) }}
        onKeyDown={event => {
          if (event.ctrlKey && event.key === 'Enter') { event.preventDefault(); runTest() }
        }}
      />
      <div className="test-foot">
        <Button keepFocus disabled={testing || text.trim() === ''} onClick={runTest}>{t('dictation.testInput')}</Button>
        {testOutcome !== undefined && <OutcomeLine outcome={testOutcome} />}
        {testError !== undefined && <span className="danger-text" role="alert">{t('app.actionFailed', { message: testError })}</span>}
      </div>
      <p className="row-hint">{t('dictation.testHint')}</p>
    </div>
  )
}

// ── 5. Done ──────────────────────────────────────────────────────────────────

function DoneStep({ hotkey, startWithWindows, onStartWithWindows }: {
  readonly hotkey: string
  readonly startWithWindows: boolean
  readonly onStartWithWindows: (value: boolean) => void
}): JSX.Element {
  const { t } = useI18n()
  return (
    <div className="wizard-body">
      <h2 className="wizard-heading">{t('done.title')}</h2>
      <p className="prose">{t('done.body', { hotkey: describeAccelerator(hotkey) })}</p>
      <label className="check">
        <input type="checkbox" checked={startWithWindows} onChange={event => { onStartWithWindows(event.target.checked) }} />
        {t('done.openAtLogin')}
      </label>
    </div>
  )
}

// ── Wizard shell ─────────────────────────────────────────────────────────────

export function Wizard(): JSX.Element {
  const { t } = useI18n()
  const store = useSettingsStore()
  const { settings } = useSettings()
  const [step, setStep] = useState(0)
  const [modelReady, setModelReady] = useState(false)
  const [micReady, setMicReady] = useState(false)
  const [startWithWindows, setStartWithWindows] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [finishError, setFinishError] = useState<string | undefined>(undefined)

  const reportModel = useCallback((value: boolean): void => { setModelReady(value) }, [])
  const reportMic = useCallback((value: boolean): void => { setMicReady(value) }, [])

  // The model and microphone steps can be skipped for someone setting up later.
  const canContinue: readonly boolean[] = [true, modelReady, micReady, true, true]
  const skippable = step === 1 || step === 2
  const last = step === STEP_COUNT - 1
  const hotkey = settings?.hotkey ?? DEFAULT_ACCELERATOR

  const finish = (): void => {
    setFinishing(true)
    setFinishError(undefined)
    void (async () => {
      if (startWithWindows) {
        await api.setOpenAtLogin(true)
        await store.update({ openAtLogin: true })
      }
      store.accept(await api.wizardDone())
    })()
      .catch(error => { setFinishError(errorMessage(error)) })
      .finally(() => { setFinishing(false) })
  }

  return (
    <div className="wizard">
      <div className="wizard-card">
        <header className="wizard-head">
          <span className="wizard-title">{t('wizard.title')}</span>
          <span className="wizard-step">{t('wizard.step', { n: step + 1, total: STEP_COUNT })}</span>
        </header>
        <div className="wizard-progress" aria-hidden="true">
          <div className="wizard-progress-fill" style={{ width: `${((step + 1) / STEP_COUNT) * 100}%` }} />
        </div>

        {step === 0 && <WelcomeStep hotkey={hotkey} />}
        {step === 1 && <ModelStep reportReady={reportModel} />}
        {step === 2 && <MicStep reportReady={reportMic} />}
        {step === 3 && <DictationStep />}
        {step === 4 && <DoneStep hotkey={hotkey} startWithWindows={startWithWindows} onStartWithWindows={setStartWithWindows} />}

        {finishError !== undefined && (
          <Banner tone="danger" onDismiss={() => { setFinishError(undefined) }}>{t('wizard.finishFailed', { message: finishError })}</Banner>
        )}

        <footer className="wizard-foot">
          <Button variant="subtle" disabled={step === 0 || finishing} onClick={() => { setStep(step - 1) }}>{t('common.back')}</Button>
          <span className="spacer" />
          {skippable && <Button disabled={finishing} onClick={() => { setStep(step + 1) }}>{t('wizard.skip')}</Button>}
          {last
            ? <Button variant="primary" disabled={finishing} onClick={finish}>{finishing ? t('app.loading') : t('common.finish')}</Button>
            : (
              <Button variant="primary" disabled={!canContinue[step] || finishing} onClick={() => { setStep(step + 1) }}>
                {t('common.next')}
              </Button>
            )}
        </footer>
      </div>
    </div>
  )
}
