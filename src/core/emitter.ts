export type ZSUnsubscribe = () => void;

/** Small, allocation-conscious typed event emitter. */
export class ZSEmitter<Events extends object> {
  private readonly _listeners = new Map<keyof Events, Set<(payload: never) => void>>();

  on<K extends keyof Events>(type: K, listener: (payload: Events[K]) => void): ZSUnsubscribe {
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(listener as (payload: never) => void);
    return () => {
      set?.delete(listener as (payload: never) => void);
    };
  }

  emit<K extends keyof Events>(type: K, payload: Events[K]): void {
    const set = this._listeners.get(type);
    if (!set || set.size === 0) return;
    for (const listener of set) {
      try {
        (listener as (value: Events[K]) => void)(payload);
      } catch (error) {
        console.error('[ZSjs] event listener error:', error);
      }
    }
  }

  clear(): void {
    this._listeners.clear();
  }
}
