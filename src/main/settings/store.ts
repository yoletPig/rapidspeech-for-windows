/** Settings persistence: zod-validated JSON with atomic writes and corrupt-file recovery. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseSettings, parseSettingsPatch, type AppSettings } from '../../shared/settings.js'
import type { Logger } from '../log.js'

/** Settings whose change the engine has to hear about. */
const ENGINE_KEYS: readonly (keyof AppSettings)[] = ['modelId', 'threads', 'extraServerArgs', 'idleTimeoutMs']

export interface SettingsStoreOptions {
  readonly file: string
  readonly log?: Pick<Logger, 'info' | 'warn'> | undefined
  /** Clock stamping the backup of an unusable file. */
  readonly now?: (() => number) | undefined
}

export type SettingsListener = (settings: AppSettings, previous: AppSettings) => void

/**
 * Owns `config.json`: the in-memory copy is always a fully validated `AppSettings`,
 * and the file on disk is only ever replaced whole, through a renamed temp file.
 */
export class SettingsStore {
  private readonly file: string
  private readonly log: Pick<Logger, 'info' | 'warn'> | undefined
  private readonly now: () => number
  private readonly listeners = new Set<SettingsListener>()
  private value: AppSettings
  private recoveredFlag = false

  constructor(options: SettingsStoreOptions) {
    this.file = options.file
    this.log = options.log
    this.now = options.now ?? Date.now
    this.value = this.load()
  }

  /** The current settings. */
  get(): AppSettings {
    return this.value
  }

  /** Whether an unusable config file was moved aside and replaced by defaults. */
  get recovered(): boolean {
    return this.recoveredFlag
  }

  /**
   * Register a listener notified after every committed change.
   * @param listener - receives the new and the previous settings.
   * @returns a function that unsubscribes.
   */
  subscribe(listener: SettingsListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Merge a partial update and persist it.
   * @param patch - untrusted patch; unknown keys are dropped and invalid values are rejected.
   * @returns the committed settings.
   * @throws a ZodError naming the offending keys; nothing is written or notified then.
   */
  update(patch: unknown): AppSettings {
    // The patch carries only the keys the caller sent; everything else keeps its value.
    const clean = parseSettingsPatch(patch)
    const previous = this.value
    const next = parseSettings({ ...previous, ...clean })
    this.write(next)
    this.value = next
    for (const listener of [...this.listeners]) listener(next, previous)
    return next
  }

  /** Read the file, or replace an unusable one with defaults after moving it aside. */
  private load(): AppSettings {
    if (!existsSync(this.file)) {
      const defaults = parseSettings({})
      this.persist(defaults)
      return defaults
    }
    let parsed: unknown
    let settings: AppSettings
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      settings = parseSettings(parsed)
    } catch (error) {
      const backup = `${this.file}.bak-${new Date(this.now()).toISOString().replace(/[:.]/g, '-')}`
      this.log?.warn(`Settings file is unusable (${error instanceof Error ? error.message : String(error)}); moved to ${backup}`)
      try {
        renameSync(this.file, backup)
      } catch (renameError) {
        this.log?.warn(`Could not move the unusable settings file aside: ${renameError instanceof Error ? renameError.message : String(renameError)}`)
      }
      this.recoveredFlag = true
      const defaults = parseSettings({})
      this.persist(defaults)
      return defaults
    }
    return settings
  }

  private persist(settings: AppSettings): void {
    try {
      this.write(settings)
    } catch (error) {
      this.log?.warn(`Could not write the settings file: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Write to a sibling temp file and rename it over the target, so a crash never leaves a half-written config. */
  private write(settings: AppSettings): void {
    const temp = `${this.file}.tmp-${process.pid}`
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(temp, JSON.stringify(settings, null, 2))
    renameSync(temp, this.file)
  }
}

/** Calls that apply the consequences of a settings change. */
export interface SettingsEffectDeps {
  /** Re-registers the global hotkey and reports whether it is live. */
  readonly registerHotkey: (accelerator: string, triggerMode: AppSettings['triggerMode']) => { valid: boolean; issue?: string | undefined }
  /** Shows the notification that guides the user to another hotkey. */
  readonly notifyHotkeyConflict: (accelerator: string) => void
  readonly engineSettingsChanged: () => void
  readonly syncOpenAtLogin: (openAtLogin: boolean) => void
  readonly prewarm: () => void
}

/**
 * Apply what follows a settings change: hotkey, engine, autostart, and prewarm.
 * @param deps - the calls that carry out the effects.
 * @param next - the new settings.
 * @param previous - the settings before the change; undefined for the initial apply at startup.
 */
export function applySettingsEffects(
  deps: SettingsEffectDeps, next: AppSettings, previous: AppSettings | undefined,
): void {
  const changed = (key: keyof AppSettings): boolean => previous === undefined || previous[key] !== next[key]
  if (changed('hotkey') || changed('triggerMode')) {
    const validation = deps.registerHotkey(next.hotkey, next.triggerMode)
    if (!validation.valid && validation.issue === 'conflict') deps.notifyHotkeyConflict(next.hotkey)
  }
  if (previous !== undefined && ENGINE_KEYS.some(key => previous[key] !== next[key])) deps.engineSettingsChanged()
  if (changed('openAtLogin')) deps.syncOpenAtLogin(next.openAtLogin)
  if (next.prewarm && (previous === undefined || !previous.prewarm)) deps.prewarm()
}
