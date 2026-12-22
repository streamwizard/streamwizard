package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.SenderLinkStats

/** Loss above this makes a live link "weak": 2 % NACKed already costs visible retransmit bitrate. */
const val WEAK_LOSS_PCT = 2.0

/** RTT above this makes a live link "weak": past ~300 ms retransmits miss the ingest's latency window. */
const val WEAK_RTT_MS = 300L

/** An UP link drops to 2 bars above this loss: early warning before it turns weak. */
const val FAIR_LOSS_PCT = 0.5

/** An UP link drops to 2 bars above this RTT: early warning before it turns weak. */
const val FAIR_RTT_MS = 150L

/** downText of a link that never answered yet: it is still coming up, not lost (as troubleBanner). */
const val CONNECTING = "Connecting"

enum class LinkHealthState { UP, WEAK, DOWN }

/** One link's health, for the links plate and the link detail screen (SWIRL-294). */
data class LinkHealthRow(
    val label: String,
    val state: LinkHealthState,
    /** Null when not DOWN; else "Down 0:42", or [CONNECTING] for a link that never answered. */
    val downText: String?,
    val kbps: Long,
    /** Null before the first RTT sample. */
    val rttMs: Long?,
    val lossPct: Double,
    val sharePct: Double,
    val primary: Boolean,
    /** Signal bars 0..3. */
    val bars: Int,
    /** Pre-live rows: the whole state word ([READY], [NO_NETWORK]) instead of a rate or down time. */
    val word: String? = null,
    /** The carrier line ([radioText], SWIRL-43): small text under the label; null: none known. */
    val radio: String? = null,
)

/** Pre-live state words of [preLiveLinkRows]. */
const val READY = "Ready"
const val NO_NETWORK = "No network"
const val STANDBY = "Standby"

/**
 * Before live (SWIRL-318): a Wi-Fi and a cellular row, [READY] with 3 bars when the phone has that
 * kind of network validated, else [NO_NETWORK] with 0 bars; cellular reads [STANDBY] instead when
 * [cellularStandby] (Android parked it, going live brings it up). A USB / Ethernet row (a
 * USB-tethered phone, SWIRL-73) only while one is validated: most phones never have one.
 */
fun preLiveLinkRows(kinds: Set<LinkKind>, cellularStandby: Boolean = false, radios: Map<LinkKind, LinkRadio> = emptyMap()): List<LinkHealthRow> =
    listOfNotNull(LinkKind.WIFI, LinkKind.CELLULAR, LinkKind.ETHERNET.takeIf { it in kinds }).map {
        val ready = it in kinds
        LinkHealthRow(
            label = it.displayName(),
            state = if (ready) LinkHealthState.UP else LinkHealthState.DOWN,
            downText = null, kbps = 0, rttMs = null, lossPct = 0.0, sharePct = 0.0, primary = false,
            bars = if (ready) 3 else 0,
            word = when {
                ready -> READY
                it == LinkKind.CELLULAR && cellularStandby -> STANDBY
                else -> NO_NETWORK
            },
        ).withRadio(radios[it])
    }

/**
 * Health per link in a stable order (Wi-Fi, cellular, ethernet...) so a link that comes back does
 * not swap rows. A link that never answered is DOWN with downText [CONNECTING]. A kind in [seen]
 * with no link now (Android dropped its network, e.g. Wi-Fi switched off) stays as a DOWN row.
 * [radios] adds the carrier line, and for Wi-Fi via phone 2 its label (SWIRL-43).
 */
fun linkHealth(links: List<SenderLinkStats>, seen: Set<LinkKind> = emptySet(), radios: Map<LinkKind, LinkRadio> = emptyMap()): List<LinkHealthRow> {
    val gone = (seen - links.map { it.kind }.toSet()).map { it to LinkHealthRow(it.displayName(), LinkHealthState.DOWN, downText(null), 0, null, 0.0, 0.0, false, 0) }
    return (links.map { it.kind to linkRow(it) } + gone).sortedBy { it.first.ordinal }.map { (kind, row) -> row.withRadio(radios[kind]) }
}


private fun linkRow(l: SenderLinkStats): LinkHealthRow =
    run {
        val rttMs = if (l.rttSamples > 0) l.srttUs / 1_000 else null
        val lossPct = l.lossPermille / 10.0
        // Compare in µs: whole ms would let 300.9 ms pass as under 300.
        val rttUs = if (l.rttSamples > 0) l.srttUs else 0
        val state = when {
            !l.alive -> LinkHealthState.DOWN
            lossPct > WEAK_LOSS_PCT || rttUs > WEAK_RTT_MS * 1_000 -> LinkHealthState.WEAK
            else -> LinkHealthState.UP
        }
        val bars = when (state) {
            LinkHealthState.DOWN -> 0
            LinkHealthState.WEAK -> 1
            LinkHealthState.UP -> if (lossPct > FAIR_LOSS_PCT || rttUs > FAIR_RTT_MS * 1_000) 2 else 3
        }
        val down = when {
            state != LinkHealthState.DOWN -> null
            l.lastRxAgeUs == Long.MAX_VALUE -> CONNECTING
            else -> downText(l.lastRxAgeUs)
        }
        LinkHealthRow(
            label = l.kind.displayName(),
            state = state,
            downText = down,
            kbps = l.deliveredKbps,
            rttMs = rttMs,
            lossPct = lossPct,
            sharePct = l.videoSharePermille / 10.0,
            primary = l.primary,
            bars = bars,
        )
    }

/**
 * One plain-language line on what is wrong, e.g. "Cellular weak, Wi-Fi carrying the stream"; null
 * when every link is UP or there are none. "Carrying" names the UP links that send video (primary
 * or a share above 0, primary first); an idle backup is not named.
 */
fun linkStatusLine(rows: List<LinkHealthRow>): String? {
    val bad = rows.filter { it.state != LinkHealthState.UP }
    if (bad.isEmpty()) return null
    val problems = bad.map {
        when {
            it.state == LinkHealthState.WEAK -> "${it.label} weak"
            it.downText == CONNECTING -> "${it.label} connecting"
            else -> "${it.label} down"
        }
    }.distinct()
    val up = rows.filter { it.state == LinkHealthState.UP }
    val carrying = up.filter { it.primary || it.sharePct > 0 }.sortedByDescending { it.primary }.map { it.label }.distinct()
    return when {
        carrying.isNotEmpty() -> (problems + "${carrying.joinToString(" and ")} carrying the stream").joinToString(", ")
        up.isNotEmpty() || bad.any { it.state == LinkHealthState.WEAK } -> problems.joinToString(", ")
        bad.all { it.downText == CONNECTING } -> CONNECTING
        else -> "No link working"
    }
}
