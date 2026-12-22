package com.streamwizard.irl.net

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import kotlin.coroutines.CoroutineContext

/** The camera phone's Wi-Fi as seen by [HotspotPeerProbe]; [AndroidPeerLink] on the phone. */
interface PeerLink {
    /** Starts watching Wi-Fi. */
    fun open()

    fun close()

    /** The current Wi-Fi gateway's generation, new whenever the network or its gateway changes; null: none. */
    fun gateway(): Int?

    /** One query to gateway [generation]; null on timeout, error, a bad reply or a gateway no longer current. Blocks up to the timeout. */
    fun ask(generation: Int): PeerRadio?
}

/** [peer]: phone 2 behind the hotspot; [own]: this phone's cellular. Null: unknown or none. */
data class RadioReport(val peer: PeerRadio? = null, val own: PeerRadio? = null)

/**
 * Camera side of the hotspot helper (SWIRL-43): every [intervalMs] asks the Wi-Fi gateway for its
 * carrier and bars and reads this phone's own. The peer turns null after [MAX_MISSES] misses in a
 * row, and at once when Wi-Fi or its gateway goes or changes. Runs only while [run] runs (the live screen shows).
 */
class HotspotPeerProbe(
    private val link: PeerLink,
    private val own: CarrierReader,
    private val io: CoroutineContext = Dispatchers.IO,
    private val intervalMs: Long = INTERVAL_MS,
) {
    private val _report = MutableStateFlow(RadioReport())
    val report: StateFlow<RadioReport> = _report.asStateFlow()

    /** Loops until cancelled; the report is cleared when it ends. */
    suspend fun run() {
        var misses = 0
        var lastGateway: Int? = null
        try {
            withContext(io) { link.open() }
            while (true) {
                val (answer, gateway, mine) = withContext(io) {
                    val gateway = link.gateway()
                    Triple(gateway?.let(link::ask), gateway, own.read())
                }
                // Another gateway: the old one's answer says nothing about this one.
                val prev = if (gateway == lastGateway) _report.value.peer else null.also { misses = 0 }
                lastGateway = gateway
                val peer = when {
                    gateway == null -> null
                    answer != null -> answer.also { misses = 0 }
                    ++misses >= MAX_MISSES -> null
                    else -> prev
                }
                _report.value = RadioReport(peer, mine)
                delay(intervalMs)
            }
        } finally {
            link.close()
            _report.value = RadioReport()
        }
    }

    companion object {
        const val INTERVAL_MS = 2_000L
        const val MAX_MISSES = 3
    }
}
