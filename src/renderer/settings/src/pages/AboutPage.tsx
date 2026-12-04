/** Application facts, links, the licence, and the third-party components the app relies on. */
import { api } from '../../../src/api.js'
import { useAppInfo } from '../../../src/hooks.js'
import type { UiKey } from '../../../src/i18n/zh-CN.js'
import { useI18n } from '../../../src/i18n/useI18n.js'
import { GGML_URL, ISSUES_URL, MODEL_REPOSITORY_URL, PROJECT_URL, UPSTREAM_URL } from '../data.js'
import { Page, Section } from '../components/ui.js'

interface ThirdParty {
  readonly name: string
  readonly url: string
  readonly license: string
  readonly notes: UiKey
}

/** What ships, what is built, and what is only ever downloaded by the user. */
const THIRD_PARTY: readonly ThirdParty[] = [
  { name: 'RapidSpeech.cpp', url: UPSTREAM_URL, license: 'Apache-2.0', notes: 'about.notes.engine' },
  { name: 'ggml', url: GGML_URL, license: 'MIT', notes: 'about.notes.ggml' },
  { name: 'ASR models', url: MODEL_REPOSITORY_URL, license: 'Apache-2.0', notes: 'about.notes.models' },
  { name: 'Electron', url: 'https://github.com/electron/electron', license: 'MIT', notes: 'about.notes.electron' },
  { name: 'React', url: 'https://github.com/facebook/react', license: 'MIT', notes: 'about.notes.react' },
  { name: 'koffi', url: 'https://github.com/koromix/koffi', license: 'MIT', notes: 'about.notes.koffi' },
  { name: 'zod', url: 'https://github.com/colinhacks/zod', license: 'MIT', notes: 'about.notes.zod' },
]

/** A link that opens in the default browser through the main process. */
function ExternalLink({ url, children }: { readonly url: string; readonly children: string }): JSX.Element {
  return (
    <button type="button" className="link" title={url} onClick={() => { void api.openPath({ kind: 'url', url }).catch(() => undefined) }}>
      {children}
    </button>
  )
}

export function AboutPage(): JSX.Element {
  const { t, msg } = useI18n()
  const info = useAppInfo()
  const avx2Missing = info !== undefined && !info.avx2
  const versions: readonly { readonly label: string; readonly value: string }[] = [
    { label: t('about.version'), value: info?.version ?? '' },
    { label: t('about.platform'), value: info === undefined ? '' : `${info.platform} ${info.arch}` },
    { label: 'Electron', value: info?.electron ?? '' },
    { label: 'Chrome', value: info?.chrome ?? '' },
    { label: 'Node.js', value: info?.node ?? '' },
    { label: 'AVX2', value: info === undefined ? '' : t(info.avx2 ? 'common.supported' : 'common.unsupported') },
  ]

  return (
    <Page title={t('about.title')} intro={msg('app.tagline')}>
      {avx2Missing && <p className="page-intro danger-text" role="alert">{t('about.noAvx2')}</p>}

      <Section title="RapidSpeech">
        <dl className="facts">
          {versions.map(entry => (
            <div className="fact" key={entry.label}>
              <dt>{entry.label}</dt>
              <dd className={entry.value === '' ? 'detail-empty' : undefined}>{entry.value === '' ? '—' : entry.value}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title={t('about.links')}>
        <ul className="links">
          <li><ExternalLink url={UPSTREAM_URL}>{t('about.links.upstream')}</ExternalLink></li>
          <li><ExternalLink url={PROJECT_URL}>{t('about.links.project')}</ExternalLink></li>
          <li><ExternalLink url={ISSUES_URL}>{t('about.links.issues')}</ExternalLink></li>
        </ul>
      </Section>

      <Section title={t('about.license')}>
        <p className="prose">{t('about.license.body')}</p>
      </Section>

      <Section title={t('about.thirdParty')}>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('about.col.component')}</th>
                <th>{t('about.col.license')}</th>
                <th>{t('about.col.notes')}</th>
              </tr>
            </thead>
            <tbody>
              {THIRD_PARTY.map(entry => (
                <tr key={entry.name}>
                  <td className="nowrap"><ExternalLink url={entry.url}>{entry.name}</ExternalLink></td>
                  <td className="nowrap">{entry.license}</td>
                  <td>{t(entry.notes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </Page>
  )
}
