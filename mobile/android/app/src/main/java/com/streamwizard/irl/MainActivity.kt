package com.streamwizard.irl

import android.annotation.SuppressLint
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.core.view.ViewCompat
import com.streamwizard.irl.overlay.overlayWebDebugging
import com.streamwizard.irl.stream.stopPreview
import com.streamwizard.irl.ui.AppNavHost
import com.streamwizard.irl.ui.VolumeKeyZoom
import com.streamwizard.irl.ui.screens.live.LocalLiveDebug
import com.streamwizard.irl.ui.screens.live.liveDebugSlotsForBuild
import com.streamwizard.irl.ui.theme.StreamWizardTheme

class MainActivity : ComponentActivity() {

    private val container get() = (application as SwirlApplication).container

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Only on a fresh start: a recreated activity would replay an already used auth code.
        if (savedInstanceState == null) {
            handleAuthCallback(intent)
            overlayWebDebugging.resetOnStart(BuildConfig.DEBUG)
        }
        setContent {
            StreamWizardTheme {
                // Debug-only live view parts (SWIRL-493); none in a release build.
                val debug = remember { liveDebugSlotsForBuild(container.streamController) }
                CompositionLocalProvider(LocalLiveDebug provides debug) { AppNavHost(container) }
            }
        }
    }

    /**
     * Rotation does not recreate the activity (manifest `configChanges`), and Compose kept the old
     * cutout inset after landscape and back: Home sat 96 px off to the right. Ask for fresh insets.
     */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        ViewCompat.requestApplyInsets(window.decorView)
    }

    /** The app leaves the screen: a camera kept warm behind settings (SWIRL-402) stops; a stream goes on. */
    override fun onStop() {
        super.onStop()
        container.streamController.stopPreview()
    }

    /** Volume keys zoom while a camera preview is shown and that setting is on (SWIRL-108). */
    // Lint false positive: Activity.dispatchKeyEvent is public API; androidx.core's ComponentActivity only re-marks it @RestrictTo.
    @SuppressLint("RestrictedApi")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean =
        VolumeKeyZoom.onKey(event.keyCode, event.action, event.repeatCount) || super.dispatchKeyEvent(event)

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthCallback(intent)
    }

    private fun handleAuthCallback(intent: Intent) {
        if (intent.action != Intent.ACTION_VIEW || intent.data == null) return
        container.authRepository.handleDeeplink(intent)
        // Drop the callback URI (it carries the one-time code) so it isn't handled twice.
        intent.data = null
    }
}
