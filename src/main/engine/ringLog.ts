/** Bounded byte ring buffer: keeps the newest stdout/stderr bytes for engine diagnostics. */

/**
 * Fixed-capacity FIFO of bytes. Once full, the oldest bytes are dropped, so the
 * retained content is always the newest `maxBytes` of whatever was written.
 */
export class RingLog {
  private readonly buffer: Buffer
  /** Index of the oldest retained byte. */
  private head = 0
  private length = 0
  private droppedBytes = 0

  constructor(readonly maxBytes: number) {
    this.buffer = Buffer.alloc(maxBytes)
  }

  /** Bytes retained so far; never more than `maxBytes`. */
  get size(): number {
    return this.length
  }

  /** Total bytes discarded to make room for newer ones. */
  get dropped(): number {
    return this.droppedBytes
  }

  /**
   * Append bytes, dropping the oldest ones once the buffer is full.
   * @param chunk - bytes read from a stream.
   */
  write(chunk: Uint8Array): void {
    if (chunk.length === 0) return
    const source = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    // Keep only the tail when a single chunk exceeds the whole buffer.
    const start = source.length > this.maxBytes ? source.length - this.maxBytes : 0
    const bytes = source.length - start
    const tail = (this.head + this.length) % this.maxBytes
    const overflow = Math.max(0, this.length + bytes - this.maxBytes)
    this.head = (this.head + overflow) % this.maxBytes
    this.length = Math.min(this.length + bytes, this.maxBytes)
    // Bytes cut off an oversized chunk count as dropped exactly like the ones pushed out of the ring.
    this.droppedBytes += overflow + start
    const first = Math.min(bytes, this.maxBytes - tail)
    source.copy(this.buffer, tail, start, start + first)
    if (bytes > first) source.copy(this.buffer, 0, start + first, source.length)
  }

  /** Forget everything written so far. */
  clear(): void {
    this.head = 0
    this.length = 0
  }

  /**
   * Decode the retained bytes as UTF-8, oldest first.
   * @returns the text; empty when nothing was written.
   */
  read(): string {
    if (this.length === 0) return ''
    const end = this.head + this.length
    // Decode in one pass so a multi-byte character is never split at the wrap point.
    const bytes = end <= this.maxBytes
      ? this.buffer.subarray(this.head, end)
      : Buffer.concat([this.buffer.subarray(this.head), this.buffer.subarray(0, end - this.maxBytes)])
    const text = bytes.toString('utf8')
    // The cut at the oldest byte can split a multi-byte sequence; hide the stray markers.
    return text.replace(/^\uFFFD+/, '')
  }
}
