package app.trigger.seeker

import com.solana.mobilewalletadapter.common.util.Base58
import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import kotlin.math.abs

private const val SAFE = 9_007_199_254_740_991L
internal const val FUNDS_CHANGED = "The Phoenix account changed. Refresh and review again."
internal const val FUNDS_EXPIRED = "This review expired. Request a new preview."
internal const val FUNDS_UNKNOWN = "Check your wallet and Phoenix activity before trying again."

private fun JSONObject.decimal(key: String) = requireNotNull((opt(key) as? Number)?.toDouble()
    ?.takeIf { it.isFinite() && it >= 0.0 }) { FUNDS_CHANGED }

private fun JSONObject.whole(key: String, signed: Boolean = false): Long {
    val number = requireNotNull(opt(key) as? Number) { FUNDS_CHANGED }.toDouble()
    val value = number.toLong()
    require(value in (if (signed) -SAFE else 0L)..SAFE && number == value.toDouble()) { FUNDS_CHANGED }
    return value
}

internal fun solAmount(lamports: Long) = BigDecimal.valueOf(lamports, 9).stripTrailingZeros().toPlainString()

// Never round a typed transfer, even at the boundary of the JSON number representation.
internal val usdcInput = Regex("[0-9]{0,10}(\\.[0-9]{0,6})?")
internal fun parseUsdc(text: String): Double? {
    if (!usdcInput.matches(text)) return null
    val exact = text.toBigDecimalOrNull() ?: return null
    if (exact.signum() <= 0 || exact.movePointRight(6) > BigDecimal.valueOf(SAFE)) return null
    return exact.toDouble().takeIf { BigDecimal.valueOf(it).compareTo(exact) == 0 }
}

private fun Double.decimal() = BigDecimal.valueOf(this)
private fun BigDecimal.positiveAmount(rounding: RoundingMode) =
    setScale(6, rounding).takeIf { it.signum() > 0 }?.stripTrailingZeros()?.toPlainString().orEmpty()

// Keep only the reviewed identity in memory. Mark and P&L can move independently,
// while a different entry can reveal replacement even when lot count is identical.
internal data class HoldingKey(val symbol: String, val lots: Long, val entryUsd: Double?)

internal data class WalletPosition(
    val symbol: String, val lots: Long, val size: Double, val mark: Double,
    val entryUsd: Double? = null, val unrealizedPnlUsd: Double? = null,
) {
    val market get() = phoenixMarkets[symbol]?.takeIf { it.liveEnabled }
    val units get() = market?.units(abs(lots))?.stripTrailingZeros()?.toPlainString() ?: priceInput(size)
    val side get() = if (lots > 0) "Long" else "Short"
    val identity get() = HoldingKey(symbol, lots, entryUsd)

    fun closeRequest() = FundsRequest(FundsAction.Close, position = copy(entryUsd = null, unrealizedPnlUsd = null),
        reviewed = identity)

    fun entryText() = entryUsd?.let { displayUsd(it.decimal()) } ?: "Unavailable"
    fun valueText() = displayUsd(mark.decimal() * size.decimal())
    fun pnlText() = unrealizedPnlUsd?.let { sign(it) + displayUsd(abs(it).decimal()) } ?: "Unavailable"

    // Phoenix has already accounted for direction. Use absolute entry notional, never cross margin.
    fun pnlPercent(): String? {
        val pnl = unrealizedPnlUsd ?: return null
        val entry = entryUsd ?: return null
        val percent = abs(pnl).decimal().movePointRight(2)
            .divide(entry.decimal() * size.decimal(), 2, RoundingMode.HALF_UP)
        return sign(pnl) + if (pnl != 0.0 && percent.signum() == 0) "<0.01%" else percent.toPlainString() + "%"
    }

    private fun sign(value: Double) = when { value > 0 -> "+"; value < 0 -> "−"; else -> "" }
    private fun displayUsd(value: BigDecimal) = if (value.signum() > 0 && value < BigDecimal.ONE.movePointLeft(6))
        "<$0.000001" else exactUsd(value.setScale(6, RoundingMode.HALF_UP))
}

internal data class PhoenixAccount(
    val address: String, val asOf: Long, val registered: Boolean, val walletUsd: Double, val walletSol: Double,
    val collateralUsd: Double, val availableUsd: Double, val withdrawableUsd: Double, val withdrawFeeUsd: Double?,
    val positions: List<WalletPosition>, val openOrders: Long,
) {
    fun current(wallet: String, now: Long) = address == wallet && asOf > 0 && now in (asOf - 5_000) until (asOf + 20_000)
    fun holding(symbol: String) = positions.singleOrNull { it.symbol == symbol }?.identity
    fun shortfall(sizingUsd: Double?) = sizingUsd?.takeIf { validAmount(it, false) }?.let {
        (it.decimal() - availableUsd.decimal()).positiveAmount(RoundingMode.CEILING)
    }.orEmpty()
    fun needsDeposit(sizingUsd: Double?) = collateralUsd == 0.0 || availableUsd == 0.0 || shortfall(sizingUsd).isNotEmpty()
    fun funded(sizingUsd: Double?) = registered && walletSol > 0 && !needsDeposit(sizingUsd)
    val maxWithdrawal get() = withdrawFeeUsd?.let {
        (withdrawableUsd.decimal() - it.decimal()).positiveAmount(RoundingMode.DOWN)
    }.orEmpty()
}

internal fun JSONObject.phoenixAccount(wallet: String, now: Long): PhoenixAccount {
    require(isSolanaKey(wallet) && opt("address") == wallet) { FUNDS_CHANGED }
    val rows = getJSONArray("positions")
    val positions = List(rows.length()) { i ->
        val row = rows.getJSONObject(i)
        val symbol = requireNotNull(row.opt("symbol") as? String) { FUNDS_CHANGED }
        val lots = row.whole("netBaseLots", signed = true)
        val size = row.decimal("size")
        val mark = row.decimal("mark")
        require(symbol.matches(Regex("[A-Za-z0-9._-]{1,32}")) && lots != 0L && size > 0 && mark > 0) { FUNDS_CHANGED }
        // Optional view data is independent of the validated fields required to close.
        fun metric(key: String) = (row.opt(key) as? Number)?.toDouble()?.takeIf { it.isFinite() }
        val position = WalletPosition(symbol, lots, size, mark,
            metric("entryUsd")?.takeIf { it > 0 }, metric("unrealizedPnlUsd"))
        position.market?.let {
            val expected = it.units(abs(lots)).toDouble()
            require(abs(expected - size) <= Math.ulp(expected)) { FUNDS_CHANGED }
        }
        position
    }
    val registered = requireNotNull(opt("registered") as? Boolean) { FUNDS_CHANGED }
    val snapshot = PhoenixAccount(wallet, whole("asOf"), registered, decimal("walletUsd"), decimal("walletSol"),
        decimal("collateralUsd"), decimal("availableUsd"), decimal("withdrawableUsd"),
        if (has("withdrawFeeUsd")) decimal("withdrawFeeUsd") else null, positions, whole("openOrders"))
    with(snapshot) {
        require(current(wallet, now) && positions.distinctBy { it.symbol }.size == positions.size) { FUNDS_CHANGED }
        require(registered || (openOrders == 0L && positions.isEmpty() && collateralUsd == 0.0 &&
            availableUsd == 0.0 && withdrawableUsd == 0.0)) { FUNDS_CHANGED }
    }
    return snapshot
}

internal enum class FundsAction(val label: String) {
    Register("Registration"), Deposit("Deposit"), Withdraw("Withdrawal"), Close("Close");
    val path get() = name.lowercase()
}

// This local guard is absent for manually entered deposits. Once a reviewed
// suggestion changes it cannot become valid again on a later balance refresh.
internal class SuggestedDeposit(private val panel: FundsPanel, private val sizingUsd: Double) {
    private var changed = false

    fun check(account: PhoenixAccount, amount: Double) {
        if (panel.sizingUsd != sizingUsd || parseUsdc(account.shortfall(sizingUsd)) != amount) changed = true
        require(!changed) { "Your deposit shortfall changed. Review the updated amount." }
    }
}

internal fun FundsPanel.transfer(action: FundsAction, input: String?, account: PhoenixAccount): FundsRequest? {
    if (input != null) return parseUsdc(input)?.let { FundsRequest(action, it) }
    if (action != FundsAction.Deposit) return null
    val sizing = sizingUsd ?: return null
    val gap = parseUsdc(account.shortfall(sizing)) ?: return null
    return FundsRequest(action, gap, suggestion = SuggestedDeposit(this, sizing))
}

internal data class FundsRequest(
    val action: FundsAction, val amount: Double? = null, val position: WalletPosition? = null,
    private val suggestion: SuggestedDeposit? = null,
    private val reviewed: HoldingKey? = position?.identity,
) {
    init {
        require(suggestion == null || action == FundsAction.Deposit)
        require((position != null) == (action == FundsAction.Close))
        require((amount != null) == (action == FundsAction.Deposit || action == FundsAction.Withdraw))
        if (amount != null) require(parseUsdc(priceInput(amount)) == amount)
        if (position != null) require(position.market != null && position.lots != 0L &&
            position.lots in -SAFE..SAFE && position.mark.isFinite() && position.mark > 0)
    }

    fun fields(): Array<Pair<String, Any?>> = arrayOf(
        "action" to action.path, "amountUsd" to amount, "symbol" to position?.symbol,
        "netBaseLots" to position?.lots, "mark" to position?.mark,
    )

    fun check(account: PhoenixAccount, wallet: String, now: Long, fee: Double? = null) {
        require(account.current(wallet, now) && account.registered == (action != FundsAction.Register)) { FUNDS_CHANGED }
        require(account.walletSol > 0) { "Add SOL to this wallet for fees and rent." }
        when (action) {
            FundsAction.Register -> Unit
            FundsAction.Deposit -> {
                val deposit = requireNotNull(amount)
                suggestion?.check(account, deposit)
                require(deposit <= account.walletUsd) { "Insufficient USDC in this wallet." }
            }
            FundsAction.Withdraw -> {
                require(fee == null || account.withdrawFeeUsd == null || fee == account.withdrawFeeUsd) { FUNDS_CHANGED }
                val cost = requireNotNull(amount).decimal() + (fee ?: account.withdrawFeeUsd ?: 0.0).decimal()
                require(cost <= account.withdrawableUsd.decimal()) { "Amount plus fee exceeds estimated withdrawable USDC." }
            }
            FundsAction.Close -> {
                val expected = requireNotNull(position)
                val latest = account.positions.singleOrNull { it.symbol == expected.symbol }
                // Match server preflight drift. The 1% execution cap is a separate wire limit.
                require(latest?.lots == expected.lots && latest.identity == reviewed &&
                    abs(latest.mark / expected.mark - 1) <= .0025) {
                    "Position or mark changed. Review the current position."
                }
            }
        }
    }
}

// Constructed only after checkedFunds has validated the full legacy packet. Keep the exact
// reviewed bytes private and give the wallet a copy so it cannot change the comparison baseline.
internal class FundsPreview private constructor(
    val request: FundsRequest, val address: String, val expires: Long,
    val feeLamports: Long, val rentLamports: Long, val feeUsd: Double, val limit: BigDecimal?,
    private val wire: ByteArray,
) {
    private var consumed = false
    fun claim() {
        require(!consumed) { FUNDS_EXPIRED }
        consumed = true
    }

    fun bytes() = wire.copyOf()

    fun check(account: PhoenixAccount, now: Long) {
        require(expires - now in 1..45_000L) { FUNDS_EXPIRED }
        request.check(account, address, now, feeUsd)
        require(BigDecimal.valueOf(feeLamports + rentLamports, 9) <= account.walletSol.decimal()) {
            "Insufficient SOL for the estimated network fee and rent."
        }
    }

    companion object {
        suspend fun from(response: JSONObject, request: FundsRequest, account: PhoenixAccount, now: Long): FundsPreview {
            val wire = checkedFunds(response, objectOf(*request.fields()), account.address, now)
            val limit = request.position?.let { requireNotNull(it.market).price(response.whole("limitTicks")) }
            return FundsPreview(request, account.address, response.whole("expires"), response.whole("feeLamports"),
                response.whole("rentLamports"), response.decimal("feeUsd"), limit, wire).also { it.check(account, now) }
        }
    }
}

internal fun checkedTxId(signature: ByteArray): String {
    require(signature.size == 64 && signature.any { it != 0.toByte() }) { FUNDS_UNKNOWN }
    return Base58.encode(signature)
}

internal fun checkedTxId(value: String): String {
    require(value.matches(Regex("[1-9A-HJ-NP-Za-km-z]{64,88}")) &&
        checkedTxId(Base58.decode(value)) == value) { FUNDS_UNKNOWN }
    return value
}
