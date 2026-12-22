package com.streamwizard.irl.net

/** `LinkKind` of the protocol (`crates/protocol`), as the link's clear header carries it. */
enum class LinkKind(val wireValue: Int, val label: String) {
    WIFI(1, "wifi"),
    CELLULAR(2, "cell"),
    ETHERNET(3, "eth"),
    RELAY(4, "relay"),
    OTHER(255, "other"),
    ;

    companion object {
        fun fromWire(value: Long): LinkKind = entries.firstOrNull { it.wireValue.toLong() == value } ?: OTHER
    }
}

/** `nativeAddLink` results (`crates/phone-ffi/README.md`); [INVALID] is the Kotlin side's own. */
object LinkResult {
    const val OK = 0
    const val EXISTS = 1
    const val TOO_MANY = 2
    const val SOCKET = 3
    const val STOPPED = 4
    const val RESOLVE = 5
    const val SPAWN = 6
    const val VPN_BLOCKED = 7

    /** The native side refused the arguments (IllegalArgumentException), or no native library. */
    const val INVALID = -1

    fun label(code: Int): String = when (code) {
        OK -> "added"
        EXISTS -> "exists"
        TOO_MANY -> "too many links"
        SOCKET -> "socket setup failed"
        STOPPED -> "sender stopped"
        RESOLVE -> "ingest host did not resolve"
        SPAWN -> "no receive thread"
        VPN_BLOCKED -> "blocked by a VPN"
        else -> "invalid"
    }
}

/**
 * One link of a sender (SWIRL-35): its stable [linkId], [kind], the Android network its sockets
 * bind to ([networkHandle] = `Network.getNetworkHandle()`, 0 = unbound: the default network) and
 * the ingest it sends to. [toString] leaves the endpoint out: it is never logged.
 */
data class LinkSpec(val linkId: Int, val kind: LinkKind, val networkHandle: Long, val endpoint: IngestEndpoint) {
    override fun toString(): String = "${kind.label} (link $linkId${if (networkHandle == 0L) ", unbound" else ""})"
}

/**
 * Where the links of one session send to: [default] (the session's ingest or the debug override)
 * for every link, except cellular links when [cellular] is set (debug: at home Wi-Fi goes to the
 * PC's LAN address and cellular to the public one). The relay link (SWIRL-72) leaves over the relay
 * phone's cellular: it gets the cellular one. Never logged.
 */
data class LinkEndpoints(val default: IngestEndpoint, val cellular: IngestEndpoint? = null) {
    fun forKind(kind: LinkKind): IngestEndpoint =
        if (kind == LinkKind.CELLULAR || kind == LinkKind.RELAY) cellular ?: default else default

    override fun toString(): String = "LinkEndpoints(cellular override ${if (cellular != null) "set" else "none"})"
}

/** What [LinkManager] drives: the running sender's link calls ([ProtocolUplink]). Must not block long. */
interface LinkTarget {
    /** A [LinkResult] code. */
    fun addLink(spec: LinkSpec): Int

    /** False for an unknown link and for the sender's last link. */
    fun removeLink(linkId: Int): Boolean

    /** False for an unknown link. */
    fun rebindLink(linkId: Int, networkHandle: Long): Boolean

    /**
     * Manual link shares by link id, 0..100 each (SWIRL-212): the video split per packet by them;
     * empty = the automatic split (SWIRL-37). False when the sender is gone or refused them.
     */
    fun setLinkShares(shares: Map<Int, Int>): Boolean

    /**
     * Per-link limits by link id, 0..100 % of the video each (SWIRL-37; 100 = none, 0 = no video)
     * and what happens when the other links are gone. False when the sender is gone or refused them.
     */
    fun setLinkLimits(limits: Map<Int, Int>, whenAlone: WhenAlone): Boolean
}

/** What happens to the per-link limits when the other links are gone (SWIRL-37; JNI codes). */
enum class WhenAlone(val wireValue: Int) {
    /** The limited links may carry everything until another link is back (default). */
    USE_FULLY(0),

    /** The limits stay; the bitrate is lowered to fit them. */
    KEEP_LIMIT(1),
}

/** How a link stands to its limit (SWIRL-37, link stats L27). */
enum class LimitState(val wireValue: Long) {
    /** No limit, or below it. */
    FREE(0),

    /** The limit kept video off the link within the last second. */
    HELD(1),

    /** The limits are lifted (the other links cannot carry the stream): over its limit. */
    OVER(2),

    /** The bitrate is lowered to fit the limits (the other links are gone). */
    CAPPED(3),
    ;

    companion object {
        fun fromNative(value: Long): LimitState = entries.firstOrNull { it.wireValue == value } ?: FREE
    }
}

/**
 * One link's numbers from `nativeLinkStats` / `onLinkStats` (`crates/phone-ffi/README.md`, "Link
 * stats layout": [LEN] values per link).
 */
data class SenderLinkStats(
    val linkId: Int,
    val kind: LinkKind,
    val alive: Boolean,
    /** The link carries the video now. */
    val primary: Boolean,
    val srttUs: Long,
    val rttSamples: Long,
    /** Since the link last proved working; Long.MAX_VALUE never. */
    val lastRxAgeUs: Long,
    val dataSent: Long,
    val videoSent: Long,
    val retransmits: Long,
    val nacked: Long,
    /** Recent NACKed share of this link's originals, 0.1 %. */
    val lossPermille: Long,
    /** Share of the session's video originals on this link, 0.1 %. */
    val videoSharePermille: Long,
    val received: Long,
    val ingestRttUs: Long,
    val ingestLossPermyriad: Long,
    val ingestRecvKbps: Long,
    val datagramsSent: Long,
    val bytesSent: Long,
    val sendErrors: Long,
    val rebinds: Long,
    // Per-link estimates (SWIRL-36).
    /** RTT variation over this link, 0 before the first sample. */
    val rttvarUs: Long = 0,
    /** Originals sent on this link, not yet ACKed or given up: datagrams and bytes. */
    val inflightPackets: Long = 0,
    val inflightBytes: Long = 0,
    /** Bytes of this link's originals the ingest ACKed, per second over 500 ms. */
    val deliveredKbps: Long = 0,
    /** Since the ingest's last `FEEDBACK` entry for this link; Long.MAX_VALUE never. */
    val ingestAgeUs: Long = Long.MAX_VALUE,
    // Per-link limit (SWIRL-37).
    /** The link's limit, % of the video (100: none). */
    val limitPercent: Int = 100,
    val limitState: LimitState = LimitState.FREE,
    // Power breakdown (SWIRL-476).
    /** This link's own PROBE requests (two or more links). */
    val probesSent: Long = 0,
    /** The session's keep-alive PROBE requests (every 250 ms) that went on this link. */
    val keepalivesSent: Long = 0,
    /** Audio copies on this link: of an audio packet sent on another link, and FEC's 30 ms copy. */
    val audioCopies: Long = 0,
    /** FEC_REPAIR packets on this link. */
    val fecRepairs: Long = 0,
    /** sendmmsg/sendto calls on this link's sockets. */
    val sendSyscalls: Long = 0,
    /** Returns of the link's receive thread (swl-rx-<id>) from recv: datagrams, 100 ms timeouts. */
    val rxWakes: Long = 0,
    /** Datagrams the receive thread got. */
    val rxDatagrams: Long = 0,
) {
    companion object {
        const val LEN = 35

        /** All links of [v]; a trailing partial block is ignored. */
        fun listFrom(v: LongArray): List<SenderLinkStats> = (0 until v.size / LEN).map { i ->
            val b = i * LEN
            SenderLinkStats(
                linkId = v[b].toInt(),
                kind = LinkKind.fromWire(v[b + 1]),
                alive = v[b + 2] != 0L,
                primary = v[b + 3] != 0L,
                srttUs = v[b + 4],
                rttSamples = v[b + 5],
                lastRxAgeUs = v[b + 6],
                dataSent = v[b + 7],
                videoSent = v[b + 8],
                retransmits = v[b + 9],
                nacked = v[b + 10],
                lossPermille = v[b + 11],
                videoSharePermille = v[b + 12],
                received = v[b + 13],
                ingestRttUs = v[b + 14],
                ingestLossPermyriad = v[b + 15],
                ingestRecvKbps = v[b + 16],
                datagramsSent = v[b + 17],
                bytesSent = v[b + 18],
                sendErrors = v[b + 19],
                rebinds = v[b + 20],
                rttvarUs = v[b + 21],
                inflightPackets = v[b + 22],
                inflightBytes = v[b + 23],
                deliveredKbps = v[b + 24],
                ingestAgeUs = v[b + 25],
                limitPercent = v[b + 26].toInt(),
                limitState = LimitState.fromNative(v[b + 27]),
                probesSent = v[b + 28],
                keepalivesSent = v[b + 29],
                audioCopies = v[b + 30],
                fecRepairs = v[b + 31],
                sendSyscalls = v[b + 32],
                rxWakes = v[b + 33],
                rxDatagrams = v[b + 34],
            )
        }
    }
}
