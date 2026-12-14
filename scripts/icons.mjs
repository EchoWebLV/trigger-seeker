import { deflateSync, crc32 } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'

// Rasterize the same three strokes as public/mark.svg for the launcher and wallets.
function be(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function chunk(type, payload) {
  const d = Buffer.concat([Buffer.from(type), payload])
  return Buffer.concat([be(payload.length), d, be(crc32(d))])
}
function draw(n, mac = false) {
  const b = Buffer.alloc(n * (n * 4 + 1))
  const scale = mac ? 0.83 : 1
  const unit = 64 / (n * scale)
  const samples = n < 128 ? 6 : 3
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let paint = 0,
        inside = 0
      for (let v = 0; v < samples; v++)
        for (let u = 0; u < samples; u++) {
          const px = (x + (u + 0.5) / samples - n / 2) * unit + 32
          const py = (y + (v + 0.5) / samples - n / 2) * unit + 32
          const dx = Math.max(0, Math.abs(px - 32) - 18)
          const dy = Math.max(0, Math.abs(py - 32) - 18)
          if (dx * dx + dy * dy > 196) continue
          inside++
          const offset = px - 5 - (14 * (48 - py)) / 32
          if (py >= 16 && py <= 48 && offset >= 0 && offset <= 40 && offset % 15 < 10) paint++
        }
      const i = y * (4 * n + 1) + 4 * x + 1
      b[i] = b[i + 1] = b[i + 2] = Math.round(8 + (247 * paint) / (inside || 1))
      b[i + 3] = Math.round((255 * inside) / (samples * samples))
    }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([be(n), be(n), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(b)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
for (const n of [192, 512]) writeFileSync('public/mark-' + n + '.png', draw(n))
const icon = draw(64)
const head = Buffer.from('00000100010040400000010020000000000016000000', 'hex')
head.writeUInt32LE(icon.length, 14)
writeFileSync('public/favicon.ico', Buffer.concat([head, icon]))
if (process.argv[2]) {
  const dir = process.argv[2]
  mkdirSync(dir, { recursive: true })
  for (const size of [16, 32, 128, 256, 512])
    for (const multiple of [1, 2])
      writeFileSync(
        dir + '/icon_' + size + 'x' + size + (multiple === 2 ? '@2x' : '') + '.png',
        draw(size * multiple, true),
      )
}
