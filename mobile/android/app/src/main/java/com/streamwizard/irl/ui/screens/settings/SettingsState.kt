package com.streamwizard.irl.ui.screens.settings

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.media.audio.MicDevice
import com.streamwizard.irl.media.audio.availableMicChoices
import com.streamwizard.irl.media.camera.CameraUiState
import com.streamwizard.irl.media.camera.LensOption
import com.streamwizard.irl.net.KeysResult
import com.streamwizard.irl.net.IngestRegion
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.settings.AudioBitrate
import com.streamwizard.irl.settings.LiveViewSettings
import com.streamwizard.irl.settings.MaxVideoBitrate
import com.streamwizard.irl.settings.StreamDelay
import com.streamwizard.irl.settings.VideoFormat
import com.streamwizard.irl.settings.VideoOptionSupport
import com.streamwizard.irl.stream.StreamController

data class SettingsState(
    /** The streamer's maximum video bitrate (SWIRL-118), from [StreamController]. */
    val maxBitrateKbps: Int = MaxVideoBitrate.DEFAULT_KBPS,
    /** The streamer's video format (SWIRL-117), from [StreamController]; used from the next stream start. */
    val videoFormat: VideoFormat = VideoFormat(),
    /** Which video choices this phone can do with the other two (all, until the phone is read). */
    val videoSupport: VideoOptionSupport = VideoOptionSupport(),
    /** AAC bitrate (SWIRL-312), used from the next stream start. */
    val audioBitrateKbps: Int = AudioBitrate.DEFAULT_KBPS,
    /** A stream is live or stopping: the mic choice waits for Stop. */
    val streamRunning: Boolean = false,
    /** Per-link limits (SWIRL-37) as shown; sent to the controller when a drag ends. */
    val linkLimits: LinkLimits = LinkLimits(),
    /** The microphone the delay is for (SWIRL-197, `activeMicFlow`); null if unknown. */
    val mic: MicDevice? = null,
    val micDelayText: String = "0",
    val micDelaySavedMs: Int = 0,
    /** Noise reduction (SWIRL-301), from [StreamController]. */
    val noiseReduction: Boolean = false,
    /** The saved ingest region (SWIRL-313); null is Auto. */
    val regionId: String? = null,
    /** The regions to pick from besides Auto: the server's list, or the cached one offline. */
    val regionOptions: List<IngestRegion> = emptyList(),
    /** Whether the server list is loading, came in, or could not be fetched (SWIRL-370). */
    val regionStatus: RegionStatus = RegionStatus.LOADING,
    /** The saved stream delay (SWIRL-374), asked for at the next stream start; locked while live. */
    val streamDelayMs: Int = StreamDelay.DEFAULT_MS,
    /** Auto-grow delay (SWIRL-392), off by default; asked for at the next stream start, locked while live. */
    val autoGrow: Boolean = false,
    /** Stream orientation lock (SWIRL-113), from the camera; saved by the camera. */
    val orientationLock: Boolean = false,
    /** Keep the screen on while a camera view is open (SWIRL-310); always on while live. */
    val keepScreenOn: Boolean = true,
    /** The phone's lenses (SWIRL-311), empty until read; [startLens] is the saved start camera among them. */
    val lenses: List<LensOption> = emptyList(),
    val startLens: LensOption? = null,
    /** Electronic or optical stabilisation on (SWIRL-311); the switch sets both. */
    val stabilisation: Boolean = false,
    /** The camera's saved choices (white balance, anti-flicker, zoom keys...), read from its state. */
    val camera: CameraUiState = CameraUiState(),
    /** Framing guides and touch lock (SWIRL-121), saved. */
    val liveView: LiveViewSettings = LiveViewSettings(),
    /** Record each live stream on the phone (SWIRL-122), saved; from the next stream start. */
    val recordOnPhone: Boolean = false,
    /** Reset settings finished (the "done" note on the Account tab). */
    val resetDone: Boolean = false,
    /** The account's ingest keys (SWIRL-400): ids and labels, never a key value; null while loading. */
    val keys: KeysResult? = null,
    /** The saved ingest key pick (an id), if any. */
    val keyId: String? = null,
    /** The saved mic choice (SWIRL-115) and the choices this phone offers; reread on resume. */
    val micChoice: MicChoice = MicChoice.AUTO,
    val micOptions: List<MicChoice> = MicChoice.entries,
    /** An Ethernet network is up now: the Network tab shows its slider (SWIRL-368). */
    val ethernetAvailable: Boolean = false,
)

/** The ingest server list: [OFFLINE] shows the cached list (or only Auto). */
enum class RegionStatus { LOADING, LOADED, OFFLINE }

/** What the phone offers, read by the settings screen on resume (it has the Context). */
data class PhoneFacts(val micOptions: List<MicChoice>, val ethernetAvailable: Boolean) {
    companion object {
        fun read(context: Context) = PhoneFacts(availableMicChoices(context), ethernetAvailable(context))
    }
}

/** A one-off look, no listener: the tab reads it again on every resume. Needs ACCESS_NETWORK_STATE. */
@Suppress("DEPRECATION") // allNetworks: the callback API would need a listener for one boolean.
private fun ethernetAvailable(context: Context): Boolean {
    val cm = context.getSystemService(ConnectivityManager::class.java) ?: return false
    return cm.allNetworks.any { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true }
}
