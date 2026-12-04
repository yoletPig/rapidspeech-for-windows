/** Model catalog: download with a chosen source and consent, delete, and choose the active model. */
import { useEffect, useState } from 'react'
import type { ModelEntry } from '../../../../shared/engine.js'
import { api } from '../../../src/api.js'
import { errorMessage, formatBytes, shortHash, sourceLabel } from '../../../src/format.js'
import { useEngineState, useModels, useSettingsStore } from '../../../src/hooks.js'
import { useI18n } from '../../../src/i18n/useI18n.js'
import { defaultSource, downloadRatio, enginePhaseKey, isDownloadingModel, languageKey } from '../../../src/modelsView.js'
import { Banner, Button, Page, ProgressBar, Section, Select } from '../components/ui.js'

export function ModelsPage(): JSX.Element {
  const { t, msg } = useI18n()
  const store = useSettingsStore()
  const engine = useEngineState()
  const phase = engine.state?.phase
  const engineCode = engine.state?.code
  const engineMessage = engine.state?.message
  const { models, error: listError, refresh } = useModels([phase])

  // The model whose source picker is open, and the origin chosen in it.
  const [choosing, setChoosing] = useState<string | undefined>(undefined)
  const [source, setSource] = useState('')
  // The model this window asked to download; it owns the progress row until the engine takes over.
  const [requested, setRequested] = useState<string | undefined>(undefined)
  const [confirmDelete, setConfirmDelete] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)

  // While the engine announces a download, the model it names owns the progress row;
  // before the announcement arrives, the model this window asked for does.
  const downloadingId = phase === 'downloading'
    ? models?.find(model => isDownloadingModel(engine.state, model))?.id ?? requested
    : requested

  // The request is settled once the model is on disk or the engine gave up.
  useEffect(() => {
    if (requested === undefined) return
    const entry = models?.find(model => model.id === requested)
    if (entry?.state === 'ready' || phase === 'failed') setRequested(undefined)
  }, [requested, models, phase])

  const run = async (work: () => Promise<void>, after: () => void): Promise<void> => {
    setBusy(true)
    setActionError(undefined)
    try {
      await work()
      after()
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  const languageText = (code: string): string => {
    const key = languageKey(code)
    return key === undefined ? code : t(key)
  }
  const openChooser = (model: ModelEntry): void => {
    setConfirmDelete(undefined)
    setSource(defaultSource(model))
    setChoosing(model.id)
  }
  const startDownload = (model: ModelEntry): void => {
    const origin = source === '' ? defaultSource(model) : source
    void run(() => api.downloadModel({ id: model.id, source: origin }), () => {
      setRequested(model.id)
      setChoosing(undefined)
    })
  }
  const cancelDownload = (): void => {
    void run(() => api.cancelModelDownload(), () => { setRequested(undefined) })
  }
  const activate = (model: ModelEntry): void => {
    void run(async () => { store.accept(await api.selectModel(model.id)) }, refresh)
  }
  const remove = (model: ModelEntry): void => {
    void run(() => api.deleteModel(model.id), () => { setConfirmDelete(undefined); refresh() })
  }
  const anotherDownloadRuns = downloadingId !== undefined

  return (
    <Page title={t('models.title')} intro={t('models.intro')}>
      <div className="engine-strip" role="status">
        <span className={`phase-pill phase-${phase ?? 'unprepared'}`}>{t(enginePhaseKey(phase))}</span>
        {engineCode !== undefined && <span className="engine-message">{msg(`engine.${engineCode}`)}</span>}
        {engineMessage !== undefined && <span className="detail" title={engineMessage}>{engineMessage}</span>}
        <span className="spacer" />
        <Button variant="subtle" onClick={refresh}>{t('common.refresh')}</Button>
      </div>

      {(listError !== undefined || actionError !== undefined) && (
        <Banner tone="danger" onDismiss={() => { setActionError(undefined) }}>
          {listError !== undefined
            ? t('models.listFailed', { message: listError })
            : t('app.actionFailed', { message: actionError ?? '' })}
        </Banner>
      )}

      <Section title={t('models.title')}>
        {models === undefined && listError === undefined
          ? <p className="page-intro">{t('app.loading')}</p>
          : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('models.col.name')}</th>
                    <th>{t('models.col.size')}</th>
                    <th>{t('models.col.languages')}</th>
                    <th>{t('models.col.state')}</th>
                    <th>{t('models.col.sources')}</th>
                    <th>{t('models.col.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {models?.map(model => {
                    const mine = model.id === downloadingId
                    return [
                      <tr key={model.id} className={model.active ? 'row-active' : undefined}>
                        <td>
                          <div className="model-name">
                            <span>{model.displayName}</span>
                            {model.active && <span className="badge">{t('models.active')}</span>}
                          </div>
                          <div className="detail" title={model.sha256 ?? undefined}>
                            {model.fileName}
                            {model.sha256 !== undefined ? ` · SHA-256 ${shortHash(model.sha256)}` : ''}
                          </div>
                        </td>
                        <td className="nowrap">{formatBytes(model.bytes)}</td>
                        <td>{model.languages.map(languageText).join(', ')}</td>
                        <td>
                          {mine
                            ? t('enginePhase.downloading')
                            : model.state === 'ready' ? t('models.state.ready') : t('models.state.absent')}
                        </td>
                        <td className="detail">{model.sources.map(entry => sourceLabel(entry.origin)).join(' · ')}</td>
                        <td>
                          <div className="actions">
                            {model.state === 'absent' && !mine && (
                              <Button variant="primary" disabled={busy || anotherDownloadRuns} onClick={() => { openChooser(model) }}>
                                {t('models.download')}
                              </Button>
                            )}
                            {model.state === 'ready' && !model.active && (
                              <Button disabled={busy} onClick={() => { activate(model) }}>{t('models.activate')}</Button>
                            )}
                            {model.state === 'ready' && (
                              <Button
                                variant="subtle"
                                className="btn-danger-text"
                                disabled={busy}
                                onClick={() => { setChoosing(undefined); setConfirmDelete(model.id) }}
                              >
                                {t('common.delete')}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>,
                      choosing === model.id && (
                        <tr key={`${model.id}:choose`} className="detail-row">
                          <td colSpan={6}>
                            <div className="panel">
                              <div className="panel-row">
                                <span className="panel-label">{t('models.source')}</span>
                                <Select<string>
                                  label={t('models.source')}
                                  value={source === '' ? defaultSource(model) : source}
                                  choices={model.sources.map(entry => ({ value: entry.origin, label: sourceLabel(entry.origin) }))}
                                  onChange={setSource}
                                />
                              </div>
                              {/* Consent is shown before anything is downloaded. */}
                              <p className="consent">{t('models.consent')}</p>
                              <div className="button-row">
                                <Button
                                  variant="primary"
                                  disabled={busy || model.sources.length === 0}
                                  onClick={() => { startDownload(model) }}
                                >
                                  {t('models.startDownload')}
                                </Button>
                                <Button onClick={() => { setChoosing(undefined) }}>{t('common.cancel')}</Button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      ),
                      mine && (
                        <tr key={`${model.id}:progress`} className="detail-row">
                          <td colSpan={6}>
                            <div className="panel">
                              {phase === 'downloading' && <ProgressBar ratio={downloadRatio(engine.state)} label={t('enginePhase.downloading')} />}
                              <div className="panel-foot">
                                <span className="row-hint">
                                  {phase === 'downloading'
                                    ? `${formatBytes(engine.state?.completedBytes ?? 0)}${engine.state?.totalBytes !== undefined ? ` / ${formatBytes(engine.state.totalBytes)}` : ''}`
                                    : t('models.preparing')}
                                </span>
                                <Button disabled={busy} onClick={cancelDownload}>{t('models.cancelDownload')}</Button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      ),
                      confirmDelete === model.id && (
                        <tr key={`${model.id}:confirm`} className="detail-row">
                          <td colSpan={6}>
                            <div className="panel">
                              <p className="consent">
                                {model.active
                                  ? t('models.confirmDeleteActive')
                                  : t('models.confirmDelete', { size: formatBytes(model.bytes) })}
                              </p>
                              <div className="button-row">
                                <Button variant="danger" disabled={busy} onClick={() => { remove(model) }}>{t('common.confirmDelete')}</Button>
                                <Button onClick={() => { setConfirmDelete(undefined) }}>{t('common.cancel')}</Button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      ),
                    ]
                  })}
                </tbody>
              </table>
            </div>
          )}
      </Section>

      {phase === 'failed' && engineCode !== undefined && (
        <Banner tone="danger" onDismiss={undefined}>
          <div className="stack">
            <p>{msg(`engine.${engineCode}`)}</p>
            {engineCode === 'modelDownloadFailed' && <p className="row-hint">{t('model.downloadFailed')}</p>}
          </div>
        </Banner>
      )}
    </Page>
  )
}
