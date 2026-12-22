package com.streamwizard.irl.media.audio

/** Samples per AAC-LC access unit. */
const val AAC_FRAME_SAMPLES = 1024

/** Length of an ADTS header without CRC. */
const val ADTS_HEADER_LEN = 7

/** Largest ADTS frame (13-bit `aac_frame_length`). */
const val ADTS_MAX_FRAME_LEN = (1 shl 13) - 1

/** ISO 14496-3 sampling frequency index table (indices 0..12). */
val AAC_SAMPLE_RATES = intArrayOf(96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000, 7_350)

/**
 * The part of an AudioSpecificConfig (ISO 14496-3 §1.6.2.1) that the payload rules (§4.4) and
 * ADTS can express: object types 1 to 4, a sampling frequency index 0 to 12 (no explicit rate)
 * and a channel configuration 1 to 7. Mirrors `AudioSpecificConfig` in `crates/ingest/src/media.rs`.
 */
data class AudioSpecificConfig(
    /** Audio object type, 2 = AAC-LC. */
    val objectType: Int,
    val samplingIndex: Int,
    val channelConfig: Int,
) {
    init {
        require(isValid(objectType, samplingIndex, channelConfig)) { "unsupported AudioSpecificConfig $this" }
    }

    val sampleRate: Int get() = AAC_SAMPLE_RATES[samplingIndex]

    /** The two-byte AudioSpecificConfig (frame length 1024, no core coder, no extension). */
    fun toBytes(): ByteArray = byteArrayOf(
        ((objectType shl 3) or (samplingIndex shr 1)).toByte(),
        (((samplingIndex and 1) shl 7) or (channelConfig shl 3)).toByte(),
    )

    /**
     * ADTS header (MPEG-4, no CRC, VBR buffer fullness 0x7FF, one raw data block) for a raw
     * access unit of [payloadLen] bytes; null if the frame would not fit the 13-bit length.
     */
    fun adtsHeader(payloadLen: Int): ByteArray? {
        val len = payloadLen + ADTS_HEADER_LEN
        if (payloadLen < 0 || len > ADTS_MAX_FRAME_LEN) return null
        val profile = objectType - 1
        val fullness = 0x7ff
        return byteArrayOf(
            0xff.toByte(),
            0xf1.toByte(), // sync, MPEG-4, layer 0, protection absent
            ((profile shl 6) or (samplingIndex shl 2) or (channelConfig shr 2)).toByte(),
            (((channelConfig and 3) shl 6) or (len shr 11)).toByte(),
            ((len shr 3) and 0xff).toByte(),
            (((len and 7) shl 5) or (fullness shr 6)).toByte(),
            ((fullness and 0x3f) shl 2).toByte(), // number_of_raw_data_blocks - 1 = 0
        )
    }

    companion object {
        const val OBJECT_TYPE_AAC_LC = 2

        private fun isValid(objectType: Int, samplingIndex: Int, channelConfig: Int) =
            objectType in 1..4 && samplingIndex in AAC_SAMPLE_RATES.indices && channelConfig in 1..7

        /** Parses the first two bytes; further bytes (extensions) are ignored. Null if unsupported. */
        fun parse(bytes: ByteArray): AudioSpecificConfig? {
            if (bytes.size < 2) return null
            val b0 = bytes[0].toInt() and 0xff
            val b1 = bytes[1].toInt() and 0xff
            val objectType = b0 shr 3
            val samplingIndex = ((b0 and 0x07) shl 1) or (b1 shr 7)
            val channelConfig = (b1 shr 3) and 0x0f
            return if (isValid(objectType, samplingIndex, channelConfig)) {
                AudioSpecificConfig(objectType, samplingIndex, channelConfig)
            } else {
                null
            }
        }

        /** AAC-LC for a sample rate from the index table and 1..7 channels; null otherwise. */
        fun aacLc(sampleRate: Int, channels: Int): AudioSpecificConfig? {
            val index = AAC_SAMPLE_RATES.indexOf(sampleRate)
            if (index < 0 || channels !in 1..7) return null
            return AudioSpecificConfig(OBJECT_TYPE_AAC_LC, index, channels)
        }
    }
}

/**
 * If [data] is exactly one ADTS frame (sync word, layer 0, one raw data block, frame length equal
 * to the buffer), returns the offset of its raw payload; else null. Encoders should emit raw access
 * units, this only guards against one that adds ADTS anyway.
 */
fun adtsPayloadOffset(data: ByteArray): Int? {
    if (data.size < ADTS_HEADER_LEN) return null
    val b = { i: Int -> data[i].toInt() and 0xff }
    if (b(0) != 0xff || (b(1) and 0xf6) != 0xf0) return null // sync + layer 0
    val protectionAbsent = b(1) and 1
    val len = ((b(3) and 3) shl 11) or (b(4) shl 3) or (b(5) shr 5)
    val rawBlocks = b(6) and 3
    val header = if (protectionAbsent == 1) ADTS_HEADER_LEN else ADTS_HEADER_LEN + 2
    if (len != data.size || rawBlocks != 0 || len <= header) return null
    return header
}
