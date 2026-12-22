package com.streamwizard.irl.media.audio

import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaFormat
import android.util.Log
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs

/**
 * Measures an AAC encoder's delay: how many samples its decoded output trails its input
 * (priming plus look-ahead; 2048 for the AOSP/FDK AAC-LC encoder). [AacOutputProcessor] needs it
 * to give each access unit the capture time of the samples it really presents.
 *
 * A click at a known sample ([CLICK_FRAME]) in silence goes through the same encoder
 * (configured like the live one) and an AAC decoder; the click's position in the decoded output,
 * counted from the first sample of the first access unit, minus [CLICK_FRAME] is the delay. That
 * is the same convention as ffmpeg/OBS decoding the stream from its first access unit: neither
 * the raw protocol stream nor MediaMuxer's MP4 carry priming information, so decoders play every
 * decoded sample. Runs once per encoder and format (cached), synchronously, in about 50-200 ms.
 */
object AacDelayCalibration {
    data class Result(
        val delaySamples: Int,
        val measured: Boolean,
        val detail: String,
    )

    private const val TAG = "SwirlAacDelay"
    const val CLICK_FRAME = 3 * AAC_FRAME_SAMPLES + 300
    private const val INPUT_FRAMES = 12 * AAC_FRAME_SAMPLES
    private const val CLICK_AMPLITUDE: Short = 20_000
    private const val TIMEOUT_US = 10_000L
    private const val DEADLINE_MS = 2_000L

    /** Used when the measurement fails: the AOSP (FDK) AAC-LC encoder's delay. */
    const val DEFAULT_DELAY_SAMPLES = 2 * AAC_FRAME_SAMPLES

    private val cache = HashMap<String, Result>()

    /**
     * The delay of [encoderName] for [format] (an AAC encoder format: mime, rate, channels,
     * profile, bitrate). [dumpDir]: debug builds write the encoded test signal there as ADTS
     * (`aac-delay-<encoder>.aac`) to cross-check with ffmpeg.
     */
    @Synchronized
    fun delayOf(encoderName: String, format: MediaFormat, dumpDir: File?): Result {
        val rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        val channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        val key = "$encoderName/$rate/$channels"
        cache[key]?.let { return it }
        val result = try {
            measure(encoderName, format, rate, channels, dumpDir)
        } catch (e: Exception) {
            Log.w(TAG, "calibration of $encoderName failed", e)
            null
        } ?: Result(DEFAULT_DELAY_SAMPLES, measured = false, detail = "measurement failed, assumed $DEFAULT_DELAY_SAMPLES")
        Log.i(TAG, "$key: ${result.delaySamples} samples (${result.detail})")
        if (result.measured) cache[key] = result
        return result
    }

    private fun measure(encoderName: String, format: MediaFormat, rate: Int, channels: Int, dumpDir: File?): Result? {
        val pcm = ByteBuffer.allocate(INPUT_FRAMES * channels * 2).order(ByteOrder.LITTLE_ENDIAN)
        for (c in 0 until channels) pcm.putShort((CLICK_FRAME * channels + c) * 2, CLICK_AMPLITUDE)
        val inputs = (0 until INPUT_FRAMES / AAC_FRAME_SAMPLES).map { i ->
            val chunk = ByteArray(AAC_FRAME_SAMPLES * channels * 2)
            pcm.position(i * chunk.size)
            pcm.get(chunk)
            chunk to i * AAC_FRAME_SAMPLES * 1_000_000L / rate
        }

        var asc: ByteArray? = null
        val units = ArrayList<Pair<ByteArray, Long>>()
        val encoder = MediaCodec.createByCodecName(encoderName)
        try {
            encoder.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            encoder.start()
            runCodec(encoder, inputs, onFormat = { f -> f.getByteBuffer("csd-0")?.let { if (asc == null) asc = it.toArray() } }) { data, flags, pts ->
                if (flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) asc = data else units += data to pts
            }
        } finally {
            runCatching { encoder.stop() }
            encoder.release()
        }
        val config = asc ?: return null
        if (units.isEmpty()) return null
        dumpDir?.let { dump(it, encoderName, config, units) }

        val decFormat = MediaFormat.createAudioFormat(format.getString(MediaFormat.KEY_MIME)!!, rate, channels).apply {
            setByteBuffer("csd-0", ByteBuffer.wrap(config))
        }
        val decoderName = MediaCodecList(MediaCodecList.REGULAR_CODECS).findDecoderForFormat(decFormat) ?: return null
        val decoded = java.io.ByteArrayOutputStream()
        var firstDecodedPts: Long? = null
        val decoder = MediaCodec.createByCodecName(decoderName)
        try {
            decoder.configure(decFormat, null, null, 0)
            decoder.start()
            runCodec(decoder, units) { data, flags, pts ->
                if (flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
                    if (firstDecodedPts == null) firstDecodedPts = pts
                    decoded.write(data)
                }
            }
        } finally {
            runCatching { decoder.stop() }
            decoder.release()
        }
        val bytes = decoded.toByteArray()
        val samples = ShortArray(bytes.size / 2).also { ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(it) }
        val delay = clickDelay(samples, channels, CLICK_FRAME) ?: return null
        val decodedFrames = samples.size / channels
        val detail = "measured with $decoderName: ${units.size} AUs, ${decodedFrames} decoded frames, " +
            "first AU pts ${units.first().second} us, first decoded pts $firstDecodedPts us"
        if (delay !in 0..8 * AAC_FRAME_SAMPLES) {
            Log.w(TAG, "implausible delay $delay ($detail)")
            return null
        }
        return Result(delay, measured = true, detail = detail)
    }

    /** Feeds [inputs] (bytes, pts) then end of stream; calls [onOutput] for every output buffer. */
    private fun runCodec(
        codec: MediaCodec,
        inputs: List<Pair<ByteArray, Long>>,
        onFormat: (MediaFormat) -> Unit = {},
        onOutput: (ByteArray, Int, Long) -> Unit,
    ) {
        val info = MediaCodec.BufferInfo()
        val deadline = System.currentTimeMillis() + DEADLINE_MS
        var next = 0
        var eosQueued = false
        while (System.currentTimeMillis() < deadline) {
            if (!eosQueued) {
                val idx = codec.dequeueInputBuffer(TIMEOUT_US)
                if (idx >= 0) {
                    val buf = codec.getInputBuffer(idx)!!
                    buf.clear()
                    if (next < inputs.size) {
                        val (data, pts) = inputs[next++]
                        buf.put(data)
                        codec.queueInputBuffer(idx, 0, data.size, pts, 0)
                    } else {
                        codec.queueInputBuffer(idx, 0, 0, inputs.last().second + 1, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                        eosQueued = true
                    }
                }
            }
            while (true) {
                val idx = codec.dequeueOutputBuffer(info, if (eosQueued) TIMEOUT_US else 0)
                if (idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    onFormat(codec.outputFormat)
                    continue
                }
                if (idx < 0) break
                val buf = codec.getOutputBuffer(idx)
                if (buf != null && info.size > 0) {
                    buf.position(info.offset)
                    buf.limit(info.offset + info.size)
                    onOutput(buf.toArray(), info.flags, info.presentationTimeUs)
                }
                val eos = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                codec.releaseOutputBuffer(idx, false)
                if (eos) return
            }
        }
        Log.w(TAG, "codec ${codec.name} did not finish in $DEADLINE_MS ms")
    }

    private fun dump(dir: File, encoderName: String, asc: ByteArray, units: List<Pair<ByteArray, Long>>) {
        val cfg = AudioSpecificConfig.parse(asc) ?: return
        runCatching {
            File(dir, "aac-delay-$encoderName.aac").outputStream().buffered().use { out ->
                for ((au, _) in units) {
                    out.write(cfg.adtsHeader(au.size) ?: continue)
                    out.write(au)
                }
            }
        }
    }

    private fun ByteBuffer.toArray(): ByteArray = ByteArray(remaining()).also { duplicate().get(it) }
}

/**
 * Position of the loudest sample of channel 0 in [decoded] (interleaved 16-bit PCM) minus
 * [clickFrame]; null if nothing stands out (the click got lost).
 */
fun clickDelay(decoded: ShortArray, channels: Int, clickFrame: Int): Int? {
    require(channels > 0)
    var best = -1
    var bestAbs = 0
    var frame = 0
    var i = 0
    while (i < decoded.size) {
        val a = abs(decoded[i].toInt())
        if (a > bestAbs) {
            bestAbs = a
            best = frame
        }
        i += channels
        frame++
    }
    if (best < 0 || bestAbs < 2_000) return null
    return best - clickFrame
}
