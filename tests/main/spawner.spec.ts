/** Production spawner: real child processes, output capture, exit recording, and bounded termination. */
import { describe, expect, it } from 'vitest'
import { createNodeSpawner, type EngineSpawnOptions } from '../../src/main/engine/spawner.js'
import { FAKE_SERVER, until } from './engine-fixtures.js'

const options: EngineSpawnOptions = { cwd: process.cwd(), maxLogBytes: 1024, graceMs: 2000 }

const exited = (done: Promise<unknown>): Promise<void> => { return done.then(() => undefined) }

describe('createNodeSpawner', () => {
  it('records the pid, the exit, and the interleaved output', async () => {
    const handle = createNodeSpawner({ now: () => 1234 }).spawn([process.execPath, '-e', `
      process.stdout.write('out\\n')
      process.stderr.write('err\\n')
      process.exit(7)
    `], options)
    expect(typeof handle.pid).toBe('number')
    expect(await exited(handle.done))
    expect(await handle.done).toEqual({ exitCode: 7, signal: null, at: 1234 })
    expect(handle.failure()).toBeUndefined()
    expect(handle.output.read()).toBe('out\nerr\n')
  })

  it('reports a missing binary as a spawn failure instead of rejecting', async () => {
    const handle = createNodeSpawner().spawn(['/definitely/not/here/rs-server'], options)
    expect(handle.pid).toBeUndefined()
    expect(await exited(handle.done))
    expect(await handle.done).toMatchObject({ exitCode: null, signal: null })
    expect(handle.failure()?.message).toMatch(/ENOENT|not found|no such/i)
  })

  it('rejects an empty argv', () => {
    expect(() => createNodeSpawner().spawn([], options)).toThrow('must name the binary')
  })

  it('terminates a running process and waits for it', async () => {
    const handle = createNodeSpawner().spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], options)
    await handle.terminate()
    expect(await handle.done).toBeDefined()
    expect(handle.pid).toBeDefined()
    expect(() => { process.kill(handle.pid!, 0) }).toThrow()
    // Terminating twice is harmless.
    await handle.terminate()
  })

  it('escalates to SIGKILL when the process ignores the polite request', async () => {
    const script = `
      process.stderr.write('ready\\n')
      process.on('SIGTERM', () => { process.stderr.write('ignored\\n') })
      setInterval(() => {}, 1000)
    `
    if (process.platform === 'win32') {
      // Windows kill() is TerminateProcess: the handler never gets to ignore anything and
      // there is no SIGKILL escalation to observe; the process simply dies.
      const handle = createNodeSpawner().spawn([process.execPath, '-e', script], { ...options, graceMs: 300 })
      await until(() => handle.output.read().includes('ready'))
      await handle.terminate()
      expect(await exited(handle.done))
      expect(handle.output.read()).not.toContain('ignored')
      return
    }
    const handle = createNodeSpawner().spawn([process.execPath, '-e', script], { ...options, graceMs: 300 })
    // The handler must be installed before the signal arrives.
    await until(() => handle.output.read().includes('ready'))
    await handle.terminate()
    expect(await exited(handle.done))
    expect(handle.output.read()).toContain('ignored')
  })

  it('offers the child to the containment hook before it can exit', () => {
    const seen: number[] = []
    const handle = createNodeSpawner({ contain: pid => { seen.push(pid) } })
      .spawn([process.execPath, '-e', ''], options)
    expect(seen).toEqual([handle.pid])
  })

  it('survives a throwing containment hook and layers extra environment variables', async () => {
    const handle = createNodeSpawner({ contain: () => { throw new Error('job unavailable') } }).spawn(
      [process.execPath, '-e', 'process.stdout.write(process.env.RAPIDSPEECH_TEST_VALUE ?? "")'],
      { ...options, env: { RAPIDSPEECH_TEST_VALUE: 'inherited' } },
    )
    expect(await exited(handle.done))
    expect(handle.output.read()).toBe('inherited')
  })

  it('captures the fake engine server output and terminates it', async () => {
    const handle = createNodeSpawner().spawn([process.execPath, FAKE_SERVER, '--port', '0'], options)
    await until(() => handle.output.read().includes('rs-server listening on'))
    await handle.terminate()
    expect(handle.output.read()).toMatch(/rs-server listening on \d+/)
  })
})
