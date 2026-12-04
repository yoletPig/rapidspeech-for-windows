/** Open-at-login registration through Electron's login item settings; unavailable for an unpackaged dev run. */

/** Argument the login item passes so the app launches straight into the tray. */
export const HIDDEN_ARG = '--hidden'

/** The slice of Electron's `app` that manages login items. */
export interface LoginItemApi {
  setLoginItemSettings(settings: { openAtLogin: boolean; args?: string[]; path?: string }): void
  getLoginItemSettings(options?: { args?: string[]; path?: string }): { openAtLogin: boolean }
}

export interface Autostart {
  /** False for an unpackaged development run: registering the dev binary would be a surprise at the next login. */
  readonly available: boolean
  /** Whether Windows currently launches the app at login; undefined when unavailable. */
  getOpenAtLogin(): boolean | undefined
  /** Register or unregister the login item; false when unavailable. */
  setOpenAtLogin(value: boolean): boolean
}

export interface AutostartOptions {
  readonly isPackaged: boolean
  /** Executable the login item launches. */
  readonly execPath: string
}

/**
 * Build the autostart registrar.
 * @param api - Electron's `app` object.
 * @param options - packaging state and the executable to launch.
 * @returns the registrar.
 */
export function createAutostart(api: LoginItemApi, options: AutostartOptions): Autostart {
  // The same path and args must be passed to get and set alike, or Windows reports the entry as missing.
  const entry = (): { args: string[]; path: string } => ({ path: options.execPath, args: [HIDDEN_ARG] })
  return {
    available: options.isPackaged,
    getOpenAtLogin: () => options.isPackaged ? api.getLoginItemSettings(entry()).openAtLogin : undefined,
    setOpenAtLogin: (value) => {
      if (!options.isPackaged) return false
      api.setLoginItemSettings({ openAtLogin: value, ...entry() })
      return true
    },
  }
}
