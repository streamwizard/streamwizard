package com.streamwizard.irl.stream

import android.annotation.SuppressLint
import android.content.Context
import android.media.MediaScannerConnection
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.widget.Toast
import com.streamwizard.irl.media.CameraEncodePipeline
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.recording.KeyframeGrab
import com.streamwizard.irl.media.recording.KeyframeJpeg
import com.streamwizard.irl.media.recording.StreamRecordingPolicy
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The live view's snapshot button (SWIRL-122): the next keyframe of [pipeline]'s encoder
 * ([KeyframeGrab]) is decoded on a worker thread into a JPEG ([KeyframeJpeg]) and saved as
 * `StreamWizard-<yyyyMMdd-HHmmss>.jpg` in Pictures/StreamWizard ([PhoneRecording.sharedDir]), so
 * the gallery shows it. No second encoder and no camera change: the encoder threads only keep two
 * frame references. Not saved when that would leave less than the recordings' 1 GB reserve free.
 * A toast says how it went.
 */
class StreamSnapshots(context: Context, private val pipeline: CameraEncodePipeline) {
    private val appContext = context.applicationContext
    private val worker = Executors.newSingleThreadScheduledExecutor { Thread(it, "swirl-snapshot").apply { isDaemon = true } }
    private val main = Handler(Looper.getMainLooper())
    private val busy = AtomicBoolean()

    /** Any thread; a tap while one is being taken does nothing. */
    fun take() {
        if (!busy.compareAndSet(false, true)) return
        lateinit var grab: KeyframeGrab
        grab = KeyframeGrab { config, key ->
            pipeline.removeSink(grab)
            worker.execute { finish(save(config, key)) }
        }
        pipeline.addSink(grab)
        // No encoder running (or no keyframe in time): give up.
        worker.schedule({
            if (grab.cancel()) {
                pipeline.removeSink(grab)
                finish(null)
            }
        }, TIMEOUT_S, TimeUnit.SECONDS)
    }

    private fun save(config: EncodedFrame, key: EncodedFrame): File? = try {
        val size = pipeline.snapshot().encoder?.settings
        KeyframeJpeg.encode(config, key, size?.width ?: 1920, size?.height ?: 1080).let {
            if (it == null) Log.w(TAG, "snapshot: the decoder gave no picture")
            it?.let(::store)
        }
    } catch (e: Exception) {
        Log.w(TAG, "snapshot failed: ${e.javaClass.simpleName}")
        null
    }

    /** A photo that was made already, a workflow's: into the gallery with it. A worker thread. */
    fun keep(jpeg: ByteArray) {
        val file = runCatching { store(jpeg) }.onFailure { Log.w(TAG, "photo not kept: ${it.javaClass.simpleName}") }.getOrNull()
        toast(if (file != null) "Photo saved on your phone" else "Photo not saved on your phone")
    }

    @SuppressLint("UsableSpace") // the same conservative number the recorder checks
    private fun store(jpeg: ByteArray): File? {
        val dir = PhoneRecording.sharedDir(appContext, Environment.DIRECTORY_PICTURES)
        return when {
            !dir.isDirectory && !dir.mkdirs() -> null.also { Log.w(TAG, "snapshot: cannot create ${dir.name}") }
            dir.usableSpace - jpeg.size < StreamRecordingPolicy.RESERVE_BYTES -> null.also { Log.w(TAG, "snapshot: storage too low") }
            else -> {
                val name = StreamRecordingPolicy.dirName(System.currentTimeMillis()) { File(dir, "$PREFIX$it.jpg").exists() }
                File(dir, "$PREFIX$name.jpg").also { file ->
                    file.writeBytes(jpeg)
                    MediaScannerConnection.scanFile(appContext, arrayOf(file.path), arrayOf("image/jpeg"), null)
                    Log.i(TAG, "snapshot ${file.name} (${jpeg.size / 1024} KiB)")
                }
            }
        }
    }

    private fun finish(file: File?) {
        busy.set(false)
        toast(if (file != null) "Snapshot saved" else "Snapshot failed")
    }

    private fun toast(text: String) {
        main.post { Toast.makeText(appContext, text, Toast.LENGTH_SHORT).show() }
    }

    private companion object {
        const val TAG = "SwirlSnapshot"
        const val PREFIX = "StreamWizard-"
        const val TIMEOUT_S = 5L
    }
}
