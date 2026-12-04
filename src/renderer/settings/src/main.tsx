/** Settings renderer entry: loads the settings, then shows the first-run wizard or the pages. */
import { createRoot } from 'react-dom/client'
import '../../src/styles/base.css'
import './settings.css'
import { SettingsProvider } from '../../src/hooks.js'
import { I18nProvider } from '../../src/i18n/useI18n.js'
import { App } from './App.js'

createRoot(document.getElementById('root') as HTMLElement).render(
  <SettingsProvider>
    <I18nProvider>
      <App />
    </I18nProvider>
  </SettingsProvider>,
)
