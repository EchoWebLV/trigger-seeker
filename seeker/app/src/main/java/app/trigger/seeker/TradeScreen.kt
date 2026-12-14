package app.trigger.seeker

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.withResumed
import kotlinx.coroutines.delay

@Composable
internal fun OrderStatus(model: TriggerModel, attempt: Attempt, newOrder: () -> Unit) {
    val context = LocalContext.current
    val signature = attempt.walletSignature
    val awaiting = model.awaitingWallet && model.fundsPanel == null
    var acknowledge by remember(attempt) { mutableStateOf(false) }
    var now by remember(attempt) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(attempt) {
        while (!attempt.canClear(now)) {
            delay(1000)
            now = System.currentTimeMillis()
        }
    }
    val state = attempt.receipt
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val visible = !model.busy && model.fundsPanel == null
    LaunchedEffect(lifecycle, attempt, state, visible) {
        if (visible && attempt.market && state != ReceiptState.Pending) {
            withFrameNanos { }
            lifecycle.withResumed {
                if (model.page is Page.Trade && model.attempt === attempt && !model.busy && model.fundsPanel == null)
                    model.funds?.markOutcomeSeen(attempt)
            }
        }
    }
    LaunchedEffect(lifecycle, attempt) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            delay(attempt.receiptPollDelay())
            while (attempt.canPoll && attempt.receipt == ReceiptState.Pending && model.attempt === attempt) {
                model.checkOrderReceipt(attempt)
                if (attempt.receipt != ReceiptState.Pending && model.attempt === attempt) {
                    if (!model.busy && model.fundsPanel == null) model.funds?.refresh()
                    break
                }
                delay(RECEIPT_POLL_MS)
            }
        }
    }
    ScrollPage {
        Label("${attempt.symbol} · ${attempt.side} · ${if (attempt.market) "Market" else "Limit"} · ${timeLabel(attempt.time)}", color = direction(attempt.side))
        val title = when {
            awaiting -> "Waiting for wallet"
            state == ReceiptState.Confirmed && attempt.market -> "Market order filled"
            state == ReceiptState.Confirmed -> "Transaction confirmed"
            state == ReceiptState.Failed -> "Transaction failed"
            attempt.signature != null -> "Order submitted"
            else -> "Order status unknown"
        }
        val message = when {
            awaiting -> "Complete the request in your wallet. Trigger won’t retry this order."
            state == ReceiptState.Confirmed && attempt.market ->
                "Phoenix filled the entire entry and attached your exits. The position may have changed or closed since then."
            state == ReceiptState.Confirmed -> "A confirmed limit can remain unfilled. Check your live positions and resting orders."
            state == ReceiptState.Failed && attempt.market ->
                "The entry failed. No position opened from this order. A network fee may still apply."
            state == ReceiptState.Failed -> "Review the transaction and balances before placing another order."
            attempt.candidate != null ->
                "The wallet returned a transaction we haven’t matched to this order. Check your live positions and orders before retrying."
            signature != null && attempt.market ->
                "Waiting for confirmation. The fill is unknown. Check the transaction before placing another order."
            signature != null -> "Waiting for confirmation. A submitted order can remain unfilled."
            else -> "The wallet didn’t return a verifiable receipt. The order may still have filled. Check your live positions and orders before retrying."
        }
        Empty(title, message, IconArt.Clock) {
            if (awaiting) return@Empty
            if (attempt.receiptSaveFailed) {
                Body("Trigger couldn’t save this receipt. Keep a copy of the transaction link below before closing the app.", Down)
                Gap(12.dp)
            }
            PrivatePositions(model, attempt.symbol)
            if (state != ReceiptState.Pending) {
                Gap(12.dp)
                Action("View positions", Modifier.fillMaxWidth(), icon = IconArt.Positions, enabled = !model.busy) {
                    if (model.attempt === attempt && attempt.receipt == state && model.fundsPanel == null && !model.busy)
                        model.chooseMarket(attempt.symbol, Tab.Positions)
                }
            }
            if (state == ReceiptState.Pending) {
                Gap(8.dp)
                Body("A position can include earlier trades. It can’t confirm this order.")
            }
            if (signature != null) {
                val label = if (attempt.candidate != null && state == ReceiptState.Pending)
                    "Wallet transaction · unverified" else "View transaction"
                LinkRow(label, shorten(signature), IconArt.UpRight) {
                    context.browse("https://explorer.solana.com/tx/" + segment(signature))
                }
                Rule()
            }
            LinkRow("Orders and fills on Phoenix", "Review ${attempt.symbol} activity.", IconArt.UpRight) {
                context.browse(phoenixUrl(attempt.symbol))
            }
            Gap()
            if (state == ReceiptState.Pending) {
                val seconds = ((attempt.time + UNKNOWN_WAIT_MS - now + 999) / 1000).coerceAtLeast(0)
                Body(when {
                    seconds > 0 -> "Wait $seconds seconds before starting another order. This one may still settle."
                    attempt.market -> "Check your wallet and Phoenix fills first. This order could still fill. Trigger will recheck your account."
                    else -> "Starting a new order requires a fresh Phoenix account check."
                })
                Gap(8.dp)
            }
            key(state) {
                val label = when {
                    !attempt.market -> "New order"
                    state == ReceiptState.Pending -> "I checked my wallet · New ticket"
                    else -> "New ticket"
                }
                Action(label, Modifier.fillMaxWidth(), bright = false, enabled = !model.busy && attempt.canClear(now)) {
                    if (model.attempt !== attempt || attempt.receipt != state || model.busy) return@Action
                    if (!attempt.market && state == ReceiptState.Pending) acknowledge = true else newOrder()
                }
            }
            Gap(12.dp)
            SyncAction(model, attempt.symbol)
        }
    }
    if (acknowledge) Confirm("Checked Phoenix?",
        "Check open orders and recent fills before continuing. Starting a new order won’t cancel the previous one.",
        "I checked Phoenix", { acknowledge = false }) {
        acknowledge = false
        newOrder()
    }
}

@Composable
internal fun ReviewOrder(model: TriggerModel, preview: LivePreview, changed: Boolean, invalidation: String?,
                         cancel: () -> Unit, submit: () -> Unit) {
    val ticket = preview.ticket
    val source = ticket.source
    val order = preview.order
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(preview) {
        while (now < preview.expires) {
            delay(250)
            now = System.currentTimeMillis()
        }
    }
    val seconds = ((preview.expires - now + 999) / 1000).coerceAtLeast(0)
    ScrollPage {
        Label("Mainnet · cross margin")
        Gap(7.dp)
        Heading("${order.symbol} ${order.side} · Limit", 28, color = direction(order.side))
        if (isTokenized(order.symbol)) {
            Gap(6.dp)
            Body("Phoenix perpetual contract. You receive no ownership of the underlying asset.")
        }
        Gap(10.dp)
        Body(when {
            invalidation != null -> invalidation
            changed && source != null -> COPY_CHANGED
            changed -> "Setup changed. Return to the market for the latest levels."
            seconds == 0L -> "Quote expired. Request a new preview."
            else -> "Expires in $seconds seconds"
        }, PaperWhite)
        Gap(18.dp)
        if (source != null) {
            PairRow("Copy once · ${source.venue}", shorten(source.wallet))
            Body("You control this Phoenix order. Source changes never adjust your exits.")
            Gap(12.dp)
        }
        Rule()
        PairRow("Wallet", shorten(order.address))
        val market = order.market
        val units = market.units(order.baseLots)
        ticket.sizing?.let {
            SizingRows(it)
            PairRow("Requested value", money(ticket.usd))
        }
        PairRow("Notional", exactUsd(preview.notional))
        PairRow("Size", "${units.stripTrailingZeros().toPlainString()} ${order.symbol}")
        PairRow("Limit", exactUsd(market.price(order.entryTicks)))
        PairRow("Take profit", exactUsd(market.price(order.targetTicks)), Up)
        PairRow("Stop trigger", exactUsd(market.price(order.stopTicks)), Down)
        ticket.riskUsd?.let { PairRow("Risk budget", money(it)) }
        ExposureRows(order.exposure(), ticket.sizing)
        PairRow("Estimated fee", exactUsd(order.fee))
        PairRow("Stop tolerance", "1% + tick rounding")
        val account = preview.account?.takeIf { it.current(order.symbol, now) }
        if (account != null) {
            CrossRows(account, order.side, preview.notional.toDouble())
            Gap(12.dp)
        } else Body("Current account leverage unavailable.")
        Rule()
        UpcomingNotice(model, order.symbol)
        Gap(15.dp)
        Body("This passive limit may remain unfilled. Cross margin can expose your entire balance to liquidation. Conditional exits may not fill. Network fees apply." +
            if (order.createsAccount) " Creating a conditional orders account may also require SOL for rent." else "")
        Gap(12.dp)
        Body("Estimates exclude fees and slippage. Review the transaction in your wallet. You can choose to sync and share positions after submission.")
        Gap(20.dp)
        Action("Review in wallet", Modifier.fillMaxWidth(),
            enabled = !model.busy && seconds > 0 && model.fresh && !changed && invalidation == null,
            loading = model.busy, icon = IconArt.Wallet, onClick = submit)
        Gap(10.dp)
        Action("Back to order", Modifier.fillMaxWidth(), bright = false, enabled = !model.busy, onClick = cancel)
    }
}
