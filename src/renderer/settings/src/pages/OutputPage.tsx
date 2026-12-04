/** Output settings: how transcripts reach the focused field, plus a text-injection test. */
import { useState } from 'react'
import type { AppSettings, SettingsPatch } from '../../../../shared/settings.js'
import type { SessionOutcome } from '../../../../shared/session.js'
import { api } from '../../../src/api.js'
import { errorMessage } from '../../../src/format.js'
import { durationText } from '../../../src/i18n/index.js'
import { useI18n } from '../../../src/i18n/useI18n.js'
import { useSettings, useSettingsStore } from '../../../src/hooks.js'
import { OutcomeLine } from '../components/OutcomeLine.js'
import { Banner, Button, NumberField, Page, RadioGroup, Row, Section, Select, Toggle } from '../components/ui.js'

type InsertMode = AppSettings['insertMode']
type PasteShortcut = AppSettings['pasteShortcut']

export function OutputPage(): JSX.Element {
  const { t, locale } = useI18n()
  const store = useSettingsStore()
  const { settings } = useSettings()
  const [testText, setTestText] = useState(t('dictation.testText'))
  const [testing, setTesting] = useState(false)
  const [outcome, setOutcome] = useState<SessionOutcome | undefined>(undefined)
  const [testError, setTestError] = useState<string | undefined>(undefined)

  if (settings === undefined) {
    return <Page title={t('output.title')} intro={undefined}><p className="page-intro">{t('app.loading')}</p></Page>
  }
  const update = (patch: SettingsPatch): void => { void store.update(patch) }
  const pasting = settings.insertMode === 'paste'
  const delayText = settings.clipboardRestoreDelayMs % 1000 === 0 && settings.clipboardRestoreDelayMs >= 1000
    ? durationText(locale, settings.clipboardRestoreDelayMs / 1000)
    : t('duration.ms', { n: settings.clipboardRestoreDelayMs })
  const modeOptions = [
    { value: 'paste' as InsertMode, label: t('output.mode.paste'), hint: t('output.mode.paste.hint') },
    { value: 'type' as InsertMode, label: t('output.mode.type'), hint: t('output.mode.type.hint') },
    { value: 'copyOnly' as InsertMode, label: t('output.mode.copyOnly'), hint: t('output.mode.copyOnly.hint') },
  ]
  const shortcutOptions: readonly { readonly value: PasteShortcut; readonly label: string }[] = [
    { value: 'ctrlV', label: t('output.pasteShortcut.ctrlV') },
    { value: 'shiftInsert', label: t('output.pasteShortcut.shiftInsert') },
  ]

  const runTest = (): void => {
    if (testing || testText.trim() === '') return
    setTesting(true)
    setOutcome(undefined)
    setTestError(undefined)
    void api.injectTest(testText).then(setOutcome, failure => { setTestError(errorMessage(failure)) })
      .finally(() => { setTesting(false) })
  }

  return (
    <Page title={t('output.title')} intro={t('output.intro')}>
      <Section title={t('output.mode')}>
        <Row label={t('output.mode')} hint={undefined} wide>
          <RadioGroup
            label={t('output.mode')}
            value={settings.insertMode}
            options={modeOptions}
            onChange={insertMode => { update({ insertMode }) }}
          />
        </Row>
      </Section>

      <Section title={t('output.title')}>
        <Row label={t('output.restoreClipboard')} hint={t('output.restoreClipboard.hint')}>
          <Toggle
            label={t('output.restoreClipboard')}
            checked={settings.restoreClipboard}
            disabled={!pasting}
            onChange={restoreClipboard => { update({ restoreClipboard }) }}
          />
        </Row>
        <Row label={t('output.restoreDelay')} hint={`${t('output.restoreDelay.hint')} (${delayText})`}>
          <NumberField
            label={t('output.restoreDelay')}
            value={settings.clipboardRestoreDelayMs}
            onCommit={clipboardRestoreDelayMs => { update({ clipboardRestoreDelayMs }) }}
            min={100}
            max={3000}
            step={50}
            unit={t('unit.milliseconds')}
            disabled={!pasting || !settings.restoreClipboard}
          />
        </Row>
        <Row label={t('output.pasteShortcut')} hint={t('output.pasteShortcut.hint')}>
          <Select
            label={t('output.pasteShortcut')}
            value={settings.pasteShortcut}
            choices={shortcutOptions}
            disabled={!pasting}
            onChange={pasteShortcut => { update({ pasteShortcut }) }}
          />
        </Row>
        <Row label={t('output.stripTokens')} hint={t('output.stripTokens.hint')}>
          <Toggle
            label={t('output.stripTokens')}
            checked={settings.stripControlTokens}
            onChange={stripControlTokens => { update({ stripControlTokens }) }}
          />
        </Row>
      </Section>

      <Section title={t('output.test')}>
        <div className="test-box">
          <p className="row-hint">{t('output.test.hint')}</p>
          <textarea
            className="input test-input"
            aria-label={t('output.test')}
            placeholder={t('output.test.placeholder')}
            value={testText}
            onChange={event => { setTestText(event.target.value) }}
            onKeyDown={event => {
              // A keyboard route to the test that leaves focus in the field.
              if (event.ctrlKey && event.key === 'Enter') { event.preventDefault(); runTest() }
            }}
          />
          <div className="test-foot">
            <Button variant="primary" keepFocus disabled={testing || testText.trim() === ''} onClick={runTest}>
              {testing ? t('output.test.working') : t('output.test.button')}
            </Button>
            {outcome !== undefined && <OutcomeLine outcome={outcome} />}
            {testing && <span className="spinner" />}
          </div>
          {testError !== undefined && (
            <Banner tone="danger" onDismiss={() => { setTestError(undefined) }}>{t('app.actionFailed', { message: testError })}</Banner>
          )}
        </div>
      </Section>
    </Page>
  )
}
