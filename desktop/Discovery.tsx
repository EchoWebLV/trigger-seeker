import { useState, useEffect } from 'react'
import { ArrowUpRight, Copy, ChevronDown, ChevronUp, Search, RefreshCw } from 'lucide-react'
import { api, type Session, age, levelPrice, percent, compact, short } from './model'
import { tone } from './Art'

type Pool = {
  mint: string
  name: string
  symbol: string
  pool: string
  price: number
  change: number | null
  volume: number | null
  liquidity: number | null
  buys: number | null
  sells: number | null
}
type Result = { items: Pool[]; updated: number; stale: boolean }
const usd = (v: number | null) => (v == null ? 'N/A' : v === 0 ? '$0' : compact(v))
const count = (v: number | null) => (v == null ? 'N/A' : v.toLocaleString('en-US'))

export function Discovery({ session }: { session: Session | null }) {
  const [draft, setDraft] = useState(''),
    [query, setQuery] = useState(''),
    [version, rerun] = useState(0)
  const [selected, expand] = useState(''),
    [data, replace] = useState<Result>(),
    [error, warn] = useState(''),
    [copied, mark] = useState('')
  const search = (s: string) => {
    setDraft(s)
    setQuery(s.trim())
    expand('')
    mark('')
    rerun((v) => v + 1)
  }
  useEffect(() => {
    let active = true
    replace(undefined)
    warn('')
    api<Result>('solana' + (query ? '?mint=' + encodeURIComponent(query) : ''), session)
      .then((result) => {
        if (!active) return
        if (query && result.items[0]?.mint === query) expand(query)
        replace(result)
      })
      .catch((e) => {
        if (active) warn(e.message)
      })
    return () => {
      active = false
    }
  }, [session, query, version])
  return (
    <div className="poolLookup">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          search(draft)
        }}
      >
        <input
          type="search"
          maxLength={70}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Paste a Solana mint address"
          aria-label="Solana mint address"
          spellCheck={false}
          autoComplete="off"
        />
        <button className="primary" aria-label="Find token">
          <Search size={16} />
        </button>
      </form>
      <div className="flex">
        <b>{query ? 'Mint lookup' : 'Trending pools'}</b>
        {query ? (
          <button className="link" onClick={() => search('')}>
            All pools
          </button>
        ) : (
          <button aria-label="Refresh pools" className="icon" onClick={() => search('')}>
            <RefreshCw size={16} />
          </button>
        )}
      </div>
      <small>
        Research only · Prices and activity are per pool. Verify the mint before relying on a ticker.
      </small>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : !data ? (
        <p role="status">Finding pools…</p>
      ) : (
        <>
          <small>
            {data.stale ? 'Stale data · ' : ''}Updated {age(data.updated)} · 24h change
          </small>
          {!data.items.length && (
            <div className="empty">No priced Solana pool found. Check the mint and try again.</div>
          )}
          {data.items.map((p) => {
            const isOpen = selected === p.mint
            return (
              <div className="pool" key={p.mint}>
                <button
                  aria-expanded={isOpen}
                  className="poolHead"
                  onClick={() => {
                    expand(isOpen ? '' : p.mint)
                    mark('')
                  }}
                >
                  <span>
                    <b dir="auto">{p.symbol}</b>
                    <small>{short(p.mint)}</small>
                  </span>
                  <span className="right">
                    <b>{levelPrice(p.price)}</b>
                    <small data-tone={p.change == null ? undefined : tone(p.change)}>
                      {p.change == null ? 'N/A' : percent(p.change)}
                    </small>
                  </span>
                  {isOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>
                {isOpen && (
                  <div className="poolBody">
                    <b dir="auto">{p.name}</b>
                    <button
                      className="mint"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(p.mint)
                          mark('Copied')
                        } catch {
                          mark('Select the address to copy')
                        }
                      }}
                    >
                      <code>{p.mint}</code>
                      <Copy size={14} />
                    </button>
                    {copied && <small role="status">{copied}</small>}
                    <div className="levels">
                      <span>
                        <small>Liquidity</small>
                        {usd(p.liquidity)}
                      </span>
                      <span>
                        <small>24h volume</small>
                        {usd(p.volume)}
                      </span>
                      <span>
                        <small>Buys / sells</small>
                        {count(p.buys)} / {count(p.sells)}
                      </span>
                    </div>
                    {/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p.pool) && (
                      <a
                        className="secondary"
                        target="_blank"
                        rel="noopener noreferrer"
                        href={'https://www.geckoterminal.com/solana/pools/' + p.pool}
                      >
                        View pool on GeckoTerminal <ArrowUpRight size={14} />
                      </a>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </>
      )}
    </div>
  )
}
