package com.streamwizard.irl.net

import com.streamwizard.irl.power.PipeCount
import com.streamwizard.irl.power.PipePowerCounters

/**
 * SWIRL-477 spike, debug switch `cellular_on_demand`: when cellular is needed. Pure (no Android),
 * one instance per stream. Cellular is requested when Wi-Fi (or Ethernet) is missing
 * [START_WAIT_MS] after the start, lost, dead, or losing [REQUEST_LOSS_PERMILLE] or more; it is
 * released after Wi-Fi was alive with less than [RELEASE_LOSS_PERMILLE] for [holdMs] without a
 * break. The gap between the two loss levels keeps it from flapping; so does [holdMs] doubling when
 * Wi-Fi was only healthy because cellular carried the load (a loss request soon after a release).
 */
class CellularOnDemandRule(private val startMs: Long) {
    sealed interface Decision {
        data class Request(val reason: String) : Decision
        data object Release : Decision
        data object None : Decision
    }

    var requested = false
        private set

    /** How long Wi-Fi must stay healthy before a release; [RELEASE_AFTER_HEALTHY_MS] at the start. */
    var holdMs = RELEASE_AFTER_HEALTHY_MS
        private set

    private var wifiSeen = false
    private var linkSeenMs = -1L
    private var everAlive = false
    private var healthySinceMs = -1L
    private var lastReleaseMs = -1L

    /**
     * [wifiPresent]: a Wi-Fi or Ethernet network is there now. [alive]/[lossPermille]: its link in the
     * sender's stats, [alive] null while the sender has no such link (not started yet).
     */
    fun decide(nowMs: Long, wifiPresent: Boolean, alive: Boolean?, lossPermille: Long): Decision {
        val lossBad = alive == true && lossPermille >= REQUEST_LOSS_PERMILLE
        val reason = when {
            !wifiPresent -> when {
                wifiSeen -> "wifi lost"
                nowMs - startMs >= START_WAIT_MS -> "no wifi"
                else -> null
            }
            alive == null -> null
            // A new link is alive only after its first round trip: give it START_WAIT_MS.
            !alive -> if (everAlive || nowMs - linkSeenMs(nowMs) >= START_WAIT_MS) "wifi dead" else null
            lossBad -> "wifi loss ${lossPermille}permille"
            else -> null
        }
        if (wifiPresent) {
            wifiSeen = true
            if (alive == true) everAlive = true
        } else {
            linkSeenMs = -1L
            everAlive = false
        }
        if (!requested) {
            if (reason == null) return Decision.None
            if (lossBad && lastReleaseMs >= 0 && nowMs - lastReleaseMs <= REFLAP_WINDOW_MS) {
                holdMs = (holdMs * 2).coerceAtMost(MAX_HOLD_MS)
            }
            forceRequest()
            return Decision.Request(reason)
        }
        if (!(wifiPresent && alive == true && lossPermille < RELEASE_LOSS_PERMILLE)) {
            healthySinceMs = -1L
            return Decision.None
        }
        if (healthySinceMs < 0) healthySinceMs = nowMs
        if (nowMs - healthySinceMs < holdMs) return Decision.None
        requested = false
        healthySinceMs = -1L
        lastReleaseMs = nowMs
        return Decision.Release
    }

    /** Marks cellular as requested; false when it already was. */
    fun forceRequest(): Boolean {
        if (requested) return false
        requested = true
        healthySinceMs = -1L
        return true
    }

    /** The request was refused: the next [decide] with a reason asks again. */
    fun refused() {
        requested = false
    }

    private fun linkSeenMs(nowMs: Long): Long {
        if (linkSeenMs < 0) linkSeenMs = nowMs
        return linkSeenMs
    }

    companion object {
        /** At the start: how long Wi-Fi may take to appear, and a new Wi-Fi link to become alive. */
        const val START_WAIT_MS = 3_000L

        /** Wi-Fi loss (0.1 %) at which cellular is requested. */
        const val REQUEST_LOSS_PERMILLE = 50L

        /** Wi-Fi loss (0.1 %) below which Wi-Fi counts as healthy for the release. */
        const val RELEASE_LOSS_PERMILLE = 10L

        /** How long Wi-Fi must stay healthy before cellular is released, at the start of a stream. */
        const val RELEASE_AFTER_HEALTHY_MS = 30_000L

        /** A loss request this soon after a release doubles [holdMs] (cellular was carrying the load). */
        const val REFLAP_WINDOW_MS = 60_000L

        /** [holdMs] never grows past this. */
        const val MAX_HOLD_MS = 300_000L
    }
}

/**
 * [LinkManager]'s side of [CellularOnDemandRule]: holds the cellular request while the rule wants
 * it. [request] asks for the cellular network (a token for [release], null if refused); [release]
 * gives the token up and drops the cellular network (its link goes through the normal reconcile).
 * [evaluate] and [requestNow] on the link manager's executor; [stop] and [held] on any thread.
 */
internal class CellularOnDemand(
    startMs: Long,
    private val request: () -> Any?,
    private val release: (Any) -> Unit,
    private val log: (String) -> Unit,
) {
    private val rule = CellularOnDemandRule(startMs)
    private var links: List<SenderLinkStats> = emptyList()

    /** A cellular request is open (or being made): cellular network events count only while set. */
    @Volatile var held = false
        private set

    // Guarded by this.
    private var token: Any? = null
    private var stopped = false

    init {
        log("cellular on demand: on, cellular is requested only when Wi-Fi needs it")
    }

    /** One look at the links; [stats] the sender's newest link stats (null: keep the last ones). */
    fun evaluate(nowMs: Long, wifiPresent: Boolean, stats: List<SenderLinkStats>? = null) {
        if (stats != null) links = stats
        // The best Wi-Fi/Ethernet link: an alive one with the least loss.
        val wifi = links.filter { it.kind == LinkKind.WIFI || it.kind == LinkKind.ETHERNET }
            .minByOrNull { if (it.alive) it.lossPermille else Long.MAX_VALUE }
        when (val d = rule.decide(nowMs, wifiPresent, wifi?.alive, wifi?.lossPermille ?: 0L)) {
            is CellularOnDemandRule.Decision.Request -> ask(d.reason)
            CellularOnDemandRule.Decision.Release -> {
                val t = synchronized(this) {
                    held = false
                    token.also { token = null }
                }
                log("cellular on demand: released")
                t?.let(release)
            }
            CellularOnDemandRule.Decision.None -> Unit
        }
    }

    /** Requests cellular now (no Wi-Fi when the first link is picked), unless it already is. */
    fun requestNow(reason: String) {
        if (rule.forceRequest()) ask(reason)
    }

    private fun ask(reason: String) = synchronized(this) {
        if (stopped) return
        log("cellular on demand: requested ($reason)")
        PipePowerCounters.add(PipeCount.CELLULAR_REQUESTS)
        held = true
        token = request()
        if (token == null) {
            held = false
            rule.refused()
            log("link request for cell refused; asked again at the next look")
        }
    }

    /** The stream stops: no more requests; returns the open request's token to release, or null. */
    fun stop(): Any? = synchronized(this) {
        stopped = true
        held = false
        token.also { token = null }
    }

    companion object {
        /** What cellular on demand waits for and watches. */
        val NON_CELLULAR = setOf(LinkTransport.WIFI, LinkTransport.ETHERNET)

        /** On demand needs cellular and something to prefer over it in [transports]. */
        fun applies(transports: Set<LinkTransport>): Boolean =
            LinkTransport.CELLULAR in transports && transports.any { it in NON_CELLULAR }
    }
}
