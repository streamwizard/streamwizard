package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.media.camera.PipControl
import com.streamwizard.irl.overlay.OverlayPrefs
import com.streamwizard.irl.overlay.OverlayScene
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.streamwizard.irl.media.camera.AntiFlicker
import com.streamwizard.irl.media.camera.CameraControl
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.LensOption
import com.streamwizard.irl.media.camera.NoiseReduction
import com.streamwizard.irl.media.camera.WhiteBalance
import com.streamwizard.irl.media.camera.VolumeKeyAction
import com.streamwizard.irl.media.camera.resolveStartLens
import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.media.audio.MicDelaySettings
import com.streamwizard.irl.media.audio.MicDevice
import com.streamwizard.irl.media.audio.delayMsFor
import com.streamwizard.irl.media.audio.parseMicDelayMs
import com.streamwizard.irl.net.IngestRegion
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.KeysResult
import com.streamwizard.irl.net.RegionsResult
import com.streamwizard.irl.net.WhenAlone
import com.streamwizard.irl.settings.AudioBitrate
import com.streamwizard.irl.settings.AudioBitrateStore
import com.streamwizard.irl.settings.InMemoryAudioBitrate
import com.streamwizard.irl.settings.InMemoryIngestRegions
import com.streamwizard.irl.settings.IngestRegionStore
import com.streamwizard.irl.settings.MaxVideoBitrate
import com.streamwizard.irl.settings.VideoDevice
import com.streamwizard.irl.settings.VideoFormat
import com.streamwizard.irl.settings.VideoOptionSupport
import com.streamwizard.irl.settings.videoOptionSupport
import com.streamwizard.irl.settings.LiveViewPrefs
import com.streamwizard.irl.settings.LiveViewSettings
import com.streamwizard.irl.settings.RecordingSettings
import com.streamwizard.irl.settings.ScreenSettings
import com.streamwizard.irl.settings.BadSettingsFile
import com.streamwizard.irl.settings.SettingsBackup
import com.streamwizard.irl.settings.SettingsBackupFile
import com.streamwizard.irl.settings.regionOptions
import com.streamwizard.irl.stream.StreamController
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.resetMicProcessing
import com.streamwizard.irl.stream.setMicGainDb
import com.streamwizard.irl.stream.setNoiseReduction
import com.streamwizard.irl.ui.streamRunning
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The settings screen (SWIRL-298). The settings call the same code as the stream test
 * screen ([com.streamwizard.irl.ui.screens.StreamTestViewModel]) where one exists.
 */
class SettingsViewModel(
    private val controller: StreamController,
    activeMic: Flow<MicDevice?> = emptyFlow(),
    private val micDelays: MicDelaySettings? = null,
    /** This phone's encoders and back camera (SWIRL-117), read once off the main thread; null: grey nothing out. */
    videoDevice: () -> VideoDevice? = { null },
    private val audioBitrate: AudioBitrateStore = InMemoryAudioBitrate(),
    private val screen: ScreenSettings? = null,
    private val regions: IngestRegionStore = InMemoryIngestRegions(),
    /** `LiveSessionApi.listRegions` in the app. */
    private val loadRegions: suspend () -> RegionsResult = { RegionsResult.Failure },
    /** The stream pipeline's camera (SWIRL-311): start lens, stabilisation, orientation lock (SWIRL-310). */
    private val camera: CameraControl? = null,
    /** Reads the phone's lenses; runs once, off the main thread (the caller's dispatcher). */
    loadLenses: suspend () -> List<LensOption> = { emptyList() },
    /** Lenses already read (from the live view): the Lens row shows on the first frame, not after [loadLenses] (SWIRL-398). */
    knownLenses: List<LensOption> = emptyList(),
    private val liveView: LiveViewPrefs = LiveViewPrefs.inMemory(),
    /** `LiveSessionApi.keys` in the app: the account's ingest keys (SWIRL-400); the pick is saved in [regions]. */
    private val loadKeys: suspend () -> KeysResult = { KeysResult.Failure },
    private val recording: RecordingSettings? = null,
    /** Picture-in-picture (SWIRL-347): a reset turns it off in memory too. */
    private val pip: PipControl? = null,
    /** Web overlays (SWIRL-62) and `OverlayScenes.list` in the app. */
    overlays: OverlayPrefs = OverlayPrefs.inMemory(),
    loadScenes: suspend () -> List<OverlayScene> = { emptyList() },
    private val io: CoroutineDispatcher = Dispatchers.IO,
) : ViewModel() {

    /** The snackbar's notes (SWIRL-370), from every tab. */
    val messages = SettingsMessages()

    /** The Overlays tab (SWIRL-62). */
    val overlayEditor = OverlayEditor(overlays, loadScenes, viewModelScope, BuildConfig.OVERLAY_URL, BuildConfig.DEBUG, messages)

    private val form = MutableStateFlow(
        SettingsState(
            linkLimits = controller.linkLimits,
            audioBitrateKbps = audioBitrate.loadKbps(),
            keepScreenOn = screen?.keepScreenOn ?: true,
            recordOnPhone = recording?.recordOnPhone ?: false,
            micChoice = controller.micChoices.choice,
            streamDelayMs = regions.loadStreamDelayMs(),
            autoGrow = regions.loadAutoGrow(),
            keyId = regions.loadKeyId(),
            lenses = knownLenses,
        ),
    )
    private var regionsJob: Job? = null
    private var keysJob: Job? = null

    private val device = MutableStateFlow<VideoDevice?>(null)

    /** The camera the next stream starts on (SWIRL-302: 60 fps is offered per camera). */
    private val startCameraId = combine(form.map { it.lenses }.distinctUntilChanged(), camera?.state ?: flowOf(CameraUiState())) { lenses, c ->
        resolveStartLens(lenses, c.startLensKey)?.cameraId
    }.distinctUntilChanged()

    // Only a format, device or start camera change reruns the check, not every controller emission while live.
    private val support = combine(controller.state.map { it.videoFormat }.distinctUntilChanged(), device, startCameraId) { vf, d, id ->
        // Phone not read yet (or unreadable): no camera or encoder checks, the 60 fps gate still holds.
        videoOptionSupport(vf, d?.encoders.orEmpty(), d?.capsFor(id))
    }

    val state: StateFlow<SettingsState> = combine(form, controller.state, support, camera?.state ?: flowOf(CameraUiState()), liveView.state) { f, s, vs, c, lv ->
        f.copy(
            maxBitrateKbps = s.maxBitrateKbps, streamRunning = streamRunning(s), noiseReduction = s.micProcessing.noiseReduction, liveView = lv,
            videoFormat = s.videoFormat,
            videoSupport = vs,
            startLens = resolveStartLens(f.lenses, c.startLensKey),
            stabilisation = c.processing.electronicStabilization || c.processing.opticalStabilization,
            orientationLock = c.orientationLock,
            camera = c,
        )
    }.stateIn(
        viewModelScope,
        SharingStarted.Eagerly,
        form.value.copy(
            liveView = liveView.state.value,
            startLens = resolveStartLens(form.value.lenses, (camera?.state?.value ?: CameraUiState()).startLensKey),
        ),
    )

    init {
        viewModelScope.launch { device.value = withContext(io) { videoDevice() } }
        viewModelScope.launch { form.update { it.copy(lenses = runCatching { loadLenses() }.getOrDefault(emptyList())) } }
        viewModelScope.launch {
            activeMic.collect { mic ->
                // Only a different device reloads: a repeat emission must not wipe the text being typed.
                val changed = mic?.key != form.value.mic?.key
                form.update { it.copy(mic = mic) }
                if (changed) reloadMicDelay()
            }
        }
    }

    /**
     * The screen resumed: another screen (stream test, live view) may have changed the limits, the
     * delay or the mic choice. [phone]: what the phone offers now, read by the screen (it has the Context).
     */
    fun refresh(phone: PhoneFacts? = null) {
        form.update { f ->
            val p = phone ?: PhoneFacts(f.micOptions, f.ethernetAvailable)
            f.copy(linkLimits = controller.linkLimits, micOptions = p.micOptions, ethernetAvailable = p.ethernetAvailable)
        }
        reloadMicDelay()
        reloadSwitches()
        reloadRegions()
        reloadKeys()
    }

    /** Saved by the camera; the state follows from its flow. */
    fun setOrientationLock(lock: Boolean) {
        camera?.setOrientationLock(lock)
    }

    fun setKeepScreenOn(on: Boolean) {
        screen?.keepScreenOn = on
        form.update { it.copy(keepScreenOn = on) }
    }

    fun setRecordOnPhone(on: Boolean) {
        recording?.recordOnPhone = on
        form.update { it.copy(recordOnPhone = on) }
    }

    /** Saved at once; the next session create uses it. */
    fun setRegion(id: String?) {
        regions.saveRegion(id)
        form.update { it.copy(regionId = id) }
    }

    /** Saved at once; asked for from the next stream start. Not while live: the delay cannot change mid-stream. */
    fun setStreamDelay(ms: Int) {
        if (state.value.streamRunning) return
        regions.saveStreamDelayMs(ms)
        form.update { it.copy(streamDelayMs = regions.loadStreamDelayMs()) }
    }

    /** Auto-grow delay (SWIRL-392): like the delay, saved at once, asked for from the next stream start, not while live. */
    fun setAutoGrow(on: Boolean) {
        if (state.value.streamRunning) return
        regions.saveAutoGrow(on)
        form.update { it.copy(autoGrow = regions.loadAutoGrow()) }
    }

    /** Saved at once (the id only); the next session create sends it (SWIRL-400). */
    fun setKeyId(id: String) {
        regions.saveKeyId(id)
        form.update { it.copy(keyId = id) }
    }

    /** On every resume: a key may have been made or removed on the website. A saved pick no longer in the list is dropped. */
    private fun reloadKeys() {
        keysJob?.cancel()
        keysJob = viewModelScope.launch {
            val r = loadKeys()
            if (r is KeysResult.Success && r.keys.none { it.id == regions.loadKeyId() }) regions.saveKeyId(null)
            form.update { it.copy(keys = r, keyId = regions.loadKeyId()) }
        }
    }

    /** Cached list first (a stream may have reset the choice to Auto), then the server's when it answers. */
    private fun reloadRegions() {
        showRegions(regions.loadCachedRegions())
        regionsJob?.cancel()
        // A list already shown stays "loaded" while it is fetched again on resume.
        form.update { if (it.regionStatus == RegionStatus.LOADED) it else it.copy(regionStatus = RegionStatus.LOADING) }
        regionsJob = viewModelScope.launch {
            val r = loadRegions() as? RegionsResult.Success
            form.update { it.copy(regionStatus = if (r == null) RegionStatus.OFFLINE else RegionStatus.LOADED) }
            if (r == null) return@launch
            showRegions(r.regions)
            // The shown list, so a saved region the server dropped keeps its label.
            regions.saveCachedRegions(form.value.regionOptions)
        }
    }

    private fun showRegions(list: List<IngestRegion>) {
        val id = regions.loadRegion()
        form.update { it.copy(regionId = id, regionOptions = regionOptions(list, id, regions.loadCachedRegions())) }
    }

    /** Saved, and applied at once while live (SWIRL-118). */
    fun setMaxBitrate(kbps: Int) = controller.setMaxBitrate(kbps)

    /** Saved; the next stream start uses it (SWIRL-117). */
    fun setVideoFormat(format: VideoFormat) = controller.setVideoFormat(format)

    fun setNoiseReduction(on: Boolean) = controller.setNoiseReduction(on)

    /** Saved at once; the microphone uses it from its next start (SWIRL-115). */
    fun setMicChoice(choice: MicChoice) {
        controller.micChoices.choice = choice
        form.update { it.copy(micChoice = choice) }
    }

    /** Saved; the microphone reads it at its next start (SWIRL-312), never live. */
    fun setAudioBitrate(kbps: Int) {
        audioBitrate.saveKbps(kbps)
        form.update { it.copy(audioBitrateKbps = audioBitrate.loadKbps()) }
    }

    fun setMicDelayText(text: String) = form.update { it.copy(micDelayText = text.filter(Char::isDigit).take(3)) }

    /** Saves the delay field for the shown external mic (0..500); a running stream applies it within a second. */
    fun saveMicDelay() {
        val f = form.value
        val key = f.mic?.key ?: return
        val ms = parseMicDelayMs(f.micDelayText) ?: return
        micDelays?.setDelayMs(key, ms) ?: return
        form.update { it.copy(micDelaySavedMs = ms, micDelayText = ms.toString()) }
    }

    /** A "Max share" slider moved; shown at once, sent by [applyLinkLimits] when the drag ends. */
    fun setLinkLimit(transport: LinkTransport, limit: Int) = form.update { it.copy(linkLimits = it.linkLimits.with(transport, limit)) }

    fun setKeepLinkLimit(on: Boolean) {
        form.update { it.copy(linkLimits = it.linkLimits.copy(whenAlone = if (on) WhenAlone.KEEP_LIMIT else WhenAlone.USE_FULLY)) }
        applyLinkLimits()
    }

    fun applyLinkLimits() = controller.setLinkLimits(form.value.linkLimits)

    fun setStartLens(lens: LensOption) {
        camera?.setStartLens(lens.key)
    }

    /** Optical applies at once, electronic at the next stream start. */
    fun setStabilisation(on: Boolean) {
        camera?.updateProcessing { it.copy(electronicStabilization = on, opticalStabilization = on) }
    }

    // Camera options that lived only on the debug screens before SWIRL-292; saved by the camera, applied at once.
    fun setWhiteBalance(wb: WhiteBalance) {
        camera?.setWhiteBalance(wb)
    }

    fun setAntiFlicker(flicker: AntiFlicker) {
        camera?.setAntiFlicker(flicker)
    }

    fun setInfinityFocus(on: Boolean) {
        camera?.setInfinityFocus(on)
    }

    fun setImageNoiseReduction(nr: NoiseReduction) {
        camera?.updateProcessing { it.copy(noiseReduction = nr) }
    }

    fun setMirrorFrontPreview(on: Boolean) {
        camera?.setMirrorFrontPreview(on)
    }

    fun setVolumeKeys(action: VolumeKeyAction) {
        camera?.setVolumeKeys(action)
    }

    fun setKeepZoomOnSwitch(on: Boolean) {
        camera?.setKeepZoomOnSwitch(on)
    }

    /** Saved at once; the live screen sees it at once (SWIRL-121). */
    fun updateLiveView(change: (LiveViewSettings) -> LiveViewSettings) = liveView.update(change)

    /** The settings as a file (SWIRL-127): only [SettingsBackup]'s fields, so no account, key, session or debug data. */
    fun exportSettings(): String {
        val s = state.value
        val c = s.camera
        return SettingsBackupFile.encode(
            SettingsBackup(
                maxBitrateKbps = s.maxBitrateKbps,
                resolution = s.videoFormat.resolution,
                frameRate = s.videoFormat.frameRate,
                codec = s.videoFormat.codec,
                audioBitrateKbps = s.audioBitrateKbps,
                micGainDb = controller.state.value.micProcessing.gainDb,
                noiseReduction = s.noiseReduction,
                micChoice = controller.micChoices.choice,
                micDelaysMs = micDelays?.all(),
                linkLimits = s.linkLimits,
                region = s.regionId ?: SettingsBackupFile.AUTO,
                streamDelayMs = s.streamDelayMs,
                autoGrowDelay = s.autoGrow,
                startLens = c.startLensKey,
                electronicStabilisation = c.processing.electronicStabilization,
                opticalStabilisation = c.processing.opticalStabilization,
                imageNoiseReduction = c.processing.noiseReduction,
                whiteBalance = c.whiteBalance,
                antiFlicker = c.antiFlicker,
                infinityFocus = c.infinityFocus,
                mirrorFrontPreview = c.mirrorFrontPreview,
                volumeKeys = c.volumeKeys,
                keepZoomOnSwitch = c.keepZoomOnSwitch,
                orientationLock = c.orientationLock,
                keepScreenOn = s.keepScreenOn,
                framingGuides = s.liveView.framingGuides,
                touchLockWhileLive = s.liveView.touchLockWhileLive,
                fahrenheit = s.liveView.fahrenheit,
                hideControlsAfterS = s.liveView.hideControlsAfterS,
            ),
        )
    }

    /**
     * Applies a settings file (SWIRL-127) through the same setters as the screen, so each is saved
     * and the running parts follow. The whole file is checked first: a bad file changes nothing.
     * Refused unless the stream is idle (the mic choice waits for Stop). Returns the message to show.
     */
    fun importSettings(text: String): String {
        // Not while a session is fetched or ready either: a start would use half-imported settings.
        if (controller.state.value.phase != StreamPhase.IDLE) return "Stop the stream first, then import."
        val b = try {
            SettingsBackupFile.decode(text, form.value.linkLimits)
        } catch (e: BadSettingsFile) {
            return e.message ?: SettingsBackupFile.NOT_OURS
        }
        b.maxBitrateKbps?.let(controller::setMaxBitrate)
        val vf = controller.state.value.videoFormat
        controller.setVideoFormat(VideoFormat(b.resolution ?: vf.resolution, b.frameRate ?: vf.frameRate, b.codec ?: vf.codec))
        b.audioBitrateKbps?.let(::setAudioBitrate)
        b.micGainDb?.let(controller::setMicGainDb)
        b.noiseReduction?.let(controller::setNoiseReduction)
        b.micChoice?.let { controller.micChoices.choice = it }
        if (b.micDelaysMs != null && micDelays != null) {
            // The same delays as the file: a mic the file does not list goes back to 0.
            (micDelays.all().keys - b.micDelaysMs.keys).forEach { micDelays.setDelayMs(it, 0) }
            b.micDelaysMs.forEach { (key, ms) -> micDelays.setDelayMs(key, ms) }
        }
        b.linkLimits?.let { limits ->
            form.update { it.copy(linkLimits = limits) }
            applyLinkLimits()
        }
        b.region?.let { setRegion(it.takeUnless { id -> id == SettingsBackupFile.AUTO }) }
        b.streamDelayMs?.let(regions::saveStreamDelayMs)
        b.autoGrowDelay?.let(regions::saveAutoGrow)
        camera?.let { importCamera(it, b) }
        b.keepScreenOn?.let(::setKeepScreenOn)
        liveView.update { lv ->
            // copy: settings the file does not carry (the chat switch) stay as they are.
            lv.copy(
                framingGuides = b.framingGuides ?: lv.framingGuides, touchLockWhileLive = b.touchLockWhileLive ?: lv.touchLockWhileLive, fahrenheit = b.fahrenheit ?: lv.fahrenheit,
                hideControlsAfterS = b.hideControlsAfterS ?: lv.hideControlsAfterS,
            )
        }
        form.update { it.copy(resetDone = false) }
        reloadSwitches()
        reloadMicDelay()
        return "Settings imported."
    }

    private fun importCamera(cam: CameraControl, b: SettingsBackup) {
        b.startLens?.let(cam::setStartLens)
        cam.updateProcessing { p ->
            p.copy(
                electronicStabilization = b.electronicStabilisation ?: p.electronicStabilization,
                opticalStabilization = b.opticalStabilisation ?: p.opticalStabilization,
                noiseReduction = b.imageNoiseReduction ?: p.noiseReduction,
            )
        }
        b.whiteBalance?.let(cam::setWhiteBalance)
        b.antiFlicker?.let(cam::setAntiFlicker)
        b.infinityFocus?.let(cam::setInfinityFocus)
        b.mirrorFrontPreview?.let(cam::setMirrorFrontPreview)
        b.volumeKeys?.let(cam::setVolumeKeys)
        b.keepZoomOnSwitch?.let(cam::setKeepZoomOnSwitch)
        b.orientationLock?.let(cam::setOrientationLock)
    }

    /**
     * Reset settings: [clearSaved] (`Diagnostics.resetSettings`) clears the saved files, then the
     * controller's in-memory values go to the defaults too, so the screen shows no stale values.
     * Both run here, not in the UI scope, and are not cancelled halfway: a cancel between the two
     * would leave the old values in memory and save them back on the next change.
     */
    fun resetSettings(clearSaved: suspend () -> Unit) {
        // A fetch finishing after the clear would write the cache back.
        regionsJob?.cancel()
        viewModelScope.launch {
            withContext(NonCancellable) {
                clearSaved()
                // The camera keeps its settings in memory and would save the old ones back.
                camera?.resetSaved()
                pip?.resetSaved()
                controller.setMaxBitrate(MaxVideoBitrate.DEFAULT_KBPS)
                controller.setVideoFormat(VideoFormat())
                controller.resetMicProcessing()
                // Diagnostics.resetSettings does not clear the mic choice file.
                controller.micChoices.choice = MicChoice.AUTO
                audioBitrate.saveKbps(AudioBitrate.DEFAULT_KBPS)
                form.update { it.copy(linkLimits = LinkLimits(), audioBitrateKbps = AudioBitrate.DEFAULT_KBPS, resetDone = true) }
                applyLinkLimits()
                liveView.update { LiveViewSettings() }
                reloadMicDelay()
                reloadSwitches()
                showRegions(form.value.regionOptions)
                // The fetch was cancelled above: no "Loading" left behind; the next resume fetches again.
                form.update { if (it.regionStatus == RegionStatus.LOADING) it.copy(regionStatus = RegionStatus.LOADED) else it }
            }
        }
    }

    private fun reloadSwitches() = form.update {
        it.copy(
            keepScreenOn = screen?.keepScreenOn ?: true,
            recordOnPhone = recording?.recordOnPhone ?: false,
            micChoice = controller.micChoices.choice,
            streamDelayMs = regions.loadStreamDelayMs(),
            autoGrow = regions.loadAutoGrow(),
            keyId = regions.loadKeyId(),
        )
    }

    private fun reloadMicDelay() {
        val ms = micDelays?.delayMsFor(form.value.mic) ?: 0
        form.update { it.copy(micDelaySavedMs = ms, micDelayText = ms.toString()) }
    }
}
