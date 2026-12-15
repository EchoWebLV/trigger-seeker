const railwayOrigin = 'https://trigger-production-5dc72541.up.railway.app'

export function allowedOrigin({ host, origin }, env = process.env) {
  // Native clients do not send an Origin header.
  if (origin === undefined) return true

  // Keep the two production sites same-origin even though they share a service.
  if (host === 'pings.trade' || origin === 'https://pings.trade')
    return (
      host === 'pings.trade' &&
      origin === 'https://pings.trade' &&
      env.RAILWAY_PUBLIC_DOMAIN === 'pings.trade' &&
      env.PUBLIC_ORIGIN === railwayOrigin
    )
  if (env.PUBLIC_ORIGIN === railwayOrigin) return origin === railwayOrigin && origin === 'https://' + host

  if (env.PUBLIC_ORIGIN) return origin === env.PUBLIC_ORIGIN
  return origin === 'http://' + host || origin === 'https://' + host
}
