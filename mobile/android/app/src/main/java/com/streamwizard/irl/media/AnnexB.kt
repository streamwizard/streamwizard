package com.streamwizard.irl.media

import java.nio.ByteBuffer

/**
 * Annex B helpers for H.264 / HEVC, mirroring the ingest's rules (`crates/ingest/src/media.rs`).
 *
 * All functions read a [ByteBuffer] from its position to its limit with absolute gets and never
 * move the buffer's position, so they work on heap and direct buffers alike.
 */
object AnnexB {

    private const val H264_IDR = 5
    private const val H264_SPS = 7
    private const val H264_PPS = 8
    private const val HEVC_VPS = 32
    private const val HEVC_SPS = 33
    private const val HEVC_PPS = 34

    private val START_CODE = byteArrayOf(0, 0, 0, 1)

    /** One NAL unit: [start] is the header byte, [end] is exclusive (trailing zeros excluded). */
    data class Nal(val start: Int, val end: Int) {
        val length get() = end - start
    }

    fun nalType(codec: VideoCodec, headerByte: Int): Int = when (codec) {
        VideoCodec.H264 -> headerByte and 0x1f
        VideoCodec.HEVC -> (headerByte shr 1) and 0x3f
    }

    fun isParameterSet(codec: VideoCodec, type: Int): Boolean = when (codec) {
        VideoCodec.H264 -> type == H264_SPS || type == H264_PPS
        VideoCodec.HEVC -> type == HEVC_VPS || type == HEVC_SPS || type == HEVC_PPS
    }

    /** H.264 IDR, HEVC IRAP (types 16..21). */
    fun isRandomAccess(codec: VideoCodec, type: Int): Boolean = when (codec) {
        VideoCodec.H264 -> type == H264_IDR
        VideoCodec.HEVC -> type in 16..21
    }

    /** Whether [buf] starts with `00 00 01` or `00 00 00 01`. */
    fun startsWithStartCode(buf: ByteBuffer): Boolean {
        val p = buf.position()
        val n = buf.remaining()
        if (n >= 3 && buf[p] == ZERO && buf[p + 1] == ZERO && buf[p + 2] == ONE) return true
        return n >= 4 && buf[p] == ZERO && buf[p + 1] == ZERO && buf[p + 2] == ZERO && buf[p + 3] == ONE
    }

    /**
     * NAL units of an Annex B buffer, as offsets relative to the buffer's position. Bytes before
     * the first start code are skipped; trailing zero bytes before a start code are not part of
     * the unit.
     */
    fun nalUnits(buf: ByteBuffer): List<Nal> {
        val base = buf.position()
        val n = buf.remaining()
        fun at(i: Int) = buf[base + i]
        val out = ArrayList<Nal>()
        // Index of the first byte after each `00 00 01`.
        var i = 0
        var unitStart = -1
        while (i + 2 < n) {
            if (at(i) == ZERO && at(i + 1) == ZERO && at(i + 2) == ONE) {
                if (unitStart >= 0) out += Nal(unitStart, trimZeros(buf, base, unitStart, i))
                unitStart = i + 3
                i += 3
            } else {
                i++
            }
        }
        if (unitStart >= 0 && unitStart <= n) out += Nal(unitStart, trimZeros(buf, base, unitStart, n))
        return out.filter { it.length > 0 }
    }

    private fun trimZeros(buf: ByteBuffer, base: Int, start: Int, endExclusive: Int): Int {
        var e = endExclusive
        while (e > start && buf[base + e - 1] == ZERO) e--
        return e
    }

    /**
     * The codec of a parameter-set buffer, from its first NAL unit, like the ingest:
     * H.264 SPS (type 7), or HEVC VPS/SPS (32/33) with `nuh_temporal_id_plus1 != 0`.
     * The forbidden zero bit must be clear.
     */
    fun detectCodec(config: ByteBuffer): VideoCodec? {
        val nal = nalUnits(config).firstOrNull() ?: return null
        val base = config.position()
        val b0 = config[base + nal.start].toInt() and 0xff
        if (b0 and 0x80 != 0) return null
        if (nalType(VideoCodec.H264, b0) == H264_SPS) return VideoCodec.H264
        val hevc = nalType(VideoCodec.HEVC, b0)
        val temporalIdOk = nal.length >= 2 && (config[base + nal.start + 1].toInt() and 0x07) != 0
        return if ((hevc == HEVC_VPS || hevc == HEVC_SPS) && temporalIdOk) VideoCodec.HEVC else null
    }

    /** Coded slice NAL units: H.264 types 1..5, HEVC 0..31. */
    private fun isVcl(codec: VideoCodec, type: Int): Boolean = when (codec) {
        VideoCodec.H264 -> type in 1..5
        VideoCodec.HEVC -> type in 0..31
    }

    /**
     * Whether the access unit [au] is a random access point (H.264 IDR, HEVC IRAP). Every slice of
     * one picture has the same NAL type, so this reads NAL headers only up to the first slice and
     * stops there: a delta frame costs a few dozen bytes, not a scan of the whole frame (SWIRL-373).
     * Empty units (`00 00 01` followed only by zeros) are skipped like [nalUnits] does.
     */
    fun containsRandomAccess(codec: VideoCodec, au: ByteBuffer): Boolean {
        val base = au.position()
        val n = au.remaining()
        var i = 0
        while (i + 2 < n) {
            if (au[base + i] != ZERO || au[base + i + 1] != ZERO || au[base + i + 2] != ONE) {
                i++
                continue
            }
            val s = i + 3
            if (s >= n) return false
            val header = au[base + s].toInt() and 0xff
            if (header == 0) {
                // Empty unless a non-zero byte that does not end a start code comes first.
                var z = s
                while (z < n && au[base + z] == ZERO) z++
                if (z == n) return false
                if (au[base + z] == ONE && z - s >= 2) {
                    i = z - 2
                    continue
                }
            }
            val type = nalType(codec, header)
            if (isVcl(codec, type)) return isRandomAccess(codec, type)
            i = s
        }
        return false
    }

    fun nalTypes(codec: VideoCodec, au: ByteBuffer): List<Int> {
        val base = au.position()
        return nalUnits(au).map { nalType(codec, au[base + it.start].toInt() and 0xff) }
    }

    /**
     * The parameter-set NAL units of [au], each with a 4-byte start code, or null if there are
     * none. This is the `VIDEO_CONFIG` payload when an encoder sends them in-band.
     */
    fun parameterSets(codec: VideoCodec, au: ByteBuffer): ByteArray? {
        val base = au.position()
        val sets = nalUnits(au).filter { isParameterSet(codec, nalType(codec, au[base + it.start].toInt() and 0xff)) }
        if (sets.isEmpty()) return null
        val out = ByteArray(sets.sumOf { START_CODE.size + it.length })
        var o = 0
        for (nal in sets) {
            START_CODE.copyInto(out, o)
            o += START_CODE.size
            for (k in nal.start until nal.end) out[o++] = au[base + k]
        }
        return out
    }

    /** Splits an Annex B buffer into its NAL units, each returned with a 4-byte start code. */
    fun splitWithStartCodes(buf: ByteBuffer): List<ByteArray> {
        val base = buf.position()
        return nalUnits(buf).map { nal ->
            ByteArray(START_CODE.size + nal.length).also { out ->
                START_CODE.copyInto(out)
                for (k in 0 until nal.length) out[START_CODE.size + k] = buf[base + nal.start + k]
            }
        }
    }

    /**
     * Converts a length-prefixed buffer (AVCC/HVCC style, big-endian lengths of [lengthSize]
     * bytes) to Annex B with 4-byte start codes. Null unless the lengths tile the buffer exactly.
     */
    fun lengthPrefixedToAnnexB(buf: ByteBuffer, lengthSize: Int = 4): ByteArray? {
        val nals = lengthPrefixedUnits(buf, lengthSize) ?: return null
        val base = buf.position()
        val out = ByteArray(nals.sumOf { START_CODE.size + it.length })
        var o = 0
        for (nal in nals) {
            START_CODE.copyInto(out, o)
            o += START_CODE.size
            for (k in nal.start until nal.end) out[o++] = buf[base + k]
        }
        return out
    }

    private fun lengthPrefixedUnits(buf: ByteBuffer, lengthSize: Int): List<Nal>? {
        val base = buf.position()
        val n = buf.remaining()
        if (n == 0) return null
        val out = ArrayList<Nal>()
        var i = 0
        while (i < n) {
            if (i + lengthSize > n) return null
            var len = 0L
            for (k in 0 until lengthSize) len = (len shl 8) or (buf[base + i + k].toLong() and 0xff)
            i += lengthSize
            if (len <= 0 || i + len > n) return null
            out += Nal(i, i + len.toInt())
            i += len.toInt()
        }
        return out
    }

    /** How [normalize] treated a buffer. */
    enum class Format { ANNEX_B, LENGTH_PREFIXED, INVALID }

    fun classify(buf: ByteBuffer): Format {
        val p = buf.position()
        val fourByteStartCode = buf.remaining() >= 4 &&
            buf[p] == ZERO && buf[p + 1] == ZERO && buf[p + 2] == ZERO && buf[p + 3] == ONE
        return when {
            // A length-prefixed buffer whose first NAL is 1 byte long would look like this too;
            // encoders never start a frame with a 1-byte NAL unit, so this is Annex B.
            fourByteStartCode -> Format.ANNEX_B
            // `00 00 01 xx` is also a 4-byte length of 256..511: decide by whether the lengths
            // tile the buffer exactly, which an Annex B buffer only does by coincidence.
            lengthPrefixedUnits(buf, 4) != null -> Format.LENGTH_PREFIXED
            startsWithStartCode(buf) -> Format.ANNEX_B
            else -> Format.INVALID
        }
    }
}

private const val ZERO: Byte = 0
private const val ONE: Byte = 1
