package com.streamwizard.irl.settings

import android.content.Context
import android.content.SharedPreferences
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.WhenAlone
import java.util.Locale

/**
 * The streamer's maximum video bitrate (SWIRL-118): the ceiling of every bitrate the encoder gets
 * (`net.EncoderBitrate`), changeable while live. Steps for 1080p30; 6 Mbit/s by default (the
 * ceiling before the setting existed, §4.7).
 */
object MaxVideoBitrate {
    val STEPS_KBPS = listOf(2_000, 3_000, 4_000, 6_000, 8_000)
    const val DEFAULT_KBPS = 6_000

    /** The highest step: what the native sender is told as its ceiling (see `BitrateLimits`). */
    val HIGHEST_KBPS: Int = STEPS_KBPS.last()

    /**
     * Media bytes on the wire per byte of frame payload: 1141 B of media in a 1200 B datagram
     * plus 28 B of IPv4/UDP header (§4.4), rounded up for small audio frames and retransmits.
     */
    const val WIRE_OVERHEAD = 1.08

    /** A stored value as a valid step: unknown or missing values give the default. */
    fun normalize(stored: Int?): Int = stored?.takeIf { it in STEPS_KBPS } ?: DEFAULT_KBPS

    /**
     * Data use for an hour at [videoKbps] plus [audioKbps] of audio (SWIRL-312), with [WIRE_OVERHEAD], in
     * decimal GB. An upper bound: bitrate control often sends less.
     */
    fun gigabytesPerHour(videoKbps: Int, audioKbps: Int = AudioBitrate.DEFAULT_KBPS): Double =
        (videoKbps + audioKbps) * WIRE_OVERHEAD * 1_000 * 3_600 / 8 / 1e9

    /** "6 Mbit/s", "2.5 Mbit/s". */
    fun label(kbps: Int): String =
        if (kbps % 1_000 == 0) "${kbps / 1_000} Mbit/s" else String.format(Locale.US, "%.1f Mbit/s", kbps / 1_000.0)

    /** "up to about 3.0 GB per hour" for the setting's hint. */
    fun dataUseText(kbps: Int, audioKbps: Int = AudioBitrate.DEFAULT_KBPS): String =
        String.format(Locale.US, "up to about %.1f GB per hour", gigabytesPerHour(kbps, audioKbps))
}

/**
 * Where the streamer's stream settings live on the phone (SWIRL-118). Not secrets: plain
 * app-private SharedPreferences ([SharedPreferencesStreamSettings]).
 */
interface StreamSettingsStore {
    /** The saved maximum video bitrate (kbit/s), or null when none was saved. */
    fun loadMaxBitrateKbps(): Int?

    fun saveMaxBitrateKbps(kbps: Int)

    /** The saved per-link limits (SWIRL-37), or null when none were saved. */
    fun loadLinkLimits(): LinkLimits?

    fun saveLinkLimits(limits: LinkLimits)

    /** The saved video format (SWIRL-117); the default for anything not saved or unknown. */
    fun loadVideoFormat(): VideoFormat

    fun saveVideoFormat(format: VideoFormat)
}

/**
 * Per-link limits as stored ints (SWIRL-37): one per [LinkTransport] (by name, not by the
 * per-session link id) and the [WhenAlone] choice.
 */
object LinkLimitsPrefs {
    const val KEY_WHEN_ALONE = "link_limit_when_alone"

    fun key(t: LinkTransport): String = "link_limit_${t.name.lowercase(Locale.US)}"

    fun toEntries(l: LinkLimits): Map<String, Int> =
        LinkTransport.entries.associate { key(it) to l.limit(it) } + (KEY_WHEN_ALONE to l.whenAlone.wireValue)

    /** From stored ints ([get] null: not stored); null when nothing was stored. Values are clamped. */
    fun fromEntries(get: (String) -> Int?): LinkLimits? {
        val whenAlone = get(KEY_WHEN_ALONE) ?: return null
        return LinkTransport.entries.fold(
            LinkLimits(whenAlone = WhenAlone.entries.firstOrNull { it.wireValue == whenAlone } ?: WhenAlone.USE_FULLY),
        ) { l, t -> l.with(t, get(key(t)) ?: LinkLimits.MAX) }
    }
}

/** Keeps the settings for the process only (tests, previews). */
class InMemoryStreamSettings(private var maxBitrateKbps: Int? = null) : StreamSettingsStore {
    private var linkLimits: LinkLimits? = null
    private var videoFormat = VideoFormat()

    override fun loadMaxBitrateKbps(): Int? = maxBitrateKbps

    override fun saveMaxBitrateKbps(kbps: Int) {
        maxBitrateKbps = kbps
    }

    override fun loadLinkLimits(): LinkLimits? = linkLimits

    override fun saveLinkLimits(limits: LinkLimits) {
        linkLimits = limits
    }

    override fun loadVideoFormat(): VideoFormat = videoFormat

    override fun saveVideoFormat(format: VideoFormat) {
        videoFormat = format
    }
}

/** App-private SharedPreferences file `stream_settings` (MODE_PRIVATE); writes are asynchronous. */
class SharedPreferencesStreamSettings(context: Context) : StreamSettingsStore {
    private val prefs = prefs(context)

    override fun loadMaxBitrateKbps(): Int? =
        if (prefs.contains(KEY_MAX_BITRATE)) prefs.getInt(KEY_MAX_BITRATE, MaxVideoBitrate.DEFAULT_KBPS) else null

    override fun saveMaxBitrateKbps(kbps: Int) {
        prefs.edit().putInt(KEY_MAX_BITRATE, kbps).apply()
    }

    override fun loadLinkLimits(): LinkLimits? =
        LinkLimitsPrefs.fromEntries { k -> if (prefs.contains(k)) prefs.getInt(k, 0) else null }

    override fun saveLinkLimits(limits: LinkLimits) {
        val e = prefs.edit()
        for ((k, v) in LinkLimitsPrefs.toEntries(limits)) e.putInt(k, v)
        e.apply()
    }

    override fun loadVideoFormat(): VideoFormat =
        VideoFormat.fromStored(prefs.getString(KEY_RESOLUTION, null), prefs.getString(KEY_FRAME_RATE, null), prefs.getString(KEY_CODEC, null))

    override fun saveVideoFormat(format: VideoFormat) {
        prefs.edit()
            .putString(KEY_RESOLUTION, format.resolution.name)
            .putString(KEY_FRAME_RATE, format.frameRate.name)
            .putString(KEY_CODEC, format.codec.name)
            .apply()
    }

    companion object {
        /** Reset settings (SWIRL-126) clears this file. */
        const val FILE = "stream_settings"

        /** The file, with pre-SWIRL-388 global values moved to their destination ([Destination.migrate]). */
        fun prefs(context: Context): SharedPreferences =
            context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE).also(Destination::migrate)

        private val KEY_MAX_BITRATE = Destination.CURRENT.key(Destination.MAX_BITRATE_KBPS)
        private const val KEY_RESOLUTION = "video_resolution"
        private const val KEY_FRAME_RATE = "video_frame_rate"
        private val KEY_CODEC = Destination.CURRENT.key(Destination.CODEC)
    }
}
