/** Tray icon and menu: four visual states driven by the session, the engine, and the hotkey. */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Menu, MenuItemConstructorOptions, NativeImage, Tray } from 'electron'
import type { EngineState } from '../../shared/engine.js'
import { t, type Locale } from '../../shared/i18n.js'
import type { SessionPhase, SessionSnapshot } from '../../shared/session.js'

export type TrayState = 'idle' | 'recording' | 'busy' | 'error'

export interface TrayMenuItem {
  readonly id: string
  readonly label: string
  readonly type?: 'normal' | 'checkbox' | undefined
  readonly enabled?: boolean | undefined
  readonly checked?: boolean | undefined
}

/** Menu item ids reported back through the host. */
export type TrayAction = 'start' | 'stop' | 'reinsert' | 'settings' | 'openAtLogin' | 'quit'

/** The Electron `Tray` surface the controller drives; fakes implement it in tests. */
export interface TrayHost {
  setImage(path: string): void
  setToolTip(tooltip: string): void
  setMenu(items: readonly TrayMenuItem[]): void
  /** A left click on the icon. */
  onClick(listener: () => void): void
  /** A menu item was chosen. */
  onAction(listener: (id: string) => void): void
}

/** Everything that decides what the tray shows. */
export interface TrayView {
  readonly phase: SessionPhase
  /** Whether a transcript is available for re-insertion. */
  readonly hasTranscript: boolean
  readonly enginePhase: EngineState['phase']
  /** The accelerator as configured, for the tooltip. */
  readonly hotkey: string
  /** False once the hotkey could not be registered. */
  readonly hotkeyValid: boolean
  /** A session failed and no successful one has delivered text since. */
  readonly failedSession: boolean
  readonly openAtLogin: boolean
  /** False for an unpackaged development run. */
  readonly openAtLoginAvailable: boolean
}

/**
 * Map the current situation to one of the four icon states.
 * @param view - current inputs.
 * @returns `recording` while capture is live, `busy` around it, `error` when something needs the user, else `idle`.
 */
export function trayState(view: TrayView): TrayState {
  if (view.phase === 'recording') return 'recording'
  if (view.phase !== 'idle') return 'busy'
  if (view.failedSession || view.enginePhase === 'failed' || !view.hotkeyValid) return 'error'
  return 'idle'
}

/**
 * Build the context menu for the current phase.
 * @param view - current inputs.
 * @param locale - interface language.
 * @returns menu items, start/stop first.
 */
export function trayMenu(view: TrayView, locale: Locale): TrayMenuItem[] {
  const active = view.phase !== 'idle'
  const canStop = view.phase === 'starting' || view.phase === 'recording'
  return [
    active
      ? { id: 'stop', label: t(locale, 'tray.menu.stop'), enabled: canStop }
      : { id: 'start', label: t(locale, 'tray.menu.start') },
    { id: 'reinsert', label: t(locale, 'tray.menu.reinsert'), enabled: view.hasTranscript && !active },
    { id: 'settings', label: t(locale, 'tray.menu.settings') },
    {
      id: 'openAtLogin',
      label: t(locale, 'tray.menu.openAtLogin'),
      type: 'checkbox',
      checked: view.openAtLogin,
      enabled: view.openAtLoginAvailable,
    },
    { id: 'quit', label: t(locale, 'tray.menu.quit') },
  ]
}

/**
 * Render the tooltip of one state.
 * @param state - icon state.
 * @param locale - interface language.
 * @param hotkey - accelerator shown when idle; a dash when none is registered.
 * @returns the localized tooltip.
 */
export function trayTooltip(state: TrayState, locale: Locale, hotkey: string): string {
  return t(locale, `tray.${state}`, { hotkey: hotkey === '' ? '—' : hotkey })
}

/**
 * Locate the icon file of one state.
 * @param resourcesDir - shipped resources directory.
 * @param state - icon state.
 * @returns path of the 1x PNG; its `@2x` sibling sits next to it.
 */
export function trayIconPath(resourcesDir: string, state: TrayState): string {
  return join(resourcesDir, 'tray', `${state}.png`)
}

/**
 * Keep icon, tooltip, and menu in step with the session, the engine, the hotkey,
 * and the autostart setting; actions are wired by the owner through the host.
 */
export class TrayController {
  private readonly host: TrayHost
  private readonly resourcesDir: string
  private readonly locale: () => Locale
  private phase: SessionPhase = 'idle'
  private hasTranscript = false
  private enginePhase: EngineState['phase'] = 'unprepared'
  private hotkey = ''
  private hotkeyValid = true
  private failedSession = false
  private openAtLogin = false
  private openAtLoginAvailable = false
  private shown: TrayState | undefined

  constructor(options: { readonly host: TrayHost; readonly resourcesDir: string; readonly locale: () => Locale }) {
    this.host = options.host
    this.resourcesDir = options.resourcesDir
    this.locale = options.locale
  }

  /** The state currently displayed. */
  get state(): TrayState {
    return trayState(this.view())
  }

  /** Follow a session transition. */
  setSession(snapshot: SessionSnapshot): void {
    this.phase = snapshot.phase
    const outcome = snapshot.outcome
    // An error sticks until a session actually delivered its text somewhere.
    if (outcome?.kind === 'failed') this.failedSession = true
    else if (outcome?.kind === 'inserted' || outcome?.kind === 'copied') this.failedSession = false
    this.refresh()
  }

  /** Follow an engine transition. */
  setEngine(state: EngineState): void {
    this.enginePhase = state.phase
    this.refresh()
  }

  /** Record whether the global hotkey could be registered. */
  setHotkey(accelerator: string, valid: boolean): void {
    this.hotkey = accelerator
    this.hotkeyValid = valid
    this.refresh()
  }

  /** Record whether a transcript can be re-inserted. */
  setTranscript(text: string | undefined): void {
    this.hasTranscript = text !== undefined
    this.refresh()
  }

  /** Record the autostart checkbox state. */
  setOpenAtLogin(value: boolean, available: boolean): void {
    this.openAtLogin = value
    this.openAtLoginAvailable = available
    this.refresh()
  }

  /** Re-render icon, tooltip, and menu, e.g. after the language changed. */
  refresh(): void {
    const view = this.view()
    const state = trayState(view)
    const locale = this.locale()
    // Swapping the icon restarts its animation cues, so it only happens on a real change.
    if (this.shown !== state) {
      this.host.setImage(trayIconPath(this.resourcesDir, state))
      this.shown = state
    }
    this.host.setToolTip(trayTooltip(state, locale, view.hotkey))
    this.host.setMenu(trayMenu(view, locale))
  }

  private view(): TrayView {
    return {
      phase: this.phase,
      hasTranscript: this.hasTranscript,
      enginePhase: this.enginePhase,
      hotkey: this.hotkey,
      hotkeyValid: this.hotkeyValid,
      failedSession: this.failedSession,
      openAtLogin: this.openAtLogin,
      openAtLoginAvailable: this.openAtLoginAvailable,
    }
  }
}

/** Electron objects the real host needs, passed in so this module stays free of Electron imports. */
export interface TrayParts {
  readonly tray: Tray
  readonly menu: { buildFromTemplate(template: MenuItemConstructorOptions[]): Menu }
  readonly image: { createFromPath(path: string): NativeImage }
}

/**
 * Adapt Electron's `Tray` to the host interface.
 * @param parts - the tray, the menu builder, and the image loader.
 * @returns the host a `TrayController` drives.
 */
export function createTrayHost(parts: TrayParts): TrayHost {
  let click: (() => void) | undefined
  let action: ((id: string) => void) | undefined
  const icons = new Map<string, NativeImage>()

  /** Load an icon once, adding its `@2x` sibling as the high-resolution representation. */
  const load = (path: string): NativeImage | undefined => {
    const cached = icons.get(path)
    if (cached !== undefined) return cached
    const image = parts.image.createFromPath(path)
    if (image.isEmpty()) return undefined
    const retina = path.replace(/\.png$/, '@2x.png')
    if (retina !== path && existsSync(retina)) {
      const large = parts.image.createFromPath(retina)
      if (!large.isEmpty()) image.addRepresentation({ scaleFactor: 2.0, dataURL: large.toDataURL() })
    }
    icons.set(path, image)
    return image
  }

  parts.tray.on('click', () => { click?.() })
  return {
    setImage: (path) => {
      const image = load(path)
      if (image !== undefined) parts.tray.setImage(image)
    },
    setToolTip: (tooltip) => { parts.tray.setToolTip(tooltip) },
    setMenu: (items) => {
      const template: MenuItemConstructorOptions[] = items.map(item => ({
        id: item.id,
        label: item.label,
        ...(item.type !== undefined ? { type: item.type } : {}),
        ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
        ...(item.checked !== undefined ? { checked: item.checked } : {}),
        click: () => { action?.(item.id) },
      }))
      parts.tray.setContextMenu(parts.menu.buildFromTemplate(template))
    },
    onClick: (listener) => { click = listener },
    onAction: (listener) => { action = listener },
  }
}
