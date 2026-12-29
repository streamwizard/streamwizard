package com.streamwizard.irl

import android.app.Application
import android.util.Log
import androidx.compose.ui.ComposeUiFlags
import androidx.compose.ui.ExperimentalComposeUiApi
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import com.streamwizard.irl.crash.CrashReporting
import com.streamwizard.irl.stream.FieldTestFiles
import kotlin.concurrent.thread

class SwirlApplication : Application(), SingletonImageLoader.Factory {

    lateinit var container: AppContainer
        private set

    @OptIn(ExperimentalComposeUiApi::class)
    override fun onCreate() {
        super.onCreate()
        // SWIRL-373: Samsung logs a stack trace on every View.setRequestedFrameRate that Compose makes.
        ComposeUiFlags.isAdaptiveRefreshRateEnabled = false
        CrashReporting.init(this)
        container = AppContainer(this)
        container.photoOutbox
        // SWIRL-511: debug field-test files (traces, location log, test recordings) are kept 7 days.
        thread(name = "swirl-file-retention", isDaemon = true) {
            // Camera test recordings made before SWIRL-511 sit in external app storage (USB-readable).
            runCatching { getExternalFilesDir(null)?.resolve(FieldTestFiles.CAMERA_TEST_DIR)?.deleteRecursively() }
            val n = runCatching { FieldTestFiles.deleteOld(filesDir, System.currentTimeMillis()) }.getOrDefault(0)
            if (n > 0) Log.i("SwirlApplication", "deleted $n field-test file(s) older than 7 days")
        }
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader = container.imageLoader
}
