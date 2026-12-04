/** Application windows: the frameless overlay above the taskbar, and the settings window. */
import { BrowserWindow, screen } from 'electron'
import type { Rectangle } from 'electron'
import type { EventChannel } from '../../shared/ipc.js'
import { isTrustedSender } from '../ipc.js'

export const OVERLAY_WIDTH = 360
export const OVERLAY_HEIGHT = 88
/** Gap between the overlay's bottom edge and the top of the taskbar. */
const OVERLAY_BOTTOM_GAP = 16
const SETTINGS_WIDTH = 920
const SETTINGS_HEIGHT = 640
export const SETTINGS_MIN_WIDTH = 760
export const SETTINGS_MIN_HEIGHT = 560

export interface WindowsOptions {
  /** Absolute path of the single preload script both windows load. */
  readonly preload: string
  /** Dev-server base URL; undefined loads the built renderer files. */
  readonly rendererUrl: string | undefined
  readonly log?: ((line: string) => void) | undefined
}

/**
 * Load one renderer entry into a window.
 * @param window - destination window.
 * @param entry - `overlay` or `settings`.
 * @param rendererUrl - dev-server base URL; the built files are loaded when it is unset.
 * @param onError - receives the description of a failed load, which otherwise would surface only as an unhandled rejection.
 * @returns nothing.
 */
export function loadPage(
  window: BrowserWindow,
  entry: string,
  rendererUrl: string | undefined = process.env.ELECTRON_RENDERER_URL,
  onError?: ((message: string) => void) | undefined,
): void {
  const report = (error: unknown): void => { onError?.(`Loading the ${entry} page failed: ${error instanceof Error ? error.message : String(error)}`) }
  if (rendererUrl !== undefined && rendererUrl !== '') {
    window.loadURL(`${rendererUrl}/${entry}/index.html`).catch(report)
  } else {
    window.loadFile(`${__dirname}/../renderer/${entry}/index.html`).catch(report)
  }
}

/**
 * Place the overlay horizontally centred, just above a display's taskbar.
 * @param workArea - usable rectangle of the display.
 * @param width - overlay width.
 * @param height - overlay height.
 * @returns the window bounds.
 */
export function overlayBounds(workArea: Rectangle, width: number = OVERLAY_WIDTH, height: number = OVERLAY_HEIGHT): Rectangle {
  return {
    width,
    height,
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + workArea.height - height - OVERLAY_BOTTOM_GAP,
  }
}

/** Owns the overlay and the settings window; nothing here ever takes the keyboard focus away from the user's app. */
export class AppWindows {
  private readonly options: WindowsOptions
  private overlayWindow: BrowserWindow
  private settingsWindow: BrowserWindow | undefined
  /** True once the overlay's page finished loading, i.e. once it can receive commands. */
  private overlayLoaded = false
  private hideTimer: ReturnType<typeof setTimeout> | undefined
  private quitting = false

  constructor(options: WindowsOptions) {
    this.options = options
    this.overlayWindow = this.createOverlay()
  }

  /**
   * The overlay window, created hidden so its renderer is warm before the first session.
   * @returns the overlay window; check `isDestroyed()` after `destroy()`.
   */
  get overlay(): BrowserWindow {
    return this.overlayWindow
  }

  /**
   * The settings window.
   * @returns the window, or undefined until it has been opened once.
   */
  get settings(): BrowserWindow | undefined {
    return this.settingsWindow
  }

  /**
   * Show the overlay on the display that has the mouse, without activating it.
   * @returns nothing; a destroyed overlay is ignored.
   */
  showOverlay(): void {
    clearTimeout(this.hideTimer)
    this.hideTimer = undefined
    const window = this.overlayWindow
    if (window.isDestroyed()) return
    // The overlay follows the user: centred above the taskbar of the screen they are working on.
    const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    window.setBounds(overlayBounds(workArea))
    // Never show() or focus(): the target application must keep the focus for the paste that follows.
    if (!window.isVisible()) window.showInactive()
  }

  /**
   * Hide the overlay after a delay, so a result stays readable.
   * @param delayMs - zero or negative hides at once.
   * @returns nothing.
   */
  hideOverlay(delayMs: number): void {
    clearTimeout(this.hideTimer)
    this.hideTimer = undefined
    if (delayMs <= 0) {
      this.hideNow()
      return
    }
    this.hideTimer = setTimeout(() => {
      this.hideTimer = undefined
      this.hideNow()
    }, delayMs)
  }

  /**
   * Create the settings window, or bring the existing one back.
   * @returns the visible settings window.
   */
  openSettings(): BrowserWindow {
    let window = this.settingsWindow
    if (window === undefined || window.isDestroyed()) {
      window = this.createSettings()
      this.settingsWindow = window
    }
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    return window
  }

  /**
   * Let the settings window close for real; without this, closing merely hides it to keep the tray app alive.
   * @returns nothing.
   */
  markQuitting(): void {
    this.quitting = true
  }

  /**
   * Send a message to the overlay's renderer.
   * @param channel - event channel of the contract.
   * @param payload - event payload of the contract.
   * @returns false when no loaded overlay can take it.
   */
  sendToOverlay(channel: EventChannel, payload: unknown): boolean {
    const window = this.overlayWindow
    if (window.isDestroyed() || !this.overlayLoaded) return false
    window.webContents.send(channel, payload)
    return true
  }

  /**
   * Send a message to every live window.
   * @param channel - event channel of the contract.
   * @param payload - event payload of the contract.
   * @returns nothing.
   */
  broadcast(channel: EventChannel, payload: unknown): void {
    for (const window of [this.overlayWindow, this.settingsWindow]) {
      if (window !== undefined && !window.isDestroyed()) window.webContents.send(channel, payload)
    }
  }

  /**
   * Destroy every window.
   * @returns nothing.
   */
  destroy(): void {
    clearTimeout(this.hideTimer)
    this.hideTimer = undefined
    this.overlayWindow.destroy()
    this.settingsWindow?.destroy()
    this.settingsWindow = undefined
  }

  private hideNow(): void {
    if (!this.overlayWindow.isDestroyed()) this.overlayWindow.hide()
  }

  private createOverlay(): BrowserWindow {
    const window = new BrowserWindow({
      width: OVERLAY_WIDTH,
      height: OVERLAY_HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      webPreferences: {
        preload: this.options.preload,
        sandbox: true,
        contextIsolation: true,
        // Timers and audio level metering must keep running while the window is hidden.
        backgroundThrottling: false,
      },
    })
    // Above every normal window, including full-screen ones on the same display.
    window.setAlwaysOnTop(true, 'screen-saver')
    window.webContents.on('did-finish-load', () => { this.overlayLoaded = true })
    window.webContents.on('did-start-loading', () => { this.overlayLoaded = false })
    this.harden(window)
    loadPage(window, 'overlay', this.options.rendererUrl, this.options.log)
    return window
  }

  private createSettings(): BrowserWindow {
    const window = new BrowserWindow({
      width: SETTINGS_WIDTH,
      height: SETTINGS_HEIGHT,
      minWidth: SETTINGS_MIN_WIDTH,
      minHeight: SETTINGS_MIN_HEIGHT,
      show: false,
      title: 'RapidSpeech',
      autoHideMenuBar: true,
      webPreferences: {
        preload: this.options.preload,
        sandbox: true,
        contextIsolation: true,
      },
    })
    // A tray app outlives its window: closing hides it, unless the app itself is quitting.
    window.on('close', (event) => {
      if (this.quitting) return
      event.preventDefault()
      window.hide()
    })
    this.harden(window)
    loadPage(window, 'settings', this.options.rendererUrl, this.options.log)
    return window
  }

  /** Our preload exposes IPC to whatever page loads, so only our own pages may ever load. */
  private harden(window: BrowserWindow): void {
    const trusted = (url: string): boolean => isTrustedSender({ frameUrl: url }, this.options.rendererUrl)
    window.webContents.on('will-navigate', (event, url) => {
      if (!trusted(url)) event.preventDefault()
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  }
}
