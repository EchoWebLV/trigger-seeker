import assert from 'node:assert/strict'
import { symbols } from '../server/markets.js'
const origin = process.env.QA_URL || 'http://127.0.0.1:8787'
const get = async (path) => {
  const response = await fetch(origin + '/api/' + path)
  assert.equal(response.status, 200, path)
  return response.json()
}
const snapshot = await get('markets')
assert.equal(snapshot.markets.length, symbols.length)
let active = 0,
  waiting = 0
for (let offset = 0; offset < symbols.length; offset += 3) {
  await Promise.all(
    symbols.slice(offset, offset + 3).map(async (symbol) => {
      const room = await get('room/' + symbol + '?range=1M')
      const candidates = room.strategies.filter((s) => s.status === 'Triggered')
      console.log(
        symbol,
        room.stale ? 'cached' : 'current',
        room.chart.length,
        'observations',
        candidates.length,
        'active',
        room.strategies.length - candidates.length,
        'watching',
      )
      assert.equal(room.market.symbol, symbol)
      assert.ok(room.chart.length > 24)
      assert.equal(room.strategies.length, 4)
      assert.ok(candidates.length <= 3)
      assert.ok(new Set(candidates.map((s) => s.side)).size <= 1)
      for (const s of room.strategies) {
        assert.ok(s.indicators.ema9 > 0 && s.indicators.ema21 > 0)
        assert.ok(s.indicators.rsi >= 0 && s.indicators.rsi <= 100)
        assert.ok(
          s.score.trades >= 0 && s.score.winRate >= 0 && s.score.winRate <= 100 && s.score.drawdown >= 0,
        )
        assert.ok(Number.isFinite(s.score.mean))
        assert.ok(s.conviction.paper >= 0 && s.conviction.phoenix >= 0)
      }
      for (const s of candidates) {
        assert.ok(s.signalId && s.started > 0 && s.expires > Date.now())
        assert.ok(room.history.some((h) => h.id === s.signalId && h.status === 'Active'))
        assert.ok(s.indicators.volumeRatio > 0)
        const d = s.side === 'Long' ? 1 : -1
        assert.ok(
          s.ta && s.reason && s.limit > 0 && (s.target - s.entry) * d > 0 && (s.entry - s.stop) * d > 0,
        )
      }
      active += candidates.length
      waiting += room.strategies.length - candidates.length
    }),
  )
}
console.log('PASS', symbols.length, 'markets', active, 'active ideas', waiting, 'watched conditions')
