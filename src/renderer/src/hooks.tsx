/** Data hooks shared by both renderer windows: settings, engine state, session state, app facts, models. */
import {
  createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode,
} from 'react'
import type { AppInfo, EngineInfo, EngineState, ModelEntry } from '../../shared/engine.js'
import type { SessionSnapshot } from '../../shared/session.js'
import { api } from './api.js'
import { errorMessage } from './format.js'
import { SettingsStore, type SettingsSnapshot } from './settingsStore.js'

const StoreContext = createContext<SettingsStore | undefined>(undefined)

/**
 * Makes an existing store available to the hooks below. The overlay uses this because it
 * loads settings itself before telling the main process it is ready.
 * @param props - the store and the children that may read it.
 * @returns a provider element.
 */
export function SettingsStoreProvider({ store, children }: {
  readonly store: SettingsStore
  readonly children: ReactNode
}): JSX.Element {
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>
}

/**
 * Creates a settings store, loads it, and keeps it subscribed to the `settings:changed`
 * broadcast, which stays the source of truth.
 * @param props - children that may read settings.
 * @returns a provider element.
 */
export function SettingsProvider({ children }: { readonly children: ReactNode }): JSX.Element {
  const store = useMemo(() => new SettingsStore({ get: api.getSettings, set: api.setSettings }), [])
  useEffect(() => {
    void store.load()
    return api.onSettingsChanged(settings => { store.accept(settings) })
  }, [store])
  return <SettingsStoreProvider store={store}>{children}</SettingsStoreProvider>
}

/** The settings store of the enclosing provider. */
export function useSettingsStore(): SettingsStore {
  const store = useContext(StoreContext)
  if (store === undefined) throw new Error('useSettings must be used inside a settings provider')
  return store
}

/** Settings with optimistic edits applied; re-renders on every change. */
export function useSettings(): SettingsSnapshot {
  const store = useSettingsStore()
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}

export interface EngineSnapshot {
  /** Latest phase broadcast; undefined until the first event or status reply. */
  readonly state: EngineState | undefined
  /** Full status from `engine:status`: binary, model, pid, port, last exit. */
  readonly info: EngineInfo | undefined
  /** Reload the full status, for example after a phase change. */
  readonly refreshDetails: () => void
}

/** Engine phase from the `engine:state` broadcast, plus details fetched on demand. */
export function useEngineState(): EngineSnapshot {
  const [state, setState] = useState<EngineState | undefined>(undefined)
  const [info, setInfo] = useState<EngineInfo | undefined>(undefined)
  const events = useRefCount()
  const refreshDetails = useCallback((): void => {
    void api.getEngineStatus().then(status => { setInfo(status) }, () => undefined)
  }, [])
  useEffect(() => {
    let alive = true
    // Subscribe first so no broadcast is missed while the initial status is in flight.
    const unsubscribe = api.onEngineState(next => { events.add(); setState(next) })
    const seen = events.get()
    void api.getEngineStatus().then(status => {
      if (!alive) return
      setInfo(status)
      // The snapshot is the newest fact only when no broadcast arrived since it was requested.
      if (events.get() === seen) setState(current => current ?? status.state)
    }, () => undefined)
    return () => { alive = false; unsubscribe() }
  }, [events])
  return useMemo(() => ({ state, info, refreshDetails }), [state, info, refreshDetails])
}

/** Latest session snapshot from the `session:state` broadcast. */
export function useSessionSnapshot(): SessionSnapshot | undefined {
  const [snapshot, setSnapshot] = useState<SessionSnapshot | undefined>(undefined)
  useEffect(() => api.onSessionState(setSnapshot), [])
  return snapshot
}

/** Application facts from `app:info`: versions, platform, folders. */
export function useAppInfo(): AppInfo | undefined {
  const [info, setInfo] = useState<AppInfo | undefined>(undefined)
  useEffect(() => {
    void api.getAppInfo().then(setInfo, () => undefined)
  }, [])
  return info
}

export interface ModelList {
  /** Catalog models with their local state; undefined until loaded. */
  readonly models: ModelEntry[] | undefined
  readonly error: string | undefined
  readonly refresh: () => void
}

/**
 * The model catalog from `models:list`.
 * @param changes - values that should trigger a reload, such as the engine phase.
 * @returns the list, a load error, and a way to force a reload.
 */
export function useModels(changes: readonly unknown[] = []): ModelList {
  const [models, setModels] = useState<ModelEntry[] | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [revision, bump] = useState(0)
  const refresh = useCallback((): void => { bump(value => value + 1) }, [])
  useEffect(() => {
    let alive = true
    void api.listModels().then(list => {
      if (!alive) return
      setModels(list)
      setError(undefined)
    }, failure => {
      if (alive) setError(errorMessage(failure))
    })
    return () => { alive = false }
    // The caller declares which external values invalidate the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, ...changes])
  return useMemo(() => ({ models, error, refresh }), [models, error, refresh])
}

/** A mutable counter for telling whether a broadcast arrived during a request. */
function useRefCount(): { add(): void; get(): number } {
  const counter = useMemo(() => ({ value: 0 }), [])
  return useMemo(() => ({ add: () => { counter.value += 1 }, get: () => counter.value }), [counter])
}
