package com.streamwizard.irl.media.camera

import android.view.Surface
import com.streamwizard.irl.media.gl.pinnedRotation
import com.streamwizard.irl.settings.VideoFormat
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.updateAndGet

/** The camera controls as the screens show them (SWIRL-107, zoom SWIRL-108). */
data class CameraUiState(
    /** Every lens of every facing ([buildLenses]); empty until the camera list is read. */
    val lenses: List<LensOption> = emptyList(),
    /** The lens last switched to; [selectedLens] follows the zoom on a logical camera. */
    val current: LensOption? = null,
    /** The saved start camera ([CameraSettings.startLensKey]); null = back main camera. */
    val startLensKey: String? = null,
    val mirrorFrontPreview: Boolean = true,
    val mirrorSupport: MirrorSupport = MirrorSupport.FULL,
    /** Capture size of the current camera; the preview surface must use it. */
    val previewSize: VideoSize? = null,
    /** About the last switch: the nearest mode a camera got, or why a lens is unavailable. */
    val message: String? = null,
    /** Switch request to the new camera's first frame (encoded, when it got a new encoder), of the latest switch. */
    val lastSwitchMs: Long? = null,
    /** The current camera's zoom: a zoom ratio (1 = its main field of view) or a crop factor. */
    val zoom: Float = 1f,
    val zoomSupport: ZoomSupport = ZoomSupport.NONE,
    /** What the volume keys do while a camera screen is shown (saved, off by default). */
    val volumeKeys: VolumeKeyAction = VolumeKeyAction.OFF,
    /** Keep the zoom factor on a flip instead of going back to the lens's own (saved, off by default). */
    val keepZoomOnSwitch: Boolean = false,
    /** Orientation lock (SWIRL-113, saved, off = follow the phone). */
    val orientationLock: Boolean = false,
    /** The display rotation the stream is pinned to while locked ([CameraControl.pinDisplayRotation]), else null. */
    val lockedRotation: Int? = null,
    /** Torch on (SWIRL-111); off again when the stream stops or the camera has none. */
    val torch: Boolean = false,
    /** The current camera is a back camera with a flash ([torchSupported]). */
    val torchSupported: Boolean = false,
    /** White balance and anti-flicker (SWIRL-110, saved, auto by default). */
    val whiteBalance: WhiteBalance = WhiteBalance.AUTO,
    val antiFlicker: AntiFlicker = AntiFlicker.AUTO,
    /** The current camera's `CONTROL_AE_AVAILABLE_ANTIBANDING_MODES` (SWIRL-339, [antiFlickerChoice]); empty = not read. */
    val antibandingModes: Set<Int> = emptySet(),
    /** Focus/exposure (SWIRL-109): mode, the tapped point in the preview view (0..1) and EV index. */
    val focus: FocusExposure = FocusExposure(),
    val focusSupport: FocusExposureSupport = FocusExposureSupport.NONE,
    /** Infinity focus (SWIRL-436, saved); it holds only on a lens with manual focus ([focusAtInfinity]). */
    val infinityFocus: Boolean = false,
    /** Stabilisation and noise reduction (SWIRL-112, saved), and what the current camera offers of them. */
    val processing: ProcessingSettings = ProcessingSettings(),
    val processingSupport: ProcessingSupport = ProcessingSupport(),
    /** The camera's preview buffer is turned 180 (front, `MIRROR_MODE_NONE`, [previewUpsideDown]); the preview turns it back. */
    val previewUpsideDown: Boolean = false,
) {
    /** The lenses of the current facing (the lens buttons). */
    val currentFacingLenses: List<LensOption> get() = current?.let { c -> lenses.filter { it.facing == c.facing } }.orEmpty()

    /**
     * The lens the zoom is on: on a logical camera the lens with the largest zoom ratio at or
     * below [zoom] (pinching from 1x to 3.2x lands on the 3x lens), else [current].
     */
    val selectedLens: LensOption?
        get() {
            val c = current ?: return null
            return currentFacingLenses.filter { it.cameraId == c.cameraId && it.zoomRatio <= zoom * SAME_ZOOM }
                .maxByOrNull { it.zoomRatio } ?: c
        }

    /** More than one facing: the flip button and double-tap work. */
    val canFlip: Boolean get() = lenses.map { it.facing }.distinct().size > 1

    val startLens: LensOption? get() = resolveStartLens(lenses, startLensKey)

    /** The current lens holds focus at infinity (SWIRL-436): the setting on and the lens can. */
    val focusAtInfinity: Boolean get() = infinityFocusActive(infinityFocus, focusSupport)

    private companion object {
        const val SAME_ZOOM = 1.001f
    }
}

/** What the screens call (SWIRL-107, SWIRL-108). Thread-safe; every call returns at once. */
interface CameraControl {
    val state: StateFlow<CameraUiState>

    /** Front <-> back, to the lens last used on that side. */
    fun flip()

    /** A lens button: that lens at its own zoom. */
    fun selectLens(key: String)

    fun setMirrorFrontPreview(mirror: Boolean)

    /** Saves the current lens as the camera to start with. */
    fun useCurrentAsStartCamera()

    /** Saves [key] as the camera to start with (the settings screen's lens choice, SWIRL-311). */
    fun setStartLens(key: String)

    /** Reset settings (SWIRL-311): saves and applies the defaults. */
    fun resetSaved()

    /** Pinch: the gesture's scale since its last event ([pinchZoom]). */
    fun zoomBy(scale: Float)

    /** A volume key press or repeat ([volumeZoom]). */
    fun zoomStep(up: Boolean, repeat: Boolean)

    fun setVolumeKeys(action: VolumeKeyAction)

    fun setKeepZoomOnSwitch(keep: Boolean)

    fun setOrientationLock(lock: Boolean)

    /** White balance preset (SWIRL-110): applies to the running camera at once. */
    fun setWhiteBalance(wb: WhiteBalance)

    /** Anti-flicker (SWIRL-110): applies to the running camera at once. */
    fun setAntiFlicker(flicker: AntiFlicker)

    /** Infinity focus (SWIRL-436): saved, applies to the running camera at once where the lens can. */
    fun setInfinityFocus(on: Boolean)

    /** The camera screen's `Surface.ROTATION_x` (SWIRL-113): the stream turns to stay upright. */
    fun setDisplayRotation(rotation: Int)

    /**
     * Orientation lock (SWIRL-113): [pin] true (lock on, stream or recording running) keeps the
     * first [rotation] it saw in [CameraUiState.lockedRotation] for the stream, until [pin] false.
     */
    fun pinDisplayRotation(pin: Boolean, rotation: Int)

    /** Torch (SWIRL-111); ignored while [CameraUiState.torchSupported] is false. */
    fun setTorch(on: Boolean)

    /** Tap (SWIRL-109): focus and meter at a point of the preview view (0..1); exposure keeps adapting. */
    fun focusAt(x: Float, y: Float)

    /** Long press: as [focusAt], then focus and exposure held. */
    fun lockAt(x: Float, y: Float)

    /** Exposure compensation in steps of [FocusExposureSupport.evStep], clamped to its range. */
    fun setExposureIndex(index: Int)

    /** Back to continuous AF and AE over the whole picture, EV 0. */
    fun resetFocusExposure()
    /** Stabilisation or noise reduction (SWIRL-112): [change] applied to the saved choice, live on the running camera. */
    fun updateProcessing(change: (ProcessingSettings) -> ProcessingSettings)
}

/** The pipeline side of [CameraSwitcher]: runs on the switcher's executor, may block. */
interface CameraDevicePort {
    /**
     * Moves the camera to [lens] at [zoom] ([planSwitch] against what runs right now), or makes
     * it the next start's camera when the camera is off. Returns what it did.
     */
    fun moveTo(lens: LensOption, zoom: Float): SwitchAction

    /** What the stream asks of the camera (SWIRL-117), for the switch message. */
    fun videoFormat(): VideoFormat = VideoFormat()

    /** How [lens]'s camera zooms. */
    fun zoomSupport(lens: LensOption): ZoomSupport

    /** A new zoom on the current camera: a new repeating request, never a session restart. */
    fun setZoom(zoom: Float)

    /** The mirror setting changed: rebuild the preview output if the front camera runs. */
    fun mirrorChanged()

    /** White balance, anti-flicker, processing or infinity focus changed: a new repeating request on the running camera. */
    fun imageChanged()

    /** The display rotation changed; called on the caller's thread, must not block. */
    fun displayRotationChanged(rotation: Int)

    /** The pinned display rotation (null: follow [displayRotationChanged]); must not block. */
    fun lockedRotationChanged(rotation: Int?)

    /** Whether [lens]'s camera has a flash unit. */
    fun hasFlash(lens: LensOption): Boolean

    /** [CameraUiState.torch] changed: a new repeating request, never a session restart. */
    fun torchChanged()

    /** How [lens]'s camera focuses and meters (SWIRL-109). */
    fun focusSupport(lens: LensOption): FocusExposureSupport

    /**
     * Focus/exposure changed (point in preview-view coordinates): a new repeating request, plus
     * the AF trigger of a new tap ([newTap]). Never a session restart.
     */
    fun focusChanged(fe: FocusExposure, newTap: Boolean)
    /** What [lens]'s camera offers of stabilisation and noise reduction (SWIRL-112); null = nothing. */
    fun processingSupport(lens: LensOption): ProcessingSupport? = null

    /** [lens]'s camera's `CONTROL_AE_AVAILABLE_ANTIBANDING_MODES` (SWIRL-339); empty = not reported. */
    fun antibandingModes(lens: LensOption): Set<Int> = emptySet()
}

/**
 * Lens choice, flip, zoom and the saved camera settings (SWIRL-107, SWIRL-108). State changes
 * run on [exec] (one thread, the pipeline's camera-switch thread), so a switch that blocks
 * (encoder restart) never blocks the caller, and switches and zoom steps apply in order. [state]
 * is readable from any thread.
 *
 * Zoom: a flip resets it to the new lens's own zoom (1x for a main camera) unless
 * [CameraUiState.keepZoomOnSwitch], which keeps the factor within the new camera's range. A lens
 * button always sets that lens's zoom.
 */
class CameraSwitcher(
    private val port: CameraDevicePort,
    private val settings: CameraSettingsStore,
    private val exec: Executor,
    sdkInt: Int,
    private val log: (String) -> Unit = {},
) : CameraControl {
    // Executor only after construction; read once here so load() does not read the prefs again.
    private var saved: CameraSettings? = settings.load()

    /** The saved choices from the start (SWIRL-112): a camera may build its first request before [load]. */
    private val _state = MutableStateFlow(
        saved!!.let { s ->
            CameraUiState(
                startLensKey = s.startLensKey, mirrorFrontPreview = s.mirrorFrontPreview, mirrorSupport = MirrorSupport.of(sdkInt),
                volumeKeys = s.volumeKeys, keepZoomOnSwitch = s.keepZoomOnSwitch, orientationLock = s.orientationLock,
                whiteBalance = s.whiteBalance, antiFlicker = s.antiFlicker, processing = s.processing, infinityFocus = s.infinityFocus,
            )
        },
    )
    override val state: StateFlow<CameraUiState> = _state.asStateFlow()

    // Executor only.
    private val lastByFacing = mutableMapOf<Facing, LensOption>()

    /** The start lens for [lenses] from the saved settings (the pipeline's prepare; any thread). */
    fun startLens(lenses: List<LensOption>): LensOption? = resolveStartLens(lenses, settings.load().startLensKey)

    /** A stream start planned another capture size (a new video format, SWIRL-117): the preview follows. */
    fun setPreviewSize(size: VideoSize) = later { _state.update { it.copy(previewSize = size) } }

    /** The camera list was read; [current] is the lens the pipeline planned with (at its own zoom). */
    fun load(lenses: List<LensOption>, current: LensOption?, previewSize: VideoSize?) = later {
        val s = loadedSettings()
        current?.let { lastByFacing[it.facing] = it }
        val support = current?.let(port::zoomSupport) ?: ZoomSupport.NONE
        _state.update {
            it.copy(
                lenses = lenses,
                current = current,
                startLensKey = s.startLensKey,
                mirrorFrontPreview = s.mirrorFrontPreview,
                previewSize = previewSize,
                zoom = support.clamp(current?.zoomRatio ?: 1f),
                zoomSupport = support,
                volumeKeys = s.volumeKeys,
                keepZoomOnSwitch = s.keepZoomOnSwitch,
                orientationLock = s.orientationLock,
                torchSupported = current?.let { c -> torchSupported(c.facing, port.hasFlash(c)) } ?: false,
                whiteBalance = s.whiteBalance,
                antiFlicker = s.antiFlicker,
                antibandingModes = current?.let(port::antibandingModes).orEmpty(),
                focus = FocusExposure(),
                focusSupport = current?.let(port::focusSupport) ?: FocusExposureSupport.NONE,
                processing = s.processing,
                processingSupport = current?.let(port::processingSupport) ?: ProcessingSupport(),
                infinityFocus = s.infinityFocus,
            )
        }
        // The camera may have built its first request before this load: give it the saved choice.
        if (s.whiteBalance != WhiteBalance.AUTO || s.antiFlicker != AntiFlicker.AUTO || s.infinityFocus) port.imageChanged()
        log("lenses: ${lenses.joinToString()}; current ${current ?: "none"}, zoom ${support.method} ${support.range}")
    }

    override fun flip() = later {
        val st = _state.value
        val from = st.selectedLens ?: return@later
        lastByFacing[from.facing] = from
        val target = flipTarget(st.lenses, from, lastByFacing) ?: return@later
        move(target, if (st.keepZoomOnSwitch) st.zoom else target.zoomRatio)
    }

    override fun selectLens(key: String) = later {
        val st = _state.value
        val target = st.lenses.firstOrNull { it.key == key } ?: return@later
        if (target == st.current && st.zoom == target.zoomRatio) return@later
        move(target, target.zoomRatio)
    }

    override fun setMirrorFrontPreview(mirror: Boolean) = later {
        save(loadedSettings().copy(mirrorFrontPreview = mirror))
        _state.update { it.copy(mirrorFrontPreview = mirror) }
        if (_state.value.current?.facing != Facing.FRONT) return@later
        // The preview flips left-right: a tapped point no longer matches its ring (SWIRL-109).
        resetFocusPoint()
        port.mirrorChanged()
    }

    override fun useCurrentAsStartCamera() = later {
        val lens = _state.value.selectedLens ?: return@later
        save(loadedSettings().copy(startLensKey = lens.key))
        _state.update { it.copy(startLensKey = lens.key) }
        log("start camera saved: $lens")
    }

    override fun setStartLens(key: String) = later {
        save(loadedSettings().copy(startLensKey = key))
        _state.update { it.copy(startLensKey = key) }
        log("start camera saved: $key")
    }

    /** Saves the defaults on the switch thread, so an old save still queued here cannot write the old cache back after the reset. */
    override fun resetSaved() = later {
        val mirrorWas = _state.value.mirrorFrontPreview
        val infinityWas = _state.value.infinityFocus
        val s = CameraSettings()
        save(s)
        _state.update {
            it.copy(
                startLensKey = s.startLensKey, mirrorFrontPreview = s.mirrorFrontPreview, volumeKeys = s.volumeKeys,
                keepZoomOnSwitch = s.keepZoomOnSwitch, orientationLock = s.orientationLock, whiteBalance = s.whiteBalance,
                antiFlicker = s.antiFlicker, processing = s.processing, infinityFocus = s.infinityFocus,
            )
        }
        // The point first: its request already reads the new settings, so none goes out in AF AUTO without a scan.
        val mirrorTurned = s.mirrorFrontPreview != mirrorWas && _state.value.current?.facing == Facing.FRONT
        if (mirrorTurned || infinityWas) resetFocusPoint()
        port.imageChanged()
        if (mirrorTurned) port.mirrorChanged()
        log("camera settings reset")
    }

    override fun zoomBy(scale: Float) = later {
        val st = _state.value
        zoomTo(pinchZoom(st.zoom, scale, st.zoomSupport))
    }

    override fun zoomStep(up: Boolean, repeat: Boolean) = later {
        val st = _state.value
        zoomTo(volumeZoom(st.zoom, up, repeat, st.zoomSupport))
    }

    override fun setVolumeKeys(action: VolumeKeyAction) = later {
        save(loadedSettings().copy(volumeKeys = action))
        _state.update { it.copy(volumeKeys = action) }
    }

    override fun setKeepZoomOnSwitch(keep: Boolean) = later {
        save(loadedSettings().copy(keepZoomOnSwitch = keep))
        _state.update { it.copy(keepZoomOnSwitch = keep) }
    }

    override fun setOrientationLock(lock: Boolean) = later {
        save(loadedSettings().copy(orientationLock = lock))
        _state.update { it.copy(orientationLock = lock) }
    }

    override fun setWhiteBalance(wb: WhiteBalance) = later {
        save(loadedSettings().copy(whiteBalance = wb))
        _state.update { it.copy(whiteBalance = wb) }
        port.imageChanged()
        log("white balance: $wb")
    }

    override fun setAntiFlicker(flicker: AntiFlicker) = later {
        save(loadedSettings().copy(antiFlicker = flicker))
        _state.update { it.copy(antiFlicker = flicker) }
        port.imageChanged()
        log("anti-flicker: $flicker")
    }

    /**
     * Like white balance: read by the camera's next request ([applyFocusExposure]). Turned off, a
     * tapped point goes back to auto: AF `AUTO` without a new scan would stay at infinity.
     */
    override fun setInfinityFocus(on: Boolean) = later {
        save(loadedSettings().copy(infinityFocus = on))
        _state.update { it.copy(infinityFocus = on) }
        if (!on) resetFocusPoint()
        port.imageChanged()
        log("infinity focus ${if (on) "on" else "off"}")
    }

    /**
     * Not on the executor: a volatile write in the pipeline, live from the next frame. A turn
     * (90 <-> 270) while a point is tapped resets focus/exposure to auto (SWIRL-109): the ring is
     * in view coordinates, the region in sensor coordinates, and they would no longer agree.
     */
    override fun setDisplayRotation(rotation: Int) {
        port.displayRotationChanged(rotation)
        val previous = lastDisplayRotation
        lastDisplayRotation = rotation
        if (landscapeTurn(previous, rotation)) later { resetFocusPoint() }
    }

    @Volatile private var lastDisplayRotation: Int? = null

    /** Not on the executor either: the screen pins its UI to the result. */
    override fun pinDisplayRotation(pin: Boolean, rotation: Int) {
        val locked = _state.updateAndGet { it.copy(lockedRotation = pinnedRotation(it.lockedRotation, pin, rotation)) }.lockedRotation
        port.lockedRotationChanged(locked)
    }

    /** Like white balance: read by the camera's next request ([applyProcessing]); EIS only at the next encoder start ([EisLatch]). */
    override fun updateProcessing(change: (ProcessingSettings) -> ProcessingSettings) = later {
        val s = loadedSettings()
        val p = change(s.processing)
        if (p == s.processing) return@later
        save(s.copy(processing = p))
        _state.update { it.copy(processing = p) }
        port.imageChanged()
        log("camera processing: $p")
    }

    override fun setTorch(on: Boolean) = later {
        val st = _state.value
        val next = on && st.torchSupported
        if (next == st.torch) return@later
        _state.update { it.copy(torch = next) }
        port.torchChanged()
        log("torch ${if (next) "on" else "off"}")
    }

    override fun focusAt(x: Float, y: Float) = later { tapAt(FocusMode.POINT, x, y) }

    override fun lockAt(x: Float, y: Float) = later { tapAt(FocusMode.LOCKED, x, y) }

    override fun setExposureIndex(index: Int) = later {
        val st = _state.value
        val ev = st.focusSupport.clampEv(index)
        if (st.current == null || ev == st.focus.evIndex) return@later
        setFocus(st.focus.copy(evIndex = ev), newTap = false)
    }

    override fun resetFocusExposure() = later {
        if (!_state.value.focus.isDefault) setFocus(FocusExposure(), newTap = false)
    }

    /** The camera configured a preview output (camera thread): whether its picture is upside down ([previewUpsideDown]). */
    fun onPreviewUpsideDown(upsideDown: Boolean) = _state.update { it.copy(previewUpsideDown = upsideDown) }

    /**
     * A switch to another camera id reached the new camera's first frame: its first encoded
     * picture when it got a new encoder ([encoded], encoder thread), else its first exposure
     * (camera thread).
     */
    fun onSwitched(durationUs: Long, encoded: Boolean = false) = later {
        _state.update { it.copy(lastSwitchMs = durationUs / 1_000) }
        val what = if (encoded) "first encoded picture, new encoder" else "first exposure"
        log("camera switch: first frame of the new camera after ${durationUs / 1_000} ms ($what)")
    }

    private fun zoomTo(zoom: Float) {
        val st = _state.value
        if (st.current == null || zoom == st.zoom) return
        port.setZoom(zoom)
        _state.update { it.copy(zoom = zoom) }
    }

    private fun tapAt(mode: FocusMode, x: Float, y: Float) {
        val st = _state.value
        // At infinity a tap only meters: nothing to do without an AE region.
        val canTap = if (st.focusAtInfinity) st.focusSupport.maxAeRegions > 0 else st.focusSupport.canTap
        if (st.current == null || !canTap || !x.isFinite() || !y.isFinite()) return
        setFocus(st.focus.copy(mode = mode, x = x.coerceIn(0f, 1f), y = y.coerceIn(0f, 1f)), newTap = true)
    }

    /** Back to auto focus/metering, keeping the EV (a turn or mirror change, not the user's Auto). */
    private fun resetFocusPoint() {
        val fe = _state.value.focus
        if (fe.mode != FocusMode.AUTO) setFocus(FocusExposure(evIndex = fe.evIndex), newTap = false)
    }

    private fun setFocus(fe: FocusExposure, newTap: Boolean) {
        _state.update { it.copy(focus = fe) }
        port.focusChanged(fe, newTap)
    }

    private fun move(target: LensOption, zoom: Float) {
        val from = _state.value.selectedLens
        val support = port.zoomSupport(target)
        val z = support.clamp(zoom)
        val action = port.moveTo(target, z)
        val format = port.videoFormat()
        val message = describeSwitch(action, target, format.frameRate.fps, format.resolution.size)
        if (action is SwitchAction.Unavailable) {
            _state.update { it.copy(message = message) }
            log("lens $target not used: ${action.reason}")
            return
        }
        lastByFacing[target.facing] = target
        // After the move (an unavailable lens keeps it); a camera without one ignores it ([applyTorch]).
        val torchOk = torchSupported(target.facing, port.hasFlash(target))
        if (!torchOk && _state.value.torch) {
            _state.update { it.copy(torch = false) }
            port.torchChanged()
        }
        val size = when (action) {
            is SwitchAction.Idle -> action.plan.size
            is SwitchAction.Reopen -> action.plan.size
            is SwitchAction.Rebuild -> action.plan.size
            else -> null
        }
        _state.update {
            it.copy(
                current = target, message = message, previewSize = size ?: it.previewSize, zoom = z, zoomSupport = support,
                torchSupported = torchOk, focusSupport = port.focusSupport(target),
                processingSupport = port.processingSupport(target) ?: ProcessingSupport(), antibandingModes = port.antibandingModes(target),
            )
        }
        // Another camera (or lens) starts in auto (SWIRL-109); a new camera source does anyway.
        if (!_state.value.focus.isDefault) setFocus(FocusExposure(), newTap = false)
        log("lens ${from ?: "none"} -> $target at zoom $z: ${action.javaClass.simpleName}${message?.let { " ($it)" } ?: ""}")
    }

    /** Runs [block] on [exec]; dropped once the pipeline closed its executor. */
    private fun later(block: () -> Unit) {
        try {
            exec.execute(block)
        } catch (e: RejectedExecutionException) {
            log("camera control after close ignored")
        }
    }

    private fun loadedSettings(): CameraSettings = saved ?: settings.load().also { saved = it }

    private fun save(s: CameraSettings) {
        saved = s
        settings.save(s)
    }
}

/** A real 90 <-> 270 turn; a portrait value seen on the way (another screen, mid-turn) is not one. */
internal fun landscapeTurn(previous: Int?, rotation: Int): Boolean {
    val landscape = setOf(Surface.ROTATION_90, Surface.ROTATION_270)
    return previous in landscape && rotation in landscape && previous != rotation
}
