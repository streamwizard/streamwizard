package com.streamwizard.irl.phone

import android.content.Context
import android.os.Process
import android.util.Log
import com.streamwizard.irl.media.CameraEncodePipeline
import com.streamwizard.irl.media.TakenPicture
import com.streamwizard.irl.media.ViewerCountdown
import com.streamwizard.irl.media.showViewerCountdown
import com.streamwizard.irl.media.takePicture
import com.streamwizard.irl.stream.StreamSnapshots
import com.streamwizard.irl.stream.StreamState
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.launch

/** [PhotoStream] on the real camera: takes the picture, then makes the files behind everything else the phone does. */
class PhonePhotoStream(
    private val context: Context,
    private val pipeline: CameraEncodePipeline,
    private val state: () -> StreamState,
    private val link: PhotoLinkWatch,
    private val snapshots: () -> StreamSnapshots,
    private val outbox: PhotoOutbox,
    private val report: suspend (id: String, problem: PhotoProblem) -> Unit,
) : PhotoStream {
    private val worker = CoroutineScope(
        SupervisorJob() + Executors.newSingleThreadExecutor { run ->
            Thread({
                Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
                run.run()
            }, "swirl-photo").apply { isDaemon = true }
        }.asCoroutineDispatcher(),
    )

    override fun problem() = state().photoProblem()

    override fun showViewers(seconds: Int) {
        if (seconds > 0) ViewerCountdown.asked(context)
        pipeline.showViewerCountdown(seconds)
    }

    override suspend fun shoot(id: String, keep: Boolean): Boolean {
        val size = link.now().photoSize
        val picture = pipeline.takePicture() ?: return false
        worker.launch { if (!save(id, picture, size, keep)) report(id, PhotoProblem.FAILED) }
        return true
    }

    private fun save(id: String, picture: TakenPicture, size: PhotoSize, keep: Boolean): Boolean = try {
        val bitmap = checkNotNull(picture.bitmap()) { "no picture" }
        val webp = bitmap.toWebp(size)
        Log.i(TAG, "photo ${bitmap.width}x${bitmap.height} as $size, ${webp.size / 1_000} KB")
        outbox.add(id, webp)
        if (keep) snapshots().keep(bitmap.toJpeg())
        bitmap.recycle()
        true
    } catch (e: Exception) {
        Log.w(TAG, "photo not made: ${e.javaClass.simpleName}")
        false
    }

    private companion object {
        const val TAG = "SwirlPhoto"
    }
}
