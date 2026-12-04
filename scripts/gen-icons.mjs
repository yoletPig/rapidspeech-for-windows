// Generates the app icon and the four tray state icons (1x and 2x) as PNG files.
// No image library: shapes are supersampled into an RGBA buffer and deflated by hand.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = (relative) => resolve(root, 'resources', relative)

// ── PNG encoding ─────────────────────────────────────────────────────────────
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buffer) => {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}
const encodePng = (width, height, rgba) => {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter: none
    Buffer.from(rgba.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // color type: RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// ── Shapes in unit coordinates ───────────────────────────────────────────────
const hypot = Math.hypot
const inRoundedRect = (u, v, x0, y0, x1, y1, r) => {
  const qx = Math.abs(u - (x0 + x1) / 2) - (x1 - x0) / 2 + r
  const qy = Math.abs(v - (y0 + y1) / 2) - (y1 - y0) / 2 + r
  return Math.min(Math.max(qx, qy), 0) + hypot(Math.max(qx, 0), Math.max(qy, 0)) - r <= 0
}
const inRing = (u, v, cx, cy, outer, inner, lowerHalfOnly) => {
  const d = hypot(u - cx, v - cy)
  return d >= inner && d <= outer && (!lowerHalfOnly || v >= cy)
}
const inCircle = (u, v, cx, cy, r) => hypot(u - cx, v - cy) <= r

const MIC = (u, v) => inRoundedRect(u, v, 0.38, 0.13, 0.62, 0.58, 0.12) // capsule
  || inRing(u, v, 0.5, 0.50, 0.27, 0.17, true) // cradle
  || inRoundedRect(u, v, 0.455, 0.50, 0.545, 0.80, 0.045) // stem
  || inRoundedRect(u, v, 0.31, 0.80, 0.69, 0.88, 0.04) // base
const ALERT = (u, v) => inRing(u, v, 0.5, 0.5, 0.44, 0.33, false)
  || inRoundedRect(u, v, 0.455, 0.24, 0.545, 0.58, 0.045)
  || inCircle(u, v, 0.5, 0.71, 0.055)

const hex = (value) => [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16)]

/**
 * Render one icon.
 * @param size - pixel width and height.
 * @param layers - bottom-first list of `{ color, test }`; a sample takes the topmost layer whose test passes.
 * @param background - optional `{ color, radius }` plate drawn under every layer.
 */
const render = (size, layers, background) => {
  const rgba = Buffer.alloc(size * size * 4)
  const samples = size <= 64 ? 8 : 4
  const total = samples * samples
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, covered = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size
          const v = (y + (sy + 0.5) / samples) / size
          let color
          for (let index = layers.length - 1; index >= 0 && color === undefined; index--) {
            if (layers[index].test(u, v)) color = layers[index].rgb
          }
          if (color === undefined && background !== undefined && inRoundedRect(u, v, 0, 0, 1, 1, background.radius)) color = background.rgb
          if (color !== undefined) { r += color[0]; g += color[1]; b += color[2]; covered++ }
        }
      }
      const at = (y * size + x) * 4
      if (covered > 0) {
        rgba[at] = Math.round(r / covered); rgba[at + 1] = Math.round(g / covered); rgba[at + 2] = Math.round(b / covered)
      }
      rgba[at + 3] = Math.round((covered / total) * 255)
    }
  }
  return encodePng(size, size, rgba)
}

const write = (file, png) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, png)
  console.log(`${file.slice(root.length + 1)}  ${png.length} bytes`)
}

const layer = (color, test) => ({ rgb: hex(color), test })
const white = layer('#FFFFFF', MIC)

// App icon: blue rounded plate with a white microphone.
write(out('icon.png'), render(256, [white], { rgb: hex('#2563EB'), radius: 0.22 }))

// Tray icons: the glyph alone carries the state, so it reads at 16 px.
const states = {
  idle: [layer('#8A909A', MIC)],
  recording: [white],
  busy: [layer('#F5A524', MIC)],
  error: [layer('#E5484D', ALERT)],
}
for (const [state, layers] of Object.entries(states)) {
  const background = state === 'recording' ? { rgb: hex('#E5484D'), radius: 0.2 } : undefined
  write(out(`tray/${state}.png`), render(16, layers, background))
  write(out(`tray/${state}@2x.png`), render(32, layers, background))
}
