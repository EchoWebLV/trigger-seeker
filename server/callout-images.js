import { createHash } from 'node:crypto'
import sharp from 'sharp'

// Only recognized Pump image paths seen in a validated post can be fetched.
// A browser supplies a digest, never an upstream URL, header or wallet value.
const profile =
  /^https:\/\/socialimages\.pump\.fun\/profile-images\/(?:[A-Za-z0-9-]{32,44}\/[a-zA-Z0-9_-]{8,80}|pumpatar\/[0-9]{1,3}\/[A-Za-z0-9_~+-]{1,230}\.webp)$/
const ipfs = /^https:\/\/pump\.mypinata\.cloud\/ipfs\/(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,80})$/
const maxBytes = 1572864

async function thumbnail(response) {
  if (
    !response.ok ||
    +response.headers.get('content-length') > maxBytes ||
    !/^image\/(?:jpeg|png|webp|gif)(?:;|$)/i.test(response.headers.get('content-type') || '')
  )
    throw Error('Unsupported picture')
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > maxBytes) throw Error('Large picture')
    chunks.push(chunk)
  }
  const input = Buffer.concat(chunks)
  const magic = input.subarray(0, 12).toString('hex')
  if (!/^(?:ffd8ff|89504e470d0a1a0a|474946383[79]61|52494646[0-9a-f]{8}57454250)/.test(magic))
    throw Error('Invalid picture')
  return sharp(input, { limitInputPixels: 12000000, failOn: 'error' })
    .rotate()
    .resize(88, 88, { fit: 'cover' })
    .webp({ quality: 79 })
    .toBuffer()
}

export function createCalloutImages({ request = fetch, now = Date.now } = {}) {
  const known = new Map(),
    pending = new Map(),
    jobs = []
  let active = 0
  function register(url) {
    if (typeof url !== 'string' || url.length > 350 || (!profile.test(url) && !ipfs.test(url))) return
    const id = createHash('sha256').update(url).digest('hex')
    const entry = known.get(id) || { url }
    known.delete(id)
    while (known.size >= 600) known.delete(known.keys().next().value)
    entry.until = now() + 180000
    known.set(id, entry)
    return '/api/callout-images/' + id
  }
  async function load(entry) {
    const controller = new AbortController()
    try {
      const data = await thumbnail(
        await request(entry.url, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]),
          redirect: 'error',
          credentials: 'omit',
        }),
      )
      entry.bytes = data
      entry.retry = now() + 3600000
      return data
    } catch {
      entry.bytes = null
      entry.retry = now() + 45000
      return null
    } finally {
      controller.abort()
    }
  }
  function next() {
    while (active < 6 && jobs.length) {
      const { id, entry, resolve } = jobs.shift()
      active++
      load(entry)
        .then(resolve)
        .finally(() => {
          pending.delete(id)
          active--
          next()
        })
    }
  }
  function get(id) {
    const entry = known.get(id)
    if (!entry || entry.until <= now()) return null
    if (entry.retry > now()) return entry.bytes
    if (pending.has(id)) return pending.get(id)
    if (jobs.length >= 64) return null
    const work = new Promise((resolve) => jobs.push({ id, entry, resolve }))
    pending.set(id, work)
    next()
    return work
  }
  return { register, get }
}
