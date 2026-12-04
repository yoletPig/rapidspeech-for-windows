/** Optimistic settings edits over the `settings:changed` broadcast. */
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings, type SettingsPatch } from '../../src/shared/settings.js'
import { SettingsStore, type SettingsApi } from '../../src/renderer/src/settingsStore.js'

/** A patch the fake main process holds until the test releases it. */
interface Held {
  readonly patch: SettingsPatch
  resolve(settings: AppSettings): void
  reject(error: unknown): void
}

function fakeMain(initial: AppSettings = DEFAULT_SETTINGS): {
  readonly api: SettingsApi
  readonly held: Held[]
  readonly current: () => AppSettings
} {
  let settings = initial
  const held: Held[] = []
  const api: SettingsApi = {
    get: async () => settings,
    set: patch => new Promise<AppSettings>((resolve, reject) => {
      held.push({ patch, resolve, reject })
    }),
  }
  return { api, held, current: () => settings }
}

/** Let every pending promise callback run before continuing. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

describe('SettingsStore', () => {
  it('starts unloaded and loads once asked', async () => {
    const main = fakeMain()
    const store = new SettingsStore(main.api)
    expect(store.getSnapshot()).toEqual({ settings: undefined, loaded: false, saving: false, error: undefined })
    await store.load()
    expect(store.getSnapshot()).toEqual({ settings: DEFAULT_SETTINGS, loaded: true, saving: false, error: undefined })
  })

  it('surfaces a failed load and recovers on retry', async () => {
    let attempts = 0
    const api: SettingsApi = {
      get: async () => { attempts += 1; if (attempts === 1) throw new Error('offline'); return DEFAULT_SETTINGS },
      set: async () => DEFAULT_SETTINGS,
    }
    const store = new SettingsStore(api)
    expect(await store.load()).toBe(false)
    expect(store.getSnapshot().error).toBe('offline')
    expect(await store.load()).toBe(true)
    expect(store.getSnapshot().error).toBeUndefined()
  })

  it('applies an edit at once and keeps it while the request is in flight', async () => {
    const main = fakeMain()
    const store = new SettingsStore(main.api)
    await store.load()
    const saving = store.update({ sounds: 'subtle' })
    expect(store.getSnapshot().settings?.sounds).toBe('subtle')
    expect(store.getSnapshot().saving).toBe(true)
    await settle()
    expect(main.held).toHaveLength(1)
    expect(main.held[0]?.patch).toEqual({ sounds: 'subtle' })
    main.held[0]?.resolve({ ...DEFAULT_SETTINGS, sounds: 'subtle' })
    expect(await saving).toBe(true)
    expect(store.getSnapshot()).toEqual({ settings: { ...DEFAULT_SETTINGS, sounds: 'subtle' }, loaded: true, saving: false, error: undefined })
  })

  it('rolls a rejected edit back and reports why', async () => {
    const main = fakeMain()
    const store = new SettingsStore(main.api)
    await store.load()
    const saving = store.update({ maxDurationSeconds: 9999 })
    expect(store.getSnapshot().settings?.maxDurationSeconds).toBe(9999)
    await settle()
    main.held[0]?.reject(new Error('maxDurationSeconds: too large'))
    expect(await saving).toBe(false)
    expect(store.getSnapshot().settings?.maxDurationSeconds).toBe(DEFAULT_SETTINGS.maxDurationSeconds)
    expect(store.getSnapshot().error).toBe('maxDurationSeconds: too large')
    store.clearError()
    expect(store.getSnapshot().error).toBeUndefined()
  })

  it('treats the broadcast as the source of truth, including changes made elsewhere', async () => {
    const main = fakeMain()
    const store = new SettingsStore(main.api)
    await store.load()
    store.accept({ ...DEFAULT_SETTINGS, hotkey: 'CommandOrControl+Shift+D' })
    expect(store.getSnapshot().settings?.hotkey).toBe('CommandOrControl+Shift+D')
  })

  it('lets a broadcast that arrives before the reply confirm the edit without flicker', async () => {
    const main = fakeMain()
    const store = new SettingsStore(main.api)
    await store.load()
    const seen: Array<number | undefined> = []
    const unsubscribe = store.subscribe(() => { seen.push(store.getSnapshot().settings?.keepWarmSeconds) })
    const saving = store.update({ keepWarmSeconds: 30 })
    await settle()
    main.held[0]?.resolve({ ...DEFAULT_SETTINGS, keepWarmSeconds: 30 })
    await saving
    unsubscribe()
    // The optimistic value, the confirmed value, and nothing in between.
    expect(seen).toEqual([30, 30, 30])
  })

  it('keeps a newer edit to the same key when an older request settles first', async () => {
    const main = fakeMain()
    const store = new SettingsStore(main.api)
    await store.load()
    const first = store.update({ prewarm: true })
    const second = store.update({ prewarm: false })
    await settle()
    expect(main.held.map(request => request.patch)).toEqual([{ prewarm: true }, { prewarm: false }])
    main.held[0]?.resolve({ ...DEFAULT_SETTINGS, prewarm: true })
    expect(await first).toBe(true)
    // The older reply must not flash the intermediate value.
    expect(store.getSnapshot().settings?.prewarm).toBe(false)
    expect(store.getSnapshot().saving).toBe(true)
    main.held[1]?.resolve({ ...DEFAULT_SETTINGS, prewarm: false })
    expect(await second).toBe(true)
    expect(store.getSnapshot().settings?.prewarm).toBe(false)
    expect(store.getSnapshot().saving).toBe(false)
  })

  it('does not let an older reply overwrite another key edited meanwhile', async () => {
    const main = fakeMain()
    const store = new SettingsStore(main.api)
    await store.load()
    const threads = store.update({ threads: 8 })
    const warm = store.update({ keepWarmSeconds: 10 })
    await settle()
    // The first reply predates the second edit, so it still carries the old warm-up value.
    main.held[0]?.resolve({ ...DEFAULT_SETTINGS, threads: 8 })
    await threads
    expect(store.getSnapshot().settings?.threads).toBe(8)
    expect(store.getSnapshot().settings?.keepWarmSeconds).toBe(10)
    main.held[1]?.resolve({ ...DEFAULT_SETTINGS, threads: 8, keepWarmSeconds: 10 })
    await warm
    expect(store.getSnapshot().settings).toEqual({ ...DEFAULT_SETTINGS, threads: 8, keepWarmSeconds: 10 })
  })

  it('resolves an empty edit without calling the main process', async () => {
    const main = fakeMain()
    const store = new SettingsStore(main.api)
    expect(await store.update({})).toBe(true)
    expect(main.held).toHaveLength(0)
    expect(store.getSnapshot().saving).toBe(false)
  })

  it('notifies subscribers once per change and stops after unsubscribing', async () => {
    const main = fakeMain()
    const store = new SettingsStore(main.api)
    let notified = 0
    const unsubscribe = store.subscribe(() => { notified += 1 })
    await store.load()
    expect(notified).toBe(1)
    unsubscribe()
    store.accept(DEFAULT_SETTINGS)
    expect(notified).toBe(1)
  })
})
