/** Small rotating file logger with an in-memory tail; no third-party logger. */
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

/** Size at which the current log file is rotated. */
export const LOG_MAX_BYTES = 2 * 1024 * 1024
/** Files kept after rotation: the current one plus two older generations. */
export const LOG_KEEP_FILES = 3
/** Lines kept in memory for the diagnostics view. */
export const LOG_TAIL_LINES = 200

export interface Logger {
  debug(message: string, detail?: unknown): void
  info(message: string, detail?: unknown): void
  warn(message: string, detail?: unknown): void
  error(message: string, detail?: unknown): void
  /** A logger whose lines are tagged with `scope`. */
  scoped(scope: string): Logger
  /** Newest last. */
  tail(maxLines?: number): string[]
  /** Stop accepting writes; earlier ones are already on disk, since writes are synchronous. */
  close(): Promise<void>
}

export interface LoggerOptions {
  readonly file: string
  readonly maxBytes?: number | undefined
  readonly keep?: number | undefined
  readonly tailLines?: number | undefined
}

/** Current size of a file, or zero when it does not exist. */
function sizeOf(file: string): number {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

function describe(detail: unknown): string {
  if (detail === undefined) return ''
  if (detail instanceof Error) return ` ${detail.stack ?? detail.message}`
  try {
    return ` ${JSON.stringify(detail)}`
  } catch {
    return ` ${String(detail)}`
  }
}

/** Logger that writes every line to one file. */
class FileLogger implements Logger {
  private readonly file: string
  private readonly maxBytes: number
  private readonly keep: number
  private readonly capacity: number
  private readonly lines: string[] = []
  private size: number | undefined
  private directoryReady = false
  private closed = false

  constructor(options: LoggerOptions) {
    this.file = options.file
    this.maxBytes = options.maxBytes ?? LOG_MAX_BYTES
    this.keep = Math.max(1, options.keep ?? LOG_KEEP_FILES)
    this.capacity = options.tailLines ?? LOG_TAIL_LINES
  }

  debug(message: string, detail?: unknown): void { this.write('debug', message, detail) }
  info(message: string, detail?: unknown): void { this.write('info', message, detail) }
  warn(message: string, detail?: unknown): void { this.write('warn', message, detail) }
  error(message: string, detail?: unknown): void { this.write('error', message, detail) }

  scoped(scope: string): Logger {
    return new ScopedLogger(this, scope)
  }

  tail(maxLines: number = this.capacity): string[] {
    return this.lines.slice(-Math.max(0, maxLines))
  }

  async close(): Promise<void> {
    this.closed = true
  }

  /** Append one line; logging must never take the app down, so every failure is swallowed. */
  private write(level: LogLevel, message: string, detail: unknown): void {
    if (this.closed) return
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}${describe(detail)}\n`
    this.lines.push(line.trimEnd())
    if (this.lines.length > this.capacity) this.lines.splice(0, this.lines.length - this.capacity)
    try {
      const bytes = Buffer.byteLength(line)
      this.size ??= sizeOf(this.file)
      if (this.size > 0 && this.size + bytes > this.maxBytes) this.rotate()
      if (!this.directoryReady) {
        mkdirSync(dirname(this.file), { recursive: true })
        this.directoryReady = true
      }
      appendFileSync(this.file, line)
      this.size += bytes
    } catch {
      // The disk may be full or read-only; the in-memory tail still holds the line.
      this.size = undefined
    }
  }

  /** Shift `log` → `log.1` → `log.2`, dropping the oldest generation. */
  private rotate(): void {
    for (let generation = this.keep - 1; generation >= 1; generation--) {
      const from = generation === 1 ? this.file : `${this.file}.${generation - 1}`
      const to = `${this.file}.${generation}`
      rmSync(to, { force: true })
      if (sizeOf(from) > 0) renameSync(from, to)
    }
    this.size = 0
  }
}

/** Tags every line with a scope while delegating storage to a parent logger. */
class ScopedLogger implements Logger {
  constructor(private readonly parent: FileLogger, private readonly scope: string) {}

  debug(message: string, detail?: unknown): void { this.parent.debug(`[${this.scope}] ${message}`, detail) }
  info(message: string, detail?: unknown): void { this.parent.info(`[${this.scope}] ${message}`, detail) }
  warn(message: string, detail?: unknown): void { this.parent.warn(`[${this.scope}] ${message}`, detail) }
  error(message: string, detail?: unknown): void { this.parent.error(`[${this.scope}] ${message}`, detail) }
  scoped(scope: string): Logger { return new ScopedLogger(this.parent, `${this.scope}.${scope}`) }
  tail(maxLines?: number): string[] { return this.parent.tail(maxLines) }
  close(): Promise<void> { return this.parent.close() }
}

/**
 * Build the application logger.
 * @param options - log file and rotation limits; every limit defaults to the shipped value.
 * @returns a logger writing plain-text lines, rotating at about 2 MB and keeping three files.
 */
export function createLogger(options: LoggerOptions): Logger {
  return new FileLogger(options)
}
