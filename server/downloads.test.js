import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { sendRelease } from './downloads.js'

function releaseFiles(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trigger-downloads-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  async function get(name, range, method = 'GET') {
    const data = []
    const res = new Writable({
      write(chunk, encoding, callback) {
        data.push(chunk)
        callback()
      },
    })
    res.writeHead = (status, headers) => {
      Object.assign(res, { status, headers })
      return res
    }
    if (!sendRelease(name, dir, { method, headers: { range } }, res)) return null
    await finished(res)
    return { status: res.status, headers: res.headers, body: Buffer.concat(data).toString() }
  }
  return { dir, get }
}

test('the Seeker page only embeds a bundled video and links to the MP4 in source builds', async (t) => {
  const { dir, get } = releaseFiles(t)
  copyFileSync(new URL('../public/seeker.html', import.meta.url), join(dir, 'seeker.html'))
  copyFileSync(new URL('../public/demo.html', import.meta.url), join(dir, 'demo.html'))
  for (const route of ['/seeker', '/seeker.html', '/demo', '/demo/', '/demo.html']) {
    const page = await get(route)
    assert.equal(page?.status, 200)
    assert.doesNotMatch(page.body, /<video\b/)
    assert.match(page.body, /<a [^>]*href="\/Trigger-Demo\.mp4"/)
  }
  const redirect = await get('/Trigger-Demo.mp4')
  assert.equal(redirect.status, 302)
  assert.equal(
    redirect.headers.Location,
    'https://github.com/EchoWebLV/trigger-seeker/releases/download/v1.12.0/Trigger-Demo.mp4',
  )
  writeFileSync(join(dir, 'Trigger-Demo.mp4'), 'example')
  const page = await get('/seeker')
  assert.match(page.body, /<source src="\/Trigger-Demo\.mp4"/)
  assert.match(page.body, /<track [^>]*src="\/demo\.vtt"/)
  assert.equal((await get('/seeker', '', 'HEAD')).body, '')
})

test('APK download and video seeking support exact sizes, bounded ranges and a release fallback', async (t) => {
  const { dir, get } = releaseFiles(t)
  const apk = '/Pings-Seeker.apk',
    film = '/Trigger-Demo.mp4'
  assert.equal(await get('/other.apk'), null)
  assert.equal((await get(apk)).status, 302)
  const old = '/Trigger-Seeker.apk'
  assert.equal((await get(old)).headers.Location, (await get(apk)).headers.Location)
  assert.match((await get(apk)).headers.Location, /Pings-Seeker\.apk$/)
  writeFileSync(join(dir, apk), 'example')
  writeFileSync(join(dir, film), '0123456789')
  const download = await get(apk)
  assert.equal(download.body, 'example')
  assert.equal((await get(old)).body, download.body)
  assert.match(download.headers['Content-Disposition'], /Pings-Seeker\.apk/)
  assert.equal((await get(old, 'bytes=0-2')).body, 'exa')
  assert.equal(download.headers['Content-Type'], 'application/vnd.android.package-archive')
  assert.equal((await get(apk, '', 'HEAD')).body, '')
  assert.equal((await get(apk, '', 'POST')).status, 405)
  const partial = await get(film, 'bytes=3-5')
  assert.equal(partial.body, '345')
  assert.equal(partial.status, 206)
  assert.equal(partial.headers['Content-Range'], 'bytes 3-5/10')
  assert.equal((await get(film, 'bytes=-3')).body, '789')
  assert.equal((await get(film, 'bytes=8-')).body, '89')
  assert.equal((await get(film, 'bytes=10-13')).status, 416)
})
