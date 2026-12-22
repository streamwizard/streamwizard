package com.streamwizard.irl.stream

import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.content.FileProvider
import androidx.core.content.edit
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.audio.SharedPreferencesMicDelaySettings
import com.streamwizard.irl.media.audio.SharedPreferencesMicProcessingStore
import com.streamwizard.irl.media.camera.SharedPreferencesCameraSettings
import com.streamwizard.irl.settings.SharedPreferencesAudioBitrate
import com.streamwizard.irl.settings.SharedPreferencesRecordingSettings
import com.streamwizard.irl.settings.SharedPreferencesScreenSettings
import com.streamwizard.irl.settings.SharedPreferencesStreamSettings
import com.streamwizard.irl.ui.DevScreens
import com.streamwizard.irl.ui.screens.live.DevIngestOverride
import java.io.File

/** "Share event log" (SWIRL-126, was "Send diagnostics") and "Reset settings". */
object Diagnostics {
    /** Cache subdirectory the FileProvider shares (`res/xml/file_paths.xml`); nothing else is shared. */
    private const val DIR = "diagnostics"

    fun info(): List<String> = listOf(
        "app: ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) ${BuildConfig.BUILD_TYPE}",
        "device: ${Build.MANUFACTURER} ${Build.MODEL}",
        "android: ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})",
    )

    /** Writes the file (call off the main thread); returns the share chooser to start. */
    fun shareIntent(context: Context, lines: List<String>): Intent {
        val dir = File(context.cacheDir, DIR).apply { mkdirs() }
        val file = File(dir, "swirl-diagnostics.txt")
        file.writeText(EventLogFormat.diagnosticsText(info(), lines))
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.diagnostics", file)
        val send = Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .putExtra(Intent.EXTRA_SUBJECT, "StreamWizard Live diagnostics")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        return Intent.createChooser(send, "Share event log").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    /**
     * Clears the streamer's settings: max bitrate and link limits, camera, mic delays, audio bitrate, mic gain and effects, the developer switch. Never the
     * sign-in store. Values already loaded (a running stream, the camera) keep theirs until the app restarts.
     */
    fun resetSettings(context: Context) {
        for (name in listOf(SharedPreferencesStreamSettings.FILE, SharedPreferencesCameraSettings.FILE_NAME, SharedPreferencesMicDelaySettings.FILE, SharedPreferencesAudioBitrate.FILE, SharedPreferencesMicProcessingStore.FILE, DevIngestOverride.FILE, SharedPreferencesScreenSettings.FILE, SharedPreferencesRecordingSettings.FILE, DevScreens.FILE)) {
            context.getSharedPreferences(name, Context.MODE_PRIVATE).edit(commit = true) { clear() }
        }
    }
}
