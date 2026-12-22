package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.PeerRadio
import com.streamwizard.irl.net.RadioReport
import com.streamwizard.irl.net.relay.RelayStatus

/** Wi-Fi row label while phone 2 answers behind the hotspot (SWIRL-43). */
const val WIFI_VIA_PHONE_2 = "Wi-Fi via phone 2"

/** A link row's carrier line (SWIRL-43); [label], when set, replaces the link's name. */
data class LinkRadio(val text: String, val label: String? = null)

/** "KPN · 4 bars": the carrier's own 0..4 signal level, apart from the link-quality bars; "no carrier" without one. */
fun radioText(r: PeerRadio): String =
    if (r.carrier.isEmpty()) NO_CARRIER_TEXT else "${r.carrier} · ${r.bars} ${if (r.bars == 1) "bar" else "bars"}"

/** Carrier line of phone 2 without a SIM or service (SWIRL-43). */
const val NO_CARRIER_TEXT = "no carrier"

/** Phone 2's carrier on the Wi-Fi row, this phone's own on the cellular row. */
fun linkRadios(report: RadioReport): Map<LinkKind, LinkRadio> = buildMap {
    report.peer?.let { put(LinkKind.WIFI, LinkRadio(radioText(it), WIFI_VIA_PHONE_2)) }
    report.own?.let { put(LinkKind.CELLULAR, LinkRadio(radioText(it))) }
}

/** Relay row label while phone 2 forwards over Wi-Fi Direct (SWIRL-72). */
const val RELAY_VIA_PHONE_2 = "Relay via phone 2"

/** The relay phone's carrier on the relay row, from its own STATUS (SWIRL-72); empty without one. */
fun relayRadio(s: RelayStatus?): Map<LinkKind, LinkRadio> {
    s ?: return emptyMap()
    val text = listOfNotNull(s.carrier.ifBlank { null }, s.signal?.let { "$it ${if (it == 1) "bar" else "bars"}" }).joinToString(" · ")
    return mapOf(LinkKind.RELAY to LinkRadio(text.ifEmpty { "carrier unknown" }, RELAY_VIA_PHONE_2))
}

internal fun LinkHealthRow.withRadio(radio: LinkRadio?): LinkHealthRow =
    radio?.let { copy(label = it.label ?: label, radio = it.text) } ?: this
