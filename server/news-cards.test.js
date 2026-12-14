import test from 'node:test'
import assert from 'node:assert/strict'
import { headlineReads } from './news-cards.js'

function check(title, symbol, tone, explanation) {
  const [read] = headlineReads(title, [symbol])
  assert.equal(read.symbol, symbol)
  assert.equal(read.tone, tone, title)
  assert.ok(read.why.includes(symbol), title)
  assert.ok(read.why.length < 125, title)
  assert.doesNotMatch(read.why, /[<>\u2014;:]/)
  if (explanation) assert.match(read.why, explanation, title)
}

test('reads name the asset and explain the reported move, flow or adoption', () => {
  for (const [title, symbol, explanation] of [
    ['Bitcoin (BTC) surges 7% overnight', 'BTC', /price.*7%/i],
    ['$SOL breaks above resistance', 'SOL', /resistance/i],
    ['Dogecoin jumps 8%', 'DOGE', /price/i],
    ['Strive acquires 99 Bitcoin, holdings grow', 'BTC', /purchase of 99 BTC/i],
    ['Firm adds 5,249 SOL to its treasury', 'SOL', /purchas|buy|added/i],
    ['Bitmine increases ETH holdings', 'ETH', /holdings/i],
    ['Strategy extends Bitcoin buying streak', 'BTC', /buy/i],
    ['Spot Ether ETFs record $10M in net inflows', 'ETH', /inflows|money/i],
    ['SEC approves spot Bitcoin ETFs', 'BTC', /funds|ETF/i],
    ['Solana stablecoin transfers hit a monthly high', 'SOL', /activity|transfers/i],
    ['Solana weekly DEX volume rebounds', 'SOL', /volume/i],
    ['Bank completes first live tokenized trades on Solana', 'SOL', /trades/i],
    ['Bitcoin breaks 9-week losing streak', 'BTC', /losing streak/i],
  ])
    check(title, symbol, 'Bullish', explanation)
  for (const [title, symbol, explanation] of [
    ['Ether price plunges 5%', 'ETH', /price/i],
    ['BTC drops below $40,000', 'BTC', /price/i],
    ['Chainlink breaks below support', 'LINK', /support/i],
    ['Whale sells 20,000 XRP', 'XRP', /sale|sold|sell/i],
    ['U.S. Spot Solana ETFs see third consecutive week of net outflows', 'SOL', /outflows|money/i],
    ['Bitcoin hashrate trails year-ago level', 'BTC', /hash rate/i],
    ['Ethereum staking demand falls, exit queue surges', 'ETH', /staking/i],
    ['70% of Near Protocol (NEAR) longs are gone', 'NEAR', /70%.*long/i],
    ['Ether deposits to exchanges climb as support breaks', 'ETH', /deposits/i],
  ])
    check(title, symbol, 'Bearish', explanation)
})

test('asset names and clauses confine the evidence to the market it describes', () => {
  const symbols = ['BTC', 'ETH', 'SOL']
  const result = headlineReads('Bitcoin rallies while Ether falls', symbols)
  assert.deepEqual(
    result.map((row) => row.symbol),
    symbols,
  )
  assert.deepEqual(
    result.map((row) => row.tone),
    ['Bullish', 'Bearish', 'Mixed'],
  )
  assert.deepEqual(headlineReads('Bitcoin rallies', []), [])
  assert.deepEqual(
    headlineReads('Bitcoin and Ether jump 8%', symbols).map((row) => row.tone),
    ['Bullish', 'Bullish', 'Mixed'],
  )
  assert.deepEqual(
    headlineReads('Whale sells 200 ETH and buys 5 BTC', symbols).map((row) => row.tone),
    ['Bullish', 'Bearish', 'Mixed'],
  )
  check('Bitcoin miner buys ETH', 'BTC', 'Mixed')
  check('Bitcoin miner buys ETH', 'ETH', 'Bullish')
  check('Bitcoin Cash rallies', 'BTC', 'Mixed')
  check('Ethereum Classic surges', 'ETH', 'Mixed')
  check('WBTC rises', 'BTC', 'Mixed')
  check('Network link drops in outage', 'LINK', 'Mixed')
  check('A token near highs rallies', 'NEAR', 'Mixed')
  check('someone.eth sells for 10 ETH', 'ETH', 'Mixed')
  check('Fund acquires Bitcoin mining company', 'BTC', 'Mixed')
  check('Surge in ETH implied volatility', 'ETH', 'Mixed')
  check('Bitcoin miner shares plunge 20%', 'BTC', 'Mixed')
  check('Solana protocol deposits fall', 'SOL', 'Mixed')
  check('Solana stablecoin transfers hit a record low', 'SOL', 'Mixed')
  check('If Bitcoin climbs, Ether falls', 'ETH', 'Mixed')
  check('Solana and Bitcoin spot ETFs post net inflows', 'BTC', 'Mixed')
  check('Bitcoin and Ether ETFs post combined net outflows', 'ETH', 'Mixed')
  check('XRP ETF outflows hit $31M, Dogecoin derivatives activity surges', 'DOGE', 'Mixed')
  check('XRP ETF outflows hit $31M, Dogecoin derivatives activity surges', 'XRP', 'Bearish')
})

test('questions, forecasts, denials, ambiguity and conflicting cues stay Mixed', () => {
  for (const title of [
    'Bitcoin surges?',
    'If BTC surges, what happens next',
    'Analyst predicts Bitcoin rallies to $60k',
    'Bitcoin could surge after ETF approval',
    'Rumor says Bitcoin jumps 8%',
    'Company plans to buy 100 BTC',
    'Bitcoin rally expected as firm buys BTC',
    'No evidence company bought Bitcoin',
    'Company isn’t selling BTC',
    'Firm denies it bought BTC',
    'Company buys BTC on false report',
    'BTC surges 6% then tumbles 7%',
    'BTC jumps as price falls',
    'BTC climbs despite selling pressure',
    'BTC rises as whale dumps 50 BTC',
    'BTC drops while investors acquire 20 BTC',
    'Bitcoin falls as whale adds 500 BTC',
    'Bitcoin drops below $40k while pension fund purchases 2 BTC',
    'Bitcoin fund inflows rise, but buyers stall at resistance',
    'Bitcoin ETF outflows slow',
    'Bitcoin ETF outflows end on Monday',
    'Bitcoin ETF inflows turn negative',
    'Spot Bitcoin ETFs report a drop in outflows',
    'BTC ETF inflows hit zero',
    'Bitcoin ETFs record both inflows and outflows',
    'Large buyer adds 0 BTC',
    'Buy BTC',
    'SEC approves spot Bitcoin ETF options',
    'Bitcoin jumps…',
    'Bitcoin drops lawsuit',
    'Bitcoin gains new payment integration',
  ])
    check(title, 'BTC', 'Mixed')
  check('Ethereum whale accumulation rises amidst price decline', 'ETH', 'Mixed')
  check('Bitcoin surges?', 'BTC', 'Mixed', /question/i)
})

test('a stated intention, refusal or recommendation is not an executed trade', () => {
  for (const title of [
    'Whale refuses to purchase 100 BTC',
    'Company to acquire 100 BTC',
    'Analyst says buy BTC',
    'Strategist urges investors to dump BTC',
    'Analyst recommends investors sell BTC',
    'Fund intends to accumulate 10 BTC',
    'CEO tells investors to add 100 BTC',
    'Founder advises traders to buy BTC',
    'Expert says “sell BTC”',
  ])
    check(title, 'BTC', 'Mixed')
  check('Company acquired 100 BTC', 'BTC', 'Bullish', /100 BTC/)
  check('Whales buy 100 BTC', 'BTC', 'Bullish', /100 BTC/)
})

test('zero net fund flows stay Mixed in either direction and in different numeric formats', () => {
  for (const flow of ['inflows', 'outflows']) {
    for (const amount of ['$0', '0', '0.00', '€0.0M', '$0.00 billion', '0,00', '0 USD']) {
      check('Bitcoin ETF ' + flow + ' hit ' + amount, 'BTC', 'Mixed')
      check('Bitcoin ETFs report ' + amount + ' in ' + flow, 'BTC', 'Mixed')
    }
  }
  check('Bitcoin ETF inflows hit $0.5 million', 'BTC', 'Bullish')
  check('Bitcoin ETFs post $10,000 in outflows', 'BTC', 'Bearish')
})

test('a zero fee cannot be attributed to ETF flows', () => {
  const [read] = headlineReads('Bitcoin ETFs report $100M in inflows as issuer cuts fees to 0%', ['BTC'])
  assert.equal(read.tone, 'Mixed')
  assert.match(read.why, /fund/i)
  assert.doesNotMatch(read.why, /zero|0%/i)
})

test('counts following price verbs need price evidence', () => {
  check('Bitcoin gains 20 new institutional holders', 'BTC', 'Mixed')
  check('Bitcoin drops 20 places in rankings', 'BTC', 'Mixed')
  check('Bitcoin gains 20%', 'BTC', 'Bullish', /20%/)
  check('BTC falls by 0.4 percent', 'BTC', 'Bearish', /0.4%/)
  check('BTC gains $150', 'BTC', 'Bullish', /price/)
})

test('security stories, transfers and market-wide figures do not imply an asset move', () => {
  check('Ledger expands security warning to 7 more crypto apps', 'BTC', 'Mixed', /security/i)
  check('Solana wallet hacked, losses rise', 'SOL', 'Mixed', /security/i)
  check('Exchange breach, hacker sells 50 BTC', 'BTC', 'Mixed', /security/i)
  check('Wallet transfers 6,000 BTC to an exchange', 'BTC', 'Mixed', /transfer/i)
  check('$169M in crypto futures liquidated, longs dominate', 'BTC', 'Mixed', /liquidat/i)
  check('Kraken launches Bitcoin collateralized loans', 'BTC', 'Mixed', /loan|borrow/i)
})
