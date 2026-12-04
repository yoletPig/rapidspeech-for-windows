/** Minimal observable value for `useSyncExternalStore`, for state that arrives from IPC. */
export class Signal<T> {
  private value: T
  private readonly listeners = new Set<() => void>()

  constructor(initial: T) {
    this.value = initial
  }

  /** Read the current value; for `useSyncExternalStore`. */
  get = (): T => this.value

  /**
   * Replace the value and notify subscribers; an unchanged value notifies nobody.
   * @param value - the new value.
   */
  set(value: T): void {
    if (Object.is(value, this.value)) return
    this.value = value
    for (const listener of this.listeners) listener()
  }

  /** Subscribe to changes; for `useSyncExternalStore`. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}
