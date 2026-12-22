package com.streamwizard.irl.media.audio

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.media.MediaRecorder
import android.os.Build
import android.os.Process
import android.util.Log
import androidx.core.content.ContextCompat
import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.AudioStreamInfo
import com.streamwizard.irl.media.CaptureClock
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.EncodedFrameSink
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.RollingRate
import java.io.File
import java.nio.ByteBuffer

/** A PCM capture format to try, in order (§3.4 audio). */
data class PcmFormat(val sampleRate: Int, val channels: Int) {
    val bytesPerFrame: Int get() = channels * 2
}

/** 48 kHz stereo first, then mono, then 44.1 kHz. */
val PCM_FORMAT_PREFERENCE = listOf(PcmFormat(48_000, 2), PcmFormat(48_000, 1), PcmFormat(44_100, 2), PcmFormat(44_100, 1))

/**
 * AudioRecord buffer: at least twice the minimum, at least [minMs] of audio, and a whole number of
 * [chunkFrames] reads.
 */
fun audioRecordBufferBytes(minBufferBytes: Int, format: PcmFormat, chunkFrames: Int = AAC_FRAME_SAMPLES, minMs: Int = 1_000): Int {
    val chunkBytes = chunkFrames * format.bytesPerFrame
    val wanted = maxOf(2 * minBufferBytes, (format.sampleRate.toLong() * minMs / 1000).toInt() * format.bytesPerFrame, 2 * chunkBytes)
    return (wanted + chunkBytes - 1) / chunkBytes * chunkBytes
}

/** AudioRecord buffer durations to try, largest first: 1 s rides out system stalls (§3.4). */
val AUDIO_RECORD_BUFFER_MS = listOf(1_000, 500, 200)
