package com.streamwizard.irl.media.camera

/**
 * The camera the streamer chose, as the pipeline opens it (SWIRL-107/108 with SWIRL-123): the
 * plan of the camera last moved to (its id, size, fps range and stabilization choice) and the
 * zoom on it. Every start, every video restart of the media watchdog and the encoder restart of
 * a switch open exactly this, so a restart comes back on the lens and zoom the streamer had, not
 * on the start camera. The front preview's mirror is not here: the camera source reads it live
 * from the switcher's state.
 *
 * Written under the pipeline's lock (zoom also from the switch thread without it: a pinch sends
 * many); readable from any thread.
 */
class CameraSelection {
    @Volatile var plan: CameraPlan? = null
        private set

    /** Zoom ratio (or crop factor) on [plan]'s camera; 1 for a camera's own field of view. */
    @Volatile var zoom: Float = 1f
        private set

    /** Focus/exposure on [plan]'s camera in output-frame coordinates (SWIRL-109); a new camera starts in auto. */
    @Volatile var focus: FocusExposure = FocusExposure()

    fun select(plan: CameraPlan, zoom: Float) {
        this.plan = plan
        this.zoom = zoom
        focus = FocusExposure()
    }

    /** A zoom change on the current camera (pinch, volume keys, a lens of the same logical camera). */
    fun setZoom(zoom: Float) {
        this.zoom = zoom
    }

    /** Takes over what a switch ([planSwitch]) did; [zoom] is the zoom it asked for. */
    fun apply(action: SwitchAction, zoom: Float) {
        when (action) {
            is SwitchAction.Idle -> select(action.plan, zoom)
            is SwitchAction.Zoom -> setZoom(action.ratio)
            is SwitchAction.Reopen -> select(action.plan, zoom)
            is SwitchAction.Rebuild -> select(action.plan, zoom)
            is SwitchAction.Unavailable -> Unit
        }
    }
}
