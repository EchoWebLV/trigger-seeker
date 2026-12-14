package app.trigger.seeker

import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.math.BigDecimal

@Composable
internal fun WatchFunds(model: TriggerModel, session: FundsSession) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val marker = session.attempt
    LaunchedEffect(lifecycle, session, marker) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (model.busy) delay(100)
            if (session.pending && marker?.signature != null) session.checkReceipt(model::receipt)
            while (true) {
                val wait = session.pollDelay()
                when {
                    wait > 0 -> delay(wait)
                    model.busy || session.loading || session.checking -> delay(500)
                    else -> session.refresh()
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.ConnectForPhoenix(model: TriggerModel) {
    val host = LocalActivity.current as ComponentActivity
    var switching by remember { mutableStateOf(false) }
    Body("Sign a login message to see your balance. Setup, deposits and orders each need separate approval.")
    Gap(12.dp)
    Action("Connect wallet", Modifier.fillMaxWidth(), icon = IconArt.Wallet, enabled = !model.busy) {
        if (model.user != null) switching = true else model.login(host)
    }
    if (switching) Confirm("Switch profile?", "You’ll lose access to this guest profile after signing in with a wallet.",
        "Connect wallet", { switching = false }) {
        switching = false
        model.login(host)
    }
}

@Composable
internal fun TicketFunds(model: TriggerModel, account: PhoenixAccount?, sizingUsd: Double?) {
    val session = model.funds
    Column(Modifier.fillMaxWidth().background(Panel, RoundedCornerShape(18.dp)).padding(15.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Glyph(IconArt.Wallet, 20.dp)
            Spacer(Modifier.width(8.dp))
            Heading("Phoenix account", 18, Modifier.weight(1f))
            session?.let { Text(shorten(it.address), color = Muted, fontFamily = Mono, fontSize = 12.sp) }
        }
        Gap(10.dp)
        when {
            session == null -> ConnectForPhoenix(model)
            session.pending -> {
                Body(if (session.checking) "Checking your transaction." else FUNDS_UNKNOWN)
                Gap(8.dp)
                Action("Check transaction", Modifier.fillMaxWidth(), enabled = !model.busy) {
                    model.openFunds(inTicket = true)
                }
            }
            account == null -> MissingBalance(model, session)
            !account.registered -> {
                Body("Register this wallet to start trading. You’ll review the SOL cost before signing.")
                Gap(12.dp)
                Action("Set up Phoenix", Modifier.fillMaxWidth(), enabled = !model.busy) {
                    model.openFunds(inTicket = true)
                }
            }
            else -> {
                val gap = account.shortfall(sizingUsd)
                PairRow("Est. available margin", money(account.availableUsd))
                PairRow("Wallet USDC", priceInput(account.walletUsd))
                if (account.walletSol == 0.0) {
                    Body("Add SOL to this wallet for network fees and rent.")
                    TextButton(onClick = { model.openFunds(inTicket = true) }, enabled = !model.busy) {
                        Text("Check wallet balances")
                    }
                } else if (account.needsDeposit(sizingUsd)) {
                    Body(if (gap.isNotEmpty()) "Add $gap USDC to cover your sizing amount before fees."
                        else "Fund your cross account with USDC from this wallet.")
                    Gap(10.dp)
                    Action(if (gap.isEmpty()) "Add USDC" else "Add $gap USDC", Modifier.fillMaxWidth(), enabled = !model.busy) {
                        model.openFunds(inTicket = true, action = FundsAction.Deposit)
                    }
                } else {
                    TextButton(onClick = { model.openFunds(inTicket = true) }, enabled = !model.busy) {
                        Text("Manage funds and positions")
                    }
                }
            }
        }
    }
}

@Composable
private fun MissingBalance(model: TriggerModel, session: FundsSession) {
    val scope = rememberCoroutineScope()
    if (session.loading) Body("Checking wallet and Phoenix balances…")
    else {
        Body(if (session.unavailable) "Couldn’t verify this Phoenix account." else "Fresh balances are required.")
        TextButton(onClick = { scope.launch { session.refresh() } }, enabled = !model.busy) {
            Text("Refresh balances")
        }
    }
}

// Keep edits through Back from review. A handoff or a new wallet always starts a new form.
private class TransferDraft(initial: FundsAction?) {
    var action by mutableStateOf(initial)
    var input by mutableStateOf<String?>(null)
    fun select(next: FundsAction) {
        if (next != action) input = null
        action = next
    }
}

// This modal leaves the underlying ticket in composition, including the reviewed
// signal identity, edited levels, sizing mode, amount and leverage.
@Composable
internal fun FundsDialog(model: TriggerModel, panel: FundsPanel) {
    val session = model.funds
    val back = {
        if (!model.busy) {
            if (panel.review == null) model.dismissFunds() else panel.review = null
            model.fundsError = null
        }
    }
    Dialog(onDismissRequest = back, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxSize().background(CanvasBlack).windowInsetsPadding(WindowInsets.safeDrawing).imePadding()
            .widthIn(max = 680.dp)) {
            val scope = rememberCoroutineScope()
            Row(Modifier.fillMaxWidth().padding(6.dp), verticalAlignment = Alignment.CenterVertically) {
                TappableIcon(IconArt.Back, "Back", onClick = back)
                Heading(if (panel.review == null) "Phoenix account" else "Review transaction", 19, Modifier.weight(1f))
                if (session != null && panel.review == null) TappableIcon(IconArt.Refresh, "Refresh balances") {
                    if (!model.busy && !session.loading && !session.checking) scope.launch { session.refresh() }
                }
            }
            if (model.busy) LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp))
            model.fundsError?.let { Text(it, color = Down, modifier = Modifier.padding(horizontal = Pad)) }
            if (session == null) ScrollPage {
                Label("Solana mainnet · USDC")
                Gap()
                ConnectForPhoenix(model)
            } else {
                WatchFunds(model, session)
                val now by produceState(System.currentTimeMillis(), session) {
                    while (true) {
                        delay(500)
                        value = System.currentTimeMillis()
                    }
                }
                val review = panel.review
                val draft = remember(session, session.attempt) {
                    TransferDraft(panel.action?.takeUnless { session.pending })
                }
                val account = session.current(now)
                key(review) {
                    if (review != null) FundsReview(model, panel, session, account, review, now, back) { panel.review = null }
                    else AccountBody(model, panel, session, account, now, draft)
                }
            }
        }
    }
}

// A wallet snapshot is independent of order status and the public room feed.
// Never infer a fill (or a failed trade) from a change in net position.
@Composable
internal fun PrivatePositions(model: TriggerModel, featured: String) {
    val session = model.funds
    if (session == null) {
        LinkRow("My live positions", "Connect a wallet to view your private Phoenix account.", IconArt.Wallet) {
            model.openFunds()
        }
        return
    }
    if (model.fundsPanel == null) WatchFunds(model, session)
    val scope = rememberCoroutineScope()
    val now by produceState(System.currentTimeMillis(), session) {
        while (true) {
            delay(1_000)
            value = System.currentTimeMillis()
        }
    }
    val account = session.current(now)
    Column(Modifier.fillMaxWidth().background(Panel, RoundedCornerShape(18.dp)).padding(15.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Heading("My live positions", 20, Modifier.weight(1f))
            TappableIcon(IconArt.Refresh, "Refresh private positions") {
                if (!model.busy && !session.loading && !session.checking) scope.launch { session.refresh() }
            }
        }
        Label("Private · ${shorten(session.address)}" + (account?.let { " · ${timeLabel(it.asOf, "HH:mm:ss")}" } ?: ""))
        if (account == null) {
            Gap(10.dp)
            MissingBalance(model, session)
        } else {
            LivePositionRows(account, featured, !model.busy && !session.pending,
                add = if (model.canAddPosition) ({ model.addPosition(session, it) }) else null) {
                model.reviewClose(session, it)
            }
        }
        LinkRow("Phoenix account", if (session.pending) "Check your pending transaction"
            else "Manage balances and withdrawals", IconArt.Wallet) { model.openFunds() }
    }
}

@Composable
private fun ColumnScope.HoldingPerformance(position: WalletPosition) {
    Gap(10.dp)
    Label("Unrealized P&L")
    val color = position.unrealizedPnlUsd?.let(::changeColor) ?: Muted
    Text(buildAnnotatedString {
        append(position.pnlText())
        position.pnlPercent()?.let {
            withStyle(SpanStyle(fontSize = 14.sp)) { append("  $it of entry value") }
        }
    }, color = color, fontWeight = Strong, fontSize = 22.sp, lineHeight = 27.sp)
}

@Composable
internal fun TicketHolding(
    account: PhoenixAccount, position: WalletPosition, active: Boolean, close: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().background(Panel, RoundedCornerShape(16.dp)).padding(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f)) {
                Label("Private · ${timeLabel(account.asOf, "HH:mm:ss")}")
                Heading("My ${position.side.lowercase()} · ${position.units} ${position.symbol}", 17)
            }
            if (position.market != null) key(position.identity) {
                Action("Close", enabled = active, onClick = close)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Label("Unrealized P&L")
            Heading(position.pnlText(), 19, color = position.unrealizedPnlUsd?.let(::changeColor) ?: Muted)
        }
        position.pnlPercent()?.let { Label("$it of entry value") }
        Gap(6.dp)
        Body("Entry ${position.entryText()} · Mark ${exactUsd(position.mark)}")
    }
}

@Composable
private fun ColumnScope.LivePositionRows(
    account: PhoenixAccount, featured: String, active: Boolean, add: ((WalletPosition) -> Unit)? = null,
    close: (WalletPosition) -> Unit,
) {
    val context = LocalContext.current
    if (account.positions.isEmpty()) {
        Gap(12.dp)
        Body("No open cross positions in this snapshot.", PaperWhite)
    }
    for (position in account.positions.sortedBy { it.symbol != featured }) key(position.identity) {
        Gap()
        Row(verticalAlignment = Alignment.CenterVertically) {
            AssetMark(position.symbol)
            Spacer(Modifier.width(10.dp))
            Heading(position.symbol, 20, Modifier.weight(1f))
            Pill(position.side, color = direction(position.side))
        }
        HoldingPerformance(position)
        Gap(4.dp)
        Body("${position.units} ${position.symbol} · ${position.valueText()} value")
        Body("Entry ${position.entryText()} · Mark ${exactUsd(position.mark)}")
        Gap(10.dp)
        if (position.market != null) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (add != null) Action("Add", Modifier.background(Line, RoundedCornerShape(28.dp)),
                    bright = false, enabled = active, icon = IconArt.Plus) {
                    add(position)
                }
                Action("Close ${position.symbol} ${position.side.lowercase()}", Modifier.weight(1f), enabled = active) {
                    close(position)
                }
            }
        } else LinkRow("Manage on Phoenix", art = IconArt.UpRight) { context.browse(phoenixUrl(position.symbol)) }
    }
}

@Composable
private fun AccountBody(
    model: TriggerModel, panel: FundsPanel, session: FundsSession, account: PhoenixAccount?,
    now: Long, draft: TransferDraft,
) {
    val context = LocalContext.current
    val marker = session.attempt
    val active = !model.busy && !session.pending
    val preview = { request: FundsRequest -> model.previewFunds(session, panel, request) }
    ScrollPage {
        Label("Solana mainnet · Default cross account")
        Gap(6.dp)
        SelectionContainer { Text(session.address, fontSize = 13.sp, fontFamily = Mono, lineHeight = 19.sp) }
        if (marker != null) {
            Gap(14.dp)
            FundsStatus(model, session, marker, now)
        }
        Gap(14.dp)
        Rule()
        if (account == null) {
            Gap()
            MissingBalance(model, session)
            return@ScrollPage
        }
        if (!panel.inTicket && account.positions.isNotEmpty()) {
            Gap()
            Heading("My live positions", 21)
            Label("Private · ${timeLabel(account.asOf, "HH:mm:ss")}")
            LivePositionRows(account, model.symbol, active,
                add = if (model.canAddPosition && model.page !is Page.Trade)
                    ({ model.addPosition(session, it, panel) }) else null) { preview(it.closeRequest()) }
            Gap()
            Rule()
        }
        PairRow("Wallet USDC", priceInput(account.walletUsd))
        PairRow("Wallet SOL", priceInput(account.walletSol))
        Rule()
        if (!account.registered) {
            if (active) {
                Gap(18.dp)
                Heading("Set up Phoenix", 23)
                Gap(8.dp)
                Body("Register this wallet for cross margin. SOL covers the network fee and account rent. You decide separately whether to deposit USDC.")
                Gap()
                Action("Review registration", Modifier.fillMaxWidth(), enabled = account.walletSol > 0) {
                    preview(FundsRequest(FundsAction.Register))
                }
                if (account.walletSol == 0.0) Body("Add SOL to this wallet for fees and rent.")
            }
            return@ScrollPage
        }
        Gap()
        Label("Estimated balances · ${timeLabel(account.asOf, "HH:mm:ss")}")
        Gap(4.dp)
        Heading(money(account.availableUsd), 32)
        Body("Available margin")
        PairRow("Effective collateral", money(account.collateralUsd))
        PairRow("Withdrawable before fees", "${priceInput(account.withdrawableUsd)} USDC")
        if (account.openOrders > 0) PairRow("Resting orders", account.openOrders.toString())
        if (!session.pending) {
            Gap(12.dp)
            val gap = account.shortfall(panel.sizingUsd)
            val needsFunds = panel.inTicket && account.needsDeposit(panel.sizingUsd)
            val selected = draft.action ?: FundsAction.Deposit.takeIf { needsFunds }
            if (panel.inTicket && !needsFunds && selected == null) {
                Action("Back to order", Modifier.fillMaxWidth(), enabled = active, onClick = model::dismissFunds)
                Gap(12.dp)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Action("Add USDC", Modifier.weight(1f), enabled = active,
                    bright = selected == FundsAction.Deposit || selected == null && !panel.inTicket && account.collateralUsd == 0.0) {
                    draft.select(FundsAction.Deposit)
                    model.fundsError = null
                }
                Action("Withdraw", Modifier.weight(1f), enabled = active && account.withdrawableUsd > 0.0,
                    bright = selected == FundsAction.Withdraw) {
                    draft.select(FundsAction.Withdraw)
                    model.fundsError = null
                }
            }
            if (selected != null) key(selected) {
                Gap()
                TransferFields(account, panel, selected, active, gap, draft) {
                    draft.select(selected)
                    preview(it)
                }
            } else if (!panel.inTicket && model.fresh && model.room?.market?.liveEnabled == true &&
                model.page !is Page.Trade && account.funded(null)) {
                Gap(12.dp)
                Action("Trade ${model.symbol}", Modifier.fillMaxWidth(), enabled = active) {
                    model.dismissFunds()
                    model.open(Page.Trade(null))
                }
            }
        }
        if (panel.inTicket || account.positions.isEmpty()) {
            Gap(22.dp)
            Rule()
            Gap()
            Heading("My live positions", 21)
            LivePositionRows(account, model.symbol, active) { preview(it.closeRequest()) }
        }
        Gap(14.dp)
        LinkRow("Check orders on Phoenix", "Review resting limits, conditional exits and cancellations.", IconArt.UpRight) {
            context.browse(phoenixUrl(model.symbol))
        }
    }
}

@Composable
private fun ColumnScope.TransferFields(
    account: PhoenixAccount, panel: FundsPanel, action: FundsAction, active: Boolean, gap: String, draft: TransferDraft,
    preview: (FundsRequest) -> Unit,
) {
    val deposit = action == FundsAction.Deposit
    val input = draft.input ?: if (deposit) gap else ""
    val request = panel.transfer(action, draft.input, account)
    val issue = when {
        account.walletSol == 0.0 -> "Add SOL to this wallet for fees and rent."
        deposit && account.walletUsd == 0.0 -> "Add USDC to your connected wallet first."
        !deposit && account.withdrawFeeUsd != null && account.maxWithdrawal.isEmpty() ->
            "No USDC is available after the estimated withdrawal fee."
        request == null && input.isNotEmpty() -> "Enter a positive amount with up to six decimal places."
        request != null -> runCatching { request.check(account, account.address, System.currentTimeMillis()) }
            .exceptionOrNull()?.message
        else -> null
    }
    Fields(if (deposit) "Wallet to Phoenix · USDC" else "Phoenix to this wallet · USDC", input, "0.00", {
        val next = it.replace(',', '.')
        if (active && next.length <= 32) {
            draft.select(action)
            draft.input = next
        }
    }, keyboard = KeyboardType.Decimal)
    if (!deposit) {
        account.withdrawFeeUsd?.let { PairRow("Est. fee from collateral", "${priceInput(it)} USDC") }
        if (account.maxWithdrawal.isNotEmpty()) TextButton(enabled = active, onClick = { draft.input = account.maxWithdrawal }) {
            Text("Use estimated maximum · ${account.maxWithdrawal} USDC")
        }
    } else if (gap.isNotEmpty()) {
        Gap(8.dp)
        Body("Estimated shortfall for this sizing amount is $gap USDC before fees. Edit the amount above.")
    }
    Gap(8.dp)
    if (issue != null) Body(issue, Down)
    Gap(8.dp)
    Action(if (deposit) "Review deposit" else "Review withdrawal", Modifier.fillMaxWidth(),
        enabled = active && issue == null && request != null) { request?.let(preview) }
}

@Composable
private fun FundsReview(
    model: TriggerModel, panel: FundsPanel, session: FundsSession, account: PhoenixAccount?,
    preview: FundsPreview, now: Long, back: () -> Unit, submitted: () -> Unit,
) {
    val host = LocalActivity.current as ComponentActivity
    val request = preview.request
    val seconds = ((preview.expires - now + 999) / 1000).coerceAtLeast(0)
    val problem = if (account == null) FUNDS_CHANGED else runCatching { preview.check(account, now) }.exceptionOrNull()?.message
    ScrollPage {
        Label("Solana mainnet · Real funds")
        Gap(8.dp)
        Heading(when (request.action) {
            FundsAction.Register -> "Register on Phoenix"
            FundsAction.Deposit -> "Deposit to Phoenix"
            FundsAction.Withdraw -> "Withdraw to wallet"
            FundsAction.Close -> "Close ${request.position?.symbol} ${request.position?.side?.lowercase()}"
        }, 26)
        Gap(14.dp)
        Label("Connected wallet")
        SelectionContainer { Text(preview.address, fontFamily = Mono, fontSize = 13.sp, lineHeight = 19.sp) }
        Gap()
        Rule()
        when (request.action) {
            FundsAction.Register -> {
                Gap()
                Body("You sign for account setup only. Phoenix co-signs and submits this registration. No USDC moves.")
            }
            FundsAction.Deposit -> {
                PairRow("From this wallet", "${priceInput(requireNotNull(request.amount))} USDC")
                Body("USDC goes to your Phoenix cross account. All cross collateral can be at risk of liquidation. This deposit places no order.")
            }
            FundsAction.Withdraw -> {
                val amount = BigDecimal.valueOf(requireNotNull(request.amount))
                PairRow("To this wallet", "${amount.toPlainString()} USDC")
                PairRow("Est. total from Phoenix", "${(amount + BigDecimal.valueOf(preview.feeUsd)).stripTrailingZeros().toPlainString()} USDC")
                Body("Withdrawals reduce your collateral and can increase liquidation risk. Phoenix may queue your request.")
            }
            FundsAction.Close -> {
                val p = requireNotNull(request.position)
                account?.positions?.singleOrNull { problem == null && it.symbol == p.symbol && it.lots == p.lots }?.let {
                    HoldingPerformance(it)
                    PairRow("Entry", it.entryText())
                    PairRow("Current mark", exactUsd(it.mark))
                }
                PairRow(if (p.lots > 0) "Sell" else "Buy", "${p.units} ${p.symbol}")
                PairRow("Reviewed mark", exactUsd(p.mark))
                PairRow(if (p.lots > 0) "Minimum price" else "Maximum price", exactUsd(requireNotNull(preview.limit)))
                Body("Reduce only. Close the full position immediately within 1% of the reviewed mark or cancel. Other orders may remain open. Proceeds stay on Phoenix until you withdraw.")
                Body("The fee estimate uses the standard market rate.")
            }
        }
        Gap()
        Rule()
        Gap()
        Label("Estimated costs")
        PairRow("Phoenix fee", "${priceInput(preview.feeUsd)} USDC")
        PairRow("Network fee", "${solAmount(preview.feeLamports)} SOL")
        PairRow("Account rent", "${solAmount(preview.rentLamports)} SOL")
        Gap()
        Body(problem ?: "Expires in $seconds seconds. Check the transaction in your wallet.", if (problem == null) Muted else Down)
        Gap()
        Action("Review in wallet", Modifier.fillMaxWidth(), icon = IconArt.Wallet,
            enabled = problem == null && !model.busy && !session.pending) {
            model.submitFunds(host, session, panel, preview)
            submitted()
        }
        Gap(10.dp)
        Action("Cancel", Modifier.fillMaxWidth(), bright = false, enabled = !model.busy, onClick = back)
    }
}

@Composable
private fun ColumnScope.FundsStatus(model: TriggerModel, session: FundsSession, marker: FundsAttempt, now: Long) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val signature = marker.signature
    var acknowledge by remember(marker) { mutableStateOf(false) }
    val pending = session.pending
    val waiting = model.awaitingWallet && pending
    val state = when {
        waiting -> "Waiting for wallet"
        pending && signature == null -> "Status unknown"
        pending -> "Submitted"
        session.state == ReceiptState.Confirmed -> "Transaction confirmed"
        else -> "Transaction failed"
    }
    Label("${marker.action.label} · ${timeLabel(marker.time)}")
    Gap(4.dp)
    Heading(state, 20)
    Gap(6.dp)
    Body(when {
        waiting -> "Finish the request in your wallet."
        session.checking -> "Checking Solana confirmation. Trigger won’t retry this transaction."
        pending -> "Confirmation unavailable. $FUNDS_UNKNOWN"
        session.state == ReceiptState.Failed -> "Review updated balances before creating another request."
        marker.action == FundsAction.Close -> "Check live positions for the fill. Available funds remain on Phoenix."
        marker.action == FundsAction.Withdraw -> "Check the connected wallet for USDC. Withdrawals may queue."
        marker.action == FundsAction.Register -> "Check the account below. Funding requires separate approval."
        else -> "Check the updated balance before reviewing an order."
    })
    if (signature != null) LinkRow("View transaction", shorten(signature), IconArt.UpRight) {
        context.browse("https://explorer.solana.com/tx/" + segment(signature))
    }
    if (pending && !model.busy && !session.checking) {
        if (signature != null) Action("Check confirmation", Modifier.fillMaxWidth()) {
            scope.launch { session.checkReceipt(model::receipt) }
        }
        LinkRow("Check Phoenix activity", art = IconArt.UpRight) { context.browse(phoenixUrl(model.symbol)) }
        if (marker.canClear(now)) {
            TextButton(onClick = { acknowledge = true }, enabled = session.current(now) != null) {
                Text("I checked my activity")
            }
        } else Body("Wait 90 seconds before clearing an uncertain request.")
    }
    if (acknowledge) Confirm("Clear local warning?",
        "The transaction may still settle. Check your wallet and Phoenix before continuing. A repeat could move funds twice.",
        "I checked both", { acknowledge = false }) {
        acknowledge = false
        model.acknowledgeFunds(session, marker)
    }
}
