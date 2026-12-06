/** Application entry: single instance, windows, tray, global hotkey, engine, sessions, and shutdown. */
import {
  Menu, Notification, Tray, app, clipboard, dialog, globalShortcut, ipcMain, nativeImage, net,
  session as electronSession, shell,
} from 'electron'
import type { MediaAccessPermissionRequest, NativeImage, WebContents } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { IPC_EVENTS } from '../shared/ipc.js'
import type { AppInfo } from '../shared/engine.js'
import { resolveLocale, t } from '../shared/i18n.js'
import type { Locale, MessageKey, MessageParams } from '../shared/i18n.js'
import type { AppSettings } from '../shared/settings.js'
import { HIDDEN_ARG, createAutostart } from './app/autostart.js'
import { VK_ESCAPE, HotkeyController } from './app/hotkey.js'
import { TrayController, createTrayHost, trayIconPath, type TrayAction } from './app/tray.js'
import { AppWindows } from './app/windows.js'
import { SessionController } from './dictation/session.js'
import { ENGINE_DIR_ENV, appPaths } from './env.js'
import { EngineManager } from './engine/lifecycle.js'
import { insertText } from './inject/textInjector.js'
import { isTrustedSender, registerIpc } from './ipc.js'
import { createLogger, type Logger } from './log.js'
import { createNullWin32, createWin32, type Win32 } from './native/win32.js'
import { SettingsStore, applySettingsEffects, type SettingsEffectDeps } from './settings/store.js'

/** Toast and taskbar identity; keep it aligned with electron-builder.yml's `appId`. */
const APP_USER_MODEL_ID = 'io.github.yoletpig.rapidspeech'
/** Upper bound on the shutdown wait for the engine. */
const QUIT_GRACE_MS = 3000
/** Let the tray menu finish closing before a paste target is recorded. */
const TRAY_ACTION_SETTLE_MS = 150

const sleep = (ms: number): Promise<void> => { return new Promise(resolve => { setTimeout(resolve, ms) }) }

/** Load the Win32 layer; a broken native module must not keep the UI from starting. */
function loadWin32(log: Logger): Win32 {
  if (process.platform !== 'win32') return createNullWin32()
  try {
    return createWin32()
  } catch (error) {
    log.error('Win32 access is unavailable; typing into other apps is disabled', error)
    return createNullWin32()
  }
}

/** Show a toast; unsupported platforms and packed apps without a shortcut simply skip it. */
function notify(locale: Locale, title: MessageKey, body: MessageKey, params: MessageParams = {}): void {
  if (!Notification.isSupported()) return
  new Notification({ title: t(locale, title), body: t(locale, body, params), silent: false }).show()
}

/** Await `work`, but no longer than `ms`. */
function withTimeout(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(() => { resolve() }, ms)
    void work.catch(() => undefined).then(() => { clearTimeout(timer); resolve() })
  })
}

/** The tray icon as shipped, or a blank one so the tray exists even when the PNGs are missing. */
function loadTrayIcon(path: string): NativeImage {
  const image = nativeImage.createFromPath(path)
  return image.isEmpty() ? nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4), { width: 16, height: 16 }) : image
}

/** Whether a web contents belongs to one of our own pages. */
function isOwnFrame(webContents: WebContents | null, devRendererUrl: string | undefined): boolean {
  if (webContents === null || webContents.isDestroyed()) return false
  return isTrustedSender({ frameUrl: webContents.getURL() }, devRendererUrl)
}

/** Grant the microphone to our own pages, audio only; every other permission is refused. */
function installPermissionHandlers(devRendererUrl: string | undefined): void {
  const allow = (webContents: WebContents | null, mediaTypes: readonly string[] | undefined): boolean =>
    isOwnFrame(webContents, devRendererUrl) && mediaTypes?.includes('video') !== true
  electronSession.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const mediaTypes = (details as MediaAccessPermissionRequest | undefined)?.mediaTypes
    callback(permission === 'media' && allow(webContents, mediaTypes))
  })
  electronSession.defaultSession.setPermissionCheckHandler((webContents, permission, _requestingOrigin, details) =>
    permission === 'media' && allow(webContents, details?.mediaType === undefined ? undefined : [details.mediaType]))
}

function main(): void {
  // A second launch reveals the running instance instead of starting another engine.
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.setAppUserModelId(APP_USER_MODEL_ID)
  // A tray app keeps running with no window open.
  app.on('window-all-closed', () => undefined)

  const paths = appPaths(app)
  for (const dir of [paths.dataDir, paths.modelsDir, paths.binDir, paths.logsDir]) mkdirSync(dir, { recursive: true })
  const logger = createLogger({ file: join(paths.logsDir, 'main.log') })
  const log = logger.scoped('main')
  if (paths.engineDirOverride !== undefined) {
    log.info(`using the engine directory set by ${ENGINE_DIR_ENV}: ${paths.engineDirOverride}`)
  }
  log.info(`starting RapidSpeech ${app.getVersion()} (electron ${process.versions.electron ?? '?'}, data ${paths.dataDir})`)

  const devRendererUrl = process.env.ELECTRON_RENDERER_URL
  const win32 = loadWin32(log)
  const store = new SettingsStore({ file: paths.configPath, log })
  const settings = (): AppSettings => store.get()
  const locale = (): Locale => resolveLocale(settings().locale, app.getLocale())
  const autostart = createAutostart(app, { isPackaged: app.isPackaged, execPath: process.execPath })
  const appInfo: AppInfo = {
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
    platform: process.platform,
    arch: process.arch,
    avx2: win32.hasAvx2(),
    dataDir: paths.dataDir,
    logsDir: paths.logsDir,
    modelsDir: paths.modelsDir,
    bundledEngineDir: paths.bundledEngineDir,
  }
  const engine = new EngineManager({
    dataDir: paths.dataDir,
    bundledEngineDir: paths.bundledEngineDir,
    settings,
    // The kill-on-close job exists only on Windows; elsewhere the spawner runs without it.
    ...(process.platform === 'win32'
      ? {
        contain: (pid: number): void => {
          if (!win32.assignKillOnCloseJob(pid)) log.warn(`could not add engine pid ${pid} to the kill-on-close job`)
        },
      }
      : {}),
    avx2: win32.hasAvx2(),
    log: line => { log.info(line) },
    // Chromium's network stack for downloads: honours the Windows system proxy and the
    // system certificate store, which the Node-global undici fetch ignores — the cause of
    // "fetch failed" reports from machines behind a proxy.
    fetch: (input, init) => net.fetch(input instanceof URL ? input.href : input, init),
  })

  let windows: AppWindows | undefined
  let sessionController: SessionController | undefined
  let hotkey: HotkeyController | undefined
  let quitting = false

  app.on('second-instance', () => { windows?.openSettings() })
  app.on('before-quit', (event) => {
    if (quitting) return
    log.info('app exiting: tear down the session and the engine first')
    // Tear the engine down first; a second quit call ends the process for real.
    event.preventDefault()
    quitting = true
    windows?.markQuitting()
    hotkey?.unregister()
    sessionController?.dispose()
    void withTimeout(engine.dispose(), QUIT_GRACE_MS).then(() => { return logger.close() }).then(() => { app.quit() })
  })

  void app.whenReady().then(() => {
    try {
      bootstrap(devRendererUrl, log)
    } catch (error) {
      log.error('startup failed', error)
      dialog.showErrorBox('RapidSpeech failed to start', error instanceof Error ? error.message : String(error))
      app.quit()
    }
  })

  /** Everything that needs a ready app: windows, tray, hotkey, sessions, IPC. */
  function bootstrap(devRendererUrl: string | undefined, log: Logger): void {
    installPermissionHandlers(devRendererUrl)
    windows = new AppWindows({
      preload: join(__dirname, '../preload/index.js'),
      rendererUrl: devRendererUrl,
      log: line => { log.warn(line) },
    })

    const trayHost = createTrayHost({
      tray: new Tray(loadTrayIcon(trayIconPath(paths.resourcesDir, 'idle'))),
      menu: Menu,
      image: nativeImage,
    })
    const tray = new TrayController({ host: trayHost, resourcesDir: paths.resourcesDir, locale })
    tray.setOpenAtLogin(settings().openAtLogin, autostart.available)
    hotkey = new HotkeyController({
      shortcuts: globalShortcut,
      isKeyDown: vk => win32.getAsyncKeyState(vk),
      onPress: () => { void sessionController?.handleHotkeyPress() },
    })
    sessionController = new SessionController({
      settings,
      engine,
      recorder: { send: command => windows?.sendToOverlay(IPC_EVENTS.recorderCommand, command) ?? false },
      overlay: {
        show: () => { windows?.showOverlay() },
        hide: ms => { windows?.hideOverlay(ms) },
      },
      hotkey,
      // Escape cancels a recording in every trigger mode; hold mode watches it in its
      // release poll, toggle and manual sessions get this dedicated watcher.
      isEscapeDown: () => win32.getAsyncKeyState(VK_ESCAPE),
      inject: (text, anchor, insert) => insertText(text, anchor, insert, {
        win32,
        clipboard,
        sleep,
        warn: line => { log.warn(line) },
      }),
      foregroundWindow: () => win32.getForegroundWindow(),
      supportedPlatform: process.platform === 'win32' && process.arch === 'x64',
      log: line => { log.info(line) },
    })

    const trayActions: Record<TrayAction, () => void> = {
      start: () => { void sessionController?.start('manual') },
      stop: () => { void sessionController?.stop() },
      // The menu has only just closed; give the previous window a moment to regain the focus.
      reinsert: () => { void sleep(TRAY_ACTION_SETTLE_MS).then(() => sessionController?.reinsert()) },
      settings: () => { windows?.openSettings() },
      openAtLogin: () => {
        const next = !settings().openAtLogin
        if (autostart.setOpenAtLogin(next)) store.update({ openAtLogin: next })
      },
      quit: () => { app.quit() },
    }
    trayHost.onClick(() => { windows?.openSettings() })
    trayHost.onAction(id => { trayActions[id as TrayAction]?.() })

    engine.subscribe(() => {
      const state = engine.state
      tray.setEngine(state)
      windows?.broadcast(IPC_EVENTS.engineState, state)
    })
    sessionController.subscribe(snapshot => {
      tray.setSession(snapshot)
      tray.setTranscript(sessionController?.lastTranscript)
      windows?.broadcast(IPC_EVENTS.sessionState, snapshot)
    })
    // Every committed change re-registers the hotkey, informs the engine, syncs autostart, and may prewarm.
    const effects: SettingsEffectDeps = {
      registerHotkey: (accelerator, triggerMode) => {
        const validation = hotkey?.register(accelerator, triggerMode) ?? { valid: false, issue: 'conflict' }
        tray.setHotkey(accelerator, validation.valid)
        if (!validation.valid) log.warn(`hotkey ${accelerator} is unusable`, validation)
        return validation
      },
      notifyHotkeyConflict: (accelerator) => {
        notify(locale(), 'notice.hotkeyConflict.title', 'notice.hotkeyConflict.body', { hotkey: accelerator })
      },
      engineSettingsChanged: () => { engine.settingsChanged() },
      syncOpenAtLogin: (value) => { autostart.setOpenAtLogin(value) },
      prewarm: () => { void engine.prepare() },
    }
    store.subscribe((next, previous) => {
      windows?.broadcast(IPC_EVENTS.settingsChanged, next)
      applySettingsEffects(effects, next, previous)
      if (next.locale !== previous.locale) tray.refresh()
    })
    tray.setEngine(engine.state)
    // The initial apply registers the hotkey and prewarms when the settings ask for it.
    applySettingsEffects(effects, settings(), undefined)
    tray.setTranscript(undefined)

    if (!win32.hasAvx2()) {
      // Without AVX2 the engine refuses to spawn; the failed state keeps the tray red.
      void engine.prepare()
      notify(locale(), 'app.name', 'engine.unsupportedCpu')
    }
    if (settings().openAtLogin && autostart.available && autostart.getOpenAtLogin() === false) {
      // Windows may have dropped the entry; put it back.
      autostart.setOpenAtLogin(true)
    }

    registerIpc(ipcMain, {
      store,
      engine,
      session: sessionController,
      hotkey,
      autostart,
      appInfo,
      openExternal: async url => { await shell.openExternal(url) },
      openPath: async path => {
        // shell.openPath reports a failure through its resolved string rather than a rejection.
        const error = await shell.openPath(path)
        if (error !== '') throw new Error(error)
      },
    }, sender => isTrustedSender(sender, devRendererUrl))

    const hidden = process.argv.includes(HIDDEN_ARG)
    if (!settings().wizardDone || (!hidden && !settings().startHidden)) windows.openSettings()
  }
}

void main()
