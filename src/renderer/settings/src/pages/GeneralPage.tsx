/** General settings: hotkey, trigger, microphone, feedback sounds, language, and startup. */
import { useState } from 'react'
import type { AppSettings, SettingsPatch } from '../../../../shared/settings.js'
import { api } from '../../../src/api.js'
import { errorMessage } from '../../../src/format.js'
import { useI18n } from '../../../src/i18n/useI18n.js'
import { useSettings, useSettingsStore } from '../../../src/hooks.js'
import { HotkeyRecorder } from '../components/HotkeyRecorder.js'
import { MicrophonePanel } from '../components/MicrophonePanel.js'
import { Banner, NumberField, Page, RadioGroup, Row, Section, Select, Toggle } from '../components/ui.js'

type TriggerMode = AppSettings['triggerMode']
type SoundMode = AppSettings['sounds']
type LocaleSetting = AppSettings['locale']

/** Writes the setting only after the operating system accepted the change. */
function useOpenAtLogin(): {
  readonly error: string | undefined
  readonly clearError: () => void
  readonly set: (open: boolean) => Promise<void>
} {
  const store = useSettingsStore()
  const [error, setError] = useState<string | undefined>(undefined)
  const set = async (open: boolean): Promise<void> => {
    setError(undefined)
    try {
      await api.setOpenAtLogin(open)
      await store.update({ openAtLogin: open })
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  return { error, clearError: () => { setError(undefined) }, set }
}

export function GeneralPage(): JSX.Element {
  const { t } = useI18n()
  const store = useSettingsStore()
  const { settings } = useSettings()
  const login = useOpenAtLogin()

  if (settings === undefined) {
    return <Page title={t('general.title')} intro={undefined}><p className="page-intro">{t('app.loading')}</p></Page>
  }
  const update = (patch: SettingsPatch): void => { void store.update(patch) }
  const triggerOptions = [
    { value: 'hold' as TriggerMode, label: t('general.trigger.hold'), hint: t('general.trigger.hold.hint') },
    { value: 'toggle' as TriggerMode, label: t('general.trigger.toggle'), hint: t('general.trigger.toggle.hint') },
  ]
  const soundOptions: readonly { readonly value: SoundMode; readonly label: string }[] = [
    { value: 'off', label: t('general.sounds.off') },
    { value: 'subtle', label: t('general.sounds.subtle') },
  ]
  // Each language is named in itself, as platforms do.
  const languageOptions: readonly { readonly value: LocaleSetting; readonly label: string }[] = [
    { value: 'system', label: t('general.language.system') },
    { value: 'zh-CN', label: '简体中文' },
    { value: 'en-US', label: 'English' },
  ]

  return (
    <Page title={t('general.title')} intro={t('general.intro')}>
      {login.error !== undefined && (
        <Banner tone="danger" onDismiss={login.clearError}>
          {t('general.openAtLogin.failed', { message: login.error })}
        </Banner>
      )}

      <Section title={t('general.section.hotkey')}>
        <Row label={t('general.hotkey')} hint={t('general.hotkey.hint')}>
          <HotkeyRecorder
            accelerator={settings.hotkey}
            onCommit={async accelerator => store.update({ hotkey: accelerator })}
          />
        </Row>
        <Row label={t('general.trigger')} hint={undefined} wide>
          <RadioGroup
            label={t('general.trigger')}
            value={settings.triggerMode}
            options={triggerOptions}
            onChange={triggerMode => { update({ triggerMode }) }}
          />
        </Row>
        <Row label={t('general.maxDuration')} hint={t('general.maxDuration.hint')}>
          <NumberField
            label={t('general.maxDuration')}
            value={settings.maxDurationSeconds}
            onCommit={maxDurationSeconds => { update({ maxDurationSeconds }) }}
            min={5}
            max={600}
            step={5}
            unit={t('unit.seconds')}
          />
        </Row>
      </Section>

      <Section title={t('general.microphone')}>
        <Row label={t('general.microphone')} hint={undefined} wide>
          <MicrophonePanel
            deviceId={settings.inputDeviceId}
            echoCancellation={settings.echoCancellation}
            noiseSuppression={settings.noiseSuppression}
            onDeviceChange={inputDeviceId => { update({ inputDeviceId }) }}
          />
        </Row>
        <Row label={t('general.echoCancellation')} hint={t('general.echoCancellation.hint')}>
          <Toggle
            label={t('general.echoCancellation')}
            checked={settings.echoCancellation}
            onChange={echoCancellation => { update({ echoCancellation }) }}
          />
        </Row>
        <Row label={t('general.noiseSuppression')} hint={t('general.noiseSuppression.hint')}>
          <Toggle
            label={t('general.noiseSuppression')}
            checked={settings.noiseSuppression}
            onChange={noiseSuppression => { update({ noiseSuppression }) }}
          />
        </Row>
        <Row label={t('general.keepWarm')} hint={t('general.keepWarm.hint')}>
          <NumberField
            label={t('general.keepWarm')}
            value={settings.keepWarmSeconds}
            onCommit={keepWarmSeconds => { update({ keepWarmSeconds }) }}
            min={0}
            max={300}
            step={1}
            unit={t('unit.seconds')}
          />
        </Row>
      </Section>

      <Section title={t('general.section.feedback')}>
        <Row label={t('general.sounds')} hint={undefined}>
          <Select
            label={t('general.sounds')}
            value={settings.sounds}
            choices={soundOptions}
            onChange={sounds => { update({ sounds }) }}
          />
        </Row>
        <Row label={t('general.language')} hint={undefined}>
          <Select
            label={t('general.language')}
            value={settings.locale}
            choices={languageOptions}
            onChange={locale => { update({ locale }) }}
          />
        </Row>
        <Row label={t('general.openAtLogin')} hint={undefined}>
          <Toggle
            label={t('general.openAtLogin')}
            checked={settings.openAtLogin}
            onChange={open => { void login.set(open) }}
          />
        </Row>
        <Row label={t('general.startHidden')} hint={t('general.startHidden.hint')}>
          <Toggle
            label={t('general.startHidden')}
            checked={settings.startHidden}
            onChange={startHidden => { update({ startHidden }) }}
          />
        </Row>
      </Section>
    </Page>
  )
}
