/** Settings window root: the first-run wizard, or the navigation shell showing one page. */
import { useState, type ReactNode } from 'react'
import { api } from '../../src/api.js'
import { useSettings, useSettingsStore } from '../../src/hooks.js'
import type { UiKey } from '../../src/i18n/zh-CN.js'
import { useI18n } from '../../src/i18n/useI18n.js'
import { PROJECT_URL } from './data.js'
import { AboutPage } from './pages/AboutPage.js'
import { EnginePage } from './pages/EnginePage.js'
import { GeneralPage } from './pages/GeneralPage.js'
import { ModelsPage } from './pages/ModelsPage.js'
import { OutputPage } from './pages/OutputPage.js'
import { Banner, Button } from './components/ui.js'
import { Wizard } from './wizard/Wizard.js'

type PageId = 'general' | 'output' | 'models' | 'engine' | 'about'

/** Navigation icons, 16 px line glyphs. */
function Icon({ children }: { readonly children: ReactNode }): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

const NAV: readonly { readonly id: PageId; readonly label: UiKey; readonly icon: ReactNode }[] = [
  {
    id: 'general',
    label: 'nav.general',
    icon: (
      <Icon>
        <path d="M2.5 4.5h2.2M8.2 4.5h5.3M2.5 8h1M7 8h6.5M2.5 11.5h4M10.2 11.5h3.3" />
        <circle cx="6.2" cy="4.5" r="1.6" />
        <circle cx="5" cy="8" r="1.6" />
        <circle cx="8.2" cy="11.5" r="1.6" />
      </Icon>
    ),
  },
  {
    id: 'output',
    label: 'nav.output',
    icon: <Icon><rect x="2" y="4" width="12" height="8" rx="1.5" /><path d="M5 8h6M8 6v4" /></Icon>,
  },
  {
    id: 'models',
    label: 'nav.models',
    icon: <Icon><path d="M8 2.2 14 5 8 7.8 2 5Z" /><path d="M2 8.2 8 11l6-2.8M2 11.2 8 14l6-2.8" /></Icon>,
  },
  {
    id: 'engine',
    label: 'nav.engine',
    icon: <Icon><rect x="2" y="2.5" width="12" height="11" rx="1.5" /><path d="M4.5 6l2 2-2 2M8.5 10.5h3" /></Icon>,
  },
  {
    id: 'about',
    label: 'nav.about',
    icon: <Icon><circle cx="8" cy="8" r="5.8" /><path d="M8 7.4v3.2" /><path d="M8 5.3v.1" /></Icon>,
  },
]

/** Left navigation plus the selected page. */
function Shell({ page, onNavigate }: { readonly page: PageId; readonly onNavigate: (page: PageId) => void }): JSX.Element {
  const { t } = useI18n()
  return (
    <div className="shell">
      <nav className="sidebar" aria-label={t('app.title')}>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <span>RapidSpeech</span>
        </div>
        <div className="nav">
          {NAV.map(item => (
            <button
              key={item.id}
              type="button"
              className={page === item.id ? 'nav-item nav-item-active' : 'nav-item'}
              aria-current={page === item.id ? 'page' : undefined}
              onClick={() => { onNavigate(item.id) }}
            >
              <span className="nav-icon">{item.icon}</span>
              <span>{t(item.label)}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="nav-item nav-foot"
          title={PROJECT_URL}
          onClick={() => { void api.openPath({ kind: 'url', url: PROJECT_URL }).catch(() => undefined) }}
        >
          <span className="nav-icon"><Icon><path d="M6 10 11.5 4.5M7 4.5h4.5V9" /></Icon></span>
          <span>GitHub</span>
        </button>
      </nav>
      {/* Keyed so a page's local state and microphone test are discarded when leaving it. */}
      <main className="content" key={page}>
        {page === 'general' && <GeneralPage />}
        {page === 'output' && <OutputPage />}
        {page === 'models' && <ModelsPage />}
        {page === 'engine' && <EnginePage />}
        {page === 'about' && <AboutPage />}
      </main>
    </div>
  )
}

export function App(): JSX.Element {
  const { t } = useI18n()
  const store = useSettingsStore()
  const { settings, loaded, error } = useSettings()
  const [page, setPage] = useState<PageId>('general')

  if (!loaded) {
    return (
      <div className="boot">
        {error === undefined
          ? <><span className="spinner" /><span>{t('app.loading')}</span></>
          : (
            <Banner tone="danger" onDismiss={undefined}>
              <div className="stack">
                <p>{t('app.bridgeMissing')}</p>
                <p className="row-hint">{error}</p>
                <Button onClick={() => { void store.load() }}>{t('common.retry')}</Button>
              </div>
            </Banner>
          )}
      </div>
    )
  }

  return (
    <>
      {error !== undefined && (
        <div className="error-strip">
          <Banner tone="danger" onDismiss={() => { store.clearError() }}>
            {t('app.saveError')}
            <span className="detail">{error}</span>
          </Banner>
        </div>
      )}
      {settings !== undefined && !settings.wizardDone
        ? <Wizard />
        : <Shell page={page} onNavigate={setPage} />}
    </>
  )
}
