import { useState } from 'react'
import { ArrowDownRight, ArrowUpRight } from 'lucide-react'
import { tone } from './Art'
import { calloutAvatar, calloutFacts, type Callout } from './callouts.ts'

export function CalloutAvatar({ post }: { post: Callout }) {
  const src = calloutAvatar(post.avatar)
  const [failed, fail] = useState<string>()
  const initials = post.author
    .replace(/^@/, '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase()
  return (
    <span className="calloutAvatar" aria-hidden="true">
      {src && failed !== src ? (
        <img
          key={src}
          src={src}
          alt=""
          width="32"
          height="32"
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => fail(src)}
        />
      ) : (
        initials || '?'
      )}
    </span>
  )
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const price = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 8 })
const percent = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const time = (at: number) => clock.format(at)
const quote = (x: number) => (x > 0 && x < 0.00000001 ? x.toExponential(3) : price.format(x))
const dollars = (x: number) => (x > 0 && x < 0.01 ? '$' + quote(x) : usd.format(x))
const sign = (x: number) => (x > 0 ? '+' : x < 0 ? '−' : '')
const move = (x: number) =>
  sign(x) + (x && Math.abs(x) < 0.01 ? quote(Math.abs(x)) : percent.format(Math.abs(x))) + '%'

type Context = NonNullable<Callout['context']>
type Open = Extract<NonNullable<Callout['position']>, { status: 'open' }>

function PositionNumbers({ position, ticker }: { position: Open; ticker: string }) {
  const { usd, size, leverage, entry, pnl } = position
  return (
    <span className="calloutNumbers">
      <span title={quote(size) + ' ' + ticker}>
        Size <strong>{dollars(usd)}</strong>
      </span>
      <span>
        Leverage <strong>{leverage ? leverage + '×' : 'N/A'}</strong>
      </span>
      <span>
        Entry <strong>${quote(entry)}</strong>
      </span>
      <span>
        Unrealized P&amp;L
        <strong data-tone={pnl !== undefined ? tone(pnl) : undefined}>
          {pnl !== undefined ? sign(pnl) + dollars(Math.abs(pnl)) : 'N/A'}
        </strong>
      </span>
    </span>
  )
}

function alignment(side: Open['side'], { change, split }: Context) {
  const compare = (long: boolean) => (long === (side === 'Long') ? 'With' : 'Against')
  const daily = change ? compare(change > 0) : undefined
  const movement = daily && daily + ' the 24h move'
  if (!split || split.long + split.short < 5) return movement
  const majority = split.long === split.short ? undefined : compare(split.long > split.short)
  if (majority && majority === daily) return movement + ' and most tracked accounts'
  const accounts = majority ? majority + ' the account majority' : 'Even split'
  return movement ? movement + ' · ' + accounts : accounts
}

function Comparison({ context, side }: { context: Context; side?: Open['side'] }) {
  const { change, setups, split } = context
  const total = split && split.long + split.short
  const summary = side && alignment(side, context)
  return (
    <span className="calloutComparison">
      {summary && <span className="calloutAlignment">{summary}</span>}
      <span className="calloutPlans">
        Pings setups
        {setups?.length ? (
          setups.map((plan) => (
            <strong key={plan.name}>
              {plan.name} <span data-side={plan.side}>{plan.side.toLowerCase()}</span>
              {side && <span className="calloutMatch">{plan.side === side ? 'Matches' : 'Opposes'}</span>}
            </strong>
          ))
        ) : (
          <strong>{setups ? 'None active' : 'Unavailable'}</strong>
        )}
      </span>
      <span>
        24h move
        <strong data-tone={change !== null ? tone(change) : undefined}>
          {change !== null ? move(change) : 'N/A'}
        </strong>
      </span>
      <span className="calloutSplit">
        {split && total ? (
          <>
            <span title={split.hyperliquid + ' on Hyperliquid · ' + split.phoenix + ' on Phoenix'}>
              {total} tracked accounts · {time(split.observed)}
            </span>
            <strong>
              <span data-side="Long">{split.long} long</span>
              <span className="calloutRatio" aria-hidden="true">
                <span style={{ width: (100 * split.long) / total + '%' }} />
              </span>
              <span data-side="Short">{split.short} short</span>
            </strong>
          </>
        ) : (
          <>
            Tracked accounts<strong>Unavailable</strong>
          </>
        )}
      </span>
    </span>
  )
}

// The badge and comparison use only the current account check. A post supplies no trading direction.
export function CalloutFacts({ post, now, compact }: { post: Callout; now: number; compact?: boolean }) {
  if (post.asset !== 'perp') return null
  const { position, context, postedUsd } = calloutFacts(post, now)
  const open = position?.status === 'open' ? position : undefined
  const observed = position?.status === 'flat' ? position.observed : open?.observed
  return (
    <span className="calloutFacts" data-compact={compact || undefined}>
      <span className="calloutStatus">
        {open ? (
          <strong className="calloutSide" data-side={open.side}>
            {open.side === 'Long' ? <ArrowUpRight /> : <ArrowDownRight />} {open.side}
          </strong>
        ) : (
          <strong>
            {position?.status === 'flat'
              ? 'No open position'
              : position?.status === 'checking'
                ? 'Checking position…'
                : 'Position unavailable'}
          </strong>
        )}
        <span>Hyperliquid</span>
        {observed && <time dateTime={new Date(observed).toISOString()}>Checked {time(observed)}</time>}
        {postedUsd && <span className="calloutPosted">Size at post {dollars(postedUsd)}</span>}
      </span>
      {open && <PositionNumbers position={open} ticker={post.ticker} />}
      {context && <Comparison context={context} side={open?.side} />}
    </span>
  )
}
