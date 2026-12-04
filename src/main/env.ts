/** Filesystem locations: the data directory under %LOCALAPPDATA% and the bundled engine directory. */
import { join, resolve } from 'node:path'
import type { App } from 'electron'

/** Environment variable that points a development run at a locally built rs-server. */
export const ENGINE_DIR_ENV = 'RAPIDSPEECH_ENGINE_DIR'

/** Facts about the running app that decide where files live. */
export interface PathInputs {
  readonly isPackaged: boolean
  /** `process.resourcesPath`. */
  readonly resourcesPath: string
  /** `app.getAppPath()`: the repository in development, `resources/app.asar` when packaged. */
  readonly appPath: string
  /** `process.env.LOCALAPPDATA`; undefined when the variable is unset. */
  readonly localAppData: string | undefined
  /** `app.getPath('userData')`. */
  readonly userData: string
}

export interface AppPaths {
  /** `%LOCALAPPDATA%\RapidSpeech`, holding `config.json` and `cache-meta.json`. */
  readonly dataDir: string
  readonly modelsDir: string
  readonly binDir: string
  readonly logsDir: string
  readonly configPath: string
  /** Directory of the bundled rs-server, or of the development override. */
  readonly bundledEngineDir: string
  /** Shipped resources such as the tray icons. */
  readonly resourcesDir: string
  /** The development override that replaced the bundled engine directory, if any. */
  readonly engineDirOverride: string | undefined
}

/**
 * Resolve every path the app uses.
 * @param inputs - packaging state and the OS-level locations.
 * @param env - environment to read; `RAPIDSPEECH_ENGINE_DIR` replaces the bundled engine directory in development only.
 * @returns the path set.
 */
export function resolvePaths(inputs: PathInputs, env: Readonly<Record<string, string | undefined>> = process.env): AppPaths {
  const dataDir = join(inputs.localAppData ?? inputs.userData, 'RapidSpeech')
  let bundledEngineDir = join(inputs.isPackaged ? inputs.resourcesPath : inputs.appPath, inputs.isPackaged ? 'engine' : join('resources', 'engine'))
  let engineDirOverride: string | undefined
  if (!inputs.isPackaged) {
    const override = env[ENGINE_DIR_ENV]
    if (override !== undefined && override.trim() !== '') {
      engineDirOverride = resolve(override)
      bundledEngineDir = engineDirOverride
    }
  }
  return {
    dataDir,
    modelsDir: join(dataDir, 'models'),
    binDir: join(dataDir, 'bin'),
    logsDir: join(dataDir, 'logs'),
    configPath: join(dataDir, 'config.json'),
    bundledEngineDir,
    resourcesDir: inputs.isPackaged ? inputs.resourcesPath : join(inputs.appPath, 'resources'),
    engineDirOverride,
  }
}

/**
 * Resolve the paths of the running app.
 * @param app - Electron's `app` object.
 * @param env - environment to read.
 * @returns the path set.
 */
export function appPaths(app: Pick<App, 'isPackaged' | 'getAppPath' | 'getPath'>, env?: Readonly<Record<string, string | undefined>>): AppPaths {
  return resolvePaths({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    localAppData: process.env.LOCALAPPDATA,
    userData: app.getPath('userData'),
  }, env ?? process.env)
}
