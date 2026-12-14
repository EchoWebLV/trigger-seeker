import { useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { ArrowUpRight, Copy } from 'lucide-react'
import pins from './phoenix-markets.json' with { type: 'json' }
import './browserWallet.css'

// A wallet-browser link selects a market, nothing else. Do not copy the
// current URL, account, session, draft, or any order parameters.
export function linkedMarket() {
  const symbol = new URLSearchParams(location.search).get('market')
  return location.pathname === '/' && symbol && Object.hasOwn(pins, symbol) ? symbol : undefined
}

export function BrowserWalletHelp({ symbol, loginOnly }: { symbol: string; loginOnly: boolean }) {
  const [copied, copy] = useState('')
  const market = Object.hasOwn(pins, symbol) ? symbol : 'SOL'
  const root =
    location.protocol === 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
      ? location.origin
      : 'https://trigger-production-5dc72541.up.railway.app'
  const url = root + '/?market=' + encodeURIComponent(market)
  const open = 'https://phantom.com/ul/browse/' + encodeURIComponent(url) + '?ref=' + encodeURIComponent(root)
  return (
    <section className="browserWallet" aria-label="Wallet browser options">
      <strong>
        {loginOnly
          ? 'The wallets here can sign in but cannot submit Phoenix orders'
          : 'No Solana wallet detected in this browser'}
      </strong>
      <p>Use a browser with Phantom or Solflare enabled. On your phone, open {market} in Phantom below.</p>
      <div className="walletLinks">
        <QRCodeSVG
          value={open}
          size={146}
          marginSize={4}
          level="M"
          title={'Open ' + market + ' in Phantom'}
        />
        <div>
          <a href={open} rel="noreferrer" target="_blank">
            Open in Phantom <ArrowUpRight size={16} />
          </a>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url)
                copy('Link copied')
              } catch {
                copy('Select the link below to copy it.')
              }
            }}
          >
            Copy market link <Copy size={15} />
          </button>
          <span role="status">{copied}</span>
          <small>{url}</small>
        </div>
      </div>
      <small>
        Only the market opens on the other device. Set the amount and leverage there. No order is sent.
      </small>
    </section>
  )
}
