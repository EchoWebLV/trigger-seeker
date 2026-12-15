# Pings for Seeker

Native Kotlin and Jetpack Compose, Android 8 or later. The application ID is `app.trigger.seeker`.

Home opens on Market pulse. Page through groups of five coins or tap a signal for details. Explore opens the market browser. With an older server, the app can show fresh quotes while signal data is unavailable.

## Run locally

Use JDK 21, the Android SDK with platform 37.0, and a connected Android device or emulator. Set `ANDROID_HOME` and `JAVA_HOME` for your installation. Start the Pings service from the repository root as described in the main README, then run these commands from `seeker/`.

```sh
./gradlew :app:assembleDebug
adb reverse tcp:8787 tcp:8787
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n app.trigger.seeker/.MainActivity
```

Debug builds initially request `http://127.0.0.1:8787`. The top right settings control accepts a trusted HTTPS origin. Changing servers signs you out and discards local account state. Cleartext requests are limited to debug builds and loopback hosts.

For distribution, supply your production origin at build time. The Gradle property accepts HTTPS with an optional port and trailing slash. Paths, credentials, query strings and fragments are rejected. The generated default is used only when there is no saved server. Without the property, release builds ask for a trusted HTTPS origin on first launch.

```sh
./gradlew :app:assembleRelease -PtriggerOrigin=https://example.com
```

Replace the example with your HTTPS origin. The 1.12.0 release (version code 16) is non-debuggable with shrinking disabled because R8 removed a Room constructor needed at startup by WorkManager. Before re-enabling shrinking, verify a clean install, scheduled alerts and wallet login. Sign the release APK with your Android certificate and publish Digital Asset Links for the chosen origin before distribution. The project includes no private keys.

## Open a live position

1. Tap **Trade** on the market you want. Eligible markets open on **Phoenix Live** with **Market** selected. Choose **Long** or **Short**, choose $10, $25, $50, $100 or a custom USD amount, then set a whole-number leverage multiplier. Review the estimated notional. Every new trade starts at 1x.
2. Check the Phoenix mark, worst fill, take profit (TP) and stop loss (SL). Manual and copied orders start with a 4% target and 2% stop based on the first fresh mark, rounded to market ticks. These prices stay fixed as the mark moves. Edit either field or tap **Reset levels** to recalculate from the latest mark. Setup tickets keep the signal’s own exits.
3. Connect and fund the account if needed. These steps never submit the ticket. Check the selected wallet, exposures and conditional exits again before tapping **Open Long on Phoenix** or **Open Short on Phoenix**. Pings validates the unsigned transaction, refreshes the account and market, then opens the wallet for your approval. Leaving the app during these checks requires another deliberate tap.
4. Review the transaction in the wallet. Approval uses real money on Solana mainnet. The entry must fill completely within 0.30% of the rounded reference in the adverse direction, or it cancels without resting on the book. Size rounds down to whole lots and actual value depends on the fill. The same transaction attaches a TP limit and an SL with 1% slippage tolerance plus tick rounding, sized for this order. Either exit can fail. Trading fees, network fees and SOL rent may apply. All cross collateral can be at risk.
5. A submitted transaction awaits confirmation. **Market order filled** means the full entry executed. The position can change or close afterward. **View private Phoenix positions** shows the current account in the app. A failed transaction opens no position and can still cost network fees. For an unknown result, check the wallet and Phoenix before acting.

From **Positions**, **Add** opens a new market ticket on the existing side at 1×. Check the additional size and exits. A change to the original lots or entry price requires a fresh review. **Close** opens the full reduce-only close review. Always check the account and approve in the wallet.

A changed setup or copy blocks its order. **Open manual market ticket** keeps the symbol, direction and sizing amount. It resets leverage to 1x and starts with new editable exit prices. A dollar risk budget never becomes the sizing amount.

Choose **Limit** for a passive entry, with a separate preview and wallet review. Choose **Practice with paper** for a public simulation. Pings never switches a failed market order to either alternative.

## Markets, opportunities and alerts

- Tap the market symbol to search by ticker or name and filter by **Crypto**, **Stocks**, **ETFs** or **Commodities**. The same filters are available under **Explore → Setups**. The app bundles logos for 20 crypto markets, 16 stocks, four ETFs and two commodities. Quote availability varies.
- CoinGecko provides crypto spot prices and tokenized reference prices for stocks, ETFs and commodities. The charts, signals, replays and paper trades use these prices. Public exchange positions and live orders are perpetual contracts. Their prices can differ from the reference. Trading them gives you no ownership of the underlying asset.
- Gold and silver require isolated margin on Phoenix. Pings supports paper orders only for these markets. A restricted or unconfirmed Phoenix session also pauses live orders. A stale room pauses both paper and live entries.
- **Market** shows up to three active setups. A market can have none. Open **Opportunities** or the **Explore** tab to see triggers across markets, with watched strategies first and newer signals next. Coverage shows how many markets completed the scan. A rank does not predict profitability.
- **Suggestion** shows a 3× to 10× multiplier when a live setup qualifies. Indicator alignment describes current volume, trend and RSI. It does not estimate the probability of winning. It checks Phoenix size tiers and limits the estimated stop loss to 6% of a $10 sizing amount with no existing position. Fees, slippage and gaps can raise losses. Your balance and position can lower the available multiplier.
- On a matching ticket, tap **Use 5×** (or the value shown) to change only the leverage field. Orders still start at 1×. Editing the exits, switching to dollar risk or losing fresh data hides the shortcut. You can still enter your own multiplier up to the current maximum. The shortcut never submits an order. A market suggestion also checks the current mark, stop distance and your account.
- **Explore** has separate **Setups**, **Solana** and **News** views. In Solana, browse trending pools or paste a full mint address and tap **Find**. Open a row to compare USD liquidity, volume and 24-hour activity, copy the exact mint or inspect the pool on GeckoTerminal. This research view uses CoinGecko data and cannot open a trade. Token names can repeat.
- Tap **Details** or any watchlist strategy for the trade rationale, RSI 14, EMA 9 and 21, volatility, support, resistance and relative volume. The volume ratio uses rolling 24-hour USD volume against its recent average. Every sample covers a day.
- The 30-day hypothetical scorecard uses hourly CoinGecko spot or tokenized reference samples. It shows completed trades, losses when available, win rate, average net return per trade and maximum drawdown. It combines both directions for each strategy and flags negative averages and samples below ten trades. Open **30-day replay** for the underlying trades. The model omits funding, leverage and intrahour movements. **Signal history** shows the original levels and observed outcomes for signals recorded by this server.
- Watch a strategy and enable **Device alerts** in the bell inbox. **Lock screen signals** is a separate opt-in for public setup notifications while the device is locked. Android notification settings still apply.
- Enable **Live alerts** from the inbox or Settings for up to one hour. The foreground service checks about every 20 seconds, uses extra battery and displays a notification with a **Stop** action. It also stops on logout, a server change or loss of notification access. Delivery can be delayed. No session restarts automatically. The 15-minute WorkManager schedule remains in place.
- Open **Follow traders** in Alerts, tap a profile, then **Follow**. Select **Review exit** on a follower alert or tap its notification to see the closed position, earliest attached thesis from its lifetime and your open positions in the same market. Paper results are simulated. Phoenix records show their last sync and flag stale data after three minutes. A missing position never opens a substitute. Exit alerts never place orders.
- Add **Pings Opportunities** from the launcher's widgets menu. Its top signal, entry, TP, SL and update time are visible to anyone looking at the home screen. Tap the refresh icon to scan again. The open app checks for updates about every 15 seconds. Android schedules background work at roughly 15-minute intervals and can defer it.
- A setup, signal notification or widget checks the exact signal before opening a ticket. Eligible setups start on **Phoenix Live** at $10 and 1x. Choose **Practice with paper** for a simulation. Stale or expired links cannot select another trade. Switching accounts or servers clears notifications and resets the widget. No shortcut submits an order.

## News and calendar

Open **News** from the top bar or **Explore**. Choose **All markets** or a ticker. Changing the news filter leaves the trade market alone. Tap a market quote to open its chart.

- **Latest** shows headlines and publisher links. **AI** shows summaries from CoinGecko. Topic labels come from headlines and can miss context.
- Pings labels related markets **Bullish**, **Bearish** or **Mixed** using headline rules and explains its interpretation. A headline can be incomplete. For stories with several markets, check the selected ticker.
- Use **Trade-ready** to find fresh stories that agree with an active setup. The Phoenix button opens a live ticket at the selected **Order size**, initially $10 at 1x. Check the mark, worst fill, take profit and stop loss. For practice, choose a paper amount and tap the paper button to open a **public simulation at 1x** at the current quote. If asked to join, return to the card and tap again after signing in. Check **Positions** before retrying an interrupted request.
- **Setup** opens the rationale and discussion. **Watch** follows the named market’s Breakout strategy. It can notify you of a future trigger and never places a trade.
- **Calendar** shows available unlocks, projected supply changes, votes, macro releases and estimated earnings dates in UTC. Select a type to narrow the list. Check the linked source for timing and revisions.
- An upcoming date for a market can appear on the chart and order review. These notices never submit or resize a trade. When coverage is missing or cached, check the source before acting.
- **Callouts** opens recent Pump.fun posts for the selected market. FOMO opens externally.

## Pump.fun callouts

- On **Home**, the ring on a coin shows the long and short shares of sampled open accounts. Tap the coin for counts, venues and age. Percentages need at least three recent accounts. Tap the megaphone for the most recent matched post and its market feed.
- Tap **Callouts** next to **News** for the full feed. **Markets** shows perpetual contracts matched to Pings’s registry. Filter by ticker or search by author, token address or text. **All posts** includes tokens outside those markets. Tokens sharing a ticker stay separate.
- Tap a post to read the original on Pump.fun. Tap a supported market to see its chart. Where available, the card shows the author's photo, current Hyperliquid position and a comparison with the 24-hour move, active setups and sampled accounts. The author may have changed positions since posting. Callouts do not supply orders to Copy Trade.
- Pings reads a sample from Tailgate. The app checks for new data about every 30 seconds while the feed is visible and discards expired posts. It needs no wallet or Pump.fun login. Older servers without callout data keep their existing Home controls.

## Copy Trade

- Go to **Copy Trade** beside **Theses**. Tap the symbol to change markets. **Positions** shows trades shared in Pings, **Theses** collects traders’ published reasoning, and **Copy Trade** tracks a sample of public Phoenix and Hyperliquid positions. You can reach **Profile** in the top bar.
- Filter by venue. SPY and QQQ have Phoenix coverage only. A position’s USD value and average entry belong to the source trader. The comparison uses the current CoinGecko spot or tokenized reference price against their average entry. It does not account for position direction, fees or funding. Market context describes observed conditions. A trader’s own thesis appears separately when available.
- **Follow exit** subscribes to that position until it closes. **Unfollow** removes the alert even if its data is delayed. Exit notifications reopen Copy Trade on the relevant market. They never close your position. Monitoring and Android notification delivery can be delayed.
- **Copy on Phoenix** opens a $10 ticket in the same market and direction. The source trader’s size and future changes do not adjust your trade. Choose **Practice with paper** to simulate the copy. A simulated copy requires a manual close.
- For a live copy, review your entry terms, take profit, stop loss and amount before opening the wallet. Hyperliquid is read-only. An account on Phoenix, a compatible Solana wallet and explicit approval are required for live orders. The actual entry may differ from the source trade.
- The active list refreshes about every 30 seconds. A source must have been observed within the last two minutes to be copied. Pings checks the exact source version again before a wallet request. If the position changes or the check expires, return to Copy Trade and review fresh data.
- A private server needs the Copy Trade endpoints under `/api`, including `copy/{symbol}`, `copy-watch`, `copy-check/{symbol}`, and source validation for `paper` and `preview`.

## Leverage and position size

- Every new ticket and every switch to **Phoenix Live** starts at **1x**. Enter an amount and a whole-number multiplier, or tap **Max** to use the current size limit. A $25 sizing amount at 3x requests a $75 position. The total must fit the paper limit of $1,000,000 or the Phoenix limit of $100,000. **Dollar risk** calculates size separately and never applies a multiplier.
- The maximum depends on the market, entry and resulting position. Phoenix tiers can reduce leverage as size grows. Paper treats each simulation separately. Live estimates include the existing position. Market entries block a position in the opposite direction. A passive limit can reduce or reverse that position. If the limit changes, review the new amount or choose **1x**. Pings never raises leverage automatically.
- Tickets with exits show estimated dollars gained at the target and lost at the stop. Loss can exceed the sizing amount. Manual and copied paper trades show the loss on a 1% adverse move and require a manual close. Simulations omit funding and liquidation. Public paper records include the multiplier and sizing amount above 1x.
- For a connected wallet, **Cross account** shows effective collateral, current gross position value divided by collateral and an estimate after a full fill. The preview uses the actual rounded order. Estimates exclude open orders, price changes, costs and other fills. The sizing multiplier changes the order value. It never sets isolated margin, transfers collateral or caps losses. The whole cross balance can be at risk.
- Private servers need public `GET /api/sizing/{symbol}` for market limits and authenticated `GET /api/exposure/{symbol}` for live account data. Market limits expire after 60 seconds and account data after 20 seconds. Missing or stale data blocks every market order, including 1x, and all other sizing above 1x. The live sizing amount must fit effective collateral. The server still checks the exact order. The app keeps account estimates in memory and rejects inconsistent leveraged previews before requesting a signature.
- Pings checks both snapshots again before opening the wallet for any market order or leveraged limit. A changed net position, a lower limit that rules out the order, or an increase of at least 0.1x in current or projected account leverage requires a new preview. A later refresh cannot restore an invalidated review.
- If Pings cannot read a paper order receipt, check **Positions** before retrying. An interrupted or unreadable response can still mean the position opened. Pings never retries a submission automatically.

## Phoenix account and funding

1. Open a live ticket or choose **Phoenix account** in **Positions**. Connect your Solana wallet. The login message verifies your address. Every subsequent action needs its own review and wallet approval.
2. If the wallet has no Phoenix trader, choose **Set up Phoenix** on the ticket, then **Review registration**. Check the wallet, SOL fee and estimated rent. Your wallet signs the setup transaction and Phoenix co-signs and submits it. This step transfers no USDC.
3. Choose **Add USDC**. A $10 ticket at 1x with $3 of available margin suggests 7 USDC before fees. Edit the amount or cancel. Dollar risk never prefills a deposit. Check the source wallet, amount and network costs. Approve only the intended transaction. All cross collateral can be at risk.
4. Once the deposit is confirmed and the fresh account covers your sizing amount, choose **Back to order**. The ticket keeps its amount, levels and leverage through funding. Review the entry, TP and SL and approve the order separately. A confirmed passive limit can remain unfilled.
5. Check your private positions in **Positions** or from the trade result, even if an order receipt is unconfirmed. **Phoenix account** also shows the count of resting orders. **Close** requests an immediate full-size, reduce-only trade within 1% of the reviewed mark. It cancels if it cannot fill in full. Check positions after confirmation. Other orders may remain open. Manage resting orders on Phoenix.
6. Closing leaves funds on Phoenix. Choose **Withdraw** to send USDC back to the same connected wallet. The estimated maximum reserves the Phoenix fee. Withdrawal reduces collateral and may increase liquidation risk. Check your wallet for settlement.

When you return to a market ticket after seeing its verified outcome, Pings rechecks that receipt and your current account. A fresh ticket requires a new Open action and wallet approval. If the result is unknown, check your wallet and position before acknowledging the warning.

**Live P&L** uses the [Phoenix entry and mark](https://docs.phoenix.trade/phoenix/margin-and-risk/entry-price-pnl) for the open position. The dollar value is unrealized, before fees and funding. Servers with no cost basis leave this value unavailable.

Account balances and positions stay in memory. An outstanding transaction leaves a private action, timestamp and optional signature on the device. A market receipt that differs from the original message may also retain its unsigned preview and simulation slot for authenticated verification. A fresh position is visible independently of this check. Pings polls for confirmation and never resubmits automatically. If confirmation is unavailable, check both the wallet and Phoenix before acting. A local warning can be cleared after 90 seconds with refreshed balances and explicit acknowledgment. Clearing it cannot cancel a transaction.

Private servers must provide authenticated `GET /api/phoenix-account`, `POST /api/phoenix-intent`, `POST /api/phoenix-register` and `GET /api/phoenix-receipt/{signature}`. For wallet-adjusted market transactions, support authenticated `POST /api/phoenix-order-receipt`. Older services leave those receipts unverified. Registration uses the wallet’s sign-only operation. Other Phoenix actions use sign and send. The app checks packet accounts, instruction data, ownership and amounts before review. Live entry also requires a wallet balance for SOL fees and a Phoenix account snapshot less than 20 seconds old.

## Accounts and orders

- Read market rooms without an account. Guests can post, follow and paper trade. Signing out loses access to a guest account.
- Seeker Connect uses the certified wallet when available and falls back to Mobile Wallet Adapter. Pings requests a one-time challenge from `POST /api/nonce` before opening the wallet and submits the signed login message after Pings returns to the foreground. Private servers must support the Pings challenge format on that endpoint. Older Trigger clients can continue to sign in to a Pings server. The wallet controls its own keys.
- An eligible setup starts on **Phoenix Live** with its direction fixed. The market reference is the Phoenix mark you see when you tap Open. Drag the green take profit (TP) and red stop loss (SL) lines, edit either price directly, or use **Reset levels**. A change to the original signal plan invalidates the ticket.
- Choose **Dollar risk** on a manual live limit or an eligible setup in limit or paper mode. The estimated notional is the USD risk times entry divided by the distance from entry to stop, rounded down to cents. Paper uses the spot or tokenized reference price and Phoenix uses the selected passive limit. The app checks risk again at the actual rounded Phoenix prices and quantity. These estimates exclude fees, gaps and slippage. A stop cannot guarantee a maximum loss.
- Paper trades simulate execution at the server’s current spot or tokenized reference quote. They are public. For setup trades the server closes the simulation on the first sampled TP or SL crossing. Gaps and polling delays affect the result. Manual paper trades from **Trade** have no automatic exits.
- For a passive limit, choose **Limit** and then **Preview Phoenix order**. Manual limits require a direction, passive entry price, take profit and stop loss. A setup supplies its own passive limit, which can differ from the chart price. An eligible, funded account is required. Review the rounded size, fees and conditional exits before opening your wallet. Pings requests a signature only after explicit review. Check the transaction shown by your wallet and manage fills or cancellations on Phoenix.
- For entry orders, the client checks the legacy transaction’s single signer, Phoenix program, instruction types, market account, direction, ticks, lots and conditional exit payloads. The app pins 42 Phoenix market addresses and their price and quantity scales. Checks use exact USD prices and base units calculated from those pins. Market entries also require the matching Phoenix asset ID, full-fill minimum, protected price and conditional exits for the exact entry size. A server returning a passive packet for a market order is rejected. A missing or mismatched market is rejected. The configured service provides fee estimates, simulation and public position updates. Use only a server you trust.
- Before signing, Pings records a pending attempt privately on the device, scoped to the current wallet, user and server. An interruption can leave the result unknown. Check Phoenix open orders and recent fills before starting another order. Pings never resubmits automatically. Choose **New order** to clear the local receipt and start a blank form. This does not cancel any Phoenix orders.
- To regenerate the Android registry after reviewing the SDK market data, run `node scripts/pin-markets.mjs` from `seeker/`. It reads `../desktop/phoenix-markets.json` and `../desktop/rwa-markets.json`. It verifies each bundled icon against `../public/icons/sources.json` before copying it into the Android resources. Inspect the generated `PhoenixMarkets.kt` diff and run the tests before distribution.

## Shared results

- Choose **Sync Phoenix positions** and confirm to publicly share open positions for that wallet and symbol. Submission alone does not sync. In a signal's **Details**, choose a shared open position in the same direction opened since the signal started. Confirming the link is permanent. Phoenix verifies the position. The trader declares the link.
- Participant counts cover unique traders in the current signal with open paper positions or recently verified open Phoenix positions. Profiles separate public records by mode. Closed P&L covers shared positions only. Attach an open position when publishing a thesis to show its result after close.

## Verification

```sh
./gradlew :app:test :app:lintDebug :app:assembleDebug :app:assembleRelease
```

The JVM tests cover private account expiry, exact USDC shortfalls, withdrawal fees, registration and transfer packets, whole-position closes, receipt polling, interrupted approvals, duplicate suppression, tier interpolation, opposite-side orders, exact cents, collateral and snapshot expiry, preview metadata, unleveraged News shortcuts, public paper sizing and manual Phoenix checks. They also cover JSON parsing, category and venue filters, missing metrics, stale reference prices, isolated contracts, session changes before wallet approval, source identity and expiry, one-time copy order fields, exact signal and exit routing, thesis timing, delayed Phoenix syncs, bounded live polling, Solana mint and pool validation, scorecards, participant eligibility, drag limits, risk sizing, custom exits and rounded orders. Other tests cover safe server selection, wallet challenges and signatures, interrupted requests, account isolation, chart direction and range failures, and long and short Phoenix market and limit packets with and without account creation. The tests never load a wallet or submit transactions.
