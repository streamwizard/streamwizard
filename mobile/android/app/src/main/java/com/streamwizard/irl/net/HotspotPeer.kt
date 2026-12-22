package com.streamwizard.irl.net

import java.net.Inet4Address
import java.net.InetAddress

/** A phone's mobile carrier and its signal level (Android's 0..4) (SWIRL-43). */
data class PeerRadio(val carrier: String, val bars: Int)

/**
 * The hotspot helper's wire format (SWIRL-43). Phone 2 runs its hotspot and [HotspotHelperService];
 * the camera phone joins that hotspot as its Wi-Fi and asks the Wi-Fi gateway (phone 2) on [PORT]:
 * request = [REQUEST] (5 bytes); response = "SWHR1", one byte bars 0..4, carrier name in UTF-8.
 * An empty name is [NO_CARRIER]: phone 2 has no SIM or no service but still shares its hotspot
 * (e.g. Samsung Wi-Fi sharing). Builds before this read an empty name as no answer: plain Wi-Fi.
 * The reply stays small ([MAX_CARRIER_BYTES]) and only private sources get one, so it is no amplifier.
 */
object HotspotPeer {
    const val PORT = 47043

    /** Larger datagrams are rejected outright. */
    const val MAX_PACKET = 128

    const val MAX_CARRIER_CHARS = 32
    const val MAX_CARRIER_BYTES = 48
    const val MAX_BARS = 4

    private val REQUEST = "SWHQ1".toByteArray(Charsets.US_ASCII)
    private val RESPONSE = "SWHR1".toByteArray(Charsets.US_ASCII)

    /** Phone 2 without a carrier: still answers, so the camera phone knows its Wi-Fi is phone 2. */
    val NO_CARRIER = PeerRadio("", 0)

    fun request(): ByteArray = REQUEST.copyOf()

    fun isRequest(data: ByteArray, length: Int = data.size): Boolean =
        length == REQUEST.size && startsWith(data, length, REQUEST)

    fun encodeResponse(radio: PeerRadio): ByteArray {
        var name = sanitizeCarrier(radio.carrier)
        // Cut whole characters until the UTF-8 fits; a cut surrogate pair is dropped by the sanitizer.
        while (name.toByteArray(Charsets.UTF_8).size > MAX_CARRIER_BYTES) name = sanitizeCarrier(name.dropLast(1))
        return RESPONSE + byteArrayOf(radio.bars.coerceIn(0, MAX_BARS).toByte()) + name.toByteArray(Charsets.UTF_8)
    }

    /** Null for anything but a well-formed response: bad magic, oversize, bars out of range. An empty carrier is [NO_CARRIER]. */
    fun parseResponse(data: ByteArray, length: Int = data.size): PeerRadio? {
        if (length > MAX_PACKET || length < RESPONSE.size + 1 || !startsWith(data, length, RESPONSE)) return null
        val bars = data[RESPONSE.size].toInt()
        if (bars !in 0..MAX_BARS) return null
        val start = RESPONSE.size + 1
        val carrier = sanitizeCarrier(String(data, start, length - start, Charsets.UTF_8))
        return if (carrier.isEmpty()) NO_CARRIER else PeerRadio(carrier, bars)
    }

    /** Printable characters only (no controls, no lone surrogates), trimmed, at most [MAX_CARRIER_CHARS]. */
    fun sanitizeCarrier(raw: String): String {
        val sb = StringBuilder()
        var i = 0
        while (i < raw.length) {
            val cp = raw.codePointAt(i)
            val n = Character.charCount(cp)
            val printable = !Character.isISOControl(cp) && Character.isDefined(cp) &&
                Character.getType(cp) !in BLOCKED_TYPES
            if (printable) {
                if (sb.length + n > MAX_CARRIER_CHARS) break
                sb.appendCodePoint(cp)
            }
            i += n
        }
        return sb.toString().trim()
    }

    /** Phone 2 answers only hotspot clients: private or link-local IPv4 sources. */
    fun isPrivateSource(address: InetAddress): Boolean =
        address is Inet4Address && (address.isSiteLocalAddress || address.isLinkLocalAddress)

    private fun startsWith(data: ByteArray, length: Int, magic: ByteArray): Boolean =
        length >= magic.size && data.size >= length && magic.indices.all { data[it] == magic[it] }

    private val BLOCKED_TYPES = setOf(
        Character.SURROGATE.toInt(), Character.FORMAT.toInt(), Character.PRIVATE_USE.toInt(),
        Character.LINE_SEPARATOR.toInt(), Character.PARAGRAPH_SEPARATOR.toInt(),
    )
}
