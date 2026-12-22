package com.streamwizard.irl.net.relay

import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets

/**
 * The camera phone's keep-alive to the relay phone (SWIRL-72): forward my link to [host]:[port]
 * over your cellular. [host] empty: no stream yet, only report your status. Never logged.
 */
data class RelaySetup(val host: String, val port: Int) {
    override fun toString(): String = "RelaySetup(${if (host.isEmpty()) "status only" else "ingest set"})"
}

/** The relay phone's answer to each [RelaySetup]: its cellular state and what it forwarded so far. */
data class RelayStatus(
    val cellularUp: Boolean,
    /** The ingest host resolved on cellular: packets are forwarded now. */
    val forwarding: Boolean,
    /** The cellular carrier's name, empty when unknown. */
    val carrier: String,
    /** Cellular signal 0..4, or null when unknown. */
    val signal: Int?,
    val upPackets: Long = 0,
    val upBytes: Long = 0,
    val downPackets: Long = 0,
    val downBytes: Long = 0,
    val drops: Long = 0,
)

/**
 * The relay's control datagrams on the data port + 1: a tiny local format between the two phones
 * over Wi-Fi Direct, not the stream protocol. Big-endian; every field is checked on decode (the
 * other phone is a trust boundary); a bad datagram decodes to null.
 *
 * SETUP:  magic(4) version(1) type=1(1) port(2) hostLen(1) host(hostLen, [HOST_CHARS])
 * STATUS: magic(4) version(1) type=2(1) flags(1: bit0 cellular up, bit1 forwarding) signal(1, 255 unknown)
 *         upPackets upBytes downPackets downBytes drops (8 each, >= 0) carrierLen(1) carrier(UTF-8)
 */
object RelayControl {
    const val VERSION = 1
    const val MAX_HOST = 253
    const val MAX_CARRIER = 64

    /** The largest control datagram ([decodeSetup]/[decodeStatus] refuse anything longer). */
    const val MAX_SIZE = 6 + 3 + MAX_HOST

    private val MAGIC = byteArrayOf('S'.code.toByte(), 'W'.code.toByte(), 'R'.code.toByte(), 'L'.code.toByte())
    private const val SETUP = 1
    private const val STATUS = 2
    private const val NO_SIGNAL = 255
    private const val HEADER = 6

    /** Hostname or IP literal characters (IPv6 too); nothing else is sent to a resolver. */
    private val HOST_CHARS = Regex("[A-Za-z0-9.:-]*")

    fun encodeSetup(s: RelaySetup): ByteArray {
        val host = s.host.toByteArray(StandardCharsets.US_ASCII)
        require(host.size <= MAX_HOST && HOST_CHARS.matches(s.host) && (s.host.isEmpty() || s.port in 1..65535))
        return header(SETUP, 2 + 1 + host.size).putShort(s.port.toShort()).put(host.size.toByte()).put(host).array()
    }

    fun decodeSetup(b: ByteArray, len: Int = b.size): RelaySetup? {
        val buf = body(b, len, SETUP) ?: return null
        if (buf.remaining() < 3) return null
        val port = buf.short.toInt() and 0xFFFF
        val n = buf.get().toInt() and 0xFF
        if (n > MAX_HOST || buf.remaining() != n) return null
        val host = String(ByteArray(n).also { buf.get(it) }, StandardCharsets.US_ASCII)
        if (!HOST_CHARS.matches(host)) return null
        if (host.isNotEmpty() && port == 0) return null
        return RelaySetup(host, if (host.isEmpty()) 0 else port)
    }

    fun encodeStatus(s: RelayStatus): ByteArray {
        val carrier = truncateUtf8(s.carrier, MAX_CARRIER)
        val flags = (if (s.cellularUp) 1 else 0) or (if (s.forwarding) 2 else 0)
        val signal = s.signal?.coerceIn(0, 4) ?: NO_SIGNAL
        val b = header(STATUS, 2 + 5 * 8 + 1 + carrier.size).put(flags.toByte()).put(signal.toByte())
        for (v in longArrayOf(s.upPackets, s.upBytes, s.downPackets, s.downBytes, s.drops)) b.putLong(v.coerceAtLeast(0))
        return b.put(carrier.size.toByte()).put(carrier).array()
    }

    fun decodeStatus(b: ByteArray, len: Int = b.size): RelayStatus? {
        val buf = body(b, len, STATUS) ?: return null
        if (buf.remaining() < 2 + 5 * 8 + 1) return null
        val flags = buf.get().toInt() and 0xFF
        if (flags and 3.inv() != 0) return null
        val signal = buf.get().toInt() and 0xFF
        if (signal > 4 && signal != NO_SIGNAL) return null
        val counts = LongArray(5) { buf.long }
        if (counts.any { it < 0 }) return null
        val n = buf.get().toInt() and 0xFF
        if (n > MAX_CARRIER || buf.remaining() != n) return null
        val carrier = String(ByteArray(n).also { buf.get(it) }, StandardCharsets.UTF_8).filter { !it.isISOControl() }
        return RelayStatus(
            cellularUp = flags and 1 != 0,
            forwarding = flags and 2 != 0,
            carrier = carrier,
            signal = signal.takeIf { it != NO_SIGNAL },
            upPackets = counts[0], upBytes = counts[1], downPackets = counts[2], downBytes = counts[3], drops = counts[4],
        )
    }

    private fun header(type: Int, bodyLen: Int): ByteBuffer =
        ByteBuffer.allocate(HEADER + bodyLen).put(MAGIC).put(VERSION.toByte()).put(type.toByte())

    /** The body after a valid header of [type], or null. */
    private fun body(b: ByteArray, len: Int, type: Int): ByteBuffer? {
        if (len < HEADER || len > MAX_SIZE || len > b.size) return null
        for (i in MAGIC.indices) if (b[i] != MAGIC[i]) return null
        if (b[4].toInt() != VERSION || b[5].toInt() != type) return null
        return ByteBuffer.wrap(b, HEADER, len - HEADER)
    }

    /** [s] as UTF-8, cut to at most [max] bytes on a character boundary. */
    private fun truncateUtf8(s: String, max: Int): ByteArray {
        var out = s.toByteArray(StandardCharsets.UTF_8)
        var cut = s.length
        while (out.size > max) {
            cut--
            out = s.substring(0, cut).toByteArray(StandardCharsets.UTF_8)
        }
        return out
    }
}
