import { deflateSync, crc32 } from 'node:zlib'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'

// Pings. The third stroke is a slanted lowercase i. All icons use these
// same coordinates, including the small favicon and the macOS mask.
const lime = '#BDFF36'
const strokes = [
  // Left edge at the baseline, top of stem
  [0.7, 2.7],
  [7.09, 2.7],
  [13.48, 8.6],
]
const baseline = 21.3
const stemWidth = 3.84
const slope = 5.72 / 18.6
const ping = [20.62, 4.27, 2.14]
const circle = ([x, y, r]) => {
  const edge = (offset) => +(x + offset).toFixed(2)
  return `M${edge(-r)},${y}A${r},${r} 0 1 0 ${edge(r)},${y}A${r},${r} 0 1 0 ${edge(-r)},${y}Z`
}
const symbol = strokes
  .map(([x, top]) => {
    const edge = +(x + (baseline - top) * slope).toFixed(2)
    const right = +(x + stemWidth).toFixed(2)
    const topRight = +(edge + stemWidth).toFixed(2)
    return `M${x},${baseline}L${edge},${top}H${topRight}L${right},${baseline}Z`
  })
  .join('')

// Outlined fallback for surfaces without the web font. Shaped with hb-vector
// from @fontsource-variable/inter (Inter Latin, wght 690, ss01,cv11,tnum).
// 2048 units/em to 24px, -0.068em tracking, 10px gap, baseline 21.
// The app header itself uses the actual text. See public/licenses/Inter.txt.
const letters = [
  'M35.596,21L35.596,3.539L42.38,3.539Q44.37,3.539 45.762,4.295Q47.153,5.052 47.884,6.379Q48.614,7.706 48.614,9.424Q48.614,11.148 47.875,12.465Q47.135,13.783 45.724,14.53Q44.314,15.277 42.3,15.277L37.928,15.277L37.928,12.421L41.748,12.421Q42.849,12.421 43.564,12.038Q44.279,11.655 44.627,10.979Q44.974,10.302 44.974,9.424Q44.974,8.534 44.627,7.866Q44.279,7.198 43.561,6.827Q42.843,6.457 41.736,6.457L39.131,6.457L39.131,21L35.596,21Z',
  'M49.428,21L49.428,7.898L52.895,7.898L52.895,21L49.428,21ZM51.161,6.176Q50.374,6.176 49.812,5.649Q49.25,5.123 49.25,4.385Q49.25,3.633 49.812,3.112Q50.374,2.592 51.161,2.592Q51.952,2.592 52.515,3.112Q53.078,3.631 53.078,4.385Q53.078,5.123 52.515,5.65Q51.952,6.176 51.161,6.176Z',
  'M57.744,13.405L57.744,21L54.276,21L54.276,7.898L57.552,7.898L57.606,11.166L57.393,11.166Q57.911,9.521 58.963,8.628Q60.016,7.734 61.669,7.734Q63.03,7.734 64.041,8.325Q65.053,8.916 65.612,10.021Q66.172,11.126 66.172,12.668L66.172,21L62.705,21L62.705,13.265Q62.705,12.035 62.07,11.336Q61.435,10.636 60.314,10.636Q59.566,10.636 58.985,10.964Q58.403,11.291 58.073,11.908Q57.744,12.525 57.744,13.405Z',
  'M73.366,26.18Q71.736,26.18 70.525,25.768Q69.315,25.356 68.554,24.633Q67.792,23.911 67.498,22.982L70.476,22.137Q70.647,22.5 70.993,22.85Q71.338,23.2 71.916,23.424Q72.493,23.649 73.354,23.649Q74.704,23.649 75.482,23.027Q76.26,22.406 76.26,21.094L76.26,18.677L75.988,18.677Q75.753,19.199 75.309,19.69Q74.865,20.181 74.143,20.497Q73.42,20.814 72.351,20.814Q70.872,20.814 69.661,20.118Q68.45,19.423 67.732,18.006Q67.015,16.588 67.015,14.427Q67.015,12.216 67.745,10.728Q68.475,9.24 69.689,8.487Q70.903,7.734 72.361,7.734Q73.473,7.734 74.22,8.108Q74.967,8.481 75.429,9.032Q75.891,9.583 76.132,10.1L76.276,10.1L76.276,7.898L79.691,7.898L79.691,20.906Q79.691,22.672 78.878,23.846Q78.064,25.019 76.637,25.599Q75.211,26.18 73.366,26.18ZM73.424,18.168Q74.338,18.168 74.972,17.721Q75.605,17.274 75.938,16.429Q76.272,15.584 76.272,14.405Q76.272,13.231 75.941,12.36Q75.611,11.489 74.977,11.005Q74.343,10.52 73.424,10.52Q72.494,10.52 71.858,11.021Q71.221,11.522 70.897,12.396Q70.573,13.27 70.573,14.405Q70.573,15.551 70.9,16.398Q71.227,17.246 71.863,17.707Q72.499,18.168 73.424,18.168Z',
  'M86.264,21.257Q84.69,21.257 83.476,20.806Q82.262,20.355 81.493,19.499Q80.725,18.643 80.497,17.433L83.73,16.873Q83.987,17.792 84.635,18.25Q85.282,18.708 86.363,18.708Q87.379,18.708 87.97,18.318Q88.561,17.927 88.561,17.333Q88.561,16.812 88.145,16.48Q87.728,16.149 86.86,15.969L84.606,15.502Q82.715,15.111 81.781,14.183Q80.846,13.256 80.846,11.787Q80.846,10.534 81.531,9.626Q82.216,8.719 83.446,8.227Q84.676,7.734 86.322,7.734Q87.871,7.734 89.001,8.163Q90.131,8.592 90.827,9.371Q91.523,10.151 91.767,11.217L88.688,11.764Q88.48,11.092 87.911,10.661Q87.342,10.231 86.376,10.231Q85.498,10.231 84.905,10.602Q84.313,10.973 84.313,11.579Q84.313,12.079 84.696,12.424Q85.08,12.768 86.014,12.964L88.355,13.433Q90.253,13.818 91.179,14.694Q92.105,15.569 92.105,16.972Q92.105,18.255 91.356,19.219Q90.608,20.183 89.292,20.72Q87.976,21.257 86.264,21.257Z',
].join('')
const check = process.argv[2] === '--check'
function save(file, content) {
  if (!check) return writeFileSync(file, content)
  if (!readFileSync(file).equals(Buffer.from(content)))
    throw Error('Run node scripts/icons.mjs to update ' + file)
}
const glyph = `<path fill="white" d="${symbol}"/><path fill="${lime}" d="${circle(ping)}"/>`
const svg = (width, height, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${body}</svg>\n`
save('public/pings-symbol.svg', svg(24, 24, glyph))
save('public/pings.svg', svg(93, 27, glyph + `<path fill="#F6F6F6" d="${letters}"/>`))

// One mask for the SVG and raster tiles, with room for rounded corners.
const tileScale = 1.82
save(
  'public/mark.svg',
  svg(
    64,
    64,
    `<rect width="64" height="64" rx="14" fill="#080808"/><g transform="translate(32 32) scale(${tileScale}) translate(-12 -12)">${glyph}</g>`,
  ),
)

const shapes = `<path android:fillColor="#FFFFFF" android:pathData="${symbol}" />
    <path android:fillColor="${lime}" android:pathData="${circle(ping)}" />`
function drawable(name, width, height, paths) {
  save(
    'seeker/app/src/main/res/drawable/pings_' + name + '.xml',
    `<!-- Generated by scripts/icons.mjs -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="${width}dp" android:height="${height}dp"
    android:viewportWidth="${width}" android:viewportHeight="${height}">
    ${paths}
</vector>
`,
  )
}
drawable('symbol', 24, 24, shapes)
drawable(
  'wordmark',
  93,
  27,
  shapes +
    `
    <path android:fillColor="#F6F6F6" android:pathData="${letters}" />`,
)
// Fit the artwork inside Android's 66dp adaptive-icon safe zone.
drawable(
  'launcher',
  108,
  108,
  `<group android:translateX="27.6" android:translateY="27.6"
        android:scaleX="2.2" android:scaleY="2.2">
        ${shapes.replaceAll('\n', '\n    ')}
    </group>`,
)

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
  const colors = Buffer.from(lime.slice(1), 'hex')
  const [dotX, dotY, radius] = ping
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let white = 0,
        green = 0,
        inside = 0
      for (let v = 0; v < samples; v++)
        for (let u = 0; u < samples; u++) {
          const px = (x + (u + 0.5) / samples - n / 2) * unit + 32
          const py = (y + (v + 0.5) / samples - n / 2) * unit + 32
          const dx = Math.max(0, Math.abs(px - 32) - 18)
          const dy = Math.max(0, Math.abs(py - 32) - 18)
          if (dx * dx + dy * dy > 196) continue
          inside++
          const sx = (px - 32) / tileScale + 12
          const sy = (py - 32) / tileScale + 12
          if ((sx - dotX) ** 2 + (sy - dotY) ** 2 <= radius ** 2) {
            green++
            continue
          }
          if (sy > baseline) continue
          const baseX = sx - (baseline - sy) * slope
          for (let index = 0; index < strokes.length; index++) {
            const [left, top] = strokes[index]
            if (sy < top || baseX < left || baseX > left + stemWidth) continue
            white++
            break
          }
        }
      const i = y * (4 * n + 1) + 4 * x + 1
      for (let j = 0; j < 3; j++)
        b[i + j] = Math.round(8 + (247 * white + (colors[j] - 8) * green) / (inside || 1))
      b[i + 3] = Math.round((255 * inside) / (samples * samples))
    }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([be(n), be(n), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(b)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
for (const n of [192, 512]) save('public/mark-' + n + '.png', draw(n))
const icon = draw(64)
const head = Buffer.from('00000100010040400000010020000000000016000000', 'hex')
head.writeUInt32LE(icon.length, 14)
save('public/favicon.ico', Buffer.concat([head, icon]))
if (!check && process.argv[2]) {
  const dir = process.argv[2]
  mkdirSync(dir, { recursive: true })
  for (const size of [16, 32, 128, 256, 512])
    for (const multiple of [1, 2])
      writeFileSync(
        dir + '/icon_' + size + 'x' + size + (multiple === 2 ? '@2x' : '') + '.png',
        draw(size * multiple, true),
      )
}
