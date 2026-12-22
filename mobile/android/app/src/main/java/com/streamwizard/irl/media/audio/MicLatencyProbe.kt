package com.streamwizard.irl.media.audio

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import com.streamwizard.irl.media.CaptureClock
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

/**
 * Debug probe (SWIRL-197): how far the app's audio capture timestamps are off for the built-in
 * mic. The vibration motor makes a buzz and a shake at the same instant; the accelerometer
 * (BOOTTIME event timestamps) dates the shake, the mic recording stamped by [AudioTimestamper] as
 * the stream would be dates the buzz. gap = audio onset − accel onset; positive = audio stamps late.
 *
 * Two stampings of the same buffers: (a) the app's timestamper with `getTimestamp` anchors, and
 * (b) a second timestamper that never gets an anchor, i.e. the read-time fallback from the start
 * (no learned anchor offset, as when `getTimestamp` never works on a device).
 */
object MicLatencyProbe {
    private const val TAG = "SwirlMicProbe"
    private const val RATE = 48_000
    private const val READ_FRAMES = 480
    private const val TRIALS = 20
    private const val WARMUP_US = 1_000_000L
    private const val PERIOD_US = 800_000L
    private const val BUZZ_MS = 40L
    private const val NOISE_US = 200_000L
    private const val SEARCH_US = 500_000L
    private const val TOTAL_FRAMES = ((WARMUP_US + TRIALS * PERIOD_US + 700_000L) * RATE / 1_000_000L).toInt()

    /** Runs the 20 trials (about 18 s) off the main thread and returns the result text. */
    suspend fun run(context: Context): String = withContext(Dispatchers.IO) {
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return@withContext "Mic latency test needs microphone permission"
        }
        val vibrator = vibratorOf(context)
        if (vibrator == null || !vibrator.hasVibrator()) return@withContext "Mic latency test: no vibrator"
        val sensors = context.getSystemService(SensorManager::class.java)
        val accel = sensors?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return@withContext "Mic latency test: no accelerometer"
        val events = AccelLog(TOTAL_FRAMES / RATE * 1_000 + 2_000)
        val thread = HandlerThread("mic-probe-accel").apply { start() }
        var record: AudioRecord? = null
        try {
            sensors.registerListener(events, accel, SensorManager.SENSOR_DELAY_FASTEST, Handler(thread.looper))
            record = openRecord() ?: return@withContext "Mic latency test: microphone unavailable"
            measure(record, vibrator, events)
        } finally {
            sensors.unregisterListener(events)
            thread.quitSafely()
            vibrator.cancel()
            record?.release()
        }
    }

    @SuppressLint("MissingPermission") // checked in run()
    private fun openRecord(): AudioRecord? {
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) return null
        // Same source as "Phone mic (camcorder)" (MicChoice.PHONE_CAMCORDER).
        val r = AudioRecord(MediaRecorder.AudioSource.CAMCORDER, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, RATE * 2 / 10))
        if (r.state != AudioRecord.STATE_INITIALIZED) {
            r.release()
            return null
        }
        return r
    }

    private suspend fun measure(record: AudioRecord, vibrator: Vibrator, events: AccelLog): String {
        val bufferUs = record.bufferSizeInFrames * 1_000_000L / RATE
        // (a) as MicrophoneAacEncoder builds it; (b) never anchored: the read-time fallback.
        val boot = AudioTimestamper(RATE, maxLatencyUs = maxOf(1_000_000L, bufferUs + 500_000L))
        val fallback = AudioTimestamper(RATE)
        val pcm = ShortArray(TOTAL_FRAMES)
        val starts = ArrayList<Long>()
        val counts = ArrayList<Int>()
        val bootStamps = ArrayList<Long>()
        val fbStamps = ArrayList<Long>()
        val trialFrame = IntArray(TRIALS)
        val trialUs = LongArray(TRIALS)
        val ts = AudioTimestamp()
        val effect = VibrationEffect.createOneShot(BUZZ_MS, 255)
        var frames = 0
        var trial = 0
        var startUs = Long.MIN_VALUE
        record.startRecording()
        if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) return "Mic latency test: microphone in use"
        while (frames < TOTAL_FRAMES) {
            currentCoroutineContext().ensureActive()
            val n = record.read(pcm, frames, minOf(READ_FRAMES, TOTAL_FRAMES - frames), AudioRecord.READ_BLOCKING)
            val nowUs = CaptureClock.nowUs()
            if (n < 0) return "Mic latency test: read error $n"
            if (n == 0) continue
            val anchored = record.getTimestamp(ts, AudioTimestamp.TIMEBASE_BOOTTIME) == AudioRecord.SUCCESS
            boot.onRead(n, nowUs, anchored, ts.framePosition, ts.nanoTime / 1_000)
            fallback.onRead(n, nowUs, false, 0, 0)
            starts += frames.toLong()
            counts += n
            frames += n
            while (boot.ready && bootStamps.size < counts.size) bootStamps += boot.next(counts[bootStamps.size])
            while (fallback.ready && fbStamps.size < counts.size) fbStamps += fallback.next(counts[fbStamps.size])
            if (startUs == Long.MIN_VALUE) startUs = nowUs
            if (trial < TRIALS && nowUs >= startUs + WARMUP_US + trial * PERIOD_US) {
                trialFrame[trial] = frames // everything read so far was captured before the buzz
                trialUs[trial] = CaptureClock.nowUs()
                buzz(vibrator, effect)
                trial++
            }
        }
        record.stop()
        val acc = events.snapshot()
        val startArr = starts.toLongArray()
        val bootArr = bootStamps.toLongArray()
        val fbArr = fbStamps.toLongArray()
        val bootGaps = ArrayList<Double>()
        val fbGaps = ArrayList<Double>()
        for (i in 0 until trial) {
            val aFrame = MicLatencyMath.audioOnsetFrame(pcm, RATE, trialFrame[i] - (NOISE_US * RATE / 1_000_000).toInt(), trialFrame[i], trialFrame[i] + (SEARCH_US * RATE / 1_000_000).toInt())
            val tAcc = MicLatencyMath.accelOnsetUs(acc.t, acc.xyz, acc.n, trialUs[i] - NOISE_US, trialUs[i], trialUs[i] + SEARCH_US)
            if (aFrame.isNaN() || tAcc.isNaN()) continue
            bootGaps += (MicLatencyMath.frameTimeUs(aFrame, startArr, bootArr, bootArr.size, RATE) - tAcc) / 1_000
            fbGaps += (MicLatencyMath.frameTimeUs(aFrame, startArr, fbArr, fbArr.size, RATE) - tAcc) / 1_000
        }
        val spanUs = if (acc.n > 1) acc.t[acc.n - 1] - acc.t[0] else 0L
        val accelHz = if (spanUs > 0) (acc.n - 1) * 1e6 / spanUs else 0.0
        val text = buildString {
            append("Mic latency (built-in mic, CAMCORDER): ").append(bootGaps.size).append('/').append(trial).append(" trials valid\n")
            append("a) BOOTTIME stamps: ").append(describe(MicLatencyMath.summarize(bootGaps))).append('\n')
            append("b) read-time fallback: ").append(describe(MicLatencyMath.summarize(fbGaps))).append('\n')
            append("positive = audio stamps late\n")
            append(String.format(Locale.US, "accel %.0f Hz; timestamper %s, anchors %d ok / %d rejected", accelHz, boot.path, boot.anchorsAccepted, boot.anchorsRejected))
        }
        Log.i(TAG, text.replace('\n', ' ') + " | a: " + bootGaps.joinToString { fmt(it) } + " | b: " + fbGaps.joinToString { fmt(it) })
        return text
    }

    private fun describe(s: MicLatencyMath.Summary?): String =
        if (s == null) "no valid trials" else "median ${fmt(s.medianMs)} ms (min ${fmt(s.minMs)}, max ${fmt(s.maxMs)})"

    private fun fmt(ms: Double) = String.format(Locale.US, "%+.1f", ms)

    // Alarm usage so a muted or Do Not Disturb phone still buzzes (API 33+).
    private fun buzz(vibrator: Vibrator, effect: VibrationEffect) = if (Build.VERSION.SDK_INT >= 33) {
        vibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM))
    } else {
        vibrator.vibrate(effect)
    }

    private fun vibratorOf(context: Context): Vibrator? = if (Build.VERSION.SDK_INT >= 31) {
        context.getSystemService(VibratorManager::class.java)?.defaultVibrator
    } else {
        context.getSystemService(Vibrator::class.java)
    }

    /** Accelerometer events from the sensor thread, read once after unregistering. */
    private class AccelLog(private val capacity: Int) : SensorEventListener {
        class Snapshot(val t: LongArray, val xyz: FloatArray, val n: Int)

        private val t = LongArray(capacity)
        private val xyz = FloatArray(capacity * 3)
        private var n = 0

        override fun onSensorChanged(event: SensorEvent) {
            synchronized(this) { if (n < capacity) add(event) }
        }

        private fun add(event: SensorEvent) {
            t[n] = event.timestamp / 1_000 // BOOTTIME ns
            xyz[3 * n] = event.values[0]
            xyz[3 * n + 1] = event.values[1]
            xyz[3 * n + 2] = event.values[2]
            n++
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

        fun snapshot(): Snapshot = synchronized(this) { Snapshot(t.copyOf(n), xyz.copyOf(3 * n), n) }
    }
}
