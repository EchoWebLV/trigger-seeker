import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { pipeline } from 'node:stream'
import { join } from 'node:path'

const files = new Map([
  ['/Pings-Seeker.apk', 'application/vnd.android.package-archive'],
  ['/Trigger-Demo.mp4', 'video/mp4'],
])
export function sendRelease(path, root, req, res) {
  const demo = ['/demo', '/demo/', '/demo.html'].includes(path)
  const page = demo || path === '/seeker' || path === '/seeker.html'
  // Previously distributed QR codes and bookmarks keep downloading the current app.
  if (path === '/Trigger-Seeker.apk') path = '/Pings-Seeker.apk'
  const type = files.get(path)
  if (!page && !type) return false
  if (!['HEAD', 'GET'].includes(req.method)) {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return true
  }
  if (page) {
    const file = join(root, demo ? 'demo.html' : 'seeker.html')
    if (!existsSync(file)) return false
    let html = readFileSync(file, 'utf8')
    // Expose the player's ordinary fallback link instead of embedding a cross-origin redirect.
    if (!existsSync(join(root, 'Trigger-Demo.mp4'))) {
      html = html.replace(/<\/?(?:video|source|track)\b[^>]*>/g, '')
    }
    res.writeHead(200, {
      'Content-Type': 'text/html;charset=utf-8',
      'Content-Length': Buffer.byteLength(html),
    })
    res.end(req.method === 'HEAD' ? undefined : html)
    return true
  }
  const file = join(root, path)
  // Source checkouts can link to the published release without bundling binaries.
  if (!existsSync(file)) {
    res
      .writeHead(302, {
        Location: 'https://github.com/EchoWebLV/trigger-seeker/releases/download/v1.12.0' + path,
      })
      .end()
    return true
  }
  const { size } = statSync(file)
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=300' }
  if (path.endsWith('.apk')) headers['Content-Disposition'] = 'attachment; filename="Pings-Seeker.apk"'
  let start = 0,
    end = size - 1
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/)
  if (range && (range[1] || range[2])) {
    if (!range[1]) start = Math.max(0, size - Number(range[2]))
    else {
      start = Number(range[1])
      if (range[2]) end = Math.min(end, Number(range[2]))
    }
    if (start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
      return true
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
  }
  res.writeHead(headers['Content-Range'] ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 })
  if (req.method === 'HEAD') res.end()
  else pipeline(createReadStream(file, { start, end }), res, () => {})
  return true
}
