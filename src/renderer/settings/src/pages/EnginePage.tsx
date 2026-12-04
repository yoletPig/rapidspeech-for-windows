/** Engine status, the diagnostics log, folder shortcuts, and advanced server options. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { EngineExit } from '../../../../shared/engine.js'
import { api } from '../../../src/api.js'
import { copyText } from '../../../src/clipboard.js'
import { errorMessage, formatDateTime, formatExitCode, linesToText, textToLines } from '../../../src/format.js'
import { useAppInfo, useEngineState, useSettings, useSettingsStore } from '../../../src/hooks.js'
import { durationText } from '../../../src/i18n/index.js'
import { useI18n } from '../../../src/i18n/useI18n.js'
import { enginePhaseKey } from '../../../src/modelsView.js'
import { Banner, Button, NumberField, Page, Row, Section, Toggle } from '../components/ui.js'

/** Characters of log tail requested from the main process. */
const LOG_CHARS = 64 * 1024
const LOG_REFRESH_MS = 2000
const MS_PER_MINUTE = 60_000
type CopyState = 'idle' | 'copied' | 'failed'

/** One line of the status table. */
interface Fact {
  readonly label: string
  readonly value: string
  /** Full text for long paths; the cell itself may be truncated. */
  readonly title: string | undefined
}

export function EnginePage(): JSX.Element {
  const { t, msg, locale } = useI18n()
  const store = useSettingsStore()
  const { settings } = useSettings()
  const engine = useEngineState()
  const appInfo = useAppInfo()
  const phase = engine.state?.phase
  const info = engine.info

  // Details such as pid, port, and the last exit only change with the phase.
  useEffect(() => { engine.refreshDetails() }, [phase, engine.refreshDetails])

  const [log, setLog] = useState<string | undefined>(undefined)
  const [logError, setLogError] = useState<string | undefined>(undefined)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const [restarting, setRestarting] = useState(false)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  // The arguments field mirrors the setting until the user starts editing it.
  const [argsText, setArgsText] = useState(linesToText(settings?.extraServerArgs ?? []))
  const [argsFocused, setArgsFocused] = useState(false)
  const logRef = useRef<HTMLPreElement>(null)

  const loadLog = useCallback((): void => {
    void api.getEngineLogs(LOG_CHARS).then(tail => { setLog(tail); setLogError(undefined) }, error => { setLogError(errorMessage(error)) })
  }, [])
  useEffect(() => { loadLog() }, [loadLog])
  useEffect(() => {
    if (!autoRefresh) return
    const timer = setInterval(() => { if (!document.hidden) loadLog() }, LOG_REFRESH_MS)
    return () => { clearInterval(timer) }
  }, [autoRefresh, loadLog])
  useEffect(() => {
    if (copyState === 'idle') return
    const timer = setTimeout(() => { setCopyState('idle') }, 1500)
    return () => { clearTimeout(timer) }
  }, [copyState])
  // The newest lines are at the end; keep them in view.
  useEffect(() => {
    const element = logRef.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [log])
  // Adopt a new confirmed value, except while the user is typing their own.
  useEffect(() => {
    if (settings === undefined || argsFocused) return
    setArgsText(linesToText(settings.extraServerArgs))
  }, [settings, argsFocused])

  if (settings === undefined) {
    return <Page title={t('engine.title')} intro={undefined}><p className="page-intro">{t('app.loading')}</p></Page>
  }

  const lastExit = (exit: EngineExit | undefined): string => {
    if (exit === undefined) return t('engine.notRun')
    const parts: string[] = []
    const code = formatExitCode(exit.exitCode)
    if (code !== null) parts.push(t('engine.exit.code', { code }))
    if (exit.signal !== null) parts.push(t('engine.exit.signal', { signal: exit.signal }))
    parts.push(formatDateTime(exit.at, locale))
    return parts.join(' · ')
  }
  const avx2 = (): string => info === undefined ? '' : t(info.avx2 ? 'common.supported' : 'common.unsupported')
  const facts: readonly Fact[] = [
    { label: t('engine.detail.binaryOrigin'), value: info === undefined ? '' : t(`engine.origin.${info.binaryOrigin}`), title: undefined },
    { label: t('engine.detail.binaryPath'), value: info?.binaryPath ?? '', title: info?.binaryPath },
    { label: t('engine.detail.upstreamCommit'), value: info?.upstreamCommit ?? '', title: undefined },
    { label: t('engine.detail.model'), value: info?.modelPath ?? '', title: info?.modelPath },
    { label: t('engine.detail.pid'), value: info?.pid === undefined ? '' : String(info.pid), title: undefined },
    { label: t('engine.detail.port'), value: info?.port === undefined ? '' : String(info.port), title: undefined },
    { label: t('engine.detail.lastExit'), value: info === undefined ? '' : lastExit(info.lastExit), title: undefined },
    { label: t('engine.detail.avx2'), value: avx2(), title: undefined },
    { label: t('about.dataDir'), value: appInfo?.dataDir ?? '', title: appInfo?.dataDir },
  ]
  const idleMinutes = Math.round(settings.idleTimeoutMs / MS_PER_MINUTE)
  const restart = (): void => {
    setRestarting(true)
    setActionError(undefined)
    void api.restartEngine()
      .catch(error => { setActionError(errorMessage(error)) })
      .finally(() => { setRestarting(false); engine.refreshDetails() })
  }

  return (
    <Page title={t('engine.title')} intro={t('engine.intro')}>
      {actionError !== undefined && (
        <Banner tone="danger" onDismiss={() => { setActionError(undefined) }}>{t('app.actionFailed', { message: actionError })}</Banner>
      )}

      <Section title={t('engine.status')}>
        <div className="engine-status">
          <span className={`phase-pill phase-${phase ?? 'unprepared'}`}>{t(enginePhaseKey(phase))}</span>
          {engine.state !== undefined && (
            <span className="row-hint">{t('engine.elapsed', { duration: durationText(locale, (Date.now() - engine.state.since) / 1000) })}</span>
          )}
          {engine.state?.code !== undefined && <span className="engine-message">{msg(`engine.${engine.state.code}`)}</span>}
        </div>
        <dl className="facts">
          {facts.map(fact => (
            <div className="fact" key={fact.label}>
              <dt>{fact.label}</dt>
              <dd className={fact.value === '' ? 'detail-empty' : undefined} title={fact.title}>{fact.value === '' ? '—' : fact.value}</dd>
            </div>
          ))}
        </dl>
        <div className="button-row">
          <Button onClick={() => { void api.openPath({ kind: 'dataDir' }).catch(() => undefined) }}>{t('engine.open.data')}</Button>
          <Button onClick={() => { void api.openPath({ kind: 'logsDir' }).catch(() => undefined) }}>{t('engine.open.logs')}</Button>
          <Button onClick={() => { void api.openPath({ kind: 'engineDir' }).catch(() => undefined) }}>{t('engine.open.engine')}</Button>
          <span className="spacer" />
          <Button disabled={restarting} onClick={restart}>
            {restarting ? t('engine.restarting') : t('engine.restart')}
          </Button>
        </div>
      </Section>

      <Section title={t('engine.logs')}>
        <div className="log-toolbar">
          <label className="check">
            <input type="checkbox" checked={autoRefresh} onChange={event => { setAutoRefresh(event.target.checked) }} />
            {t('engine.logs.auto')}
          </label>
          <span className="spacer" />
          <span className="row-hint" role="status">{copyState === 'copied' ? t('common.copied') : copyState === 'failed' ? t('common.copyFailed') : ''}</span>
          <Button disabled={copyState !== 'idle' || log === undefined || log === ''} onClick={() => { void copyText(log ?? '').then(ok => { setCopyState(ok ? 'copied' : 'failed') }) }}>
            {t('common.copy')}
          </Button>
          <Button onClick={loadLog}>{t('common.refresh')}</Button>
        </div>
        {logError !== undefined
          ? <Banner tone="danger" onDismiss={undefined}>{t('engine.logs.failed', { message: logError })}</Banner>
          : <pre className="log" ref={logRef}>{log === undefined ? t('app.loading') : log === '' ? t('engine.logs.empty') : log}</pre>}
      </Section>

      <Section title={t('engine.advanced')}>
        <Row label={t('engine.threads')} hint={t('engine.threads.hint')}>
          <NumberField
            label={t('engine.threads')}
            value={settings.threads}
            onCommit={threads => { void store.update({ threads }) }}
            min={1}
            max={64}
            unit={t('unit.threads')}
          />
        </Row>
        <Row label={t('engine.idleTimeout')} hint={t('engine.idleTimeout.hint')}>
          <NumberField
            label={t('engine.idleTimeout')}
            value={idleMinutes}
            onCommit={minutes => { void store.update({ idleTimeoutMs: minutes * MS_PER_MINUTE }) }}
            min={0}
            max={60}
            unit={t('unit.minutes')}
          />
        </Row>
        <Row label={t('engine.prewarm')} hint={t('engine.prewarm.hint')}>
          <Toggle
            label={t('engine.prewarm')}
            checked={settings.prewarm}
            onChange={prewarm => { void store.update({ prewarm }) }}
          />
        </Row>
        <div className="row row-stacked">
          <div className="row-text">
            <span className="row-label">{t('engine.extraArgs')}</span>
            <span className="row-hint">{t('engine.extraArgs.hint')}</span>
          </div>
          <textarea
            className="input args-input"
            aria-label={t('engine.extraArgs')}
            spellCheck={false}
            value={argsText}
            onFocus={() => { setArgsFocused(true) }}
            onBlur={() => {
              setArgsFocused(false)
              void store.update({ extraServerArgs: textToLines(argsText) })
            }}
            onChange={event => { setArgsText(event.target.value) }}
          />
        </div>
      </Section>
    </Page>
  )
}
