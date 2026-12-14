// CoinGecko's exact IDs are the only source of tags. Names only locate evidence
// inside the headline. Ambiguous tickers such as LINK or NEAR require capitals.
const names = new Map(
  Object.entries({
    bitcoin: 'BTC',
    btc: 'BTC',
    ethereum: 'ETH',
    ether: 'ETH',
    eth: 'ETH',
    solana: 'SOL',
    sol: 'SOL',
    hyperliquid: 'HYPE',
    jupiter: 'JUP',
    seeker: 'SKR',
    'pump.fun': 'PUMP',
    raydium: 'RAY',
    jito: 'JTO',
    sui: 'SUI',
    dogecoin: 'DOGE',
    xrp: 'XRP',
    chainlink: 'LINK',
    avalanche: 'AVAX',
    zcash: 'ZEC',
    fartcoin: 'FARTCOIN',
    bittensor: 'TAO',
    aave: 'AAVE',
    'near protocol': 'NEAR',
    orca: 'ORCA',
  }),
)
const tickers = new Set(names.values())

// @ is the selected asset. ~ marks other assets so their clauses can be
// excluded even when the provider tagged just one of the coins in the title.
function context(title, symbol) {
  const marked = title
    .replace(/@\w*|~/g, ' ')
    .replace(/[’‘]/g, "'")
    .replace(
      /(?<![\w./$-])\$?(?:near protocol|[a-z]+(?:\.fun)?)(?![\w/-]|\.\w| (?:cash|sv|classic)\b)/gi,
      (word) => {
        const coin = word.replace(/^\$/, '')
        const asset = tickers.has(coin) ? coin : names.get(coin.toLowerCase())
        if (!asset) return word
        return asset === symbol ? '@' : '~'
      },
    )
    .toLowerCase()
    .replace(/@(?: protocol)? \(@\)/g, '@')
    .replace(/(?:@ (?:and|&) ~|~ (?:and|&) @) /g, 'combined @ ')

  if (!marked.includes('~') || !marked.includes('@')) return marked
  return marked
    .split(/[,;] +| (?:and|while|as|but|whereas) /)
    .filter((clause) => clause.includes('@') || !clause.includes('~'))
    .join(' ; ')
}

const denial =
  /\b(?:no|never|not|without|denies|denied|deny|false|retracts?|disputes?|misreported|debunks?|fails?|failed)\b|n't\b/
const possibility =
  /\b(?:may|might|could|can|will|would|should|if|whether|likely|unlikely|rumou?rs?|speculat\w*|predict\w*|expect\w*|forecast\w*|potential|possibly|unconfirmed|alleged\w*|claims?|scenario|poised)\b/
const intent =
  /\b(?:plans?|planned|propos\w*|aims?|eyes|set to|hopes?|price targets?|intend\w*|refus\w*|recommend\w*|advis(?:e[sd]?|ing)|urges?|suggest\w*|to (?:buy|sell|dump|add|purchase|acquire|accumulate))\b/
const security =
  /\b(?:security|hacks?|hackers?|hacked|phishing|breach|exploits?|exploited|malware|scam|theft|flaws?|vulnerabilit(?:y|ies)|data leak|drain(?:ed)?)\b/
const caution =
  /\b(?:but|despite|however|reverses?|reversal|fears?|risks?|concerns?|warnings?|warns|uncertain|stalls?|mixed|flat|unchanged|fade[sd]?)\b/

// Require a direct grammatical link to the coin. In particular, "BTC miner
// shares plunge", "buys BTC options" and "drops lawsuit" are not spot moves.
const trade =
  /\b(buys?|bought|acquires?|acquired|purchases?|purchased|accumulates?|accumulated|sells?|sold|dumps?|dumped|adds?|added|adding) (?:another |over |about )?(?:(\d[\d,.]{0,16}(?:[kmb]| million| billion)?) )?@(?=$|[.,!;]| ;| (?:to|for|from|in|after|at|as|on|and|while|worth|this)\b)/
const bareTrade = /^(?:buy|sell|dump|add|purchase|acquire|accumulate)$/
const traders = /\b(?:whales|holders|investors|traders|funds|firms|companies|institutions|miners|banks) $/
const price =
  /@(?:'s)?(?: price)?(?: is| has)? ([a-z]+)(?: (?:by )?(\d{1,4}(?:\.\d{1,6})?)(?:%| percent\b)|(?=$|[.,!;]| ;| (?:by |to )?[$€£]\d| (?:above|below|past|after|as|on|amid|and|while|then)\b))/g
const rise =
  /\b(?:surges?|surged|jumps?|jumped|soars?|rallies|rallied|climbs?|rose|rises?|gains?|rebounds?|up|recovers?)\b/
const fall =
  /\b(?:drops?|dropped|falls?|fell|plunges?|slides?|tumbles?|crashes?|sinks?|slips?|dips?|down|declines?|retreats?)\b/
const fund = /@ (?:spot )?(?:etfs?|funds?)\b[^@~;]{0,60}\b(inflows?|outflows?)\b/
// Match a complete zero amount, excluding the zeros in $0.5M or $10,000.
const zeroAmount = /(?<![\d.,])(?:0+(?:[.,]0+)?|[.,]0+)(?:[kmbt]|usd)?\b(?![.,]\d)/
const flowChange =
  /\b(?:slows?|eases?|shrinks?|falls?|declines?|weaker|smaller|drop(?:s|ped)?|ends?|vanish\w*|dwindl\w*|zero|negative|halt\w*|stop\w*)\b/
const activity =
  /@(?:'s)? (?:weekly |daily |monthly )?(dex volume|stablecoin transfers|network activity|on-?chain activity|active addresses|transactions|tokenized equity holders) (?:rises?|surges?|jumps?|rebounds?|grows?|(?:hits?|reach(?:es)?) (?:a )?(?:record(?![ -]low)|(?:all-time|monthly|weekly|new) high))\b/

function read(title, symbol) {
  const text = context(title, symbol)
  // Conditions can govern multiple clauses, including those for another coin.
  const full = title.toLowerCase().replace(/’/g, "'")
  const mixed = (why) => ({ symbol, tone: 'Mixed', why })
  if (/\?|^(?:can|could|will|would|should|is|are|has|how|why|when|does|what|where)\b/i.test(title))
    return mixed(`The headline poses a question. The direction for ${symbol} is unclear.`)
  if (title.endsWith('…') || denial.test(full))
    return mixed(`The headline leaves the reported move in ${symbol} unconfirmed.`)
  if (security.test(text))
    return mixed(`The security story gives no clear indication of demand for ${symbol}.`)
  if (possibility.test(full) || intent.test(full))
    return mixed(`The outcome is uncertain, so the effect on ${symbol} remains unclear.`)
  if (caution.test(text))
    return mixed(`The headline contains a caveat or conflicting signals about ${symbol}.`)

  // A second cue can invalidate the first. Growth in outflows, for example,
  // agrees with a price decline even when the publisher calls it a "surge".
  const signals = text.replace(
    /\b(?:exit queue|outflows?|deposits to exchanges) (?:surges?|rises?|climbs?|jumps?)\b/g,
    'outflows',
  )
  const conflict = () => mixed(`The headline gives conflicting signals about ${symbol}.`)
  const up = (why) =>
    fall.test(signals) ||
    /\b(?:loses?|losses|declin\w*|sell\w*|sold|dump\w*|outflows?|weakens?|bearish|below support)\b/.test(
      signals,
    )
      ? conflict()
      : { symbol, tone: 'Bullish', why }
  const down = (why) =>
    rise.test(signals) ||
    /\b(?:buy\w*|bought|acquir\w*|add(?:s|ed|ing)?|purchas\w*|inflows?|recover\w*|bullish|accumulat\w*|above resistance)\b/.test(
      signals,
    )
      ? conflict()
      : { symbol, tone: 'Bearish', why }

  for (const [, verb, pct] of text.matchAll(price)) {
    if (pct && Number(pct) === 0) return conflict()
    const amount = pct ? ' ' + pct + '%' : ''
    if (rise.test(verb)) return up(`The reported price of ${symbol} rose${amount}.`)
    if (fall.test(verb)) return down(`The reported price of ${symbol} fell${amount}.`)
  }
  if (/@(?: price)? (?:breaks?|broke) above resistance\b/.test(text))
    return up(`${symbol} moved above the resistance level in the headline.`)
  if (/@(?: price)? (?:breaks?|broke) below support\b/.test(text))
    return down(`${symbol} fell below the support level in the headline.`)
  if (/@ (?:breaks?|ends?|snaps?) (?:a )?(?:\d+-\w+ )?losing streak\b/.test(text))
    return up(`${symbol} ended a losing streak, a sign of improving momentum.`)

  if (/\bsec approve[sd] (?:the )?(?:first )?(?:spot )?@ (?:spot )?etfs?(?:$|[.,!])/.test(text))
    return up(`ETF approval gives investors a new way to gain exposure to ${symbol}.`)
  const flow = fund.exec(text)
  if (flow) {
    // A zero could describe a fee or another figure in the same headline.
    if (zeroAmount.test(text))
      return mixed(`The fund figures alone leave the direction for ${symbol} unclear.`)
    if (/\b(?:combined|aggregate|joint|together|of months)\b/.test(text))
      return mixed(`The combined fund figures leave the current flow for ${symbol} unclear.`)
    if (flowChange.test(text))
      return mixed(`The headline reports a change in fund flows without a clear trend for ${symbol}.`)
    return flow[1].startsWith('in')
      ? up(`Reported inflows show fresh demand for funds that track ${symbol}.`)
      : down(`Reported outflows show investors pulling money from ${symbol} funds.`)
  }
  const order = trade.exec(text)
  if (order) {
    const [, verb, amount] = order
    // A bare verb can be advice ("analyst says buy BTC"). Require a named
    // group performing the action ("whales buy BTC") before counting it.
    if (bareTrade.test(verb) && !traders.test(text.slice(0, order.index)))
      return mixed(`The headline does not confirm a completed trade in ${symbol}.`)
    if (amount && !/[1-9]/.test(amount)) return conflict()
    const quantity = amount ? amount.replace(/[kmb]$/, (unit) => unit.toUpperCase()) + ' ' : ''
    if (/^(?:sell|sold|dump)/.test(verb))
      return down(`The reported sale of ${quantity}${symbol} points to selling pressure.`)
    if (verb.startsWith('add')) {
      if (amount) return up(`A holder added ${quantity}${symbol} to its balance.`)
    } else return up(`The reported purchase of ${quantity}${symbol} shows buying demand.`)
  }
  if (
    /\b(?:increases?|expands?|boosts?|grows?) @ holdings\b|@ (?:holdings (?:rise|grow)|treasury growth)\b/.test(
      text,
    )
  )
    return up(`The headline reports growing ${symbol} holdings.`)
  if (
    /@ buying streak\b|@ (?:whales|holders) (?:buy|accumulate)(?:$| [\d.,]+ @)|@ spot buyers active\b/.test(
      text,
    )
  )
    return up(`The headline reports buying interest in ${symbol}.`)
  if (/@(?:'s)? hash ?rate (?:has remained below|trails|falls? below) year-ago/.test(text))
    return down(`The ${symbol} hash rate is below last year's level, indicating less mining activity.`)
  if (/@ staking demand (?:drops?|falls?|slows?|declines?)\b/.test(text))
    return down(`Staking demand for ${symbol} is falling.`)
  if (/@ deposits to exchanges (?:climb|rise|surge).*support breaks\b/.test(text))
    return down(`${symbol} deposits to exchanges are rising as the price loses support.`)
  const unwind = /\b(\d+)% of @ longs are gone\b/.exec(text)
  if (unwind && Number(unwind[1]) > 0 && Number(unwind[1]) <= 100)
    return down(`The reported ${unwind[1]}% drop in ${symbol} long positions shows less bullish exposure.`)
  const growth = activity.exec(text)
  if (growth)
    return up(
      `The rise in ${growth[1].replace('dex', 'DEX')} points to growing use of the ${symbol} network.`,
    )
  if (/@ (?:achieves|records|hits) (?:its )?largest ~? ?(?:dex )?volume share\b/.test(text))
    return up(`The share of trading volume tied to ${symbol} reached a new high for the period.`)
  if (/\b(?:completes?|executes?) first (?:live )?(?:tokeni[sz]ed )?(?:product )?trades? on @/.test(text))
    return up(`The first trades reported here show new use of the ${symbol} network.`)

  if (/\b(?:transfers?|transferred|(?:moves?|moved) (?:over )?\$?[\d,]+)\b/.test(text))
    return mixed(`The transfer alone gives no evidence of buying or selling ${symbol}.`)
  if (/\bliquidat\w*\b/.test(text))
    return mixed(`The liquidation figures give no clear direction for ${symbol}.`)
  if (/\b(?:loans?|borrowing|collateral(?:ized)?)\b/.test(text))
    return mixed(`The headline covers borrowing. Its effect on demand for ${symbol} is unclear.`)
  if (/\b(?:upgrades?|devnet|mainnet|testing|testnet|integrates?)\b/.test(text))
    return mixed(`The technical update gives no clear indication of demand for ${symbol}.`)
  if (/\bvolatility\b/.test(text))
    return mixed(`Volatility measures the size of price swings. The direction for ${symbol} remains open.`)
  if (!text.includes('@'))
    return mixed(`The source tags ${symbol}, but the headline describes no specific move for it.`)
  return mixed(`The headline mentions ${symbol} without a clear price move or change in demand.`)
}

export function headlineReads(title, symbols) {
  return symbols.map((symbol) => read(title, symbol))
}
