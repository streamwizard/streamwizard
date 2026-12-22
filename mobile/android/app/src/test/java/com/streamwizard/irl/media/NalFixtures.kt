package com.streamwizard.irl.media

/** Minimal Annex B NAL units with valid headers for tests. */
object NalFixtures {
    val SC4 = bytes(0, 0, 0, 1)
    val SC3 = bytes(0, 0, 1)

    // HEVC: two-byte headers (type << 1, temporal_id_plus1 = 1).
    val HEVC_VPS = bytes(0x40, 0x01, 0x0c, 0x01, 0xff)
    val HEVC_SPS = bytes(0x42, 0x01, 0x01, 0x01, 0x60)
    val HEVC_PPS = bytes(0x44, 0x01, 0xc1, 0x72)
    val HEVC_IDR = bytes(0x26, 0x01, 0xaf, 0x09, 0x40) // IDR_W_RADL (19)
    val HEVC_CRA = bytes(0x2a, 0x01, 0xaf, 0x09) // CRA (21)
    val HEVC_TRAIL = bytes(0x02, 0x01, 0xd0, 0x2f) // TRAIL_R (1)

    // H.264: one-byte headers.
    val H264_SPS = bytes(0x67, 0x64, 0x00, 0x28, 0xac)
    val H264_PPS = bytes(0x68, 0xee, 0x3c, 0x80)
    val H264_IDR = bytes(0x65, 0x88, 0x84, 0x00, 0x21)
    val H264_SLICE = bytes(0x41, 0x9a, 0x02, 0x10)

    fun annexB(vararg nals: ByteArray): ByteArray = nals.fold(ByteArray(0)) { acc, n -> acc + SC4 + n }

    fun lengthPrefixed(vararg nals: ByteArray): ByteArray = nals.fold(ByteArray(0)) { acc, n ->
        acc + bytes(n.size ushr 24, n.size ushr 16 and 0xff, n.size ushr 8 and 0xff, n.size and 0xff) + n
    }

    fun bytes(vararg v: Int) = ByteArray(v.size) { v[it].toByte() }

    val HEVC_CONFIG = annexB(HEVC_VPS, HEVC_SPS, HEVC_PPS)
    val H264_CONFIG = annexB(H264_SPS, H264_PPS)
}
