const DELETED = Symbol("deleted");

/**
 * A copy-on-write Map: a shared base plus a private delta, so deriving a snapshot that changes a
 * few records costs the delta, not the whole board. `fork` compacts a parent whose delta has grown
 * past ~8·sqrt(n) (same contents, so other holders are unaffected), keeping each fork cheap and
 * the occasional full copy amortized.
 */
export class LayeredMap<K, V> implements Map<K, V> {
  #base: Map<K, V>;
  #delta: Map<K, V | typeof DELETED>;
  #size: number;
  /** True once a write changed this map's contents. */
  dirty = false;

  private constructor(base: Map<K, V>, delta: Map<K, V | typeof DELETED>, size: number) {
    this.#base = base;
    this.#delta = delta;
    this.#size = size;
  }

  /** A writable copy of `map` that shares its storage. */
  static fork<K, V>(map: Map<K, V>): LayeredMap<K, V> {
    if (!(map instanceof LayeredMap)) return new LayeredMap(map, new Map(), map.size);
    const parent = map as LayeredMap<K, V>;
    if (parent.#delta.size > 64 + 8 * Math.sqrt(parent.#base.size)) {
      parent.#base = new Map(parent);
      parent.#delta = new Map();
    }
    return new LayeredMap(parent.#base, new Map(parent.#delta), parent.#size);
  }

  get size(): number {
    return this.#size;
  }

  get(key: K): V | undefined {
    const value = this.#delta.get(key);
    if (value === DELETED) return undefined;
    return value !== undefined || this.#delta.has(key) ? value : this.#base.get(key);
  }

  has(key: K): boolean {
    const value = this.#delta.get(key);
    if (value !== undefined) return value !== DELETED;
    return this.#delta.has(key) || this.#base.has(key);
  }

  set(key: K, value: V): this {
    if (!this.has(key)) this.#size++;
    this.#delta.set(key, value);
    this.dirty = true;
    return this;
  }

  delete(key: K): boolean {
    if (!this.has(key)) return false;
    if (this.#base.has(key)) this.#delta.set(key, DELETED);
    else this.#delta.delete(key);
    this.#size--;
    this.dirty = true;
    return true;
  }

  clear(): void {
    this.#base = new Map();
    this.#delta = new Map();
    this.#size = 0;
    this.dirty = true;
  }

  *entries(): MapIterator<[K, V]> {
    for (const entry of this.#base) if (!this.#delta.has(entry[0])) yield entry;
    for (const [key, value] of this.#delta) if (value !== DELETED) yield [key, value];
  }

  *keys(): MapIterator<K> {
    for (const [key] of this.entries()) yield key;
  }

  *values(): MapIterator<V> {
    for (const [, value] of this.entries()) yield value;
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.entries();
  }

  forEach(callback: (value: V, key: K, map: Map<K, V>) => void, thisArg?: unknown): void {
    for (const [key, value] of this.entries()) callback.call(thisArg, value, key, this);
  }

  readonly [Symbol.toStringTag] = "Map";
}
