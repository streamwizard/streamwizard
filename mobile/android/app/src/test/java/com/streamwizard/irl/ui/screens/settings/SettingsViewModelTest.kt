package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.media.camera.PipAvailability
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.media.camera.PipPair
import com.streamwizard.irl.media.camera.PipPort
import com.streamwizard.irl.media.camera.PipSettings
import com.streamwizard.irl.media.camera.PipSettingsStore
import com.streamwizard.irl.media.gl.PipLayout
import com.streamwizard.irl.media.audio.MicProcessingSettings
import com.streamwizard.irl.stream.setMicGainDb
import android.media.AudioDeviceInfo
import com.streamwizard.irl.media.audio.InMemoryMicDelaySettings
import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.media.audio.MicDevice
import com.streamwizard.irl.media.camera.CameraFixtures
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.camera.FpsRange
import com.streamwizard.irl.settings.VideoDevice
import com.streamwizard.irl.media.camera.AntiFlicker
import com.streamwizard.irl.media.camera.CameraSettings
import com.streamwizard.irl.media.camera.NoiseReduction
import com.streamwizard.irl.media.camera.VolumeKeyAction
import com.streamwizard.irl.media.camera.WhiteBalance
import com.streamwizard.irl.media.camera.CameraSwitcher
import com.streamwizard.irl.media.camera.FakeCameraPort
import com.streamwizard.irl.media.camera.InMemoryCameraSettings
import com.streamwizard.irl.media.camera.ProcessingSettings
import com.streamwizard.irl.net.FakeNetworkSource
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.LinkManager
import com.streamwizard.irl.net.IngestRegion
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.RegionsResult
import com.streamwizard.irl.settings.InMemoryIngestRegions
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.WhenAlone
import com.streamwizard.irl.settings.InMemoryStreamSettings
import com.streamwizard.irl.settings.MaxVideoBitrate
import com.streamwizard.irl.settings.StreamDelay
import com.streamwizard.irl.settings.VideoFormat
import com.streamwizard.irl.settings.VideoFrameRate
import com.streamwizard.irl.settings.VideoResolution
import com.streamwizard.irl.media.encoder.CodecPreference
import com.streamwizard.irl.settings.LiveViewPrefs
import com.streamwizard.irl.settings.LiveViewSettings
import com.streamwizard.irl.settings.RecordingSettings
import com.streamwizard.irl.settings.ScreenSettings
import com.streamwizard.irl.stream.FakeCameraAvailability
import com.streamwizard.irl.stream.FakeForeground
import com.streamwizard.irl.stream.FakePipeline
import com.streamwizard.irl.stream.FakeSessionApi
import com.streamwizard.irl.stream.QueueExecutor
import com.streamwizard.irl.stream.StreamController
import kotlin.coroutines.EmptyCoroutineContext
import com.streamwizard.irl.stream.StreamPhase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import com.streamwizard.irl.settings.AudioBitrate
import com.streamwizard.irl.settings.InMemoryAudioBitrate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SettingsViewModelTest {
    private val settings = InMemoryStreamSettings()
    private val delays = InMemoryMicDelaySettings()
    private val audioBitrate = InMemoryAudioBitrate()
    private val usbMic = MicDevice(AudioDeviceInfo.TYPE_USB_HEADSET, "Arctis")
    private val liveView = LiveViewPrefs.inMemory()
    private val links = LinkManager(FakeNetworkSource(), executor = { it.run() }, log = {})
    private lateinit var controller: StreamController
    private val screen = object : ScreenSettings { override var keepScreenOn = true }
    private val recording = object : RecordingSettings { override var recordOnPhone = false }
    private val cameraSettings = InMemoryCameraSettings()

    /** The real switcher on a direct executor; the pipeline has not read the cameras yet (settings opened first). */
    private val camera = CameraSwitcher(FakeCameraPort(), cameraSettings, { it.run() }, 36)

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() = Dispatchers.resetMain()

    private fun TestScope.vm(mic: MicDevice? = usbMic, device: VideoDevice? = null) = vm(MutableStateFlow(mic), device)

    private fun TestScope.vm(mic: Flow<MicDevice?>, device: VideoDevice? = null) = SettingsViewModel(
        StreamController(
            pipeline = FakePipeline(),
            api = FakeSessionApi(),
            foreground = FakeForeground(),
            scope = backgroundScope,
            control = QueueExecutor(),
            newUplink = { ProtocolUplink(it, FakeSenderNative(), EmptyCoroutineContext, log = {}) },
            log = {},
            settings = settings,
            cameraAvailability = FakeCameraAvailability(),
            links = links,
        ).also { controller = it },
        activeMic = mic,
        micDelays = delays,
        videoDevice = { device },
        audioBitrate = audioBitrate,
        screen = screen,
        regions = regions,
        loadRegions = { regionsAnswer },
        camera = camera,
        loadLenses = { s24Lenses },
        liveView = liveView,
        recording = recording,
        pip = pip,
    )

    private val pipStore = object : PipSettingsStore {
        var saved = PipSettings()
        override fun load() = saved
        override fun save(settings: PipSettings) {
            saved = settings
        }
    }
    private val pip = PipControl(pipStore, { it.run() }, { PipAvailability(PipPair("0", "1"), null) }).also {
        it.port = object : PipPort {
            override fun prepareMain(pair: PipPair) = Unit
            override fun applyPip(on: Boolean) = Unit
            override fun applyLayout(layout: PipLayout) = Unit        }
    }

    private val regions = InMemoryIngestRegions()
    private var regionsAnswer: RegionsResult = RegionsResult.Failure
    private val eu = IngestRegion("eu-west", "EU West")
    private val us = IngestRegion("us-east", "US East")

    @Test
    fun `ingest server shows the server list, caches it and saves the choice`() = runTest {
        regionsAnswer = RegionsResult.Success(listOf(eu, us), "eu-west")
        val vm = vm()
        vm.refresh()
        assertEquals(listOf(eu, us), vm.state.value.regionOptions)
        assertEquals(null, vm.state.value.regionId)
        assertEquals(listOf(eu, us), regions.loadCachedRegions())
        vm.setRegion("us-east")
        assertEquals("us-east", regions.loadRegion())
        assertEquals("us-east", vm.state.value.regionId)
        vm.setRegion(null)
        assertEquals(null, regions.loadRegion())
    }

    @Test
    fun `stream delay loads, saves on the grid and shows the saved value`() = runTest {
        regions.saveStreamDelayMs(5_000)
        val vm = vm()
        assertEquals(5_000, vm.state.value.streamDelayMs)
        vm.setStreamDelay(7_549)
        assertEquals(7_500, regions.loadStreamDelayMs())
        assertEquals(7_500, vm.state.value.streamDelayMs)
        vm.setStreamDelay(StreamDelay.Preset.HOME.ms)
        assertEquals(1_000, regions.loadStreamDelayMs())
    }

    @Test
    fun `auto-grow delay is off by default and saves`() = runTest {
        val vm = vm()
        assertFalse(vm.state.value.autoGrow)
        vm.setAutoGrow(true)
        assertTrue(regions.loadAutoGrow())
        assertTrue(vm.state.value.autoGrow)
    }

    @Test
    fun `ingest server falls back to the cached list and keeps a saved id the server dropped`() = runTest {
        regions.saveCachedRegions(listOf(eu, us))
        regions.saveRegion("us-east")
        val vm = vm()
        vm.refresh()
        assertEquals(listOf(eu, us), vm.state.value.regionOptions)
        assertEquals("us-east", vm.state.value.regionId)
        regionsAnswer = RegionsResult.Success(listOf(eu), null)
        vm.refresh()
        // Not in the server's list any more: still shown, with the cached label.
        assertEquals(listOf(eu, us), vm.state.value.regionOptions)
        regions.saveCachedRegions(emptyList())
        regionsAnswer = RegionsResult.Success(emptyList(), null)
        vm.refresh()
        assertEquals(listOf(IngestRegion("us-east", "us-east")), vm.state.value.regionOptions)
    }

    @Test
    fun `mic delay loads for the mic in use, filters the field and saves for that mic`() = runTest {
        delays.setDelayMs(usbMic.key!!, 120)
        val vm = vm()
        assertEquals("120", vm.state.value.micDelayText)
        vm.setMicDelayText("2a5x07")
        assertEquals("250", vm.state.value.micDelayText)
        vm.saveMicDelay()
        assertEquals(250, delays.delayMs(usbMic.key!!))
        assertEquals(250, vm.state.value.micDelaySavedMs)
    }

    @Test
    fun `the phone mic has no delay to save`() = runTest {
        val vm = vm(mic = MicDevice(AudioDeviceInfo.TYPE_BUILTIN_MIC, "phone"))
        vm.setMicDelayText("100")
        vm.saveMicDelay()
        assertEquals(0, vm.state.value.micDelaySavedMs)
    }

    @Test
    fun `link limits are clamped and saved when applied`() = runTest {
        val vm = vm()
        vm.setLinkLimit(LinkTransport.CELLULAR, 140)
        vm.setLinkLimit(LinkTransport.WIFI, 40)
        assertEquals(LinkLimits.MAX, vm.state.value.linkLimits.limit(LinkTransport.CELLULAR))
        vm.applyLinkLimits()
        assertEquals(40, settings.loadLinkLimits()!!.limit(LinkTransport.WIFI))
        vm.setKeepLinkLimit(true)
        assertEquals(WhenAlone.KEEP_LIMIT, settings.loadLinkLimits()!!.whenAlone)
    }

    @Test
    fun `after a reset the screen shows the defaults, not the values in memory`() = runTest {
        val vm = vm()
        vm.setMaxBitrate(MaxVideoBitrate.STEPS_KBPS.first { it != MaxVideoBitrate.DEFAULT_KBPS })
        vm.setLinkLimit(LinkTransport.WIFI, 30)
        vm.setVideoFormat(VideoFormat(VideoResolution.P720, VideoFrameRate.FPS60, CodecPreference.H264))
        vm.updateLiveView { LiveViewSettings(framingGuides = true, touchLockWhileLive = true, hideControlsAfterS = 5) }
        assertEquals(LiveViewSettings(true, true, hideControlsAfterS = 5), vm.state.value.liveView)
        vm.setMicDelayText("90")
        vm.saveMicDelay()
        vm.setNoiseReduction(true)
        controller.setMicGainDb(6f)
        vm.setAudioBitrate(160)
        assertEquals(160, vm.state.value.audioBitrateKbps)
        vm.setOrientationLock(true)
        vm.setKeepScreenOn(false)
        vm.setRegion("eu-west")
        pip.setEnabled(true)

        vm.resetSettings {
            delays.setDelayMs(usbMic.key!!, 0)
            screen.keepScreenOn = true // the cleared file reads as the default
            regions.saveRegion(null) // the cleared file has no region
        }
        advanceUntilIdle()

        val s = vm.state.value
        assertTrue(s.resetDone)
        assertEquals(MaxVideoBitrate.DEFAULT_KBPS, s.maxBitrateKbps)
        assertEquals(LinkLimits(), s.linkLimits)
        assertEquals(VideoFormat(), s.videoFormat)
        assertEquals(VideoFormat(), settings.loadVideoFormat())
        assertEquals(LiveViewSettings(), s.liveView)
        assertEquals(LiveViewSettings(), liveView.state.value)
        assertEquals("0", s.micDelayText)
        assertEquals(AudioBitrate.DEFAULT_KBPS, s.audioBitrateKbps)
        assertEquals(AudioBitrate.DEFAULT_KBPS, audioBitrate.loadKbps())
        assertFalse("the camera's in-memory lock is reset too", camera.state.value.orientationLock)
        assertFalse("and saved", cameraSettings.load().orientationLock)
        assertFalse(s.orientationLock)
        assertTrue(s.keepScreenOn)
        assertEquals(false, s.noiseReduction)
        assertEquals("gain and noise reduction are not saved back", MicProcessingSettings(), controller.micProcessingStore.load())
        assertNull("region back to Auto", s.regionId)
        assertFalse("PiP off in memory too (SWIRL-347)", pip.state.value.on)
        assertEquals(PipSettings(), pipStore.saved)
    }

    /** SWIRL-127: a settings file imported on a phone with the defaults gives the same settings. */
    @Test
    fun `an exported file imported after a reset gives the same settings`() = runTest {
        val vm = vm()
        vm.setMaxBitrate(3_000)
        vm.setLinkLimit(LinkTransport.CELLULAR, 40)
        vm.setKeepLinkLimit(true)
        vm.setVideoFormat(VideoFormat(VideoResolution.P720, VideoFrameRate.FPS30, CodecPreference.H264))
        vm.updateLiveView { LiveViewSettings(framingGuides = true, touchLockWhileLive = false, hideControlsAfterS = 0) }
        vm.setMicDelayText("90")
        vm.saveMicDelay()
        delays.setDelayMs("Bluetooth", 120)
        vm.setNoiseReduction(true)
        controller.setMicGainDb(6f)
        controller.micChoices.choice = MicChoice.WIRED_USB
        vm.setAudioBitrate(96)
        vm.setKeepScreenOn(false)
        vm.setRegion("eu-west")
        vm.setStreamDelay(7_500)
        vm.setAutoGrow(true)
        vm.setStartLens(s24Lenses.first { it.key == "back/tele/3" })
        vm.setWhiteBalance(WhiteBalance.INDOOR)
        vm.setOrientationLock(true)
        val before = vm.exportSettings()

        vm.resetSettings {
            delays.all().keys.forEach { delays.setDelayMs(it, 0) }
            delays.setDelayMs("other mic", 50) // on the new phone only: the import clears it
            screen.keepScreenOn = true
            regions.saveRegion(null)
            regions.saveStreamDelayMs(StreamDelay.DEFAULT_MS)
            regions.saveAutoGrow(false)
            controller.micChoices.choice = MicChoice.AUTO
        }
        advanceUntilIdle()
        assertTrue(before != vm.exportSettings())
        assertEquals(StreamDelay.DEFAULT_MS, vm.state.value.streamDelayMs)
        assertFalse(vm.state.value.autoGrow)

        assertEquals("Settings imported.", vm.importSettings(before))
        assertEquals(before, vm.exportSettings())
        assertTrue("auto-grow comes back (SWIRL-392)", regions.loadAutoGrow() && vm.state.value.autoGrow)
        assertEquals(mapOf(usbMic.key!! to 90, "Bluetooth" to 120), delays.all())
        assertEquals("90", vm.state.value.micDelayText)
        assertEquals(6f, controller.micProcessingStore.load().gainDb)
        assertEquals(WhiteBalance.INDOOR, cameraSettings.stored.whiteBalance)
        assertEquals("hide controls Off comes back (SWIRL-376)", 0, liveView.state.value.hideControlsAfterS)
    }

    @Test
    fun `a bad settings file changes nothing and says why`() = runTest {
        val vm = vm()
        val before = vm.exportSettings()
        val bad = before.replace("\"keepScreenOn\": true", "\"keepScreenOn\": \"yes\"").replace("6000", "2000")
        assertTrue(vm.importSettings(bad).contains("\"keepScreenOn\" is not valid"))
        assertEquals(before, vm.exportSettings())
        assertEquals("This is not a settings file.", vm.importSettings("{}"))
    }

    @Test
    fun `import waits for an idle stream, also while a session is fetched or ready`() = runTest {
        // Links null: the region ping is the plain UDP one, which a fake session answers at once.
        val api = FakeSessionApi()
        val c = StreamController(
            pipeline = FakePipeline(), api = api, foreground = FakeForeground(), scope = backgroundScope, control = QueueExecutor(),
            newUplink = { ProtocolUplink(it, FakeSenderNative(), EmptyCoroutineContext, log = {}) }, log = {},
            clockUs = { testScheduler.currentTime * 1_000 },
            settings = settings, cameraAvailability = FakeCameraAvailability(),
        )
        val vm = SettingsViewModel(c, screen = screen)
        val file = vm.exportSettings().replace("\"keepScreenOn\": true", "\"keepScreenOn\": false")
        c.getSession() // the fetch runs at the next runCurrent
        assertEquals(StreamPhase.GETTING_SESSION, c.state.value.phase)
        assertEquals("Stop the stream first, then import.", vm.importSettings(file))
        runCurrent()
        assertEquals(StreamPhase.READY, c.state.value.phase)
        assertEquals("Stop the stream first, then import.", vm.importSettings(file))
        assertTrue("nothing applied", screen.keepScreenOn)
    }

    @Test
    fun `orientation lock goes to the camera and the row follows the camera`() = runTest {
        val vm = vm()
        vm.setOrientationLock(true)
        assertTrue("saved by the camera", cameraSettings.load().orientationLock)
        assertTrue(vm.state.value.orientationLock)
        camera.setOrientationLock(false) // changed on the stream test screen
        assertFalse(vm.state.value.orientationLock)
    }

    @Test
    fun `keep screen on loads, saves and reloads on refresh`() = runTest {
        screen.keepScreenOn = false
        val vm = vm()
        assertFalse(vm.state.value.keepScreenOn)
        vm.setKeepScreenOn(true)
        assertTrue(screen.keepScreenOn)
        screen.keepScreenOn = false
        vm.refresh()
        assertFalse(vm.state.value.keepScreenOn)
    }

    @Test
    fun `record on the phone loads, saves and reloads after a reset`() = runTest {
        recording.recordOnPhone = true
        val vm = vm()
        assertTrue(vm.state.value.recordOnPhone)
        vm.setRecordOnPhone(false)
        assertFalse(recording.recordOnPhone)
        vm.setRecordOnPhone(true)
        vm.resetSettings { recording.recordOnPhone = false } // the cleared file reads as off
        advanceUntilIdle()
        assertFalse(vm.state.value.recordOnPhone)
    }


    @Test
    fun `the noise reduction switch is saved and shown`() = runTest {
        val vm = vm()
        assertEquals(false, vm.state.value.noiseReduction)
        vm.setNoiseReduction(true)
        assertEquals(true, vm.state.value.noiseReduction)
        assertEquals(true, controller.micProcessingStore.load().noiseReduction)
    }

    @Test
    fun `a repeat emission of the same mic keeps the text being typed`() = runTest {
        // activeMicFlow is a distinctUntilChanged combine, but a route and a guess can still repeat a device.
        val mic = MutableSharedFlow<MicDevice?>(replay = 1)
        mic.tryEmit(usbMic)
        val vm = vm(mic)
        vm.setMicDelayText("42")
        mic.emit(MicDevice(AudioDeviceInfo.TYPE_USB_HEADSET, "Arctis"))
        assertEquals("42", vm.state.value.micDelayText)
        val cable = MicDevice(AudioDeviceInfo.TYPE_WIRED_HEADSET, "Cable")
        delays.setDelayMs(cable.key!!, 70)
        mic.emit(cable)
        assertEquals("70", vm.state.value.micDelayText)
    }

    @Test
    fun `refresh shows limits and delay another screen changed`() = runTest {
        val vm = vm()
        controller.setLinkLimits(LinkLimits().with(LinkTransport.WIFI, 25)) // the stream test screen
        delays.setDelayMs(usbMic.key!!, 300)
        vm.refresh()
        assertEquals(25, vm.state.value.linkLimits.limit(LinkTransport.WIFI))
        assertEquals("300", vm.state.value.micDelayText)
        vm.setLinkLimit(LinkTransport.CELLULAR, 50)
        vm.applyLinkLimits()
        assertEquals("the other slider keeps the fresh value", 25, settings.loadLinkLimits()!!.limit(LinkTransport.WIFI))
    }

    @Test
    fun `mic choice is in the state, saved by the controller's store and reread on resume`() = runTest {
        val vm = vm()
        assertEquals(MicChoice.AUTO, vm.state.value.micChoice)
        vm.setMicChoice(MicChoice.WIRED_USB)
        assertEquals(MicChoice.WIRED_USB, controller.micChoices.choice)
        assertEquals(MicChoice.WIRED_USB, vm.state.value.micChoice)
        controller.micChoices.choice = MicChoice.BLUETOOTH // the live view's picker
        vm.refresh(PhoneFacts(listOf(MicChoice.AUTO, MicChoice.BLUETOOTH), ethernetAvailable = true))
        assertEquals(MicChoice.BLUETOOTH, vm.state.value.micChoice)
        assertEquals(listOf(MicChoice.AUTO, MicChoice.BLUETOOTH), vm.state.value.micOptions)
        assertTrue(vm.state.value.ethernetAvailable)
        vm.refresh()
        assertTrue("a refresh without facts keeps the last ones", vm.state.value.ethernetAvailable)
    }

    @Test
    fun `video format is saved through the controller and greyed out by what the phone can do`() = runTest {
        val vm = vm()
        assertTrue("no device checks before the phone is read", vm.state.value.videoSupport.supported(VideoResolution.P720))
        assertFalse("60 fps stays off (SWIRL-315)", vm.state.value.videoSupport.supported(VideoFrameRate.FPS60))
        vm.setVideoFormat(VideoFormat(codec = CodecPreference.HEVC))
        assertEquals(CodecPreference.HEVC, settings.loadVideoFormat().codec)
        assertEquals(CodecPreference.HEVC, vm.state.value.videoFormat.codec)
    }

    @Test
    fun `60 fps is offered by the start camera's ranges`() = runTest {
        val back = CameraFixtures.caps("0", Facing.BACK, fps = listOf(FpsRange(30, 30), FpsRange(60, 60)))
        val front = CameraFixtures.caps("1", Facing.FRONT, fps = listOf(FpsRange(15, 30), FpsRange(30, 30)))
        val vm = vm(device = VideoDevice(emptyList(), back, mapOf("0" to back, "1" to front)))
        vm.setStartLens(s24Lenses.first { it.key == "front/wide/1" })
        // The device is read on Dispatchers.IO: wait in real time for the front camera's check.
        withContext(Dispatchers.Default) { withTimeout(5_000) { vm.state.first { !it.videoSupport.offered(VideoFrameRate.FPS60) } } }
        vm.setStartLens(s24Lenses.first { it.key == "back/wide/1" })
        assertTrue("back main camera has [60,60]", vm.state.value.videoSupport.offered(VideoFrameRate.FPS60))
    }

    @Test
    fun `lens options are the phone's lenses and the choice saves the start camera`() = runTest {
        val vm = vm()
        assertEquals(s24Lenses, vm.state.value.lenses)
        assertEquals("back/wide/1", vm.state.value.startLens?.key) // nothing saved: back main camera
        vm.setStartLens(s24Lenses.first { it.key == "front/wide/1" })
        assertEquals("front/wide/1", cameraSettings.stored.startLensKey)
        assertEquals("front/wide/1", vm.state.value.startLens?.key)
    }

    @Test
    fun `the stabilisation switch sets electronic and optical together`() = runTest {
        camera.updateProcessing { it.copy(electronicStabilization = false, opticalStabilization = true) }
        val vm = vm()
        assertTrue("one of the two on shows as on", vm.state.value.stabilisation)
        vm.setStabilisation(false)
        assertFalse(cameraSettings.stored.processing.electronicStabilization || cameraSettings.stored.processing.opticalStabilization)
        assertFalse(vm.state.value.stabilisation)
        vm.setStabilisation(true)
        assertTrue(cameraSettings.stored.processing.electronicStabilization && cameraSettings.stored.processing.opticalStabilization)
        assertTrue(vm.state.value.stabilisation)
    }

    @Test
    fun `the camera options from the debug screens are saved by the camera and shown`() = runTest {
        val vm = vm()
        vm.setWhiteBalance(WhiteBalance.CLOUDY)
        vm.setAntiFlicker(AntiFlicker.HZ_50)
        vm.setImageNoiseReduction(NoiseReduction.OFF)
        vm.setMirrorFrontPreview(false)
        vm.setVolumeKeys(VolumeKeyAction.ZOOM)
        vm.setKeepZoomOnSwitch(true)
        val saved = cameraSettings.stored
        assertEquals(CameraSettings(mirrorFrontPreview = false, volumeKeys = VolumeKeyAction.ZOOM, keepZoomOnSwitch = true, whiteBalance = WhiteBalance.CLOUDY, antiFlicker = AntiFlicker.HZ_50, processing = ProcessingSettings(noiseReduction = NoiseReduction.OFF)), saved)
        val shown = vm.state.value.camera
        assertEquals(WhiteBalance.CLOUDY to AntiFlicker.HZ_50, shown.whiteBalance to shown.antiFlicker)
        assertTrue(shown.volumeKeys == VolumeKeyAction.ZOOM && shown.keepZoomOnSwitch && !shown.mirrorFrontPreview)
    }

    @Test
    fun `a reset puts the camera settings back to the defaults so the old start lens is not saved back`() = runTest {
        val vm = vm()
        vm.setStartLens(s24Lenses.first { it.key == "back/tele/3" })
        vm.setStabilisation(false)
        vm.resetSettings { cameraSettings.stored = CameraSettings() } // Diagnostics clears the prefs file
        advanceUntilIdle()
        assertEquals("back/wide/1", vm.state.value.startLens?.key)
        assertTrue(vm.state.value.stabilisation)
        camera.setVolumeKeys(VolumeKeyAction.ZOOM) // a later save starts from the cleared settings
        assertNull(cameraSettings.stored.startLensKey)
    }
}
