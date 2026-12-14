# Credits

Trigger uses [CoinGecko API](https://www.coingecko.com/en/api) for crypto spot and tokenized reference data and [Phoenix](https://docs.phoenix.trade/sdk/orders) for derivatives markets. [Hyperliquid](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api) supplies public position and trade data. The Seeker project starts from the [official Kotlin Compose template](https://templates.solanamobile.com/) and uses [Seeker Connect](https://docs.solanamobile.com/solana-mobile-stack/seeker-connect) and Mobile Wallet Adapter.

The current browser and Android market logos use original files from [CoinGecko crypto markets](https://docs.coingecko.com/reference/coins-markets) and [tokenized assets](https://docs.coingecko.com/reference/rwas-markets). [Image sources and checksums](public/icons/sources.json) map symbols to CoinGecko IDs. The legacy SVGs in `public/icons` come from [Web3Icons](https://github.com/0xa3k5/web3icons/blob/main/LICENCE). Desktop interface icons use Lucide. Wallet links use [qrcode.react](https://github.com/zpao/qrcode.react) with [Project Nayuki’s QR Code generator](public/licenses/QRCode.txt). Inter and IBM Plex Mono are self-hosted through Fontsource. The corresponding notices are in [public/licenses](public/licenses/). Brand names and marks belong to their owners. Their presence does not indicate endorsement.

[Data by CoinGecko API](https://www.coingecko.com/en/api) includes news metadata and AI-generated coin insights. Publishers retain rights to their articles. Links open the original sources. The app does not fetch or republish full articles.

[Data: PatternPlus](https://pattern.plus) supplies the [unlock and event calendar data](https://pattern.plus/developers) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Trigger filters to supported markets and dates, distinguishes projected supply from scheduled releases and formats the figures. Calendar entries can change.

[Pump.fun](https://docs.pump.fun/terms/) is an optional approved developer source for in-app callouts. [FOMO](https://fomo.family/) is linked externally. The public deployment does not mirror either service’s social feed.

The Android app verifies market-order receipts with Google LLC’s [Tink](https://github.com/google/tink) 1.7.0. Its [Apache 2.0 license](seeker/app/src/main/assets/tink-license.txt) is included in the APK.
