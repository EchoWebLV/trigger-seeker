package app.trigger.seeker

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import java.util.Locale

// The same monitor remains active while a preview is pending or being reviewed.
// The foreground wallet recheck uses separate requests immediately before handoff.
@Composable
internal fun rememberTicketMonitor(model: TriggerModel, live: Boolean, byRisk: Boolean): TicketMonitor {
    val origin = model.origin
    val symbol = model.symbol
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val wallet = live && model.user?.wallet == true
    val monitor = remember(origin, symbol, model.screenGeneration, live, byRisk, wallet) { TicketMonitor() }

    if (!byRisk) LaunchedEffect(lifecycle, monitor) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                while (true) {
                    monitor.market(readSnapshot { publicSizing(origin, symbol) }, System.currentTimeMillis())
                    delay(30_000)
                }
            } finally {
                // Leaving for the wallet is expected. Its checks keep the original hard deadlines.
                if (!model.awaitingWallet) monitor.market(null, System.currentTimeMillis())
            }
        }
    }
    if (wallet) LaunchedEffect(lifecycle, monitor) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            try {
                while (true) {
                    monitor.exposure(readSnapshot { model.crossExposure(symbol) }, System.currentTimeMillis())
                    delay(10_000)
                }
            } finally {
                if (!model.awaitingWallet) monitor.exposure(null, System.currentTimeMillis())
            }
        }
    }
    return monitor
}

internal suspend fun publicSizing(origin: String, symbol: String): SizingConfig? =
    Api(origin).get("sizing/${segment(symbol)}").sizingConfig(symbol, System.currentTimeMillis())

private suspend fun <T> readSnapshot(fetch: suspend () -> T?): T? = try {
    fetch()
} catch (e: CancellationException) {
    throw e
} catch (_: Exception) {
    // Network failures and unsupported servers only permit legacy orders.
    null
}

internal fun TicketLimits.missingExposureText(balance: PhoenixAccount?, byRisk: Boolean = false): String {
    val purpose = if (byRisk) "see your account leverage" else "adjust leverage"
    return when {
        balance?.registered == false -> "Set up and fund your Phoenix account to $purpose."
        balance?.collateralUsd == 0.0 && balance.positions.isEmpty() && balance.openOrders == 0L ->
            "Deposit USDC to $purpose."
        checkingAccount -> "Checking cross margin."
        byRisk -> "Current account leverage unavailable."
        else -> EXPOSURE_REQUIRED
    }
}

@Composable
internal fun ColumnScope.LeverageControls(
    input: String, maximum: Int, limits: TicketLimits, balance: PhoenixAccount?, paper: Boolean, wallet: Boolean,
    amount: Double, hasInputs: Boolean, busy: Boolean, market: Boolean = false, set: (String) -> Unit,
) {
    val marketMax = limits.config?.tiers?.first()?.maxLeverage
    val overCollateral = !paper && wallet && limits.account != null && amount > limits.account.collateralUsd
    val available = marketMax != null && (paper || limits.account != null && !overCollateral) && hasInputs
    Label("Leverage · sizing multiplier")
    Gap(6.dp)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action("1x", bright = false, enabled = !busy) { set("1") }
        OutlinedTextField(
            input, onValueChange = { next ->
                if (next.length <= 7 && next.all { it in '0'..'9' }) set(next)
            }, enabled = !busy, singleLine = true,
            modifier = Modifier.weight(1f).semantics { contentDescription = "Leverage multiplier" },
            suffix = { Text("x") }, shape = RoundedCornerShape(14.dp),
            colors = OutlinedTextFieldDefaults.colors(unfocusedBorderColor = Line, focusedBorderColor = PaperWhite),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        )
        Action(if (available) "Max ${maximum}x" else "Max", bright = false,
            enabled = !busy && available && maximum > 1) { set(maximum.toString()) }
    }
    Gap(6.dp)
    when {
        limits.loading -> Body("Checking Phoenix size limits.")
        marketMax == null -> Body(if (market) MARKET_CONFIG_REQUIRED else CONFIG_REQUIRED)
        !paper && !wallet -> Body("Market tiers reach ${marketMax}x. Connect a wallet to check your maximum.")
        market && limits.account == null && balance?.funded(amount) == true -> Body(MARKET_EXPOSURE_REQUIRED)
        !paper && limits.account == null -> Body(limits.missingExposureText(balance))
        overCollateral -> Body("$OVER_COLLATERAL Reduce the amount.", Down)
        !hasInputs -> Body("Market tiers reach ${marketMax}x. Enter an amount and price to check this position.")
        maximum == 1 -> Body("Only 1x fits this position and order limit.")
        else -> Body("Up to ${maximum}x for this position. Larger orders can have lower limits.")
    }
}

@Composable
internal fun ColumnScope.ManualDownside(usd: Double) {
    PairRow("1% adverse move", signed(adverseMove(usd), percent = false), Down)
    Body("Manual close in Positions. No automatic exits.")
}

internal const val PAPER_MODEL = "Paper sizing is simulated. Funding and liquidation are excluded."
internal const val STOP_WARNING = "Estimated loss at the stop exceeds the sizing amount."

@Composable
internal fun ColumnScope.SizingRows(sizing: LeveragedSize) {
    PairRow("Sizing amount", money(sizing.sizingUsd))
    PairRow("Leverage", "${sizing.leverage}x")
}

private fun ratio(value: Double) = if (value > 0 && value < 0.01) "<0.01x"
    else String.format(Locale.US, "%,.2fx", value)

@Composable
internal fun ColumnScope.CrossRows(account: CrossExposure, side: String, usd: Double?) {
    Gap(12.dp)
    Rule()
    Gap(12.dp)
    Label("Cross account · estimated leverage")
    PairRow("Effective collateral", money(account.collateralUsd))
    PairRow("Current", ratio(account.currentRatio))
    PairRow("After full fill", usd?.let { ratio(account.afterFill(side, it)) } ?: "Enter size")
    Body("Gross positions divided by effective collateral. Excludes open orders, price moves, costs and other fills.")
}
