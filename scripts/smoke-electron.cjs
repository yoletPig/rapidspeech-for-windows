// Smoke test: load every built renderer page in Electron with its real preload, check that it
// boots (bridge exposed, React mounted, no console errors), and capture a screenshot.
// Usage: electron scripts/smoke-electron.cjs --no-sandbox [--build <dir>] [--out <dir>]
// Development aid for Linux and WSLg; the Windows build is verified by CI and by hand.
const { app, BrowserWindow, ipcMain } = require('electron')
const { mkdirSync, writeFileSync } = require('node:fs')
const { dirname, resolve } = require('node:path')

const root = resolve(dirname(__filename), '..')
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? resolve(args[index + 1]) : fallback
}
const outDir = option('--out', resolve(root, 'out/smoke'))
// Directory holding the electron-vite build to inspect.
const buildDir = option('--build', resolve(root, 'out'))
// Hidden windows still render under software compositing; hardware paths hang under WSLg.
app.disableHardwareAcceleration()
app.setPath('userData', resolve(outDir, 'user-data'))

// Mirrors src/shared/ipc.ts; a missing entry shows up as "No handler registered" below.
const INVOKE_CHANNELS = [
  'settings:get', 'settings:set', 'app:info', 'app:open-path', 'app:set-open-at-login', 'app:wizard-done',
  'hotkey:validate', 'session:start', 'session:stop', 'session:cancel', 'recording:started',
  'recording:result', 'overlay:ready', 'inject:test', 'engine:status', 'engine:logs', 'engine:restart',
  'models:list', 'models:download', 'models:cancel', 'models:delete', 'models:select',
]

const settings = {
  hotkey: 'CommandOrControl+Alt+R', triggerMode: 'hold', maxDurationSeconds: 60, modelId: 'xasr-q8_0',
  inputDeviceId: '', echoCancellation: true, noiseSuppression: true, keepWarmSeconds: 0, insertMode: 'paste',
  restoreClipboard: true, clipboardRestoreDelayMs: 500, pasteShortcut: 'ctrlV', stripControlTokens: true,
  threads: 4, idleTimeoutMs: 300000, prewarm: false, extraServerArgs: [], openAtLogin: false,
  startHidden: true, sounds: 'off', locale: 'zh-CN', wizardDone: true,
}
const replies = {
  'settings:get': () => settings,
  'settings:set': (patch) => ({ ...settings, ...patch }),
  'app:info': () => ({
    version: '0.0.0-smoke', electron: process.versions.electron, chrome: process.versions.chrome,
    node: process.versions.node, platform: process.platform, arch: process.arch, avx2: true,
    dataDir: outDir, logsDir: outDir, modelsDir: outDir, bundledEngineDir: outDir,
  }),
  'engine:status': () => ({
    state: { phase: 'standby', since: 0 }, binaryPath: undefined, binaryOrigin: 'missing',
    upstreamCommit: undefined, modelId: 'xasr-q8_0', modelPath: '', pid: undefined, port: undefined,
    lastExit: undefined, avx2: true,
  }),
  'engine:logs': () => ({ tail: '(smoke)' }),
  'models:list': () => [{
    id: 'xasr-q8_0', displayName: 'X-ASR (q8_0, 178 MB)', fileName: 'xasr-q8_0.gguf', bytes: 178311424,
    sha256: 'd3308e7f', sources: [{ origin: 'https://www.modelscope.cn', url: 'https://example.invalid/x.gguf' }],
    languages: ['auto', 'zh', 'en'], state: 'absent', active: true,
  }],
  'hotkey:validate': () => ({ valid: true }),
  'session:start': () => ({ ok: true, sessionId: 1 }),
  'inject:test': () => ({ kind: 'inserted', code: 'inserted', chars: 4 }),
}
const calls = []
for (const channel of INVOKE_CHANNELS) {
  ipcMain.handle(channel, (_event, payload) => {
    calls.push(channel)
    const reply = replies[channel]
    return reply === undefined ? undefined : reply(payload)
  })
}

// `RS_SMOKE_PAGES=settings` narrows or reorders the run while debugging a single page.
const PAGES = (process.env.RS_SMOKE_PAGES ?? 'overlay,settings').split(',')
const report = { buildDir, pages: {}, ok: true }
// Windows are destroyed only after every page was checked: tearing one down right before the
// next load races the new navigation under software compositing (ERR_FAILED).
const windows = []
const sleep = (ms) => new Promise((resolveSleep) => { setTimeout(resolveSleep, ms) })

// The download pipeline funnels through net.fetch whose Response body is streamed with
// `for await`; verify that mechanism in the real Electron main process.
async function checkNetFetchStreaming() {
  const { net } = require('electron')
  const { createServer } = require('node:http')
  const problems = []
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-length': '4096' })
    response.end(Buffer.alloc(4096, 7))
  })
  await new Promise((resolveListen) => { server.listen(0, '127.0.0.1', resolveListen) })
  try {
    const port = server.address().port
    const response = await net.fetch(`http://127.0.0.1:${port}/bytes`)
    if (!response.ok) problems.push(`net.fetch status ${response.status}`)
    let total = 0
    for await (const chunk of response.body) total += chunk.length
    if (total !== 4096) problems.push(`net.fetch streamed ${total} of 4096 bytes`)
  } catch (error) {
    problems.push(`net.fetch streaming failed: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    server.close()
  }
  report.netFetchStreaming = { problems }
  if (problems.length > 0) report.ok = false
}

async function check(entry) {
  const problems = []
  const window = new BrowserWindow({
    width: entry === 'overlay' ? 360 : 900, height: entry === 'overlay' ? 88 : 640, show: false,
    frame: entry !== 'overlay', transparent: entry === 'overlay',
    webPreferences: { preload: resolve(buildDir, 'preload/index.js'), sandbox: true, contextIsolation: true },
  })
  window.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2 && !message.includes('Electron Security Warning')) problems.push(`console.${level === 2 ? 'warn' : 'error'}: ${message}`)
  })
  window.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame) problems.push(`did-fail-load ${code} ${description}: ${url}`)
  })
  window.webContents.on('preload-error', (_event, preloadPath, error) => { problems.push(`preload-error ${preloadPath}: ${error}`) })
  window.webContents.on('render-process-gone', (_event, details) => { problems.push(`render-process-gone: ${details.reason}`) })
  try {
    await window.loadFile(resolve(buildDir, `renderer/${entry}/index.html`))
    await sleep(1200)
    const facts = await window.webContents.executeJavaScript(`({
      hasBridge: typeof window.rapidspeech?.invoke === 'function' && typeof window.rapidspeech?.on === 'function',
      rootChildren: document.getElementById('root')?.childElementCount ?? -1,
      text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 160),
    })`)
    if (!facts.hasBridge) problems.push('window.rapidspeech is missing')
    if (facts.rootChildren <= 0) problems.push('#root has no children')
    const image = await window.webContents.capturePage()
    mkdirSync(outDir, { recursive: true })
    const screenshot = resolve(outDir, `${entry}.png`)
    writeFileSync(screenshot, image.toPNG())
    if (image.isEmpty()) problems.push('screenshot is empty')
    report.pages[entry] = { ...facts, problems, screenshot, size: image.getSize() }
  } catch (error) {
    problems.push(`load failed: ${error instanceof Error ? error.message : String(error)}`)
    report.pages[entry] = { problems }
  } finally {
    windows.push(window)
    await sleep(250)
  }
  if (problems.length > 0) report.ok = false
}

// Watchdog: never leave a hung compositor running.
const watchdog = setTimeout(() => {
  report.ok = false
  report.pages.timeout = { problems: ['smoke test exceeded 60 s'] }
  console.log(JSON.stringify(report, null, 2))
  app.exit(2)
}, 60_000)

app.whenReady().then(async () => {
  for (const page of PAGES) await check(page)
  await checkNetFetchStreaming()
  for (const window of windows) window.destroy()
  clearTimeout(watchdog)
  report.calls = [...new Set(calls)]
  console.log(JSON.stringify(report, null, 2))
  app.exit(report.ok ? 0 : 1)
}).catch((error) => {
  clearTimeout(watchdog)
  console.error(error instanceof Error ? error.stack : String(error))
  app.exit(1)
})
