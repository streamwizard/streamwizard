package com.streamwizard.irl.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.util.Log
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/**
 * A network type the stream can bond over (SWIRL-35), with its stable link id: the same transport
 * always gets the same id, so the ingest sees one link per network type across changes.
 */
enum class LinkTransport(val linkId: Int, val kind: LinkKind) {
    WIFI(0, LinkKind.WIFI),
    CELLULAR(1, LinkKind.CELLULAR),
    ETHERNET(2, LinkKind.ETHERNET),

    /** Over a second phone's cellular via Wi-Fi Direct (SWIRL-72); only while the user connected a relay phone. */
    RELAY(3, LinkKind.RELAY),
}

/**
 * Which transports a stream uses. The one place for the bonding decision: today every transport
 * that has a network (Wi-Fi and mobile data at once). A "use mobile data with Wi-Fi" switch would
 * return a smaller set here.
 */
fun interface LinkPolicy {
    fun transports(): Set<LinkTransport>

    companion object {
        val BOND_ALL = LinkPolicy { LinkTransport.entries.toSet() }
    }
}

/**
 * Manual link shares (SWIRL-212, debug): a share 0..[MAX] per transport, the video split per packet
 * by the shares of the alive links (`crates/sender/src/links.rs`, `Shares`); only the ratio counts.
 * Off ([enabled] false) is the automatic split (SWIRL-37) with the [LinkLimits].
 */
data class LinkShares(val enabled: Boolean = false, val shares: Map<LinkTransport, Int> = DEFAULT) {
    fun share(t: LinkTransport): Int = shares[t] ?: DEFAULT_SHARE

    /** [t]'s share set to [share], clamped to 0..[MAX]. */
    fun with(t: LinkTransport, share: Int): LinkShares = copy(shares = shares + (t to share.coerceIn(0, MAX)))

    /** What the sender gets: a share for every transport, or null (off: the automatic split). */
    fun wanted(): Map<LinkTransport, Int>? = if (enabled) LinkTransport.entries.associateWith(::share) else null

    companion object {
        const val MAX = 100
        const val DEFAULT_SHARE = 100
        val DEFAULT: Map<LinkTransport, Int> = LinkTransport.entries.associateWith { DEFAULT_SHARE }

        /** The log line for [wanted] shares (null: off): the shares only, nothing else. */
        fun logLine(wanted: Map<LinkTransport, Int>?): String = if (wanted == null) {
            "link shares off (automatic split)"
        } else {
            "link shares " + LinkTransport.entries.filter { it in wanted }.joinToString(" ") { "${it.kind.label}=${wanted.getValue(it)}" }
        }
    }
}

/**
 * Per-link limits (SWIRL-37, a normal setting): with two or more links the video is split
 * automatically by the free room of each link (`crates/sender/src/links.rs`, `Auto`); a link may
 * carry at most its maximum share of the video ([MAX] = no limit, the default; 0 = no data at
 * all, the link stays on standby, measured only). [whenAlone] says what happens when the other links are gone.
 */
data class LinkLimits(val limits: Map<LinkTransport, Int> = DEFAULT, val whenAlone: WhenAlone = WhenAlone.USE_FULLY) {
    fun limit(t: LinkTransport): Int = limits[t] ?: MAX

    /** [t]'s limit set to [limit], clamped to 0..[MAX]. */
    fun with(t: LinkTransport, limit: Int): LinkLimits = copy(limits = limits + (t to limit.coerceIn(0, MAX)))

    /** What the sender gets: a limit for every transport, by link id. */
    fun byLinkId(): Map<Int, Int> = LinkTransport.entries.associate { it.linkId to limit(it) }

    companion object {
        const val MAX = 100
        val DEFAULT: Map<LinkTransport, Int> = LinkTransport.entries.associateWith { MAX }

        /** The log line for [l]: the limits and the choice only. */
        fun logLine(l: LinkLimits): String = "link limits " +
            LinkTransport.entries.joinToString(" ") { "${it.kind.label}=${l.limit(it)}" } +
            ", when alone " + if (l.whenAlone == WhenAlone.KEEP_LIMIT) "keep the limit" else "use fully"
    }
}

/** A network of one transport appearing, changing or going away; [handle] = `Network.getNetworkHandle()`. */
interface NetworkEvents {
    fun onAvailable(handle: Long)

    fun onLost(handle: Long)
}

/** The ConnectivityManager calls [LinkManager] needs, as a seam for JVM tests. */
interface NetworkSource {
    /** Requests a network of [transport] (keeps it up); events on any thread. Null if refused. */
    fun request(transport: LinkTransport, events: NetworkEvents): Any?

    fun release(token: Any)

    /** Calls [onChange] (any thread) when a VPN network appears, changes or goes away; token for [release]. */
    fun watchVpn(onChange: () -> Unit): Any? = null

    /** False when a socket bound to network [handle] is refused with EPERM: a VPN without bypass. */
    fun canBind(handle: Long): Boolean = true

    /** The transport of the default network now, or null. */
    fun defaultTransport(): LinkTransport?

    /** Region pings bound to network [handle] (SWIRL-314); null: the default network. */
    fun pingNetwork(handle: Long): PingNetwork? = null

    /**
     * Where a link of [transport] sends instead of [ingest], from an unbound socket (RELAY: the relay
     * phone, which forwards to [ingest], SWIRL-72); null: [ingest] itself, on the link's network.
     */
    fun via(transport: LinkTransport, ingest: IngestEndpoint): IngestEndpoint? = null
}

/**
 * The links of the running stream (SWIRL-35): one `ConnectivityManager.requestNetwork` per
 * transport of the [policy] (with `NET_CAPABILITY_INTERNET`; this keeps mobile data up while Wi-Fi
 * is connected), and the current sender ([attach]) kept in step with the networks there are:
 *
 * - a network of a transport appears → that transport's link is added (id from [LinkTransport]);
 * - a new network object for the same transport (another Wi-Fi access point) → its link is rebound
 *   to the new network;
 * - a network is lost → its link is removed (the sender's last link stays: there is nothing
 *   better, and it gets rebound or replaced when a network comes back).
 *
 * Links come and go without a stream restart; a stream may start with one link and gain the other
 * later. The first link of each new sender comes from [awaitFirstLink]: the preferred network that
 * is there, else, when none came within [FIRST_LINK_WAIT_MS], one unbound link on the default
 * network (the behaviour before SWIRL-35, for emulators and odd devices).
 *
 * All state lives on [executor] (one thread), which also makes the native link calls (they block
 * for socket setup and DNS). [start] and [stop] go with the stream; [attach] and [detach] with
 * each sender (a session switch makes a new one). Never logs an ingest address.
 */
class LinkManager(
    private val source: NetworkSource,
    private val policy: LinkPolicy = LinkPolicy.BOND_ALL,
    private val executor: Executor = Executors.newSingleThreadExecutor { Thread(it, "swirl-links") },
    private val log: (String) -> Unit = { Log.i(TAG, it) },
    /** The limits to start with (the saved ones, SWIRL-37). */
    initialLimits: LinkLimits = LinkLimits(),
    /** Runs a block after a delay (ms) on any thread; returns its cancel. A seam for tests. */
    private val schedule: (Long, () -> Unit) -> () -> Unit = ::timer,
    /** SWIRL-477 debug switch, read at each [start]: cellular only when Wi-Fi needs it ([CellularOnDemand]). */
    private val cellularOnDemand: () -> Boolean = { false },
    private val clockMs: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private val _networks = MutableStateFlow<Map<LinkTransport, Long>>(emptyMap())

    /** The network handle per transport there is now. */
    val networks: StateFlow<Map<LinkTransport, Long>> = _networks.asStateFlow()

    /**
     * The link ids whose network is there now (SWIRL-352), for the live pill. Null (no check) while
     * a link may be unbound and so outlive its network: no network request runs, the first link fell
     * back to the default network, or a VPN refuses a wanted link (the first socket follows the VPN).
     */
    val linkNetworks: Set<Int>?
        get() = if (!requesting || unboundFirst || anyBlocked) null
        else _networks.value.keys.mapTo(HashSet()) { it.linkId }

    private val _shares = MutableStateFlow<Map<LinkTransport, Int>?>(null)

    /** The manual link shares every sender gets (SWIRL-212, [setShares]); null = the automatic split. */
    val shares: StateFlow<Map<LinkTransport, Int>?> = _shares.asStateFlow()

    private val _limits = MutableStateFlow(initialLimits)

    /** The per-link limits every sender gets (SWIRL-37, [setLimits]). */
    val limits: StateFlow<LinkLimits> = _limits.asStateFlow()

    private val _vpnBlocked = MutableStateFlow(false)

    /**
     * A VPN without bypass refuses a link's socket (SWIRL-210): an add returned
     * [LinkResult.VPN_BLOCKED], or a probe ([NetworkSource.canBind]) after a VPN change failed.
     * Probed again after each VPN change, [VPN_SETTLE_MS] later and every [RECHECK_MS] while set;
     * when it clears, every link is rebound and the missing ones are added. False with one network.
     */
    val vpnBlocked: StateFlow<Boolean> = _vpnBlocked.asStateFlow()

    // Main thread.
    private val tokens = mutableListOf<Any>()
    private var vpnToken: Any? = null

    @Volatile private var requesting = false

    /** The first link fell back to unbound ([firstLink]); until [stop] or the next [start]. */
    @Volatile private var unboundFirst = false

    /** A copy of `blocked.isNotEmpty()` for [linkNetworks]; [vpnBlocked] is false with one network. */
    @Volatile private var anyBlocked = false

    /** Set from [start] to [stop] while the cellular-on-demand switch is on (SWIRL-477). */
    @Volatile private var onDemand: CellularOnDemand? = null

    /** Counts [start]s; events of an earlier one are dropped. Main thread. */
    private var startedEpoch = 0

    // Executor only.
    private var epoch = 0
    private var target: LinkTarget? = null
    private var endpoints: LinkEndpoints? = null
    private val current = mutableMapOf<Int, LinkSpec>()
    private val blocked = mutableSetOf<Int>()

    /** Cancels the planned VPN re-check or add retry, or null. */
    private var recheck: (() -> Unit)? = null

    /** Delay of the next add retry: doubles while adds keep failing, back to [RETRY_MS] after none. */
    private var retryMs = RETRY_MS

    /** Requests the networks (idempotent). Main thread. */
    fun start() {
        if (tokens.isNotEmpty()) return
        val e = ++startedEpoch
        unboundFirst = false
        executor.execute {
            epoch = e
            target = null
            current.clear()
            clearBlocked()
            _networks.value = emptyMap()
        }
        val od = onDemandFor(e)
        onDemand = od
        for (t in policy.transports()) {
            if (od != null && t == LinkTransport.CELLULAR) continue
            val token = source.request(t, events(t, e)) ?: run {
                log("link request for ${t.kind.label} refused")
                null
            }
            token?.let(tokens::add)
        }
        requesting = tokens.isNotEmpty()
        vpnToken?.let { runCatching { source.release(it) } }
        vpnToken = source.watchVpn {
            executor.execute {
                if (epoch != e) return@execute
                vpnCheck()
                // netd may drop the VPN's uid ranges after the callback: look again shortly.
                scheduleCheck(VPN_SETTLE_MS)
            }
        }
        // No Wi-Fi within the wait: cellular after all, never a stream without a link.
        if (od != null) schedule(CellularOnDemandRule.START_WAIT_MS) { executor.execute { if (epoch == e) evaluateOnDemand() } }
    }

    /** The on-demand helper for start [e], or null when the switch is off or there is no Wi-Fi/Ethernet to wait for. */
    private fun onDemandFor(e: Int): CellularOnDemand? {
        if (!CellularOnDemand.applies(policy.transports()) || !cellularOnDemand()) return null
        return CellularOnDemand(
            clockMs(),
            request = { source.request(LinkTransport.CELLULAR, events(LinkTransport.CELLULAR, e)) },
            release = { token ->
                runCatching { source.release(token) }
                // An unregistered request gets no onLost: drop the network here, reconcile removes its link.
                if (epoch == e && LinkTransport.CELLULAR in _networks.value) {
                    _networks.value = _networks.value - LinkTransport.CELLULAR
                    reconcile()
                }
            },
            log = log,
        )
    }

    /** The running sender's link stats, about twice a second while live (SWIRL-477, cellular on demand). Any thread. */
    fun onLinkStats(stats: List<SenderLinkStats>) {
        if (onDemand == null) return
        executor.execute { if (epoch >= 0) evaluateOnDemand(stats) }
    }

    /** Executor. */
    private fun evaluateOnDemand(stats: List<SenderLinkStats>? = null) {
        onDemand?.evaluate(clockMs(), _networks.value.keys.any { it in CellularOnDemand.NON_CELLULAR }, stats)
    }

    /** Releases the requests and forgets the sender (idempotent). Main thread. */
    fun stop() {
        tokens.forEach { runCatching { source.release(it) } }
        tokens.clear()
        onDemand?.stop()?.let { runCatching { source.release(it) } }
        onDemand = null
        vpnToken?.let { runCatching { source.release(it) } }
        vpnToken = null
        requesting = false
        unboundFirst = false
        executor.execute {
            epoch = -1
            target = null
            current.clear()
            clearBlocked()
            retryMs = RETRY_MS
            _networks.value = emptyMap()
        }
    }

    /**
     * The first link for a new sender: waits up to [timeoutMs] for a network from the requests,
     * then [firstLink].
     */
    suspend fun awaitFirstLink(endpoints: LinkEndpoints, timeoutMs: Long = FIRST_LINK_WAIT_MS): LinkSpec {
        if (requesting) withTimeoutOrNull(timeoutMs) { networks.first { it.isNotEmpty() } }
        val od = onDemand
        if (od != null && _networks.value.keys.none { it in CellularOnDemand.NON_CELLULAR }) {
            // No Wi-Fi: cellular now rather than an unbound first link (SWIRL-477).
            executor.execute { if (epoch >= 0) od.requestNow("no wifi at the first link") }
            withTimeoutOrNull(timeoutMs) { networks.first { LinkTransport.CELLULAR in it } }
        }
        return firstLink(endpoints)
    }

    /**
     * Auto's region pinger (SWIRL-314): the echoes go out on the network the first link will use
     * (waiting as [awaitFirstLink] does), else on the default network, as the unbound first link.
     */
    fun regionPinger(): RegionPinger = UdpEchoPinger(network = {
        if (requesting) withTimeoutOrNull(FIRST_LINK_WAIT_MS) { networks.first { it.isNotEmpty() } }
        val nets = _networks.value
        FIRST_LINK_ORDER.firstOrNull { it in nets }?.let { source.pingNetwork(nets.getValue(it)) } ?: PingNetwork.DEFAULT
    })

    /**
     * The preferred network there is (Wi-Fi, Ethernet, cellular), else one unbound link with the
     * default network's transport (Wi-Fi if unknown).
     */
    fun firstLink(endpoints: LinkEndpoints): LinkSpec {
        val nets = _networks.value
        FIRST_LINK_ORDER.firstOrNull { it in nets }?.let { return spec(it, nets.getValue(it), endpoints) }
        val d = runCatching { source.defaultTransport() }.getOrNull() ?: LinkTransport.WIFI
        unboundFirst = true
        log("no network from the link requests; one unbound ${d.kind.label} link on the default network")
        return LinkSpec(d.linkId, d.kind, 0, endpoints.forKind(d.kind))
    }

    /** [target] started with [first]: from now on its links follow the networks. Any thread. */
    fun attach(target: LinkTarget, first: LinkSpec, endpoints: LinkEndpoints) {
        executor.execute {
            if (epoch < 0) return@execute
            this.target = target
            this.endpoints = endpoints
            current.clear()
            current[first.linkId] = first
            // A new sender starts with the automatic split and no limits.
            if (_shares.value != null) applyShares()
            if (_limits.value != LinkLimits()) applyLimits()
            // Probe too: a VPN that was up before the sender attached is found here (SWIRL-210).
            vpnCheck()
        }
    }

    /**
     * Manual link shares (SWIRL-212, debug; [LinkShares.wanted]) for the running sender, at once,
     * and every later one; null = the failover. Shares go by link id, so a link added later gets
     * its transport's share. Logs one line per change (the shares only). Kept across streams.
     * Any thread.
     */
    fun setShares(shares: Map<LinkTransport, Int>?) {
        val wanted = shares?.mapValues { it.value.coerceIn(0, LinkShares.MAX) }
        executor.execute {
            if (_shares.value == wanted) return@execute
            _shares.value = wanted
            log(LinkShares.logLine(wanted))
            applyShares()
        }
    }

    /**
     * Per-link limits (SWIRL-37) for the running sender, at once, and every later one. Limits go
     * by link id, so a link added later gets its transport's limit. Logs one line per change (the
     * limits only). Kept across streams. Any thread.
     */
    fun setLimits(limits: LinkLimits) {
        val wanted = limits.copy(limits = LinkTransport.entries.associateWith { limits.limit(it).coerceIn(0, LinkLimits.MAX) })
        executor.execute {
            if (_limits.value == wanted) return@execute
            _limits.value = wanted
            log(LinkLimits.logLine(wanted))
            applyLimits()
        }
    }

    /** Executor: the wanted limits to the current sender. */
    private fun applyLimits() {
        val t = target ?: return
        val l = _limits.value
        if (!t.setLinkLimits(l.byLinkId(), l.whenAlone)) log("link limits not taken by the sender")
    }

    /** Executor: the wanted shares to the current sender. */
    private fun applyShares() {
        val t = target ?: return
        val ids = _shares.value?.mapKeys { it.key.linkId } ?: emptyMap()
        if (!t.setLinkShares(ids)) log("link shares not taken by the sender")
    }

    /** [target] is going away (session switch, stop). Any thread. */
    fun detach(target: LinkTarget) {
        executor.execute {
            if (this.target !== target) return@execute
            this.target = null
            current.clear()
            cancelCheck()
            retryMs = RETRY_MS
        }
    }

    private fun events(t: LinkTransport, e: Int) = object : NetworkEvents {
        override fun onAvailable(handle: Long) = executor.execute {
            if (epoch != e || _networks.value[t] == handle) return@execute
            // A late event of a released on-demand request: no request holds this network (SWIRL-477).
            if (t == LinkTransport.CELLULAR && onDemand?.held == false) return@execute
            _networks.value = _networks.value + (t to handle)
            reconcile()
            if (t in CellularOnDemand.NON_CELLULAR) evaluateOnDemand()
        }

        override fun onLost(handle: Long) = executor.execute {
            if (epoch != e || _networks.value[t] != handle) return@execute
            log("${t.kind.label} network lost")
            _networks.value = _networks.value - t
            reconcile()
            if (t in CellularOnDemand.NON_CELLULAR) evaluateOnDemand()
        }
    }

    private fun spec(t: LinkTransport, handle: Long, endpoints: LinkEndpoints): LinkSpec {
        val ingest = endpoints.forKind(t.kind)
        return source.via(t, ingest)?.let { LinkSpec(t.linkId, t.kind, 0, it) } ?: LinkSpec(t.linkId, t.kind, handle, ingest)
    }

    /** Executor: adds, rebinds and then removes links so the sender has what [networks] has. */
    private fun reconcile() {
        val t = target ?: return
        val ep = endpoints ?: return
        val wanted = policy.transports()
        val desired = _networks.value.filterKeys { it in wanted }.map { (tr, h) -> spec(tr, h, ep) }.associateBy { it.linkId }
        // No network at all: keep what the sender has; nothing is better.
        if (desired.isEmpty()) return publishBlocked(desired.keys)
        var retry = false
        for (d in desired.values) {
            val c = current[d.linkId]
            when {
                // Still refused: no full add (DNS, socket) until a probe passes.
                c == null && d.linkId in blocked && !source.canBind(d.networkHandle) -> Unit
                c == null -> {
                    val code = t.addLink(d)
                    log("link $d: ${LinkResult.label(code)}")
                    when (code) {
                        LinkResult.OK -> current[d.linkId] = d
                        LinkResult.EXISTS -> if (t.rebindLink(d.linkId, d.networkHandle)) current[d.linkId] = d
                        LinkResult.VPN_BLOCKED -> blocked += d.linkId
                        // Same network, no new event: nothing else would try again (SWIRL-445).
                        LinkResult.RESOLVE, LinkResult.SOCKET, LinkResult.SPAWN -> retry = true
                    }
                    if (code != LinkResult.VPN_BLOCKED) blocked -= d.linkId
                }
                c.networkHandle != d.networkHandle -> {
                    val ok = t.rebindLink(d.linkId, d.networkHandle)
                    log("link $d: ${if (ok) "rebound to the new network" else "rebind refused"}")
                    if (ok) current[d.linkId] = c.copy(networkHandle = d.networkHandle)
                }
            }
        }
        for (id in current.keys - desired.keys) {
            val c = current.getValue(id)
            if (t.removeLink(id)) {
                current.remove(id)
                log("link $c: removed")
            }
        }
        publishBlocked(desired.keys)
        if (!retry) {
            retryMs = RETRY_MS
        } else if (recheck == null) {
            scheduleCheck(retryMs)
            retryMs = (retryMs * 2).coerceAtMost(RETRY_MAX_MS)
        }
    }

    /** Executor: [blocked] for the wanted links [ids] to [vpnBlocked]; plans the next re-check. */
    private fun publishBlocked(ids: Set<Int>) {
        // A blocked link whose network is gone is not missing any more.
        blocked.retainAll(ids)
        // One network: nothing to bond, nothing to tell.
        _vpnBlocked.value = blocked.isNotEmpty() && ids.size > 1
        anyBlocked = blocked.isNotEmpty()
        if (blocked.isNotEmpty() && recheck == null) scheduleCheck(RECHECK_MS)
    }

    /**
     * Executor: probes the network of every wanted link (SWIRL-210), which also finds a VPN that
     * came up mid-stream. When the VPN is gone, every link gets a new socket on its own network
     * (the first one may have fallen back to unbound), then [reconcile] adds the missing ones.
     */
    private fun vpnCheck() {
        val t = target ?: return
        val wasBlocked = blocked.isNotEmpty()
        val wanted = policy.transports()
        blocked.clear()
        for ((tr, h) in _networks.value) if (tr in wanted && !source.canBind(h)) blocked += tr.linkId
        if (wasBlocked && blocked.isEmpty()) {
            for (c in current.values) {
                log("link $c: ${if (t.rebindLink(c.linkId, c.networkHandle)) "rebound, no VPN in the way" else "rebind refused"}")
            }
        }
        reconcile()
    }

    /** Executor: a [vpnCheck] in [ms], replacing the planned one. */
    private fun scheduleCheck(ms: Long) {
        cancelCheck()
        val e = epoch
        var cancel: (() -> Unit)? = null
        cancel = schedule(ms) {
            executor.execute {
                // Dropped when cancelled or replaced in the meantime.
                if (epoch != e || recheck !== cancel) return@execute
                recheck = null
                vpnCheck()
            }
        }
        recheck = cancel
    }

    private fun cancelCheck() {
        recheck?.invoke()
        recheck = null
    }

    private fun clearBlocked() {
        cancelCheck()
        blocked.clear()
        _vpnBlocked.value = false
        anyBlocked = false
    }

    companion object {
        private const val TAG = "SwirlLinks"

        /** How long a new stream waits for a network from the requests before the fallback. */
        const val FIRST_LINK_WAIT_MS = 1_500L
        val FIRST_LINK_ORDER = listOf(LinkTransport.WIFI, LinkTransport.ETHERNET, LinkTransport.CELLULAR)
        /** A VPN check this long after a VPN event (netd may lag the callback). */
        const val VPN_SETTLE_MS = 2_000L

        /** While a VPN blocks a link: probe again this often (a socket per network, cheap). */
        const val RECHECK_MS = 15_000L

        /** After an add that failed on its own (DNS, socket, thread): the first retry this much later. */
        const val RETRY_MS = 5_000L

        /** Retries double their delay up to this while the add keeps failing. */
        const val RETRY_MAX_MS = 60_000L

        private val TIMER by lazy {
            Executors.newSingleThreadScheduledExecutor { Thread(it, "swirl-links-timer").apply { isDaemon = true } }
        }

        private fun timer(ms: Long, block: () -> Unit): () -> Unit {
            val f = TIMER.schedule(block, ms, TimeUnit.MILLISECONDS)
            return { f.cancel(false) }
        }
    }
}
