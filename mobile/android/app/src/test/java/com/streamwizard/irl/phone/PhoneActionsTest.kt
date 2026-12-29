package com.streamwizard.irl.phone

import com.streamwizard.irl.media.camera.AntiFlicker
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.LensKind
import com.streamwizard.irl.media.camera.LensOption
import com.streamwizard.irl.media.camera.PipAvailability
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.gl.PipLayout
import com.streamwizard.irl.media.camera.PipPair
import com.streamwizard.irl.media.camera.PipPort
import com.streamwizard.irl.media.camera.PipSettings
import com.streamwizard.irl.media.camera.PipSettingsStore
import com.streamwizard.irl.media.camera.ProcessingSettings
import com.streamwizard.irl.media.camera.VolumeKeyAction
import com.streamwizard.irl.media.camera.WhiteBalance
import com.streamwizard.irl.media.camera.ZoomMethod
import com.streamwizard.irl.media.camera.ZoomRange
import com.streamwizard.irl.media.camera.ZoomSupport
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.stream.coverStep
import com.streamwizard.irl.stream.withMicMuted
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The stream with the real cover rules ([coverStep]), without a pipeline. */
private class FakeStream : PhoneStream {
    override val state = MutableStateFlow(StreamState())
    override fun setMicMuted(muted: Boolean) = state.update { it.withMicMuted(muted) }
    override fun setMutedAfterCover(muted: Boolean) = state.update { it.copy(mutedBeforeCover = muted) }

    /** In two steps, like the controller. */
    override fun setCover(cover: StreamCover) {
        val s = state.value
        val step = coverStep(s.cover, s.mutedBeforeCover, s.micMuted, cover)
        setMicMuted(step.micMuted)
        state.update { it.copy(cover = step.cover, mutedBeforeCover = step.mutedBefore) }
    }
}

/** A back camera with a flash and 0.6x to 10x, and a front one with neither; a change takes [LAG_MS], like a real one. */
private class FakeCamera(private val scope: CoroutineScope) : CameraControl {
    private val back = LensOption("0", Facing.BACK, LensKind.WIDE, 1f, isMain = true)
    private val front = LensOption("1", Facing.FRONT, LensKind.WIDE, 1f, isMain = true)
    private val zooms = ZoomSupport(ZoomMethod.RATIO, ZoomRange(0.6f, 10f))
    override val state = MutableStateFlow(CameraUiState(lenses = listOf(back, front), current = back, torchSupported = true, zoomSupport = zooms))
    val torches = mutableListOf<Boolean>()

    private fun later(change: (CameraUiState) -> CameraUiState) {
        scope.launch { delay(LAG_MS); state.update(change) }
    }

    override fun flip() = later {
        if (it.current == back) it.copy(current = front, torch = false, torchSupported = false, zoom = 1f, zoomSupport = ZoomSupport.NONE)
        else it.copy(current = back, torchSupported = true, zoom = 1f, zoomSupport = zooms)
    }
    override fun setTorch(on: Boolean) {
        torches += on
        later { it.copy(torch = on && it.torchSupported) }
    }
    override fun zoomBy(scale: Float) = later { it.copy(zoom = it.zoomSupport.clamp(it.zoom * scale)) }
    override fun selectLens(key: String) = Unit
    override fun setMirrorFrontPreview(mirror: Boolean) = Unit
    override fun useCurrentAsStartCamera() = Unit
    override fun setStartLens(key: String) = Unit
    override fun resetSaved() = Unit
    override fun zoomStep(up: Boolean, repeat: Boolean) = Unit
    override fun setVolumeKeys(action: VolumeKeyAction) = Unit
    override fun setKeepZoomOnSwitch(keep: Boolean) = Unit
    override fun setOrientationLock(lock: Boolean) = Unit
    override fun setWhiteBalance(wb: WhiteBalance) = Unit
    override fun setAntiFlicker(flicker: AntiFlicker) = Unit
    override fun setInfinityFocus(on: Boolean) = Unit
    override fun setDisplayRotation(rotation: Int) = Unit
    override fun pinDisplayRotation(pin: Boolean, rotation: Int) = Unit
    override fun focusAt(x: Float, y: Float) = Unit
    override fun lockAt(x: Float, y: Float) = Unit
    override fun setExposureIndex(index: Int) = Unit
    override fun resetFocusExposure() = Unit
    override fun updateProcessing(change: (ProcessingSettings) -> ProcessingSettings) = Unit

    companion object {
        const val LAG_MS = 50L
    }
}

/** What workflows change on the phone: the change, the way back, and what the streamer's own hand and privacy keep. */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneActionsTest {
    private val stream = FakeStream()
    private val said = mutableListOf<String>()
    private val alerts = mutableListOf<String>()
    private lateinit var camera: FakeCamera
    private lateinit var messages: PhoneMessages
    private val pip = PipControl(
        object : PipSettingsStore {
            override fun load() = PipSettings()
            override fun save(settings: PipSettings) = Unit
        },
        Runnable::run,
        { PipAvailability(PipPair("0", "1"), null) },
    ).also {
        it.port = object : PipPort {
            override fun prepareMain(pair: PipPair) = Unit
            override fun applyPip(on: Boolean) = it.onActive(on)
            override fun applyLayout(layout: PipLayout) = Unit
        }
    }

    private fun TestScope.actions(): PhoneActions {
        camera = FakeCamera(backgroundScope)
        messages = PhoneMessages(backgroundScope) {}.also { it.liveShown = true }
        val alerts = object : PhoneAlerts {
            override fun alert(sound: Boolean, buzz: Boolean) { alerts += "sound $sound buzz $buzz" }
        }
        return PhoneActions(stream, camera, pip, messages, alerts, { said += it }, backgroundScope)
    }

    private fun TestScope.wait(ms: Long) { advanceTimeBy(ms); runCurrent() }
    private fun TestScope.told(): String? { runCurrent(); return messages.current.value?.text }

    private val muted get() = stream.state.value.micMuted
    private fun mic(muted: Boolean?, backAfterS: Int = 0) = PhoneCommand.Microphone("m", muted, backAfterS)
    private fun cover(cover: StreamCover) = PhoneCommand.Cover("c", cover)
    private fun light(change: FlashlightChange, backAfterS: Int = 0) = PhoneCommand.Flashlight("f", change, backAfterS)
    private fun side(to: Facing?, backAfterS: Int = 0) = PhoneCommand.Camera("s", to, backAfterS)
    private fun zoom(zoom: Float, backAfterS: Int = 0) = PhoneCommand.Zoom("z", zoom, backAfterS)

    @Test
    fun `the mic goes back after its time`() = runTest {
        actions().run(mic(true, 30))
        assertTrue(muted)
        wait(29_900)
        assertTrue(muted)
        wait(200)
        assertFalse(muted)
    }

    @Test
    fun `what the streamer does meanwhile stays`() = runTest {
        actions().run(mic(true, 30))
        wait(5_000)
        stream.setMicMuted(false)
        wait(1_000)
        stream.setMicMuted(true)
        wait(60_000)
        assertTrue(muted)
    }

    @Test
    fun `a second mute starts the time again, one without a time stays`() = runTest {
        val a = actions()
        a.run(mic(true, 30))
        wait(20_000)
        a.run(mic(true, 30))
        wait(20_000)
        assertTrue(muted)
        wait(11_000)
        assertFalse(muted)
        a.run(mic(true, 30))
        wait(1_000)
        a.run(mic(true))
        wait(60_000)
        assertTrue(muted)
    }

    @Test
    fun `no unmute behind the privacy screen`() = runTest {
        val a = actions()
        stream.setCover(StreamCover.Privacy)
        for (unmute in listOf(mic(false), mic(false, 30), mic(null))) {
            a.run(unmute)
            assertTrue(told()!!.contains("you stay muted"))
            messages.clear()
            assertTrue(muted)
        }
        wait(60_000)
        assertTrue(muted)
    }

    @Test
    fun `an unmute for a while never leaves the mic open after a cover`() = runTest {
        stream.setMicMuted(true)
        actions().run(mic(false, 30))
        assertFalse(muted)
        wait(5_000)
        stream.setCover(StreamCover.Privacy)
        wait(30_000)
        assertTrue(muted)
        stream.setCover(StreamCover.None)
        assertTrue("muted before the workflow, so muted again", muted)
    }

    @Test
    fun `a mute for a while ends behind the privacy screen without opening the mic`() = runTest {
        actions().run(mic(true, 30))
        wait(5_000)
        stream.setCover(StreamCover.Privacy)
        wait(30_000)
        assertTrue(muted)
        stream.setCover(StreamCover.None)
        assertFalse(muted)
    }

    @Test
    fun `mute during Starting soon lasts after it, unmute works at once`() = runTest {
        val a = actions()
        stream.setCover(StreamCover.StartingSoon)
        a.run(mic(true))
        stream.setCover(StreamCover.None)
        assertTrue(muted)
        stream.setMicMuted(false)
        stream.setCover(StreamCover.StartingSoon)
        a.run(mic(false))
        assertFalse(muted)
    }

    @Test
    fun `a workflow turns privacy on but never off`() = runTest {
        val a = actions()
        a.run(cover(StreamCover.StartingSoon))
        a.run(cover(StreamCover.None))
        assertEquals(StreamCover.None, stream.state.value.cover)
        a.run(cover(StreamCover.Privacy))
        for (other in listOf(StreamCover.None, StreamCover.StartingSoon)) {
            a.run(cover(other))
            assertEquals(StreamCover.Privacy, stream.state.value.cover)
            assertTrue(told()!!.contains("Only you can turn it off"))
        }
    }

    @Test
    fun `the camera switches and goes back, also when it is asked twice`() = runTest {
        val a = actions()
        a.run(side(Facing.FRONT, 10))
        wait(1_000)
        assertEquals(Facing.FRONT, camera.state.value.selectedLens?.facing)
        a.run(side(Facing.FRONT, 10))
        wait(9_500)
        assertEquals(Facing.FRONT, camera.state.value.selectedLens?.facing)
        wait(1_000)
        assertEquals(Facing.BACK, camera.state.value.selectedLens?.facing)
    }

    @Test
    fun `with two cameras on, a switch swaps the pictures`() = runTest {
        val a = actions()
        a.run(PhoneCommand.SecondCamera("p", SecondCameraChange.ON))
        assertTrue(pip.state.value.active)
        a.run(side(null))
        assertTrue(pip.state.value.settings.frontBig)
        a.run(PhoneCommand.SecondCamera("p", SecondCameraChange.SWAP))
        assertFalse(pip.state.value.settings.frontBig)
        a.run(PhoneCommand.SecondCamera("p", SecondCameraChange.OFF))
        assertFalse(pip.state.value.on)
        assertEquals(Facing.BACK, camera.state.value.selectedLens?.facing)
        a.run(PhoneCommand.SecondCamera("p", SecondCameraChange.SWAP))
        assertTrue(told()!!.contains("Only one is on"))
    }

    @Test
    fun `zoom stops at what the camera can and goes back`() = runTest {
        val a = actions()
        a.run(zoom(0.5f, 10))
        wait(1_000)
        assertEquals(0.6f, camera.state.value.zoom, 0.01f)
        a.run(zoom(3f, 10))
        wait(1_000)
        assertEquals(3f, camera.state.value.zoom, 0.01f)
        wait(10_000)
        assertEquals("from before the first", 1f, camera.state.value.zoom, 0.01f)
    }

    @Test
    fun `another camera forgets the zoom`() = runTest {
        actions().run(zoom(3f, 10))
        wait(1_000)
        camera.flip()
        wait(1_000)
        camera.flip()
        wait(1_000)
        camera.zoomBy(2f)
        wait(20_000)
        assertEquals(2f, camera.state.value.zoom, 0.01f)
    }

    @Test
    fun `the flashlight goes on, back off, and says when there is none`() = runTest {
        val a = actions()
        a.run(light(FlashlightChange.TOGGLE, 5))
        wait(1_000)
        assertTrue(camera.state.value.torch)
        wait(5_000)
        assertFalse(camera.state.value.torch)
        camera.flip()
        wait(100)
        a.run(light(FlashlightChange.ON))
        assertTrue(told()!!.contains("back camera"))
        assertFalse(camera.state.value.torch)
    }

    @Test
    fun `blinking ends as the light was`() = runTest {
        val a = actions()
        a.run(light(FlashlightChange.BLINK))
        wait(5_000)
        assertEquals(4, camera.torches.count { it })
        assertFalse(camera.state.value.torch)
        a.run(light(FlashlightChange.ON))
        wait(1_000)
        a.run(light(FlashlightChange.BLINK))
        wait(5_000)
        assertTrue(camera.state.value.torch)
    }

    @Test
    fun `on for a while during a blink still goes off, and so does off`() = runTest {
        val a = actions()
        // At 100 ms the blink has it on, at 350 ms off.
        for (at in listOf(100L, 350L)) {
            a.run(light(FlashlightChange.BLINK))
            wait(at)
            a.run(light(FlashlightChange.ON, 5))
            wait(1_000)
            assertTrue("$at", camera.state.value.torch)
            wait(6_000)
            assertFalse("$at", camera.state.value.torch)
        }
        a.run(light(FlashlightChange.BLINK))
        wait(100)
        a.run(light(FlashlightChange.OFF))
        wait(1_000)
        assertFalse(camera.state.value.torch)
    }

    @Test
    fun `message, voice and alert`() = runTest {
        val a = actions()
        a.run(PhoneCommand.Message("a", "Drink", 10, buzz = true))
        a.run(PhoneCommand.Say("b", "Hello"))
        a.run(PhoneCommand.Alert("c", sound = true, buzz = false))
        assertEquals("Drink", told())
        assertEquals(listOf("Hello"), said)
        assertEquals(listOf("sound false buzz true", "sound true buzz false"), alerts)
    }

    @Test
    fun `messages come one by one, a tap brings the next, a burst keeps the newest`() = runTest {
        val shown = mutableListOf<String>()
        val m = PhoneMessages(backgroundScope) { shown += "notice ${it.text}" }.also { it.liveShown = true }
        backgroundScope.launch { m.current.collect { if (it != null) shown += it.text } }
        runCurrent()
        m.show(PhoneMessage("0", 5))
        runCurrent()
        (1..7).forEach { m.show(PhoneMessage("$it", 5)) }
        wait(5_001)
        assertEquals("3", m.current.value?.text)
        m.dismiss()
        runCurrent()
        assertEquals("4", m.current.value?.text)
        m.clear()
        wait(20_000)
        assertNull(m.current.value)
        m.liveShown = false
        m.show(PhoneMessage("later", 5))
        runCurrent()
        assertEquals(listOf("0", "3", "4", "notice later"), shown)
    }

    private fun parse(json: String) = parsePhoneCommand(Json.parseToJsonElement(json).jsonObject)

    @Test
    fun `reads what the engine sends`() {
        assertEquals(PhoneCommand.Message("1", "Hi", 60, buzz = true), parse("""{"id":"1","command":"message","text":"Hi","seconds":900,"buzz":true}"""))
        assertEquals(PhoneCommand.Say("1", "Hi"), parse("""{"id":"1","command":"say","text":"Hi"}"""))
        assertEquals(PhoneCommand.Alert("1", sound = true, buzz = true), parse("""{"id":"1","command":"alert","how":"both"}"""))
        assertEquals(PhoneCommand.Flashlight("1", FlashlightChange.BLINK, 0), parse("""{"id":"1","command":"flashlight","action":"blink","backAfter":0}"""))
        assertEquals(PhoneCommand.Camera("1", null, 30), parse("""{"id":"1","command":"camera","to":"other","backAfter":30}"""))
        assertEquals(PhoneCommand.Zoom("1", 0.5f, 600), parse("""{"id":"1","command":"zoom","zoom":0.5,"backAfter":9000}"""))
        assertEquals(PhoneCommand.Microphone("1", null, 10), parse("""{"id":"1","command":"microphone","action":"toggle","backAfter":10}"""))
        assertEquals(PhoneCommand.Cover("1", StreamCover.None), parse("""{"id":"1","command":"cover","show":"camera"}"""))
        assertEquals(PhoneCommand.SecondCamera("1", SecondCameraChange.SWAP), parse("""{"id":"1","command":"second_camera","action":"swap"}"""))
    }

    @Test
    fun `leaves out what it does not know`() {
        for (json in listOf(
            """{"command":"say","text":"no id"}""",
            """{"id":"1","command":"say","text":" "}""",
            """{"id":"1","command":"microphone","action":"louder"}""",
            """{"id":"1","command":"cover","show":"cat"}""",
            """{"id":"1","command":"zoom","zoom":-1}""",
            """{"id":"1","command":"teleport"}""",
        )) assertNull(json, parse(json))
    }
}
