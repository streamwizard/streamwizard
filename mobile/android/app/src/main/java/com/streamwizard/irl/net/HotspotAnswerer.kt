package com.streamwizard.irl.net

import java.net.InetAddress

/**
 * Phone 2's replies (SWIRL-43): only to a valid request from a private IPv4 source that phone 2
 * reaches through its hotspot. [routeSource] gives the local address a reply to that source leaves
 * from (the kernel's route choice; tethered clients route via netd's local_network table); a hotspot
 * client is reached from a private address that is none of [ownAddresses] (the addresses of the
 * phone's own networks: its cellular, a Wi-Fi it joined, a VPN). A carrier 10.x host or a home LAN
 * host routes via an own address and gets nothing. Wi-Fi Direct and USB tether clients also pass.
 * No interface listing: with it an S21+ (Android 15) never answered, cause unconfirmed.
 * Own addresses, radio and per-source decisions are refreshed once per [cacheMs], so a flood costs
 * no binder or netd call per packet; [ownAddresses] null (unreadable) answers nobody.
 * [onDrop], when set, gets the reason for each unanswered datagram (debug log). Not thread-safe:
 * one receive thread uses it.
 */
class HotspotAnswerer(
    private val ownAddresses: () -> Set<InetAddress>?,
    private val routeSource: (InetAddress) -> InetAddress?,
    private val radio: () -> PeerRadio?,
    private val clockMs: () -> Long,
    private val cacheMs: Long = CACHE_MS,
    private val onDrop: ((String) -> Unit)? = null,
) {
    private var readAt: Long? = null
    private var own: Set<InetAddress>? = null
    private var reply = HotspotPeer.encodeResponse(HotspotPeer.NO_CARRIER)
    private val decided = HashMap<InetAddress, Boolean>()

    /** The reply to one datagram, or null to stay silent. */
    fun answer(data: ByteArray, length: Int, from: InetAddress): ByteArray? {
        if (!HotspotPeer.isRequest(data, length)) return drop { "not a request ($length bytes from $from)" }
        if (!HotspotPeer.isPrivateSource(from)) return drop { "not a private source: $from" }
        val now = clockMs()
        if (readAt.let { it == null || now - it >= cacheMs }) {
            readAt = now
            own = ownAddresses()
            decided.clear()
            // No carrier (no SIM, no service) still answers: the hotspot itself is the news.
            reply = HotspotPeer.encodeResponse(radio() ?: HotspotPeer.NO_CARRIER)
        }
        val known = own ?: return drop { "own network addresses unreadable" }
        val client = decided[from] ?: isHotspotClient(from, known).also { if (decided.size < MAX_SOURCES) decided[from] = it }
        return if (client) reply else null
    }

    private fun isHotspotClient(from: InetAddress, known: Set<InetAddress>): Boolean {
        val local = routeSource(from)
        return when {
            local == null -> reject { "no route to $from" }
            !HotspotPeer.isPrivateSource(local) || local in known -> reject { "$from is reached via $local, not the hotspot; own=$known" }
            else -> true
        }
    }

    private inline fun drop(reason: () -> String): ByteArray? {
        reject(reason)
        return null
    }

    private inline fun reject(reason: () -> String): Boolean {
        onDrop?.invoke(reason())
        return false
    }

    companion object {
        const val CACHE_MS = 1_000L

        /** Per-source decisions kept per refresh; more sources are decided each time (a flood, not a hotspot). */
        const val MAX_SOURCES = 64
    }
}
