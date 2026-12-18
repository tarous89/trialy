// A least-recently-used cache with a byte budget and a maximum age. Every in-process
// cache of the Platform is one of these (section 4: each has a budget and an eviction rule).
export class ByteCache<V> {
  private entries = new Map<string, { value: V; bytes: number; at: number }>()
  private used = 0
  constructor(private budgetBytes: number, private maxAgeMs = Infinity, private now: () => number = Date.now) {}

  get(key: string): V | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (this.now() - entry.at > this.maxAgeMs) { this.delete(key); return undefined }
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key: string, value: V, bytes: number): void {
    this.delete(key)
    if (bytes > this.budgetBytes) return
    this.entries.set(key, { value, bytes, at: this.now() })
    this.used += bytes
    for (const oldest of this.entries.keys()) {
      if (this.used <= this.budgetBytes) break
      this.delete(oldest)
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.used -= entry.bytes
  }

  get bytes(): number { return this.used }
  get size(): number { return this.entries.size }
}
