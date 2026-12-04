/** Stand-in rs-server: serves /health and the transcription endpoint with controllable failures. */
import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : fallback
}
const port = Number(option('port', '0'))
const bindDelayMs = Number(option('delay', '0'))
/** Transcript text override, so test binaries can prove which one served. */
const text = option('text', 'fake transcript')
/** Exit this many milliseconds after the first health hit; 0 disables. */
const dieInMs = Number(option('die-in', '0'))
/** Answer the first N transcription requests with the first-run "expected WAV" failure. */
const failFirst = Number(option('fail-first', '0'))
/** With a marker path, only the first process to run fails: later ones start clean, like later runs of a fresh exe. */
const failMarker = option('fail-marker', '')
const firstRun = failFirst > 0 && (failMarker === '' || !existsSync(failMarker))
if (firstRun && failMarker !== '') writeFileSync(failMarker, 'failed')
/** Exit with this code before binding, after writing a line to stderr; 0 disables. */
const crashCode = Number(option('crash', '0'))
/** Exit right when the first transcription arrives, without answering it. */
const dieOnRequest = option('die-on-request', '0') !== '0'
let failures = firstRun ? failFirst : 0
let dying = false

if (crashCode !== 0) {
  process.stderr.write('fake rs-server crashed on purpose\n')
  process.exit(crashCode)
}

const server = createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(200)
    response.end()
    if (dieInMs > 0 && !dying) {
      dying = true
      setTimeout(() => { process.exit(0) }, dieInMs)
    }
    return
  }
  if (request.method === 'POST' && request.url === '/v1/audio/transcriptions') {
    if (dieOnRequest) process.exit(3)
    let size = 0
    request.on('data', (chunk) => { size += chunk.length })
    request.on('end', () => {
      if (failures > 0) {
        failures -= 1
        response.writeHead(500, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'could not decode audio (expected WAV)' } }))
        return
      }
      if (size < 100) {
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: 'empty' }))
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ text }))
    })
    return
  }
  response.writeHead(404)
  response.end()
})

const listen = () => {
  server.listen(port, '127.0.0.1', () => { process.stdout.write(`rs-server listening on ${port}\n`) })
}
if (bindDelayMs > 0) setTimeout(listen, bindDelayMs)
else listen()
