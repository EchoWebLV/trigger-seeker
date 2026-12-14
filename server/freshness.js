export function freshSnapshot(at, now) {
  return Number.isSafeInteger(at) && at > 0 && now - at <= 150000 && at <= now + 5000
}

// Raw rows are checked with their own batch. Rows handed to other services
// must still pass both clocks after any asynchronous lookup or simulation.
export function freshQuote(quote, now = Date.now()) {
  return (
    !!quote &&
    !quote.stale &&
    (!Object.hasOwn(quote, 'fetchedAt') || freshSnapshot(quote.fetchedAt, now)) &&
    Number.isFinite(quote.price) &&
    quote.price > 0 &&
    Number.isSafeInteger(quote.updated) &&
    quote.updated > 0 &&
    now - quote.updated < 360000 &&
    quote.updated <= now + 5000
  )
}
