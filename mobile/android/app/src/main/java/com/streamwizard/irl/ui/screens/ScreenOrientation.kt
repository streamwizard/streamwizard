package com.streamwizard.irl.ui.screens

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.view.Display
import android.view.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState

/**
 * Landscape in both directions while a camera screen is shown (SWIRL-113): the UI flips with the
 * phone (a 90 <-> 270 flip does not recreate the activity) and the display rotation goes to the
 * pipeline, which turns the stream to stay upright. [pin] (orientation lock on and a stream or
 * recording running): the UI stays on the side it had when [pin] became true, so the stream's
 * direction is kept until it ends. That side lives in the camera control
 * ([CameraUiState.lockedRotation]), so leaving the screen and coming back keeps it.
 */
@Composable
internal fun LockLandscape(context: Context, camera: CameraControl, pin: Boolean = false) {
    val rotation by rememberDisplayRotation(context)
    LaunchedEffect(camera, rotation) { camera.setDisplayRotation(rotation) }
    LaunchedEffect(camera, pin, rotation) { camera.pinDisplayRotation(pin, rotation) }
    val cameraState by camera.state.collectAsState()
    val pinned = cameraState.lockedRotation?.takeIf { pin }
    val activity = remember(context) { context.findActivity() }
    LaunchedEffect(activity, pinned) {
        activity?.requestedOrientation = when (pinned) {
            null -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            Surface.ROTATION_270 -> ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE
            else -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
        }
    }
    DisposableEffect(activity) {
        onDispose {
            // On leaving, go back to the manifest default (unspecified); a relaunch locks again.
            if (activity != null && !activity.isChangingConfigurations) {
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }
}

/** The default display's `Surface.ROTATION_x`, live (a 180 flip changes no configuration). */
@Composable
internal fun rememberDisplayRotation(context: Context): State<Int> {
    val displays = remember(context) { context.getSystemService(DisplayManager::class.java) }
    val rotation = remember(displays) { mutableIntStateOf(displays.getDisplay(Display.DEFAULT_DISPLAY)?.rotation ?: Surface.ROTATION_0) }
    DisposableEffect(displays) {
        val listener = object : DisplayManager.DisplayListener {
            override fun onDisplayChanged(displayId: Int) {
                if (displayId == Display.DEFAULT_DISPLAY) displays.getDisplay(displayId)?.let { rotation.intValue = it.rotation }
            }

            override fun onDisplayAdded(displayId: Int) = Unit

            override fun onDisplayRemoved(displayId: Int) = Unit
        }
        displays.registerDisplayListener(listener, Handler(Looper.getMainLooper()))
        onDispose { displays.unregisterDisplayListener(listener) }
    }
    return rotation
}

internal tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

/**
 * Full screen like the design: the status bar would sit over the plates. A swipe shows it for a moment.
 * Hidden again on every resume, not once: after a trip to system Settings (a font scale change) the bar
 * was seen back over the LIVE plate (SWIRL-317).
 */
@Composable
internal fun HideSystemBars(context: Context) {
    val bars = remember(context) { context.findActivity()?.window?.let { WindowCompat.getInsetsController(it, it.decorView) } }
    val hide = {
        bars?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        bars?.hide(WindowInsetsCompat.Type.systemBars())
    }
    // At once (no bar during the enter transition), and again on every resume.
    DisposableEffect(bars) {
        // The live view is dark also in light mode (SWIRL-291): a bar shown by a swipe needs light icons.
        val lightStatus = bars?.isAppearanceLightStatusBars
        val lightNavigation = bars?.isAppearanceLightNavigationBars
        bars?.isAppearanceLightStatusBars = false
        bars?.isAppearanceLightNavigationBars = false
        hide()
        onDispose {
            lightStatus?.let { bars?.isAppearanceLightStatusBars = it }
            lightNavigation?.let { bars?.isAppearanceLightNavigationBars = it }
            bars?.show(WindowInsetsCompat.Type.systemBars())
        }
    }
    LifecycleResumeEffect(bars) {
        hide()
        onPauseOrDispose {}
    }
}
