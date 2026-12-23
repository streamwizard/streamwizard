package com.streamwizard.irl.ui.screens.settings

import androidx.compose.runtime.Composable
import com.streamwizard.irl.media.camera.LensOption
import com.streamwizard.irl.media.encoder.CodecPreference
import com.streamwizard.irl.settings.MaxVideoBitrate
import com.streamwizard.irl.settings.VideoFormat
import com.streamwizard.irl.settings.VideoFrameRate
import com.streamwizard.irl.settings.VideoOptionSupport
import com.streamwizard.irl.settings.VideoResolution
import com.streamwizard.irl.stream.RecordingProblem
import com.streamwizard.irl.ui.screens.lensName
import java.util.Locale

/** The quality a new streamer picks (SWIRL-368): only the max video bitrate, one step each. */
internal enum class QualityPreset(val label: String, val kbps: Int) {
    LOW("Low", 3_000),
    MEDIUM("Medium", 6_000),
    HIGH("High", 8_000),
    ;

    companion object {
        /** The preset for a saved bitrate; null for the other steps ("Custom"). */
        fun of(kbps: Int): QualityPreset? = entries.firstOrNull { it.kbps == kbps }
    }
}

/** "Low 1.6 GB · Medium 3.0 GB · High 3.9 GB", with "Custom: 4 Mbit/s ..." first for another step. */
internal fun qualityText(kbps: Int, audioKbps: Int): String {
    val perHour = QualityPreset.entries.joinToString(" · ") {
        String.format(Locale.US, "%s %.1f GB", it.label, MaxVideoBitrate.gigabytesPerHour(it.kbps, audioKbps))
    }
    val custom = if (QualityPreset.of(kbps) == null) "Custom: ${MaxVideoBitrate.label(kbps)} (set under Advanced). " else ""
    return "${custom}Data per hour, at most: $perHour."
}

/** [base], then why each greyed-out option cannot be chosen (SWIRL-117). */
private fun <T : Enum<T>> hint(base: String?, options: List<T>, label: (T) -> String, support: VideoOptionSupport): String? =
    (listOfNotNull(base) + options.mapNotNull { o -> support.reason(o)?.let { "${label(o)}: $it" } }).joinToString(" ").ifEmpty { null }

/** The Video tab's top (SWIRL-368): quality, lens, stabilisation. The rest is under Advanced. */
@Composable
internal fun VideoTab(
    state: SettingsState,
    onMaxBitrate: (Int) -> Unit,
    onStartLens: (LensOption) -> Unit,
    onStabilisation: (Boolean) -> Unit,
) {
    SettingsGroup("Quality") {
        SettingsChoiceRow(
            "Quality",
            QualityPreset.entries,
            QualityPreset.of(state.maxBitrateKbps),
            { it?.label.orEmpty() },
            { it?.let { p -> onMaxBitrate(p.kbps) } },
            supporting = qualityText(state.maxBitrateKbps, state.audioBitrateKbps),
        )
    }
    SettingsGroup("Camera") {
        state.startLens?.let { start ->
            SettingsChoiceRow("Lens", state.lenses, start, ::lensName, onStartLens)
            SettingsDivider()
        }
        SettingsSwitchRow(
            "Stabilisation",
            state.stabilisation,
            onStabilisation,
            supporting = "Steadier picture while walking. Optical stabilisation starts at once, electronic at the next stream.",
        )
    }
}

/** Under Advanced on the Video tab: the exact bitrate and the picture format. */
@Composable
internal fun VideoAdvanced(state: SettingsState, onMaxBitrate: (Int) -> Unit, onVideoFormat: (VideoFormat) -> Unit) {
    val format = state.videoFormat
    val support = state.videoSupport
    SettingsGroup("Bitrate") {
        SettingsChoiceRow(
            "Max video bitrate",
            MaxVideoBitrate.STEPS_KBPS,
            state.maxBitrateKbps,
            MaxVideoBitrate::label,
            onMaxBitrate,
            supporting = MaxVideoBitrate.dataUseText(state.maxBitrateKbps, state.audioBitrateKbps).replaceFirstChar { it.uppercase() } + ".",
        )
    }
    SettingsGroup("Picture") {
        SettingsChoiceRow(
            "Resolution",
            VideoResolution.entries,
            format.resolution,
            { it.label },
            { onVideoFormat(format.copy(resolution = it)) },
            supporting = hint(null, VideoResolution.entries, { it.label }, support),
            enabled = support::supported,
            reason = support::reason,
        )
        SettingsDivider()
        // SWIRL-302: a rate the start camera does not have is hidden; a saved one still shows, greyed with its reason.
        val rates = VideoFrameRate.entries.filter { support.offered(it) || it == format.frameRate }
        SettingsChoiceRow(
            "Frame rate",
            rates,
            format.frameRate,
            { it.label },
            { onVideoFormat(format.copy(frameRate = it)) },
            supporting = hint(null, rates, { it.label }, support),
            enabled = support::supported,
            reason = support::reason,
        )
        SettingsDivider()
        SettingsChoiceRow(
            "Codec",
            CodecPreference.entries,
            format.codec,
            { it.label },
            { onVideoFormat(format.copy(codec = it)) },
            supporting = hint("HEVC needs less data for the same picture.", CodecPreference.entries, { it.label }, support),
            enabled = support::supported,
            reason = support::reason,
        )
    }
}

/** Under the Video tab's camera options (SWIRL-122); [problem]: what is wrong with the latest stream's recording. */
@Composable
internal fun RecordingGroup(recordOnPhone: Boolean, onRecordOnPhone: (Boolean) -> Unit, problem: RecordingProblem? = null) {
    SettingsGroup("Recording") {
        SettingsSwitchRow(
            "Record on the phone",
            recordOnPhone,
            onRecordOnPhone,
            supporting = "Saves each stream as MP4 in Movies/StreamWizard, in 10-minute parts, also while the connection drops. " +
                "Needs 10 minutes of free space plus 1 GB and stops when storage runs low." +
                problem?.takeIf { recordOnPhone }?.let { "\nLatest stream: ${it.title}. ${it.body}" }.orEmpty(),
        )
    }
}
