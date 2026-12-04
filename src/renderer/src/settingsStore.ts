/**
 * Settings state for one window. Edits are applied at once (optimistic UI) while the
 * `settings:set` request is in flight; every reply and every `settings:changed`
 * broadcast from the main process replaces the confirmed state, which stays the
 * single source of truth.
 */
import type { AppSettings, SettingsPatch } from '../../shared/settings.js'
import { errorMessage } from './format.js'

/** The two IPC calls the store needs; plain functions keep the store testable in Node. */
export interface SettingsApi {
  readonly get: () => Promise<AppSettings>
  readonly set: (patch: SettingsPatch) => Promise<AppSettings>
}

/** What React and the pages read. */
export interface SettingsSnapshot {
  /** Confirmed settings with any unsaved edit applied; undefined until the first load. */
  readonly settings: AppSettings | undefined
  /** True once the main process has answered a load or a broadcast. */
  readonly loaded: boolean
  /** At least one edit is in flight. */
  readonly saving: boolean
  /** Why the most recent edit was rejected. */
  readonly error: string | undefined
}

interface PendingEdit {
  /** Identifies the `update()` call that installed the entry. */
  readonly ticket: number
  readonly value: unknown
}

const EMPTY: SettingsSnapshot = Object.freeze({ settings: undefined, loaded: false, saving: false, error: undefined })

export class SettingsStore {
  private confirmed: AppSettings | undefined
  /** Optimistic values per key; a later edit of the same key replaces an earlier one. */
  private readonly pending = new Map<keyof AppSettings, PendingEdit>()
  private tickets = 0
  private inFlight = 0
  private error: string | undefined
  private snapshot: SettingsSnapshot = EMPTY
  private readonly listeners = new Set<() => void>()

  constructor(private readonly api: SettingsApi) {}

  /**
   * Subscribe to snapshot changes.
   * @param listener - called after every change.
   * @returns a function that unsubscribes.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Return the current snapshot; the identity is stable until something changes.
   * @returns the snapshot, for `useSyncExternalStore`.
   */
  getSnapshot = (): SettingsSnapshot => this.snapshot

  /**
   * Fetch the settings once; safe to call again after a failure.
   * @returns true when the settings were loaded.
   */
  async load(): Promise<boolean> {
    try {
      const settings = await this.api.get()
      this.confirmed = settings
      this.error = undefined
      this.publish()
      return true
    } catch (error) {
      this.error = errorMessage(error)
      this.publish()
      return false
    }
  }

  /**
   * Adopt settings announced by the main process: a reply to an edit, or the
   * `settings:changed` broadcast. Messages arrive in order, so the newest wins.
   * @param settings - the confirmed state.
   */
  accept(settings: AppSettings): void {
    this.confirmed = settings
    this.publish()
  }

  /**
   * Apply an edit at once, then persist it. A rejected edit is rolled back unless a
   * newer edit to the same key has replaced it meanwhile.
   * @param patch - fields to change.
   * @returns true when the main process accepted the patch.
   */
  async update(patch: SettingsPatch): Promise<boolean> {
    const keys = Object.keys(patch) as (keyof AppSettings)[]
    if (keys.length === 0) return true
    const ticket = ++this.tickets
    for (const key of keys) this.pending.set(key, { ticket, value: patch[key] })
    this.error = undefined
    this.inFlight += 1
    this.publish()
    let saved = false
    try {
      this.accept(await this.api.set(patch))
      saved = true
    } catch (error) {
      this.error = errorMessage(error)
    } finally {
      for (const key of keys) {
        if (this.pending.get(key)?.ticket === ticket) this.pending.delete(key)
      }
      this.inFlight -= 1
      this.publish()
    }
    return saved
  }

  /** Forget the most recent error so its banner goes away. */
  clearError(): void {
    if (this.error === undefined) return
    this.error = undefined
    this.publish()
  }

  private view(): AppSettings | undefined {
    const confirmed = this.confirmed
    if (confirmed === undefined || this.pending.size === 0) return confirmed
    const merged: Record<string, unknown> = { ...confirmed }
    for (const [key, entry] of this.pending) merged[key] = entry.value
    return merged as unknown as AppSettings
  }

  private publish(): void {
    this.snapshot = Object.freeze({
      settings: this.view(),
      loaded: this.confirmed !== undefined,
      saving: this.inFlight > 0,
      error: this.error,
    })
    for (const listener of this.listeners) listener()
  }
}
