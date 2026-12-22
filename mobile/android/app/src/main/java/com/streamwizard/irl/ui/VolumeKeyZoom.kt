package com.streamwizard.irl.ui

import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.VolumeKeyAction

/**
 * Volume keys as zoom or flip (SWIRL-108, SWIRL-435): while a camera preview is shown ([attach])
 * and its "volume keys" setting is not off, `MainActivity.dispatchKeyEvent` hands volume key
 * events here instead of changing the volume. Zoom: up zooms in, down zooms out; a held key
 * repeats with a smaller step. Flip: a press of either key is [CameraControl.flip] (the double
 * tap's flip, also while live); a held key flips once. Both the down and the up event of a
 * consumed key are consumed. Only while the app is in front:
 * with the screen off the keys change the volume as usual.
 */
object VolumeKeyZoom {
    /** `KeyEvent.KEYCODE_VOLUME_UP` / `KEYCODE_VOLUME_DOWN` / `ACTION_DOWN`. */
    const val KEYCODE_VOLUME_UP = 24
    const val KEYCODE_VOLUME_DOWN = 25
    const val ACTION_DOWN = 0

    @Volatile private var target: CameraControl? = null

    // Who holds the keys off: touch lock (SWIRL-121) and dark screen (SWIRL-376) can overlap, so the first to end must not resume them for the other.
    private val pausedBy = java.util.concurrent.CopyOnWriteArraySet<Any>()

    /** Keys pressed in a pocket must not zoom the live picture. */
    val paused: Boolean get() = pausedBy.isNotEmpty()

    fun pause(owner: Any) {
        pausedBy.add(owner)
    }

    fun resume(owner: Any) {
        pausedBy.remove(owner)
    }

    fun attach(camera: CameraControl) {
        target = camera
    }

    /** Only the control that is attached is removed (a new screen may have attached already). */
    fun detach(camera: CameraControl) {
        if (target === camera) target = null
    }

    /** True when the event was a zoom or flip (consumed). */
    fun onKey(keyCode: Int, action: Int, repeatCount: Int): Boolean {
        val camera = target?.takeUnless { paused } ?: return false
        val up = when (keyCode) {
            KEYCODE_VOLUME_UP -> true
            KEYCODE_VOLUME_DOWN -> false
            else -> return false
        }
        val keys = camera.state.value.volumeKeys
        if (keys == VolumeKeyAction.OFF) return false
        if (action == ACTION_DOWN) {
            when (keys) {
                VolumeKeyAction.ZOOM -> camera.zoomStep(up, repeat = repeatCount > 0)
                VolumeKeyAction.FLIP -> if (repeatCount == 0) camera.flip()
                VolumeKeyAction.OFF -> Unit
            }
        }
        return true
    }
}
