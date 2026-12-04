/** Process spawner behind a structural interface, so the engine lifecycle never touches child_process directly. */
import { spawn, type ChildProcess } from 'node:child_process'
import type { EngineExit } from '../../shared/engine.js'
import { RingLog } from './ringLog.js'

export interface EngineSpawnOptions {
  /** Working directory; the engine resolves its shared libraries next to the binary. */
  readonly cwd: string
  /** Extra environment variables layered over the current process environment. */
  readonly env?: Readonly<Record<string, string>> | undefined
  /** Bound of the retained stdout/stderr tail. */
  readonly maxLogBytes: number
  /** Grace period between a polite termination request and a forced kill. */
  readonly graceMs: number
}

export interface EngineHandle {
  /** OS process id; undefined when the process never started. */
  readonly pid: number | undefined
  /** Settles with the exit once the process is gone; never rejects. */
  readonly done: Promise<EngineExit>
  /** The spawn failure when the process never started; undefined once it has a real exit. */
  failure(): Error | undefined
  /** Stops the process and waits, within the grace period, until it is gone. */
  terminate(): Promise<void>
  /** Newest stdout/stderr bytes. */
  readonly output: RingLog
}

export interface EngineSpawner {
  spawn(argv: readonly string[], options: EngineSpawnOptions): EngineHandle
}

export interface NodeSpawnerOptions {
  /**
   * Called with the child's pid right after spawn. On win32 this assigns the
   * child to a kill-on-close Job Object, so a crashed app never leaves rs-server behind.
   */
  readonly contain?: ((pid: number) => void) | undefined
  /** Injectable clock stamping the exit. */
  readonly now?: (() => number) | undefined
}

/**
 * Build the production spawner over `child_process.spawn`.
 * @param options - containment hook and clock injection.
 * @returns a spawner that owns exactly one child process per call.
 */
export function createNodeSpawner(options: NodeSpawnerOptions = {}): EngineSpawner {
  const now = options.now ?? Date.now
  return {
    spawn(argv, spawnOptions) {
      const binary = argv[0]
      if (binary === undefined) throw new Error('Engine argv must name the binary to run')
      // An argv array with no shell: nothing the user configured can be re-interpreted by a command interpreter.
      const child: ChildProcess = spawn(binary, argv.slice(1), {
        cwd: spawnOptions.cwd,
        env: { ...process.env, ...spawnOptions.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      })
      const output = new RingLog(spawnOptions.maxLogBytes)
      child.stdout?.on('data', (chunk: Buffer) => { output.write(chunk) })
      child.stderr?.on('data', (chunk: Buffer) => { output.write(chunk) })
      child.stdout?.on('error', () => undefined)
      child.stderr?.on('error', () => undefined)

      let settled = false
      let spawnError: Error | undefined
      let exit: EngineExit | undefined
      const done = new Promise<EngineExit>((resolve) => {
        // spawn() reports a missing or unusable binary asynchronously, through 'error'.
        child.once('error', (error) => {
          // Once a pid exists the process did start; a later error (a failed kill) still ends in 'close'.
          if (settled || child.pid !== undefined) return
          settled = true
          spawnError = error
          exit = { exitCode: null, signal: null, at: now() }
          resolve(exit)
        })
        child.once('close', (exitCode, signal) => {
          if (settled) return
          settled = true
          exit = { exitCode, signal: signal ?? null, at: now() }
          resolve(exit)
        })
      })

      if (child.pid !== undefined) {
        // Assignment must happen before the child can exit, so it is synchronous with spawn.
        try {
          options.contain?.(child.pid)
        } catch {
          // Containment is best effort: a failed assignment never blocks the engine itself.
        }
      }

      const waitGone = async (ms: number): Promise<boolean> => {
        if (settled) return true
        return await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => { resolve(settled) }, ms)
          void done.then(() => { clearTimeout(timer); resolve(true) })
        })
      }

      return {
        pid: child.pid,
        done,
        output,
        failure: () => spawnError,
        terminate: async () => {
          if (settled) return
          // SIGTERM maps to TerminateProcess on Windows and to a catchable signal elsewhere.
          try { child.kill() } catch { /* already gone */ }
          if (!await waitGone(spawnOptions.graceMs)) {
            try { child.kill('SIGKILL') } catch { /* already gone */ }
            await waitGone(spawnOptions.graceMs)
          }
        },
      }
    },
  }
}
