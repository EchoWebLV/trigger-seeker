import { tone } from './Art'
import { number, percent, type Score } from './model'

// A small negative result must not read as -0.00% next to a loss warning.
function replayPercent(value: number, signed = false) {
  if (value && Math.abs(value) < 0.005)
    return (signed && value > 0 ? '+' : '') + Number(value.toPrecision(1)) + '%'
  return signed ? percent(value) : number(value) + '%'
}

// Keep the sample next to the returns. Older feeds omit losses, and a
// non-winning trade can be flat, so don't infer losses from the win rate.
export function Scorecard({ stats, short = false }: { stats?: Score; short?: boolean }) {
  const valid =
    stats &&
    Number.isSafeInteger(stats.trades) &&
    stats.trades > 0 &&
    Number.isFinite(stats.mean) &&
    Number.isFinite(stats.winRate) &&
    stats.winRate >= 0 &&
    stats.winRate <= 100 &&
    Number.isFinite(stats.drawdown) &&
    stats.drawdown >= 0 &&
    stats.drawdown <= 100
  const losses = stats?.losses
  return (
    <span className={'replayScore' + (short ? ' compactScore' : '')}>
      <span className="replayHeading">
        <strong>30d hypothetical replay</strong>
        {valid && (
          <span>
            {stats.trades} {stats.trades === 1 ? 'trade' : 'trades'}
            {losses !== undefined && Number.isSafeInteger(losses) && losses >= 0 && losses <= stats.trades
              ? ' · ' + losses + (losses === 1 ? ' loss' : ' losses')
              : null}
          </span>
        )}
      </span>
      {valid ? (
        <>
          <span className="scoreRow">
            <span>
              <small>Win rate</small>
              <b>{number(stats.winRate, 1)}%</b>
            </span>
            <span>
              <small>Avg net / trade</small>
              <b data-tone={tone(stats.mean)}>{replayPercent(stats.mean, true)}</b>
            </span>
            <span>
              <small title="Peak-to-trough drop on compounded closed trades">Max drawdown</small>
              <b data-tone={tone(-stats.drawdown)}>{replayPercent(stats.drawdown)}</b>
            </span>
          </span>
          {(stats.mean < 0 || stats.trades < 10) && (
            <span className="replayFlags">
              {stats.mean < 0 && <span data-tone="loss">Negative average</span>}
              {stats.trades < 10 && <span title="Fewer than 10 completed trades">Small sample</span>}
            </span>
          )}
        </>
      ) : (
        <small>{stats?.trades === 0 ? 'No completed replay trades' : 'Replay data unavailable'}</small>
      )}
    </span>
  )
}
