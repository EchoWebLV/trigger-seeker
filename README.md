<h1><a href="https://pings.trade/"><picture><source media="(prefers-color-scheme: dark)" srcset="public/pings.svg"><img src="docs/pings-black.svg" alt="Pings" width="172"></picture></a></h1>

**What’s moving right now?** Use Market pulse to spot active coins, inspect large positions and read the headlines behind each market. Open a Phoenix market order with your own amount, leverage and exits. Practice is available without a wallet.

[Market pulse](https://pings.trade/) · [My positions](https://pings.trade/?positions=1) · [Try Copy Trade](https://pings.trade/copy) · [Watch the demo](https://pings.trade/demo) · [Callouts](https://pings.trade/callouts) · [Market news](https://pings.trade/news) · [Explore stocks](https://pings.trade/stocks) · [Explore markets](https://pings.trade/?market=SOL) · [Download MP4](https://github.com/EchoWebLV/trigger-seeker/releases/download/v1.12.0/Trigger-Demo.mp4) · [Release and checksum](https://github.com/EchoWebLV/trigger-seeker/releases/tag/v1.12.0)

Pings was previously called Trigger. The demo and earlier screenshots show the original name. To keep your current browser session and saved preferences, use the [original app address](https://trigger-production-5dc72541.up.railway.app/). You can also sign in again on [pings.trade](https://pings.trade/). The signed Android update installs in place.

Built for [Long Tail, Consumer Apps with CoinGecko Data](https://superteam.fun/earn/listing/long-tail-consumer-apps-with-coingecko-data/) in December 2026. Explore the live map on the web or in the native Android app. Pick a market to compare public positions from Phoenix and Hyperliquid with CoinGecko prices, news and trade setups.

![Pings market map with ZEC selected, sampled long and short positions, news, a setup and callouts](docs/market-pulse.png)

## Market pulse

Home opens on a map of 20 crypto markets. Bigger bubbles rank higher by an equal blend of the absolute 24-hour price move and dollar trading volume. Green and red show the direction of the move. Select a coin to inspect it or a smaller bubble to go straight to a signal. Switch to the list to scan every coin.

- **Long / Short** rings count open accounts in a rolling sample. Select a coin to see both percentages, counts, venue breakdown and the age of the oldest included check. Each account gets one vote per market and venue, regardless of dollar size. The sample favors active traders and can include multiple accounts controlled by one person. Fewer than three fresh accounts leaves the split unavailable. [Inspect XRP](https://pings.trade/api/positioning?symbol=XRP).
- **Whales** shows the largest sampled open long and short per coin worth at least $25,000 each. Pings samples public positions on Phoenix and Hyperliquid. Coverage is partial and old observations expire.
- **News** shows recent CoinGecko stories with Pings’s bullish, bearish or mixed reading for that coin. Open the original story to check the context.
- **Setups** shows active strategies with entry, target, stop and expiry. Pings checks the current setup again when you open it for review.
- **Callouts** shows a purple megaphone and a count of recent Pump.fun posts matched to that perpetual market. Select it to read the latest post or open the full list for that coin.

You can explore without a wallet. Selecting a bubble never submits an order. Use the Markets tab for individual charts, including stocks, ETFs and commodities. Existing links such as `/?market=SOL`, `/copy` and `/news` still open their own screens.

## Trade on Phoenix

1. Select a market and open **Trade**. Eligible tickets start on **Phoenix · Live → Market**, with $10 at 1×. Choose **Long** or **Short**, enter your USD amount or use a $10, $25, $50 or $100 preset, then set leverage. For example, $10 at 3× targets a $30 position. The ticket shows both your requested value and the estimate after Phoenix rounds the quantity down to whole lots. Actual value depends on the fill.
2. Connect a Solana wallet. A funded account can go straight to the order. Connecting only signs you in. If the browser cannot see a wallet, copy the market link to a browser with a Solana wallet or scan the code to [open Pings in Phantom](https://docs.phantom.com/phantom-deeplinks/other-methods/browse). Only the market carries over.
3. For a new wallet, select **Set up Phoenix**. Check any SOL rent and network fees. [Phoenix registration](https://docs.phoenix.trade/sdk/register) requires a wallet that supports partial signing. If you need collateral, review the **Deposit** amount. A $10 sizing amount with $4 available suggests a 6 USDC deposit. You can edit it. Each step needs separate approval and leaves your trade unsubmitted.
4. Check the estimated size, worst entry price and exits. Manual and copy tickets start with an editable 4% take profit and 2% stop loss based on the opening mark. Setup tickets keep the signal's exits. Tap **Open long on Phoenix** or **Open short on Phoenix**. Pings checks the order in the background. Review the real-money transaction in your wallet and approve it to submit.
5. The [Phoenix market order](https://docs.phoenix.trade/sdk/orders) must fill in full within an adverse price move of 0.30% from the rounded reference or cancel. It cannot rest on the book. The same transaction attaches take profit and stop loss for this order's size. Take profit uses a limit and the stop allows 1% slippage with tick rounding. Both can fail to fill. Network fees can apply even to a failed transaction.
6. After wallet approval, check the receipt and your current position separately. Use **View positions** to return to the private list. The position panel shows your latest Phoenix cross position for that market. **Order unconfirmed** means Pings could not verify this particular order. A position can still be open. Check the wallet transaction, refresh the position and avoid placing a duplicate. Older interrupted orders may lack a transaction link.
7. [Market pulse](https://pings.trade/) · [My positions](https://pings.trade/?positions=1) and **Portfolio** show your private Phoenix cross positions across markets. Select a symbol to view its market. Sharing is optional. **Add** starts a fresh market ticket at 1× on the same side. The stop, target and projected profit or loss apply only to the new order. A changed size or entry basis requires a fresh review.
8. Tap **Close** to see a price and fee review. Approving the close in your wallet requests a full reduce-only order with a 1% adverse price limit from the reviewed mark. If the order cannot fill in full at that limit it may fail or expire. Closing leaves remaining collateral in Phoenix. **Withdraw** returns available USDC to the connected wallet after approval. Check fees, outstanding orders, balances and [withdrawal rules](https://docs.phoenix.trade/phoenix/collateral-and-accounts/collateral).

**Starting another order.** A funded market ticket goes from your Open button to wallet approval after the account, market and order checks. If you have already seen a confirmed or failed market order in the same session, reopening Trade checks its status and your position again. Once both checks pass, the new ticket shows the previous outcome without making you dismiss the receipt. An uncertain market order still has a 90-second wait and a single acknowledgment. Verify the wallet and open position before starting another ticket. Starting a ticket does not send an order.

**Wallet reconnect.** When you reload the same tab, Pings checks for the wallet you previously selected and a fresh account snapshot. If the wallet still grants access to the matching account, you can continue without connecting again. Otherwise choose Reconnect. A different wallet or an expired session requires a fresh sign-in. Reloading can show the previous order receipt again.

**Live P&L** shows the unrealized dollar gain or loss on your open position. Pings reads your [Phoenix cost basis and mark](https://docs.phoenix.trade/phoenix/margin-and-risk/entry-price-pnl) from a single private account snapshot. The percentage uses the position’s entry value. Fees and funding are separate. **Value** shows your exposure at the current mark. For example, a 0.25 SOL long with a $60.00 average entry and $60.01 mark has about $15.00 of exposure and +$0.0025 unrealized P&L. Your actual entry depends on your fills.

Visible positions refresh about every five seconds. With multiple positions, the total includes every open position on the default cross account and appears only if every position has a known result. An unavailable or stale snapshot cannot supply a current P&L. Account reads never submit an order or share a position publicly.

If a wallet receipt differs from the original market preview, Pings retains the transaction ID, unsigned preview and simulation slot locally. The server checks the confirmed [Solana transaction](https://solana.com/docs/rpc/http/gettransaction) against the wallet and the original Phoenix instructions. It stores preview digests for up to 30 days of verification. Ambiguous matches remain unconfirmed. Checking a receipt never resubmits the trade.

A market order cannot reverse an existing position. Close it first if you want to switch sides. **Limit** is a separate, passive order with its own preview and approval. It may rest without a fill. Check or cancel resting orders directly on Phoenix. **Paper trade** is an explicit practice option. A failed market order never switches modes. The earlier tour shows practice.

![Pings market ticket using a test wallet and illustrative prices](docs/phoenix.png)

## Try Copy Trade in a minute

![Pings on the web with SOL positions, price gaps and a paper thesis](docs/copy-trade.png)

1. Open [SOL Copy Trade](https://pings.trade/copy) in any modern browser. No wallet, install or deposit is needed to practice. A guest profile is created on your first action. Paper trades and posts are public.
2. Pick a position. Long means a bet on a rise, short on a fall. The big dollar figure is the size of the position. It tells you nothing about the trader's profit or confidence.
3. Compare **Avg. entry** with **Spot now**. The price gap is today's CoinGecko spot price divided by the trader's average entry, minus one. For example, an entry of $100 and a spot price of $105 give a +5% gap. This says nothing about leverage, fees or the trader's actual return.
4. Choose **Watch exit** for a notification, or **Copy trade** to open a ticket. For a simulation, select **Paper trade** and enter your own amount. The copy uses the same direction once. A source change can require a fresh review. The simulation fills at the current server spot price and you choose when to close it in **Positions**.
5. Check **SOL → Theses** for the labeled demo. Open the linked position to see its outcome. To reproduce an exit notification immediately, use a second browser profile to open a paper position and attach it to a thesis. Follow that profile from the first browser. Close the second profile's trade, then open the alert in **Notifications**.

## How Opportunities suggests leverage

![An example of leverage suggestions and stop estimates for two opportunities](docs/opportunities.png)

**Indicator alignment** describes current technical conditions. Pings scores trend, RSI and relative volume. Reversals use RSI extremes and volume. An optional **3× to 10× suggestion** uses this reading and the stop and size constraints. The rating does not estimate the odds of winning. See the [scoring rules](API.md).

**30d hypothetical replay** shows how this strategy performed on this market across both directions at 1× with assumed costs. The scorecard lists completed trades, losses, win rate, average net return per trade and maximum drawdown. It flags a negative average or fewer than ten trades. Ten is a display threshold, not a measure of statistical confidence. No completed trades means there is no result to report. The screenshots use illustrative test data.

- The card assumes a $10 sizing amount and no existing position. Pings checks the Phoenix size tier and measures the move to the stop from the full spot price, the displayed entry and the order limit. It uses the largest distance.
- Pings lowers the suggestion until the estimated loss at the stop is at most 6% of the sizing amount before costs. For example, $10 at 5× gives $50 of exposure. A 1% move against that position costs about $0.50 before costs. A stop over 2% away rules out even 3×.
- The 6% threshold only filters suggestions. Slippage, fees, funding, liquidation or an unfilled stop can cause larger losses. This rule does not measure account risk or predict which trades will work.
- Eligible tickets still start at 1×. Tap **Use** beside the suggested multiplier to preview the size. You can also adjust it manually. A change in the setup, available collateral, size or venue limits can make the suggestion unavailable. It never submits an order.

## Adjust leverage on a trade

Open **Trade** on a market, or select a setup in **Opportunities**. A new ticket starts at **1×**. In the ticket, choose **Order value** if you have switched to Dollar risk. Move the **Leverage** slider or use the step buttons. For example, a $25 sizing amount at 3× gives $75 of position value. A 1% adverse move on that position costs about $0.75 before costs. The ticket shows the estimated loss at the stop when exits are specified.

![Pings paper ticket with position value and the cost of a 1% adverse move](docs/leverage.png)

- **Max** selects the highest whole multiplier supported for this size under the current [Phoenix leverage tiers](https://docs.phoenix.trade/phoenix/margin-and-risk/leverage-tiers) and Pings's order limits. Changing the amount, direction or market can change the limit. The calculation uses the resulting position, including signed existing lots when connected to Phoenix. Before connecting, you see an estimate for the market alone. The server checks the rounded order again. A new ticket or a mode change starts at 1×.
- **Paper** uses the full position value once. A one-tap News simulation stays at 1×. Choose **Setup** to adjust sizing first. **Dollar risk** is available for eligible paper or passive limit orders. It sizes from the stop distance. Stops may fill at a worse price or fail to execute.
- **Phoenix Live** opens a ticket from eligible strategies, opportunities, news setups and copies. Market orders require fresh size limits, exposure and enough available cross collateral even at 1×. If your position changes, your account leverage rises materially, the quote expires or your setup changes during the checks, review the refreshed order before submitting. **Open manual market ticket** lets you keep the market, side and sizing amount after a signal changes. Check the new exits and leverage before trading.
- **Account leverage** estimates gross open position value divided by effective collateral, now and after a full fill. The estimate excludes resting orders, later price changes, fees and other fills. Phoenix uses [cross margin](https://docs.phoenix.trade/phoenix/collateral-and-accounts/accounts). The sizing amount is not isolated collateral. Resting orders can reserve margin. Liquidation and losses beyond the sizing amount are possible. Max does not guarantee a fill or imply that a trade is safe.

## News and upcoming events

Open [News](https://pings.trade/news) for a cross-market view or select the current ticker. Before reviewing a trade, check what is scheduled for the next seven UTC days. A calendar date never guarantees that an event has happened or that the price will move.

News opens in **List** view with one story per row. Choose **Grid** beside the order size to bring back cards. On a wide screen, Grid shows two cards side by side. The browser remembers the layout on this device when local storage is available. You can switch views without losing the current filter, selected market or order size.

![Pings News in List view with a chart beside each supported story and a calendar on the right](docs/news-list.png)

| Label | How to read it |
| --- | --- |
| Headline | A publisher's report from [CoinGecko News](https://docs.coingecko.com/reference/news). Topic labels such as review or security describe the headline. Open the source for details. |
| CoinGecko AI | A [CoinGecko-generated insight](https://docs.coingecko.com/reference/insights), shown separately from reported news. It may contain errors. An AI summary cannot set an event date or place a trade. |
| Unlock | A release on a published schedule or on-chain vesting contract. Check the source, amount and basis. The estimate can change. |
| Projected supply | A possible change inferred from past supply patterns. It is not a confirmed unlock. |
| Calendar | Governance votes, economic releases and estimated earnings dates where available. Dates use UTC. Check the source for exact times. |

[Data: PatternPlus](https://pattern.plus) provides unlocks and calendar events under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Pings filters the data by exact market, formats dates and amounts, and distinguishes projections. [Phoenix](https://docs.phoenix.trade/api/exchange/list-markets) supplies earnings metadata. Crypto headlines are associated by CoinGecko ID. The initial unlock and projection list covers PUMP, RAY, SUI, JUP and SKR. The vote feed currently tracks AAVE. Stocks use their own calendar data. Missing source coverage never means a market is free of risk.

### Try a news setup

![Pings News in the optional Grid view](docs/news.png)

1. Choose a ticker on a story to see the chart and its **Bullish**, **Bearish** or **Mixed** label. Pings explains which words in the headline support its reading. These rules can miss context. The publisher and CoinGecko do not provide the label.
2. Select **Trade-ready** to look for stories under 24 hours old that agree with a current strategy for that exact market. The global search also checks up to eight active coin feeds. An empty list means no match was found in the available coverage.
3. Check the entry, take profit and stop loss. Pick an **Order size** of $10, $25, $50 or $100. One tap on the paper button opens a **public simulation** at the latest server quote. The server verifies the story, direction, signal and displayed levels again. Check **Positions** before retrying an interrupted request.
4. Choose **Setup** to inspect the strategy in the usual ticket. On eligible stories, the Phoenix button opens a live market ticket for wallet approval. For a mixed reading or missing setup, **Watch** follows the ticker’s Breakout strategy for future alerts. Save a story in your browser with the bookmark button.

A scheduled event can appear on the chart and ticket without changing the order, strategy or wallet checks. Stale calendar data cannot generate a new ticket warning. OpenRouter is not required or connected. No wallet address, thesis or trade details go to an external model.

## Pump.fun callouts

Open [Callouts](https://pings.trade/callouts) for a sample of public Pump.fun posts from [Tailgate](https://tailgate.run/). Start with **Tracked markets**, filter by ticker or search for a person. Choose **All posts** for the wider sample, including tokens without a matching Pings market. Each row links to the original post. A market button opens the corresponding chart only when the perpetual instrument matches. Try [SOL callouts](https://pings.trade/callouts?symbol=SOL).

Post counts cover a rolling sample, so a busy token can shorten the time span. Where possible, Pings checks the public Hyperliquid account associated with each perpetual post. A caller may have already switched sides or closed. The card separates size at posting from the latest side, size, entry, leverage and unrealized P&L. An unavailable check leaves the position unknown. Profile photos fall back to initials.

Compare the position with the 24-hour price move, sampled accounts and active Pings setups. Agreement describes what lines up right now. It cannot establish the author's intent or predict their return. No post authorizes a copy or affects strategy scores. Shared in-memory lookups keep the map usable if the post reader goes offline.

The optional [Pump developer API](https://docs.pump.fun/) integration in News is separate and requires approval. [FOMO](https://fomo.family/) remains an external link.

## Stocks, ETFs and metals

Open [Stocks](https://pings.trade/stocks) to start on NVIDIA or skip to 2:13 in the [browser demo](https://pings.trade/demo). Use the filters above the market list or in search to switch categories. The 42 markets include 20 cryptocurrencies and 22 new references.

| Category | Symbols |
| --- | --- |
| Stocks | NVDA, TSLA, AAPL, MSFT, AMZN, GOOGL, META, AMD, MSTR, INTC, COIN, TSM, AVGO, HOOD, PLTR, NFLX |
| ETFs | SPY, QQQ, TLT, SOXL |
| Commodities | GOLD, SILVER |

[CoinGecko tokenized market data](https://docs.coingecko.com/reference/rwas-markets) and [tokenized price history](https://docs.coingecko.com/reference/rwas-id-market-chart) drive these charts, setups, replays and practice fills. Prices, volume and trading hours can differ from the underlying securities and from the perpetual contract. The gap on a copy card can reflect differences between instruments. It is not a trader's return. Pings does not buy or transfer shares, ETF units or metals.

Public positions are perpetual contracts. Pings checks the exact [trade.xyz](https://docs.trade.xyz/) market on Hyperliquid for 20 of the new symbols. SPY and QQQ use Phoenix alone because the corresponding equity indices are different instruments. Gold and silver are practice-only because the app supports cross margin and those Phoenix contracts require isolated margin. For stocks and ETFs, live order review also requires a confirmed active Phoenix session with no after-hours or reopening restriction. Quotes or positions can be missing. A data outage cannot confirm an exit.

![NVIDIA chart, stock selector and public Phoenix activity](docs/stocks.png)

## How to read the four tabs

| Tab | What it shows |
| --- | --- |
| Strategies | Setups derived from CoinGecko prices and volume, with entry, stop, target and a historical replay. |
| Positions | Your private Phoenix cross positions and controls above a separate list of shared trades, including labeled simulations. |
| Theses | Traders' own posts, trade links, replies and reactions. Market activity adds recent Phoenix fills and a market summary. |
| Copy Trade | Sampled open positions, venue filters, price gaps, market context, exit watches and a one-time Phoenix ticket with a separate practice mode. |

## Where the copy data comes from

- **Solana and Phoenix.** Pings samples [Phoenix fills](https://docs.phoenix.trade/api/exchange/get-market-fills.md), looks up confirmed transactions on Solana, checks the program and market, resolves the trader authority and queries the open position. Only supported orders and primary trader accounts with complete records qualify. Fresh shared positions can also appear. A trade fill alone does not establish a current position.
- **Hyperliquid.** Recent public trades identify candidate wallets. The [perpetuals account snapshot](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals) verifies the side, size and average entry. This integration is read-only. The snapshot lacks a stable per-trade identifier and opening time. A wallet closing and reopening in the same direction between checks can appear continuous.
- **CoinGecko.** The app compares each entry to the current CoinGecko reference price. With a known opening time and 25 consecutive hourly samples available before entry, it describes the preceding 24-hour price move and compares rolling volume with its prior average. Otherwise the card shows current context or a data gap. A separately labeled thesis appears only for an exact match to the wallet owner's linked Phoenix position. No model guesses why a position exists. It could be part of a hedge.
- **Coverage.** A scan shows up to eight sampled positions per venue plus those you watch. Unavailable venues, provider limits and tokens with no recent qualifying trades can leave a market empty. Size ranks the sample and does not rank skill. The service rechecks watched positions in bounded batches. Missing discovery or an outage cannot trigger an exit. A confirmed close or reversal ends the watch. Notifications can lag and the source can change between checks.
- **Your decision.** A changed side, changed size or changed average requires a new review. A copy never mirrors later orders. A live trade on Phoenix is a separate Solana order with your own size, entry and exits. Pings requires a fresh source check, a simulation, a risk review and explicit wallet approval. Orders can fail to fill. No live Hyperliquid orders, delegated signing or automatic exits based on other traders.

## Optional Android companion

[Install the signed APK](https://github.com/EchoWebLV/trigger-seeker/releases/latest/download/Pings-Seeker.apk) · [Phone setup](https://pings.trade/seeker) · [Android source](seeker/)

1. Download **Pings-Seeker.apk** on Android 8 or later. Open the download and follow the Android installation prompts. This release uses the hosted HTTPS service. No cable or computer is required.
2. Open **Profile → Connect wallet**. Review the wallet authorization and sign the Pings login message. No payment, funded account or trade is needed to sign in. A guest can also explore and paper trade.
3. In **SOL → Theses**, open the labeled paper demo to see its linked outcome. Tap an author to follow future activity. **Alerts → Device alerts → Start for 1 hour** enables 20-second checks with an ongoing Android notification and a stop control. Normal background checks use Android scheduling and can be delayed.
4. To reproduce a fresh exit, use two separate demo accounts. Open a paper trade on desktop, attach it to a thesis and follow that author from the phone. Close the desktop paper position. Tap the exit alert on the phone and inspect the original thesis. A follow never copies or closes your own position.

Version 1.12.0 uses the same release certificate as versions 1.1.0 through 1.11.0. Android cannot install it over the old locally signed debug build. Save any guest-session information you need before deciding to remove a debug build. Local test data stays separate from the public service. The hosted app uses public profiles. Paper positions and posts are public. Sharing a Phoenix position also discloses associated wallet activity for that symbol.

## How CoinGecko API is used

Pings computes conditional setups using CoinGecko crypto spot prices, tokenized reference prices, chart history and rolling volume. **Explore → Solana** also uses [trending Solana pools](https://docs.coingecko.com/reference/trending-pools-network) and [pools by mint](https://docs.coingecko.com/reference/top-pools-contract-address) to show liquidity, price changes, buys and sells. Token discovery is read-only. The app checks the pinned Phoenix registry before preparing any live order. CoinGecko credentials stay on the backend. [Data by CoinGecko API](https://www.coingecko.com/en/api).

## How Solana Mobile is used

The phone app is Kotlin and Jetpack Compose. Seeker Connect uses the available wallet with Mobile Wallet Adapter support. Sign-in obtains a one-time challenge before opening the wallet and verifies the signed message after the app resumes. The Android widget and notifications open the original setup or a verified exit record. Setup links expire. All live orders require review and a wallet signature. News cards offer a separate, one-tap simulation. See [Seeker build instructions](seeker/README.md).

## A quick walkthrough

- Open SOL or SKR. Drag along the line to inspect spot history or switch to a week or a month. Some markets have no qualifying signal. **Opportunities** scans 42 markets, puts watched setups first, then sorts by first observation. Rank describes relevance, with no prediction of success. Android labels the tab **Explore**.
- Each card has a 30-day hypothetical scorecard. Open the replay for the trades and cost assumptions. Strategy details show technical indicators, original signal history, linked participants and the discussion.
- Tap **Open long** or **Open short** on a Strategies card to select its direction, entry, take profit (TP) and stop loss (SL). On supported markets the Phoenix ticket opens at $10 and 1×. Check the protected market price or choose **Limit** to set a passive entry. No trade is sent on the first tap. Use Details to discuss the setup and replay the past 30 days. A watch produces an alert when a fresh observation changes from Watching to Triggered. Watches never open trades.
- In a selected ticket, drag either TP or SL. Use the number fields or arrow keys on desktop. **Dollar risk** sets a target loss at the stop. Size equals risk times entry divided by the stop distance, rounded down to cents. Review dollar gain and loss before confirming. The estimate excludes slippage, fees, gaps and funding. Actual losses can exceed it. Edits change your order only.
- Open a paper position. Select it in Positions, write a thesis and attach the trade. A second account can comment, react and follow. Close the simulation and revisit the original post to see the outcome.
- On Seeker, add the **Pings** widget from the home screen and enable **Device alerts** in Alerts. Public lock-screen signals are a separate opt-in. The widget and signal alerts recheck the selected signal and open a prefilled ticket. Old links cannot trade a replacement signal.
- The market activity panel shows public Phoenix fills separately from posts and shared positions. Only explicitly labeled paper examples were posted for the demo.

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

Open [Home](http://127.0.0.1:8787/), [News](http://127.0.0.1:8787/news), [Callouts](http://127.0.0.1:8787/callouts), [Stocks](http://127.0.0.1:8787/stocks), [Copy Trade](http://127.0.0.1:8787/copy) or [Markets](http://127.0.0.1:8787/?market=SOL). The service binds to loopback by default. On macOS, `npm run mac` builds an ad hoc signed launcher beside your `Pings` or `Trigger` project folder. This requires Apple Command Line Tools. For local testing, keep the server key in your own private `.env`. To regenerate the Pings icons and outlined Inter wordmark, run `node scripts/icons.mjs`. Verify them with `node scripts/icons.mjs --check`. For frontend development run `npm run dev` beside the API and use `http://127.0.0.1:5173`.

| Variable | Use |
| --- | --- |
| `COINGECKO_API_KEY` | Server-side Pro API key. Keep it out of clients, source control and build arguments. |
| `PUMP_API_KEY` | Optional, server only. Use only after approval for this specific in-app display under [Pump’s terms](https://docs.pump.fun/terms/). Leave unset to skip direct Pump API requests. The public Tailgate reader needs no key. |
| `CG_DEMO=1` | Select the Demo endpoint for a Demo key. Access to the RWA endpoints depends on your plan. Only available quotes appear. |
| `SOLANA_RPC_URL` | Optional trusted Solana mainnet RPC endpoint. The public RPC can throttle requests. |
| `TRIGGER_DATA` | Persistent location for the SQLite file and price cache. Defaults to `data/`. |
| `HOST`, `PORT` | The default service listens on 127.0.0.1 port 8787. |

For native builds use JDK 21, Android SDK 37 and the included Gradle wrapper. See [Seeker setup and build instructions](seeker/README.md). The app supports Android 8 and later. [Seeker Connect](https://docs.solanamobile.com/solana-mobile-stack/seeker-connect) and Mobile Wallet Adapter let the wallet retain the keys. Desktop uses Solana Wallet Standard. The server verifies a one-time Ed25519 login signature and stores hashed session tokens with 30-day expiry. The device stores its session locally.

## How to interpret the numbers

- [CoinGecko crypto prices](https://docs.coingecko.com/reference/coins-markets) and the tokenized markets above supply prices, chart samples, volume, changes, simulations and setup inputs. Pings computes the setups. CoinGecko does not issue trading recommendations in the app.
- [Historical market charts](https://docs.coingecko.com/reference/coins-id-market-chart) provide hourly prices and rolling 24-hour USD volumes. Pings requires 24 contiguous prior hourly prices and a valid current rolling volume. Relative volume compares the current rolling volume with the mean of at least 20 valid rolling volumes from those prior samples. The volatility filter admits standard deviation between 0.08% and 12% of the mean.
- Support and resistance are the prior low and high. The exponential averages use periods 9 and 21 over the prior 24 samples, initialized with simple averages. RSI uses positive changes divided by absolute changes across 14 steps ending at the reference price. Flat windows read 50. Directional RSI equals RSI for longs and 100 minus RSI for shorts.
- A volatility distance equals one standard deviation of the 24 samples, bounded between 0.4% and 8% of the reference price. Trend setups need an EMA gap of at least 0.18 distances and price on the trend side of the slower EMA. Breakout requires a new extreme, directional RSI at least 55 and 1.05× relative volume. Momentum requires price up to 1.6 distances beyond the fast EMA, directional RSI from 54 to below 73 and at least 0.90× volume. Pullback requires a bounce in the trend direction within 0.4 distances of the fast EMA, directional RSI from 42 to 64 and at least 0.80× volume.
- Reversal only qualifies without a competing trend setup. It requires price within 0.6 distances of an extreme, at least 1.35 distances from the mean, RSI at least 69 near the high or at most 31 near the low, and volume from 0.75× to below 1.5×. Momentum, Breakout, Pullback and Reversal scale the stop distance by 1, 1.2, 0.85 and 1.1 respectively. The reference target uses twice the stop distance. A Phoenix ticket proposes a passive limit based on the reference price and Phoenix mark.
- Signal history records original levels when this running server first observes a trigger. The same signal keeps its ID as the reference price updates and ends on the first observed original TP or SL, a change in conditions, or 12 hours. A continuous trigger cannot rearm after a stop or target until it clears or reverses. Old links expire. Any change in the original quoted levels requires a fresh review. The log shows up to 100 recent signals per market. Missing observations during downtime cannot be reconstructed.
- The separate 30-day replay enters on a fresh hourly trigger and holds until the first sampled TP, SL or 12-hour exit. It allows one open trade per strategy, excludes entries too near the end of the data and deducts 0.055% of entry and exit value as assumed costs. The score shows sample count, losing trades, fraction of positive net returns, arithmetic mean per trade and maximum drawdown of compounded closed-trade equity from its prior peak. This omits intrahour movements, margin, funding, actual fills and leverage. It cannot predict returns.
- Signal counts represent distinct accounts with open positions for that particular signal. Paper and Phoenix counts stay separate. Trade records and attached theses remain visible after closing. A post may link only to its author's matching open position. Public profile results cover shared positions only. Guest accounts can be created freely, so a count is not proof of distinct people.
- Sync first to share open Phoenix positions for the selected symbol. To associate a particular trade, open a signal's discussion and deliberately link one eligible position. It must match your wallet, side and market and have opened since first observation. The link is permanent. The trader declares the association and Phoenix verifies the position. Counts exclude Phoenix data unverified for over three minutes.
- Paper positions simulate immediate fills at the current server reference price. Paper PnL uses the full simulated quantity once. It omits fees, funding and liquidation. A card trade stores its TP and SL. The running service closes it at the first fresh sampled quote at or through either level and sends an alert. Gaps, downtime and polling delays affect that fill. Paper trades opened with the general Trade button have manual exits only.
- [Phoenix](https://docs.phoenix.trade/sdk/orders) supplies perpetual marks, funding, open interest, fills and shared position history. An open position’s PnL is an estimate based on available mark and recorded cash flows. A closed position shows Phoenix’s reported net PnL. Sync requires the wallet owner’s consent and imports open positions for the selected symbol, including trades placed from other Phoenix clients. Shared positions stay public as they change or close. Recent shared positions refresh while the service runs.
- Live previews require a registered, funded Phoenix account. The server constructs a cross-margin market or limit order with two conditional exits, checks the live mark and runs an unsigned RPC simulation in the background. The clients check the signer, pinned market, lot size, price ticks, instruction layout and exit packet before wallet approval. Pings checks market receipts against the reviewed message or verifies the landed Phoenix instructions for a wallet-adjusted transaction. A receipt and a current holding answer separate questions. The wallet decides whether to sign and submit. Refreshing a private account never publishes a position or submits an order. Use Phoenix directly to inspect and cancel resting orders. Cross margin risks liquidation. Exits can fail to fill. Check your private positions in Pings and wallet activity before retrying an interrupted submission.
- Android uses a timed foreground service for optional live alerts and WorkManager for regular background checks. Background execution can be deferred by Android. These alerts are unsuitable as time-critical risk controls.

## Hosting and signing

The production web client and JSON API share an origin. The public release stages the signed APK and MP4 in `public/` during the Docker build. The source checkout keeps binaries separate. Use the GitHub release links or copy both files to `public/` before building to host them locally. Deploy the Dockerfile as one service with a persistent volume mounted at `/data`. Store the API key in the hosting provider's secret manager. Set `PUBLIC_ORIGIN` to the exact HTTPS site origin. The hosted service also supports `https://pings.trade` when Railway identifies it as the public domain. Each browser uses the API on its own host. Use a single replica for this SQLite build. The health endpoint is `/api/health`. Clients refresh Phoenix records on a schedule. Outages can delay exit notices and market changes.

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
TRIGGER_TEST_PHOENIX=1 node scripts/check-wallet.mjs
node --experimental-strip-types --test desktop/funds*.test.mjs
node --experimental-strip-types --test desktop/market*.test.mjs
node scripts/check-market.mjs
node scripts/check-cards.mjs
node --experimental-strip-types --test desktop/leverage.test.mjs desktop/phoenixSizing.test.mjs
node scripts/check-leverage.mjs
node scripts/check-guide.mjs
node scripts/check-insights.mjs
node scripts/check-copy.mjs
node scripts/check-stocks.mjs
node scripts/check-news.mjs
node --experimental-strip-types --test desktop/callouts.test.mjs desktop/homeCallouts.test.mjs
node scripts/check-callouts.mjs
node scripts/check-news-layout.mjs
node scripts/check-news-cards.mjs
node --test desktop/news-actions.test.mjs desktop/leverageReview.test.mjs
node scripts/check-news-expiry.mjs
node --experimental-strip-types scripts/check-phoenix.mjs
```

The market checks cover the protected packet, one explicit action, confirmed and interrupted receipts, and wallet fallback at seven screen widths. The wallet check optionally verifies that a fresh public address returns to its $10 ticket with a SOL fee warning. The account tests use an intercepted browser wallet and the same unsigned registration, deposit, withdrawal and close examples as the Android tests. They never broadcast a transaction. The guide check reads current opportunities and Phoenix tiers, applies a suggestion in a disconnected ticket and resets to 1×. It blocks all browser writes. The leverage check uses a disposable guest and a paper order on the QA service. It verifies the displayed maximum and downside, the stored size and close, direct Phoenix review, and the fallback when limits expire. It never signs. The news check exercises the current CoinGecko news and insights feeds, the event calendar and a ticket warning when an unlock is imminent. The read-only layout check tests List and Grid at phone, tablet and desktop widths, including keyboard controls, saved preferences and filter state. The news card check uses an isolated server to test bookmarks, per-market interpretation, alerts and a paper order when a story qualifies. The isolated gesture tests cover a signal changing during a tap. The separate expiry check injects a local calendar fixture and advances the browser clock through midnight UTC. The live card checks need at least one active setup. The copy checks need a sampled SOL or NVDA position on the corresponding market that remains open and unchanged through review. A real quote change during a run can legitimately prevent submission. The live checks use real setups. The gesture and expiry tests use isolated fixtures. To inspect coverage of all 42 markets on the main local service, use `node scripts/check-markets.mjs` with that service on port 8787. The final command above uses public network reads and unsigned simulation on a fresh, unfunded address. Tests never request a real wallet’s private key. See [API contract](API.md), [Android details](seeker/README.md) and [acknowledgements](NOTICE.md).
