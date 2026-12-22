package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.FULL_HD
import com.streamwizard.irl.media.camera.CameraFixtures.HD
import com.streamwizard.irl.media.camera.CameraFixtures.s24Cameras
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import java.nio.ByteBuffer
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Settings kept in memory, as SharedPreferences would across app starts. */
class InMemoryCameraSettings(var stored: CameraSettings = CameraSettings()) : CameraSettingsStore {
    var saves = 0

    override fun load() = stored

    override fun save(settings: CameraSettings) {
        saves++
        stored = settings
    }
}

/**
 * The pipeline side: a "running" camera on [activeId] with an encoder of [encoderSize], planned
 * with the real [planSwitch]. As the pipeline does without a GL stage (with one it keeps the
 * encoder, [keepsEncoder]), a switch that [recreatesEncoder] arms the
 * [trigger] for the new encoder and is noted in [newEncoders] (camera id and zoom of the new
 * run, which the pipeline takes from its `CameraSelection`); a reopen without an encoder arms it
 * as the camera source does. The tests then play the new camera's first frame.
 */
class FakeCameraPort(
    var running: Boolean = true,
    var activeId: String? = "0",
    var encoderSize: VideoSize? = FULL_HD,
    private val capsById: Map<String, CameraCapabilities> = s24Cameras.associate { it.id to it.caps!! },
    val trigger: SwitchKeyframeTrigger? = null,
    private val sdkInt: Int = 36,
) : CameraDevicePort {
    val moves = mutableListOf<SwitchAction>()
    var mirrorChanges = 0

    /** Video restarts for a switch: the camera id and zoom the new encoder's run opens. */
    val newEncoders = mutableListOf<Pair<String, Float>>()

    /** Zoom of the "camera" (what the request would carry), and every value sent. */
    var cameraZoom = 1f
    val zooms = mutableListOf<Float>()

    override fun zoomSupport(lens: LensOption): ZoomSupport =
        capsById[lens.cameraId]?.let { zoomSupport(sdkInt, it.zoomRatioRange, it.maxDigitalZoom) } ?: ZoomSupport.NONE

    override fun setZoom(zoom: Float) {
        cameraZoom = zoom
        zooms += zoom
    }

    override fun moveTo(lens: LensOption, zoom: Float): SwitchAction {
        val caps = capsById[lens.cameraId] ?: return SwitchAction.Unavailable("no such camera")
        val action = planSwitch(running, activeId, encoderSize, lens, caps, zoom = zoom)
        if (action !is SwitchAction.Unavailable) cameraZoom = zoom
        when {
            action.recreatesEncoder -> {
                activeId = lens.cameraId
                if (action is SwitchAction.Rebuild) encoderSize = action.plan.size
                newEncoders += lens.cameraId to zoom
                trigger?.armForNewEncoder()
            }
            action is SwitchAction.Reopen -> {
                activeId = lens.cameraId
                trigger?.arm()
            }
            else -> Unit
        }
        moves += action
        return action
    }

    override fun mirrorChanged() {
        mirrorChanges++
    }

    var torchChanges = 0

    override fun hasFlash(lens: LensOption): Boolean = capsById[lens.cameraId]?.hasFlash == true

    override fun torchChanged() {
        torchChanges++
    }

    /** Focus/exposure pushes (SWIRL-109): the state and whether it was a new tap. */
    val focusChanges = mutableListOf<Pair<FocusExposure, Boolean>>()

    override fun focusSupport(lens: LensOption): FocusExposureSupport =
        capsById[lens.cameraId]?.focusSupport ?: FocusExposureSupport.NONE

    override fun focusChanged(fe: FocusExposure, newTap: Boolean) {
        focusChanges += fe to newTap
    }

    var imageChanges = 0

    override fun imageChanged() {
        imageChanges++
    }

    override fun displayRotationChanged(rotation: Int) = Unit

    val locked = mutableListOf<Int?>()

    override fun lockedRotationChanged(rotation: Int?) {
        locked += rotation
    }
}

class CameraSwitcherTest {
    private val direct = Executor { it.run() }
    private val lenses = s24Lenses
    private fun lens(key: String) = lenses.first { it.key == key }

    private fun switcher(port: CameraDevicePort, settings: CameraSettingsStore = InMemoryCameraSettings(), sdk: Int = 36) =
        CameraSwitcher(port, settings, direct, sdk).also { it.load(lenses, it.startLens(lenses), FULL_HD) }

    @Test
    fun `a pinned display rotation survives later reports until the pin ends`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.pinDisplayRotation(pin = true, rotation = 3)
        s.pinDisplayRotation(pin = true, rotation = 1) // screen left and shown again on the other side
        assertEquals(3, s.state.value.lockedRotation)
        s.pinDisplayRotation(pin = false, rotation = 1)
        assertEquals(null, s.state.value.lockedRotation)
        assertEquals(listOf(3, 3, null), port.locked)
    }

    @Test
    fun `load publishes the lenses and the start camera`() {
        val s = switcher(FakeCameraPort())
        val st = s.state.value
        assertEquals(lenses, st.lenses)
        assertEquals(lens("back/wide/1"), st.current)
        assertEquals(listOf("0.6x", "1x", "3x", "5x"), st.currentFacingLenses.map { it.label })
        assertTrue(st.canFlip)
        assertEquals(FULL_HD, st.previewSize)
        assertEquals(MirrorSupport.FULL, st.mirrorSupport)
    }

    @Test
    fun `flip goes front and back again to the lens used there`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.selectLens("back/tele/3")
        assertEquals(SwitchAction.Zoom(3f), port.moves.last())
        s.flip()
        assertEquals(lens("front/wide/1"), s.state.value.current)
        assertTrue(port.moves.last() is SwitchAction.Reopen)
        s.flip()
        assertEquals(lens("back/tele/3"), s.state.value.current)
        // Back on camera "0" with the 3x zoom ratio: a reopen of "0" (the lens zoom is passed along).
        assertEquals("0", (port.moves.last() as SwitchAction.Reopen).plan.cameraId)
        assertEquals(listOf("Zoom", "Reopen", "Reopen"), port.moves.map { it.javaClass.simpleName })
    }

    @Test
    fun `picking each back lens while live never reopens the camera`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        listOf("back/ultrawide/0.6", "back/tele/3", "back/tele/5", "back/wide/1").forEach(s::selectLens)
        assertEquals(listOf(SwitchAction.Zoom(0.6f), SwitchAction.Zoom(3f), SwitchAction.Zoom(5f), SwitchAction.Zoom(1f)), port.moves)
        // The same lens again and unknown keys do nothing.
        s.selectLens("back/wide/1")
        s.selectLens("back/tele/9")
        assertEquals(4, port.moves.size)
    }

    @Test
    fun `a flip while live gets a new encoder timed to its first picture, a lens of the same camera does not`() {
        val keyframes = mutableListOf<Long>()
        var now = 1_000_000L
        val trigger = SwitchKeyframeTrigger(requestKeyframe = { keyframes += now }, clockUs = { now })
        val port = FakeCameraPort(trigger = trigger)
        val logs = mutableListOf<String>()
        val s = CameraSwitcher(port, InMemoryCameraSettings(), direct, 36, log = { logs += it }).also { it.load(lenses, it.startLens(lenses), FULL_HD) }
        listOf("back/ultrawide/0.6", "back/tele/3", "back/tele/5").forEach(s::selectLens)
        assertTrue("same camera id: the running encoder keeps going", port.newEncoders.isEmpty())

        s.flip()
        assertEquals(listOf("1" to 1f), port.newEncoders)
        now += 300_000
        trigger.onCaptureStarted() // the new camera's first exposure
        assertNull("not until its first encoded picture", trigger.lastSwitchUs)
        now += 180_000
        trigger.onFrame(EncodedFrame(FrameType.KEY, VideoCodec.HEVC, now, ByteBuffer.allocate(1)))
        assertEquals(480_000L, trigger.lastSwitchUs)
        assertTrue("a new encoder opens with a keyframe; none asked", keyframes.isEmpty())
        s.onSwitched(trigger.lastSwitchUs!!, encoded = trigger.lastSwitchEncoded)
        assertEquals(480L, s.state.value.lastSwitchMs)
        assertTrue(logs.contains("camera switch: first frame of the new camera after 480 ms (first encoded picture, new encoder)"))

        // Back to the 5x lens of the back camera: a new encoder again, at that lens's zoom.
        s.flip()
        assertEquals(listOf("1" to 1f, "0" to 5f), port.newEncoders)
    }

    @Test
    fun `preview only - a reopen asks for a keyframe with the new camera's first exposure`() {
        val keyframes = mutableListOf<Long>()
        var now = 1_000_000L
        val trigger = SwitchKeyframeTrigger(requestKeyframe = { keyframes += now }, clockUs = { now })
        val port = FakeCameraPort(encoderSize = null, trigger = trigger)
        val s = switcher(port)
        s.flip()
        assertTrue(port.newEncoders.isEmpty())
        assertTrue("not before the new camera delivers", keyframes.isEmpty())
        now += 420_000
        trigger.onCaptureStarted()
        assertEquals(listOf(1_420_000L), keyframes)
        assertEquals(420_000L, trigger.lastSwitchUs)
        trigger.onCaptureStarted()
        assertEquals("one keyframe per switch", 1, keyframes.size)
        s.onSwitched(trigger.lastSwitchUs!!)
        assertEquals(420L, s.state.value.lastSwitchMs)
    }

    @Test
    fun `camera off - choices only change the next start`() {
        val port = FakeCameraPort(running = false, activeId = null, encoderSize = null)
        val s = switcher(port)
        s.flip()
        assertTrue(port.moves.single() is SwitchAction.Idle)
        assertEquals(lens("front/wide/1"), s.state.value.current)
    }

    @Test
    fun `a camera without the encoder's size gets a new preview size and a message`() {
        val small = CameraFixtures.caps("1", Facing.FRONT, sizes = listOf(HD))
        val port = FakeCameraPort(capsById = mapOf("0" to s24Cameras[0].caps!!, "1" to small))
        val s = switcher(port)
        s.flip()
        assertEquals(HD, s.state.value.previewSize)
        assertEquals("Front 1x: no 1920x1080, encoder restarted at 1280x720", s.state.value.message)
    }

    @Test
    fun `an unavailable lens keeps the current camera and says why`() {
        val port = FakeCameraPort(capsById = mapOf("0" to s24Cameras[0].caps!!))
        val s = switcher(port)
        s.flip()
        assertEquals(lens("back/wide/1"), s.state.value.current)
        assertEquals("Front 1x not available: no such camera", s.state.value.message)
    }

    @Test
    fun `the start camera is saved on the phone and used at the next start`() {
        val settings = InMemoryCameraSettings()
        val s = switcher(FakeCameraPort(), settings)
        assertNull(s.state.value.startLensKey)
        assertEquals(lens("back/wide/1"), s.state.value.startLens)
        s.flip()
        s.useCurrentAsStartCamera()
        assertEquals("front/wide/1", settings.stored.startLensKey)
        assertEquals(lens("front/wide/1"), s.state.value.startLens)

        // Next app start: a new switcher over the same stored settings.
        val next = switcher(FakeCameraPort(), settings)
        assertEquals(lens("front/wide/1"), next.startLens(lenses))
        assertEquals(lens("front/wide/1"), next.state.value.current)
        assertEquals("front/wide/1", next.state.value.startLensKey)
    }

    @Test
    fun `the settings screen's start lens is saved without moving the camera`() {
        val settings = InMemoryCameraSettings()
        val s = switcher(FakeCameraPort(), settings)
        s.setStartLens("back/tele/3")
        assertEquals("back/tele/3", settings.stored.startLensKey)
        assertEquals(lens("back/tele/3"), s.state.value.startLens)
        assertEquals(lens("back/wide/1"), s.state.value.current)
    }

    @Test
    fun `resetSaved saves and shows the defaults`() {
        val settings = InMemoryCameraSettings()
        val port = FakeCameraPort()
        val s = switcher(port, settings)
        s.setStartLens("back/tele/3")
        s.setWhiteBalance(WhiteBalance.DAYLIGHT)
        s.updateProcessing { it.copy(electronicStabilization = false, opticalStabilization = false) }
        val before = port.imageChanges
        s.resetSaved()
        assertEquals(CameraSettings(), settings.stored)
        assertNull(s.state.value.startLensKey)
        assertEquals(WhiteBalance.AUTO, s.state.value.whiteBalance)
        assertEquals(ProcessingSettings(), s.state.value.processing)
        assertEquals(before + 1, port.imageChanges)
        // A later save starts from the reloaded settings, not the old cache.
        s.setVolumeKeys(VolumeKeyAction.ZOOM)
        assertNull(settings.stored.startLensKey)
    }

    @Test
    fun `the mirror setting is saved and only rebuilds a running front camera`() {
        val settings = InMemoryCameraSettings()
        val port = FakeCameraPort()
        val s = switcher(port, settings)
        assertTrue(s.state.value.mirrorFrontPreview)
        s.setMirrorFrontPreview(false)
        assertEquals(false, settings.stored.mirrorFrontPreview)
        assertEquals(0, port.mirrorChanges)
        s.flip()
        s.setMirrorFrontPreview(true)
        assertEquals(1, port.mirrorChanges)
        assertEquals(true, switcher(FakeCameraPort(), settings).state.value.mirrorFrontPreview)
    }

    @Test
    fun `resetSaved rebuilds a running front camera whose mirror setting changes`() {
        val port = FakeCameraPort()
        val s = switcher(port)
        s.setMirrorFrontPreview(false)
        s.flip()
        val before = port.mirrorChanges
        s.resetSaved()
        assertTrue(s.state.value.mirrorFrontPreview)
        assertEquals(before + 1, port.mirrorChanges)
        s.resetSaved() // already the default: no rebuild
        assertEquals(before + 1, port.mirrorChanges)
    }

    @Test
    fun `mirror support follows the API level`() {
        assertEquals(MirrorSupport.UNSHARED_ONLY, switcher(FakeCameraPort(), sdk = 34).state.value.mirrorSupport)
        assertEquals(MirrorSupport.SYSTEM, switcher(FakeCameraPort(), sdk = 30).state.value.mirrorSupport)
    }

    @Test
    fun `calls after the pipeline closed are ignored`() {
        val closed = Executor { throw java.util.concurrent.RejectedExecutionException() }
        val s = CameraSwitcher(FakeCameraPort(), InMemoryCameraSettings(), closed, 36)
        s.flip()
        s.onSwitched(1)
        assertTrue(s.state.value.lenses.isEmpty())
    }
}
