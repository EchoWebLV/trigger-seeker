import { strengths, type LeverageGuide } from './guide'
import { Scorecard } from './Scorecard'
import type { Score } from './model'
import './guide.css'

const limits = {
  stop: 'Limited by stop distance',
  market: 'Limited by Phoenix size tiers',
  both: 'Limited by stop distance and Phoenix size tiers',
}

type Props = { guide: LeverageGuide; score: Score | undefined; selected?: number; apply?: () => void }

export function LeverageSuggestion({ guide, score, selected, apply }: Props) {
  const { leverage, cap, reason, strength, stopPct } = guide
  const loss = stopPct * (leverage ?? 0)
  const impact = loss < 0.01 ? '<0.01' : Number(loss.toFixed(2))
  const bars = strengths.indexOf(strength)
  return (
    <div className="leverageGuide">
      <div className="guideEvidence">
        <strong>Indicator alignment</strong>
        <span className="guideStrength">
          <span aria-hidden="true">
            {strengths.map((name, i) => (
              <i key={name} data-lit={i <= bars} />
            ))}
          </span>
          {strength}
        </span>
      </div>
      {leverage && <span>{reason}</span>}
      <span>Current indicators cannot predict wins.</span>
      <Scorecard stats={score} short />
      <div className="guideTitle">
        <div>
          <strong>
            {leverage ? (
              <>
                Suggestion <b>{leverage}×</b>
              </>
            ) : (
              'No suggestion'
            )}
          </strong>
          {leverage && cap && <span className="guideLimit">{limits[cap]}</span>}
        </div>
        {apply && leverage && (
          <button type="button" disabled={selected === leverage} onClick={apply}>
            {selected === leverage ? leverage + '× selected' : 'Use ' + leverage + '×'}
          </button>
        )}
      </div>
      {!leverage && <span>{reason}</span>}
      {leverage && (
        <span>
          Est. loss at stop · <b>{impact}%</b> of sizing before fees and slippage.
        </span>
      )}
      {apply && <span>Assumes $10 with no open position. Losses can be higher.</span>}
    </div>
  )
}
