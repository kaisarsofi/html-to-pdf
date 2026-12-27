/** A small cache with a total cost limit: the entries used longest ago leave first. */
export type Lru<K, V> = {
  get(key: K): V | undefined;
  /** Stores the value, unless it alone costs more than the whole cache may hold. */
  set(key: K, value: V, cost?: number): void;
  readonly size: number;
};

export function createLru<K, V>(maxCost: number): Lru<K, V> {
  const entries = new Map<K, { value: V; cost: number }>();
  let total = 0;
  const remove = (key: K) => {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    total -= entry.cost;
  };
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      // A Map iterates in insertion order, so re-inserting marks the entry as the newest.
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value, cost = 1) {
      remove(key);
      if (cost > maxCost) return;
      entries.set(key, { value, cost });
      total += cost;
      for (const oldest of entries.keys()) {
        if (total <= maxCost) break;
        remove(oldest);
      }
    },
    get size() {
      return entries.size;
    },
  };
}
