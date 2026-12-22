package com.streamwizard.irl.ui.screens

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.TextureView
import android.view.Window
import android.view.WindowManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.streamwizard.irl.media.audio.AudioLevel
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.settings.SharedPreferencesScreenSettings
import com.streamwizard.irl.ui.theme.SwTheme
import java.util.WeakHashMap

private val CAMERA_TEST_PERMISSIONS = listOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)

/** Bitrate presets on the Camera test screen. */
val CAMERA_TEST_BITRATES = listOf(2_000_000, 6_000_000, 10_000_000)

/**
 * Debug screen for SWIRL-16/17: live preview, hardware video encode, microphone + AAC encode
 * with a level meter, local A/V recording, runtime bitrate and keyframe controls. Landscape in
 * both directions while shown ([LockLandscape]): a portrait rotation would recreate the activity
 * mid-recording.
 */
@Composable
fun CameraTestScreen(
    state: CameraTestState,
    showSoftwareOverride: Boolean,
    /** (camera granted, microphone granted). */
    onPermissionResult: (Boolean, Boolean) -> Unit,
    onForegroundChanged: (Boolean) -> Unit,
    onPreviewSurface: (Surface?) -> Unit,
    onBitrate: (Int) -> Unit,
    onKeyframe: () -> Unit,
    onStartRecording: () -> Unit,
    onStopRecording: () -> Unit,
    onAllowSoftware: (Boolean) -> Unit,
    onBack: () -> Unit,
    /** Camera choice (SWIRL-107). */
    cameraState: CameraUiState,
    camera: CameraControl,
    /** The preview shows the GL stage's mixed PiP picture (SWIRL-347). */
    mixedPreview: Boolean = false,
) {
    val context = LocalContext.current
    LockLandscape(context, camera, pin = cameraState.orientationLock && state.snapshot?.recordingDir != null)
    KeepScreenOn(context, live = state.snapshot?.recordingDir != null)
    ForegroundEffect(onForegroundChanged)

    fun granted(permission: String) = ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        onPermissionResult(
            result[Manifest.permission.CAMERA] ?: granted(Manifest.permission.CAMERA),
            result[Manifest.permission.RECORD_AUDIO] ?: granted(Manifest.permission.RECORD_AUDIO),
        )
    }
    LaunchedEffect(Unit) {
        // The camera is required; the microphone is optional (video only without it).
        val missing = CAMERA_TEST_PERMISSIONS.filterNot(::granted)
        if (missing.isEmpty()) onPermissionResult(true, true) else permissionLauncher.launch(missing.toTypedArray())
    }

    Row(modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(modifier = Modifier.weight(1.4f).fillMaxHeight(), contentAlignment = Alignment.Center) {
            val size = cameraState.previewSize ?: state.previewSize
            when {
                !state.permissionGranted -> Text("Camera permission is needed for the camera test.")
                size == null -> Text(state.snapshot?.error ?: "Opening camera…")
                else -> CameraPreviewWithGestures(size, onPreviewSurface, cameraState, camera, mixed = mixedPreview)
            }
        }
        Column(
            modifier = Modifier.weight(1f).fillMaxHeight().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Controls(state, showSoftwareOverride, onBitrate, onKeyframe, onStartRecording, onStopRecording, onAllowSoftware, onBack)
            if (state.permissionGranted) CameraControls(cameraState, camera)
            Stats(state)
            if (state.cameraProbe.isNotEmpty()) {
                Text("Camera probe", style = MaterialTheme.typography.titleSmall)
                Text(state.cameraProbe.joinToString("\n"), style = SwTheme.type.code)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
private fun Controls(
    state: CameraTestState,
    showSoftwareOverride: Boolean,
    onBitrate: (Int) -> Unit,
    onKeyframe: () -> Unit,
    onStartRecording: () -> Unit,
    onStopRecording: () -> Unit,
    onAllowSoftware: (Boolean) -> Unit,
    onBack: () -> Unit,
) {
    val snap = state.snapshot
    val encoding = snap?.encoder != null
    val recording = snap?.recordingDir != null
    Text("Camera test", style = MaterialTheme.typography.titleLarge)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (recording) {
            Button(onClick = onStopRecording) { Text("Stop recording") }
        } else {
            Button(enabled = encoding, onClick = onStartRecording) { Text("Start recording") }
        }
        OutlinedButton(enabled = encoding, onClick = onKeyframe) { Text("Keyframe now") }
        OutlinedButton(onClick = onBack) { Text("Back") }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CAMERA_TEST_BITRATES.forEach { bps ->
            FilterChip(
                selected = state.requestedBitrateBps == bps,
                enabled = encoding,
                onClick = { onBitrate(bps) },
                label = { Text("${bps / 1_000_000} Mbit/s") },
            )
        }
    }
    if (showSoftwareOverride) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Switch(checked = state.allowSoftware, enabled = !recording, onCheckedChange = onAllowSoftware)
            Text("Allow software encoder (debug build only)", style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun Stats(state: CameraTestState) {
    val snap = state.snapshot ?: return
    snap.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    snap.encoder?.takeIf { !it.hardware }?.let {
        Text("SOFTWARE ENCODER (debug override): not for streaming", color = MaterialTheme.colorScheme.error)
    }
    snap.audioOffReason?.let { Text("Microphone off: $it", color = MaterialTheme.colorScheme.error) }
    snap.audio?.let { audio ->
        audio.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (audio.silenced) Text("Microphone silenced by the system (in use by another app?)", color = MaterialTheme.colorScheme.error)
        LevelMeterBar(audio.level)
    }
    Text(cameraTestStatsText(state), style = SwTheme.type.code)
}

@Composable
private fun LevelMeterBar(level: AudioLevel) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Mic", style = MaterialTheme.typography.bodySmall)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            LinearProgressIndicator(progress = { levelFraction(level.rmsDbfs) }, modifier = Modifier.fillMaxWidth())
            LinearProgressIndicator(
                progress = { levelFraction(level.peakDbfs) },
                modifier = Modifier.fillMaxWidth(),
                color = if (level.peakDbfs > -1.0) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.tertiary,
            )
        }
        Text(formatLevel(level), style = SwTheme.type.code)
    }
}

/**
 * The camera preview at the capture [size]. SWIRL-373: a SurfaceView, its own compositor layer, so a
 * camera frame does not redraw the Compose screen (a TextureView invalidated it 30 times a second).
 * [mixed]: the GL stage draws it (SWIRL-403: whenever an encoder runs), upright, never turned.
 * shortcut: the camera's own front preview with `MIRROR_MODE_NONE` ([upsideDown], only without an
 * encoder) keeps the TextureView, since a SurfaceView cannot turn its buffer 180; move it to a
 * child SurfaceControl (`setGeometry`, API 31) if that case ever matters for heat.
 */
@Composable
internal fun CameraPreview(size: VideoSize, onPreviewSurface: (Surface?) -> Unit, upsideDown: Boolean = false, mixed: Boolean = false) {
    if (upsideDown && !mixed) TexturePreview(size, onPreviewSurface, upsideDown) else SurfacePreview(size, onPreviewSurface)
}

/**
 * No transform needed: the camera tags its buffers with `NATIVE_WINDOW_TRANSFORM_INVERSE_DISPLAY`
 * on top of the sensor turn (and FLIP_H for a mirrored front), so the compositor undoes the display
 * rotation that [previewTransform] undoes for a TextureView, on 90 and 270 alike. The upright
 * buffer then has the view's (landscape) aspect and is scaled to fill it. The GL stage's picture
 * (SWIRL-347, SWIRL-403) is drawn upright without a buffer transform, so it is shown as is.
 * The view sits behind the window (default Z order): the Compose controls stay on top.
 */
@Composable
private fun SurfacePreview(size: VideoSize, onPreviewSurface: (Surface?) -> Unit) {
    val callback by rememberUpdatedState(onPreviewSurface)
    AndroidView(
        modifier = Modifier.aspectRatio(size.width.toFloat() / size.height),
        factory = { ctx ->
            SurfaceView(ctx).apply {
                // The camera output needs the capture size, not the view size.
                holder.setFixedSize(size.width, size.height)
                holder.addCallback(object : SurfaceHolder.Callback {
                    override fun surfaceCreated(holder: SurfaceHolder) = callback(holder.surface)

                    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit

                    // Blocks until the camera no longer writes; the SurfaceView owns and frees the surface.
                    override fun surfaceDestroyed(holder: SurfaceHolder) = callback(null)
                })
            }
        },
    )
}

@Composable
private fun TexturePreview(size: VideoSize, onPreviewSurface: (Surface?) -> Unit, upsideDown: Boolean) {
    val callback by rememberUpdatedState(onPreviewSurface)
    // Read by the texture callbacks, which the factory made with the first value.
    val flipped by rememberUpdatedState(upsideDown)
    fun transform(w: Int, h: Int, rotation: Int) = previewTransform(w, h, rotation, flipped)
    // A 90 <-> 270 flip changes neither the view's size nor the configuration: redo the transform.
    val rotation by rememberDisplayRotation(LocalContext.current)
    val shownRotation = rotation // read here so a flip recomposes and runs update
    AndroidView(
        modifier = Modifier.aspectRatio(size.width.toFloat() / size.height),
        update = { view ->
            if (view.width > 0 && view.height > 0) view.setTransform(previewTransform(view.width, view.height, shownRotation, upsideDown))
        },
        // A TextureView: the camera's own buffer transform is applied, then previewTransform undoes
        // the display rotation and turns a front preview with MIRROR_MODE_NONE back up (SWIRL-107).
        factory = { ctx ->
            TextureView(ctx).apply {
                var surface: Surface? = null
                surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                    override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
                        texture.setDefaultBufferSize(size.width, size.height)
                        setTransform(transform(width, height, display?.rotation ?: Surface.ROTATION_0))
                        surface = Surface(texture).also(callback)
                    }

                    override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) {
                        // TextureView resets the buffer size to the view size on relayout; the camera output needs the capture size.
                        texture.setDefaultBufferSize(size.width, size.height)
                        setTransform(transform(width, height, display?.rotation ?: Surface.ROTATION_0))
                    }

                    // The callback blocks until the camera no longer writes, then the texture is released.
                    override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
                        callback(null)
                        surface?.release()
                        surface = null
                        return true
                    }

                    override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
                }
            }
        },
    )
}

/**
 * Undoes the display rotation for a TextureView camera preview: the camera's buffer is upright in
 * the device's natural orientation. The view has the stream's (landscape) aspect, so in a 90/270
 * rotation the rotated content is scaled back to fill it. [upsideDown] adds a half turn about the
 * centre: a front camera's buffer with `MIRROR_MODE_NONE` comes out turned 180 on every display
 * rotation (the framework's FLIP_H + ROT_270 without the flip, see `previewUpsideDown`, SWIRL-107).
 */
internal fun previewTransform(viewWidth: Int, viewHeight: Int, displayRotation: Int, upsideDown: Boolean = false): Matrix {
    val matrix = Matrix()
    val cx = viewWidth / 2f
    val cy = viewHeight / 2f
    when (displayRotation) {
        Surface.ROTATION_90, Surface.ROTATION_270 -> {
            // Content drawn stretched to the view comes out rotated a quarter turn; swap the axes back.
            matrix.postScale(viewHeight.toFloat() / viewWidth, viewWidth.toFloat() / viewHeight, cx, cy)
            matrix.postRotate(if (displayRotation == Surface.ROTATION_90) -90f else 90f, cx, cy)
        }
        Surface.ROTATION_180 -> matrix.postRotate(180f, cx, cy)
    }
    if (upsideDown) matrix.postRotate(180f, cx, cy)
    return matrix
}

@Composable
internal fun ForegroundEffect(onForegroundChanged: (Boolean) -> Unit) {
    val owner = LocalLifecycleOwner.current
    val callback by rememberUpdatedState(onForegroundChanged)
    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> callback(true)
                Lifecycle.Event.ON_STOP -> callback(false)
                else -> Unit
            }
        }
        owner.lifecycle.addObserver(observer)
        onDispose {
            owner.lifecycle.removeObserver(observer)
            callback(false)
        }
    }
}

/**
 * Keeps the screen on while this composable is shown (camera, stream test and live screens) when
 * the "Keep screen on" setting is on (SWIRL-310, read when the screen opens), and always while
 * [live] (stream live or recording running): the S24 went to sleep after the screen timeout and
 * stopped the stream. A `keepScreenOn` view inside Compose did not hold it on; the window flag does.
 */
@Composable
internal fun KeepScreenOn(context: Context, live: Boolean) {
    val setting = remember(context) { SharedPreferencesScreenSettings(context).keepScreenOn }
    if (!setting && !live) return
    DisposableEffect(context) {
        val window = context.findActivity()?.window
        window?.holdScreenOn(1)
        onDispose { window?.holdScreenOn(-1) }
    }
}

// Holders per window (main thread): the nav host and a screen can both hold it; the flag is not counted.
private val screenOnHolds = WeakHashMap<Window, Int>()

private fun Window.holdScreenOn(delta: Int) {
    val n = (screenOnHolds[this] ?: 0) + delta
    if (n > 0) screenOnHolds[this] = n else screenOnHolds.remove(this)
    if (n > 0) addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
}
