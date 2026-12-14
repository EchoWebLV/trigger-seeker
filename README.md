# Trigger

**Is the trader still in?** Trigger lets you follow a trade from its original thesis to the exit. On Seeker, an exit notification takes you back to the exact position, the trader’s reasoning and your own open positions in that market.

[Install the signed APK](https://github.com/EchoWebLV/trigger-seeker/releases/download/v1.1.0/Trigger-Seeker.apk) · [Open the desktop app](https://trigger-production-5dc72541.up.railway.app/) · [Watch the demo](https://trigger-production-5dc72541.up.railway.app/seeker) · [Download MP4](https://github.com/EchoWebLV/trigger-seeker/releases/download/v1.1.0/Trigger-Demo.mp4) · [Release and checksum](https://github.com/EchoWebLV/trigger-seeker/releases/tag/v1.1.0)

Built for [Long Tail, Seeker Mobile Apps](https://superteam.fun/earn/listing/long-tail-seeker-mobile-apps-with-coingecko-data/). The desktop client is a companion to the native Android entry. Trigger was built for the hackathon in December 2026 using the official Solana Mobile Kotlin Compose starter.

<p>
<img src="docs/market.png" alt="SOL market on Seeker" width="23%">
<img src="docs/pools.png" alt="Solana pool discovery" width="23%">
<img src="docs/ticket.png" alt="A simulated ticket with editable risk levels" width="23%">
<img src="docs/exit.png" alt="Review the original thesis, exit and remaining position" width="23%">
</p>

## Try it on your phone

1. Download **Trigger-Seeker.apk** on Android 8 or later. Open the download and follow the Android installation prompts. This release uses the hosted HTTPS service. No cable or computer is required.
2. Open **Profile → Connect wallet**. Review the wallet authorization and sign the Trigger login message. No payment, funded account or trade is needed to sign in. The demo uses an Android emulator with Solana Mobile’s Fake Wallet. A guest can also explore and paper trade.
3. In **SOL → Theses**, open the labeled paper demo to see its linked outcome. Tap an author to follow future activity. **Alerts → Device alerts → Start for 1 hour** enables 20-second checks with an ongoing Android notification and a stop control. Normal background checks use Android scheduling and can be delayed.
4. To reproduce a fresh exit, use two separate demo accounts. Open a paper trade on desktop, attach it to a thesis and follow that author from the phone. Close the desktop paper position. Tap the exit alert on the phone and inspect the original thesis. A follow never copies or closes your own position.

Version 1.1.0 has a dedicated signing certificate. Android cannot install it over the old locally signed debug build. Save any guest-session information you need before deciding to remove a debug build. Local test data stays separate from the public service. The hosted app uses public profiles. Paper positions and posts are public. Sharing a Phoenix position also discloses associated wallet activity for that symbol.

## How CoinGecko API is used

Trigger computes conditional setups using CoinGecko spot data, chart history and rolling volume. **Explore → Solana** also uses [trending Solana pools](https://docs.coingecko.com/reference/trending-pools-network) and [pools by mint](https://docs.coingecko.com/reference/top-pools-contract-address) to show liquidity, price changes, buys and sells. Token discovery is read-only. Execution is restricted to the separate registry of 20 supported Phoenix markets. CoinGecko credentials stay on the backend. [Data by CoinGecko API](https://www.coingecko.com/en/api).

## How Solana Mobile is used

The phone app is Kotlin and Jetpack Compose. Seeker Connect uses the available wallet with Mobile Wallet Adapter support. Sign-in obtains a one-time challenge before opening the wallet and verifies the signed message after the app resumes. The Android widget and notifications open the original setup or a verified exit record. Setup links expire and all orders need explicit review. See [Seeker build instructions](seeker/README.md).

## A quick walkthrough

- Open SOL or SKR. Drag along the line to inspect spot history or switch to a week or a month. Some markets have no qualifying signal. **Opportunities** scans 20 markets, puts watched setups first, then sorts by first observation. Rank describes relevance, with no prediction of success. Android labels the tab **Explore**.
- Each card has a 30-day hypothetical scorecard. Open the replay for the trades and cost assumptions. Strategy details show technical indicators, original signal history, linked participants and the discussion.
- Tap **Open long** or **Open short** on a card to select its direction, entry, take profit (TP) and stop loss (SL). A paper order starts with an editable $100 amount. Select Phoenix to inspect the proposed limit before review. No trade is sent on the first tap. Use Details to discuss the setup and replay the past 30 days. A watch produces an alert when a fresh observation changes from Watching to Triggered. Watches never open trades.
- In a selected ticket, drag either TP or SL. Use the number fields or arrow keys on desktop. **Dollar risk** sets a target loss at the stop. Size equals risk times entry divided by the stop distance, rounded down to cents. Review dollar gain and loss before confirming. The estimate excludes slippage, fees, gaps and funding. Actual losses can exceed it. Edits change your order only.
- Open a paper position. Select it in Positions, write a thesis and attach the trade. A second account can comment, react and follow. Close the simulation and revisit the original post to see the outcome.
- On Seeker, add the **Trigger** widget from the home screen and enable **Device alerts** in Alerts. Public lock-screen signals are a separate opt-in. The widget and signal alerts recheck the selected signal and open a prefilled ticket. Old links cannot trade a replacement signal.
- The room lists participants who shared positions or wrote a thesis. The separate recent fills panel on desktop shows public Phoenix activity across the venue. Neither the app nor the API populates rooms with sample traders.

## Run from source

Use Node.js 22.16 or newer, npm and an internet connection. From this directory run the following.

```sh
npm ci
cp .env.example .env
chmod 600 .env
# Put your own CoinGecko key in .env before starting the service.
npm run build
npm start
```

Open [Trigger](http://127.0.0.1:8787/). The service binds to loopback by default. On macOS, `npm run mac` builds an ad hoc signed launcher beside a folder named `Trigger`. This requires Apple Command Line Tools. For local testing, keep the server key in your own private `.env`. For frontend development run `npm run dev` beside the API and use `http://127.0.0.1:5173`.

| Variable | Use |
| --- | --- |
| `COINGECKO_API_KEY` | Server-side Pro API key. Keep it out of clients, source control and build arguments. |
| `CG_DEMO=1` | Select the Demo endpoint for a Demo key. With no key, public access may be limited. |
| `SOLANA_RPC_URL` | Optional trusted Solana mainnet RPC endpoint. The public RPC can throttle requests. |
| `TRIGGER_DATA` | Persistent location for the SQLite file and price cache. Defaults to `data/`. |
| `HOST`, `PORT` | The default service listens on 127.0.0.1 port 8787. |

For native builds use JDK 21, Android SDK 37 and the included Gradle wrapper. See [Seeker setup and build instructions](seeker/README.md). The app supports Android 8 and later. [Seeker Connect](https://docs.solanamobile.com/solana-mobile-stack/seeker-connect) and Mobile Wallet Adapter let the wallet retain the keys. Desktop uses Solana Wallet Standard. The server verifies a one-time Ed25519 login signature and stores hashed session tokens with 30-day expiry. The device stores its session locally.

## How to interpret the numbers

- [CoinGecko spot data](https://docs.coingecko.com/reference/coins-markets) supplies prices, chart samples, volume, changes, simulations and setup inputs. Trigger computes the setups. CoinGecko does not issue trading recommendations in the app.
- [Historical market charts](https://docs.coingecko.com/reference/coins-id-market-chart) provide hourly prices and rolling 24-hour USD volumes. Trigger requires 24 contiguous prior hourly prices and a valid current rolling volume. Relative volume compares the current rolling volume with the mean of at least 20 valid rolling volumes from those prior samples. The volatility filter admits standard deviation between 0.08% and 12% of the mean.
- Support and resistance are the prior low and high. The exponential averages use periods 9 and 21 over the prior 24 samples, initialized with simple averages. RSI uses positive changes divided by absolute changes across 14 steps ending at spot. Flat windows read 50. Directional RSI equals RSI for longs and 100 minus RSI for shorts.
- A volatility distance equals one standard deviation of the 24 samples, bounded between 0.4% and 8% of spot. Trend setups need an EMA gap of at least 0.18 distances and price on the trend side of the slower EMA. Breakout requires a new extreme, directional RSI at least 55 and 1.05× relative volume. Momentum requires price up to 1.6 distances beyond the fast EMA, directional RSI from 54 to below 73 and at least 0.90× volume. Pullback requires a bounce in the trend direction within 0.4 distances of the fast EMA, directional RSI from 42 to 64 and at least 0.80× volume.
- Reversal only qualifies without a competing trend setup. It requires price within 0.6 distances of an extreme, at least 1.35 distances from the mean, RSI at least 69 near the high or at most 31 near the low, and volume from 0.75× to below 1.5×. Momentum, Breakout, Pullback and Reversal scale the stop distance by 1, 1.2, 0.85 and 1.1 respectively. The reference target uses twice the stop distance. A Phoenix ticket proposes a passive limit based on the spot and Phoenix mark.
- Signal history records original levels when this running server first observes a trigger. The same signal keeps its ID as spot updates and ends on the first observed original TP or SL, a change in conditions, or 12 hours. A continuous trigger cannot rearm after a stop or target until it clears or reverses. Old links expire. Any change in the original quoted levels requires a fresh review. The log shows up to 100 recent signals per market. Missing observations during downtime cannot be reconstructed.
- The separate 30-day replay enters on a fresh hourly trigger and holds until the first sampled TP, SL or 12-hour exit. It allows one open trade per strategy, excludes entries too near the end of the data and deducts 0.055% of entry and exit value as assumed costs. The score shows sample count, fraction of positive net returns, arithmetic mean per trade and maximum drawdown of compounded closed-trade equity from its prior peak. This omits intrahour movements, margin, funding, actual fills and leverage. It cannot predict returns.
- Signal counts represent distinct accounts with open positions for that particular signal. Paper and Phoenix counts stay separate. Trade records and attached theses remain visible after closing. A post may link only to its author's matching open position. Public profile results cover shared positions only. Guest accounts can be created freely, so a count is not proof of distinct people.
- Sync first to share open Phoenix positions for the selected symbol. To associate a particular trade, open a signal's discussion and deliberately link one eligible position. It must match your wallet, side and market and have opened since first observation. The link is permanent. The trader declares the association and Phoenix verifies the position. Counts exclude Phoenix data unverified for over three minutes.
- Paper positions simulate immediate fills at the current server spot quote. Paper PnL omits fees, funding and leverage. A card trade stores its TP and SL. The running service closes it at the first fresh sampled quote at or through either level and sends an alert. Gaps, downtime and polling delays affect that fill. Paper trades opened with the general Trade button have manual exits only.
- [Phoenix](https://docs.phoenix.trade/sdk/orders) supplies perpetual marks, funding, open interest, fills and shared position history. An open position’s PnL is an estimate based on available mark and recorded cash flows. A closed position shows Phoenix’s reported net PnL. Sync requires the wallet owner’s consent and imports open positions for the selected symbol, including trades placed from other Phoenix clients. Shared positions stay public as they change or close. Recent shared positions refresh while the service runs.
- Live previews require a registered, funded Phoenix account. The server constructs a cross-margin limit order with two conditional exits, checks the live mark and runs an unsigned RPC simulation. The clients check the signer, pinned market, lot size, price ticks, instruction layout and exit packet before explicit approval. The wallet decides whether to sign and submit. There is no automatic order execution or automatic syncing of every wallet position. Manage orders, cancellations and collateral on Phoenix. Cross margin risks liquidation. Exits can fail to fill. Check Phoenix before retrying an interrupted submission.
- Android uses a timed foreground service for optional live alerts and WorkManager for regular background checks. Background execution can be deferred by Android. These alerts are unsuitable as time-critical risk controls.

## Hosting and signing

The production web client and JSON API share an origin. The public release stages the signed APK and MP4 in `public/` during the Docker build. The source checkout keeps binaries separate. Use the GitHub release links or copy both files to `public/` before building to host them locally. Deploy the Dockerfile as one service with a persistent volume mounted at `/data`. Store the API key in the hosting provider's secret manager. Set `PUBLIC_ORIGIN` to the exact HTTPS site origin. Use a single replica for this SQLite build. The health endpoint is `/api/health`. Clients refresh Phoenix records on a schedule. Outages can delay exit notices and market changes.

For a separate deployment, replace the certificate fingerprint in `public/.well-known/assetlinks.json` with that of your own signing certificate. Serve the file at the chosen HTTPS origin with the JSON content type. Rebuild Android with that origin. Update the desktop launcher URL if distributing your own Mac build. The signing helper takes absolute paths to a private PKCS12 keystore and a file containing its password. Use the same key and certificate for future upgrades.

```sh
cd seeker
./gradlew :app:assembleRelease -PtriggerOrigin=https://your-domain.example
cd ..
TRIGGER_STORE=/private/path/release.p12 TRIGGER_PASS=/private/path/store.pass bash scripts/sign-apk.sh
```

The optional Mac launcher opens the hosted app. Choose **Open local workspace** from its menu to run a private desktop service. The Android debug build uses loopback for local development. See [the Android guide](seeker/README.md) for forwarding during local development.

## Test boundaries

Use paper mode to explore. No funded Phoenix order was submitted during release verification. The wallet flow was tested on an Android 15 emulator with a disposable Fake Wallet identity. Physical Seeker testing remains outstanding. The demo uses a labeled guest paper position and a second independent paper account. Notifications depend on the device, network, server refresh and Android power management. Never depend on an alert to limit a loss. Trading logic and service controls have not undergone an independent production audit.

## Verification

```sh
npm test
npm run build
cd seeker
./gradlew :app:test :app:lintDebug :app:assembleDebug :app:assembleRelease
```

For browser checks start a separate API from the project root and run the test commands in another terminal. Use a disposable database. The test scripts use Chrome, guest accounts and an ephemeral login key.

```sh
TRIGGER_DATA=data/qa PORT=8789 npm start
# Second terminal
npm run e2e
node scripts/check-wallet.mjs
node scripts/check-cards.mjs
node scripts/check-insights.mjs
node --experimental-strip-types scripts/check-phoenix.mjs
```

The two live card checks need at least one active setup. A real quote change during a run can legitimately prevent submission. These tests use no seeded signals. To inspect coverage of all 20 markets on the main local service, use `node scripts/check-markets.mjs` with that service on port 8787. The final command above uses public network reads and unsigned simulation on a fresh, unfunded address. Tests never request a real wallet’s private key. See [API contract](API.md), [Android details](seeker/README.md) and [acknowledgements](NOTICE.md).
