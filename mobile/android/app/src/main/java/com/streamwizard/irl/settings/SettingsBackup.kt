package com.streamwizard.irl.settings

import com.streamwizard.irl.media.audio.MicChoice
import com.streamwizard.irl.media.audio.MicDelaySettings
import com.streamwizard.irl.media.audio.MicGain
import com.streamwizard.irl.media.camera.AntiFlicker
import com.streamwizard.irl.media.camera.NoiseReduction
import com.streamwizard.irl.media.camera.VolumeKeyAction
import com.streamwizard.irl.media.camera.WhiteBalance
import com.streamwizard.irl.media.encoder.CodecPreference
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.WhenAlone
import java.io.InputStream
import java.util.Locale
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.floatOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * The streamer's setup for export/import (SWIRL-127): to move it to another phone or share it
 * with support. Only these fields, so never account tokens, stream keys, session data or the
 * debug ingest overrides. A null field was not in the file (an older app wrote it): import keeps
 * the current value.
 */
data class SettingsBackup(
    val maxBitrateKbps: Int? = null,
    val resolution: VideoResolution? = null,
    val frameRate: VideoFrameRate? = null,
    val codec: CodecPreference? = null,
    val audioBitrateKbps: Int? = null,
    val micGainDb: Float? = null,
    val noiseReduction: Boolean? = null,
    val micChoice: MicChoice? = null,
    /** Mic delay per external mic (SWIRL-197), by device key. */
    val micDelaysMs: Map<String, Int>? = null,
    val linkLimits: LinkLimits? = null,
    /** Saved ingest region id, or [SettingsBackupFile.AUTO]. */
    val region: String? = null,
    /** The stream delay asked for (SWIRL-374), in ms. */
    val streamDelayMs: Int? = null,
    /** Auto-grow delay (SWIRL-392). */
    val autoGrowDelay: Boolean? = null,
    /** Start camera's lens key ("back/wide/1"); a phone without that lens starts on its back main camera. */
    val startLens: String? = null,
    val electronicStabilisation: Boolean? = null,
    val opticalStabilisation: Boolean? = null,
    val imageNoiseReduction: NoiseReduction? = null,
    val whiteBalance: WhiteBalance? = null,
    val antiFlicker: AntiFlicker? = null,
    /** SWIRL-436. */
    val infinityFocus: Boolean? = null,
    val mirrorFrontPreview: Boolean? = null,
    val volumeKeys: VolumeKeyAction? = null,
    val keepZoomOnSwitch: Boolean? = null,
    val orientationLock: Boolean? = null,
    val keepScreenOn: Boolean? = null,
    val framingGuides: Boolean? = null,
    val touchLockWhileLive: Boolean? = null,
    val fahrenheit: Boolean? = null,
    /** Seconds; 0 is Off (SWIRL-376). */
    val hideControlsAfterS: Int? = null,
)

/** Why a file was not imported; the message is shown to the streamer as is. */
class BadSettingsFile(message: String) : Exception(message)

/**
 * The file format of [SettingsBackup]: one flat JSON object with [FORMAT] and [VERSION]. Import
 * is strict: unknown keys are ignored, but a known key with a wrong type or out of range rejects
 * the whole file, so nothing is half applied.
 */
object SettingsBackupFile {
    const val FORMAT = "streamwizard-live-settings"
    const val VERSION = 1
    const val FILE_NAME = "streamwizard-settings.json"
    const val MIME = "application/json"
    const val AUTO = "auto"
    const val NOT_OURS = "This is not a settings file."

    /** Far above a real file (about 1 KB); anything bigger is not ours. */
    const val MAX_BYTES = 64 * 1024
    private const val MAX_MIC_DELAYS = 32
    private val ID = Regex("[A-Za-z0-9/_.-]{1,64}")

    private val json = Json { prettyPrint = true }

    fun encode(b: SettingsBackup): String = json.encodeToString(
        JsonObject.serializer(),
        buildJsonObject {
            put("format", FORMAT)
            put("version", VERSION)
            b.maxBitrateKbps?.let { put("maxVideoBitrateKbps", it) }
            b.resolution?.let { put("videoResolution", it.name) }
            b.frameRate?.let { put("videoFrameRate", it.name) }
            b.codec?.let { put("videoCodec", it.name) }
            b.audioBitrateKbps?.let { put("audioBitrateKbps", it) }
            b.micGainDb?.let { put("micGainDb", it) }
            b.noiseReduction?.let { put("noiseReduction", it) }
            b.micChoice?.let { put("micChoice", it.name) }
            b.micDelaysMs?.let { d -> putJsonObject("micDelaysMs") { d.forEach { (k, v) -> put(k, v) } } }
            b.linkLimits?.let { l ->
                putJsonObject("linkMaxSharePercent") { LinkTransport.entries.forEach { put(transportKey(it), l.limit(it)) } }
                put("linkWhenAlone", l.whenAlone.name)
            }
            b.region?.let { put("ingestRegion", it) }
            b.streamDelayMs?.let { put("streamDelayMs", it) }
            b.autoGrowDelay?.let { put("autoGrowDelay", it) }
            b.startLens?.let { put("startCamera", it) }
            b.electronicStabilisation?.let { put("electronicStabilisation", it) }
            b.opticalStabilisation?.let { put("opticalStabilisation", it) }
            b.imageNoiseReduction?.let { put("imageNoiseReduction", it.key) }
            b.whiteBalance?.let { put("whiteBalance", it.key) }
            b.antiFlicker?.let { put("antiFlicker", it.key) }
            b.infinityFocus?.let { put("infinityFocus", it) }
            b.mirrorFrontPreview?.let { put("mirrorFrontCamera", it) }
            b.volumeKeys?.let { put("volumeKeys", it.key) }
            b.keepZoomOnSwitch?.let { put("keepZoomOnSwitch", it) }
            b.orientationLock?.let { put("orientationLock", it) }
            b.keepScreenOn?.let { put("keepScreenOn", it) }
            b.framingGuides?.let { put("framingGuides", it) }
            b.touchLockWhileLive?.let { put("touchLockWhileLive", it) }
            b.fahrenheit?.let { put("fahrenheit", it) }
            b.hideControlsAfterS?.let { put("hideControlsAfterS", it) }
        },
    )

    /**
     * Parses and checks a file; throws [BadSettingsFile] with a short message for the streamer.
     * [currentLinkLimits] fills the link shares the file does not have.
     */
    fun decode(text: String, currentLinkLimits: LinkLimits = LinkLimits()): SettingsBackup {
        val root = try {
            Json.parseToJsonElement(text) as? JsonObject
        } catch (e: SerializationException) {
            null
        } ?: throw BadSettingsFile(NOT_OURS)
        val format = (root["format"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val version = (root["version"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
        if (format != FORMAT || version == null || version < 1) throw BadSettingsFile(NOT_OURS)
        if (version > VERSION) throw BadSettingsFile("This file is from a newer app. Update the app first.")
        val f = Fields(root)
        return SettingsBackup(
            maxBitrateKbps = f.int("maxVideoBitrateKbps") { it in MaxVideoBitrate.STEPS_KBPS },
            resolution = f.enum("videoResolution", VideoResolution.entries) { it.name },
            // 60 fps is not offered yet (FPS60_ENABLED): a file cannot turn it on.
            frameRate = f.enum("videoFrameRate", VideoFrameRate.entries.filter { FPS60_ENABLED || it != VideoFrameRate.FPS60 }) { it.name },
            codec = f.enum("videoCodec", CodecPreference.entries) { it.name },
            audioBitrateKbps = f.int("audioBitrateKbps") { it in AudioBitrate.STEPS_KBPS },
            micGainDb = f.float("micGainDb") { it in MicGain.MIN_DB..MicGain.MAX_DB },
            noiseReduction = f.bool("noiseReduction"),
            micChoice = f.enum("micChoice", MicChoice.entries) { it.name },
            micDelaysMs = f.micDelays("micDelaysMs"),
            linkLimits = f.linkLimits(currentLinkLimits),
            region = f.string("ingestRegion") { it.matches(ID) },
            streamDelayMs = f.int("streamDelayMs") { it in StreamDelay.RANGE_MS && it % StreamDelay.STEP_MS == 0 },
            autoGrowDelay = f.bool("autoGrowDelay"),
            startLens = f.string("startCamera") { it.matches(ID) },
            electronicStabilisation = f.bool("electronicStabilisation"),
            opticalStabilisation = f.bool("opticalStabilisation"),
            imageNoiseReduction = f.enum("imageNoiseReduction", NoiseReduction.entries) { it.key },
            whiteBalance = f.enum("whiteBalance", WhiteBalance.entries) { it.key },
            antiFlicker = f.enum("antiFlicker", AntiFlicker.entries) { it.key },
            infinityFocus = f.bool("infinityFocus"),
            mirrorFrontPreview = f.bool("mirrorFrontCamera"),
            // Files from before SWIRL-435 hold the old switch.
            volumeKeys = f.enum("volumeKeys", VolumeKeyAction.entries) { it.key }
                ?: f.bool("volumeKeysZoom")?.let { if (it) VolumeKeyAction.ZOOM else VolumeKeyAction.OFF },
            keepZoomOnSwitch = f.bool("keepZoomOnSwitch"),
            orientationLock = f.bool("orientationLock"),
            keepScreenOn = f.bool("keepScreenOn"),
            framingGuides = f.bool("framingGuides"),
            touchLockWhileLive = f.bool("touchLockWhileLive"),
            fahrenheit = f.bool("fahrenheit"),
            hideControlsAfterS = f.int("hideControlsAfterS") { it in LiveViewSettings.HIDE_CONTROLS_CHOICES_S },
        )
    }

    /** The file's text, at most [MAX_BYTES]; a bigger file throws [BadSettingsFile]. */
    fun readLimited(input: InputStream): String {
        val bytes = input.readNBytesCompat(MAX_BYTES + 1)
        if (bytes.size > MAX_BYTES) throw BadSettingsFile("This file is too big for a settings file.")
        return bytes.toString(Charsets.UTF_8)
    }

    private fun transportKey(t: LinkTransport) = t.name.lowercase(Locale.US)

    /** `InputStream.readNBytes` is API 33; minSdk is 26. */
    private fun InputStream.readNBytesCompat(limit: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8 * 1024)
        while (out.size() < limit) {
            val n = read(buf, 0, minOf(buf.size, limit - out.size()))
            if (n < 0) break
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    /** Typed reads of [root]: null when a key is absent, [BadSettingsFile] when it is there but wrong. */
    private class Fields(private val root: JsonObject) {
        private fun bad(key: String): Nothing = throw BadSettingsFile("The value of \"$key\" is not valid. Nothing was changed.")

        private fun primitive(key: String, isString: Boolean): JsonPrimitive? {
            val e: JsonElement = root[key] ?: return null
            return (e as? JsonPrimitive)?.takeIf { it.isString == isString } ?: bad(key)
        }

        fun bool(key: String): Boolean? = primitive(key, isString = false)?.let { it.booleanOrNull ?: bad(key) }

        fun int(key: String, valid: (Int) -> Boolean): Int? =
            primitive(key, isString = false)?.let { p -> p.intOrNull?.takeIf(valid) ?: bad(key) }

        fun float(key: String, valid: (Float) -> Boolean): Float? =
            primitive(key, isString = false)?.let { p -> p.floatOrNull?.takeIf { it.isFinite() && valid(it) } ?: bad(key) }

        fun string(key: String, valid: (String) -> Boolean): String? =
            primitive(key, isString = true)?.let { p -> p.content.takeIf(valid) ?: bad(key) }

        fun <T> enum(key: String, entries: List<T>, name: (T) -> String): T? =
            string(key) { true }?.let { s -> entries.firstOrNull { name(it) == s } ?: bad(key) }

        fun micDelays(key: String): Map<String, Int>? {
            val obj = root[key] ?: return null
            if (obj !is JsonObject || obj.size > MAX_MIC_DELAYS) bad(key)
            return obj.mapValues { (k, v) ->
                val ms = (v as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull
                if (k.isBlank() || k.length > 100 || k.any(Char::isISOControl) || ms == null) bad(key)
                if (ms !in MicDelaySettings.MIN_MS..MicDelaySettings.MAX_MS) bad(key)
                ms
            }
        }

        /** [current] with what the file has; a share or the choice the file lacks keeps its current value. */
        fun linkLimits(current: LinkLimits): LinkLimits? {
            val whenAlone = enum("linkWhenAlone", WhenAlone.entries) { it.name }
            val shares = root["linkMaxSharePercent"]
            if (shares == null) return whenAlone?.let { current.copy(whenAlone = it) }
            if (shares !is JsonObject) bad("linkMaxSharePercent")
            return LinkTransport.entries.fold(current.copy(whenAlone = whenAlone ?: current.whenAlone)) { l, t ->
                val v = shares[transportKey(t)] ?: return@fold l
                val pct = (v as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.takeIf { it in 0..LinkLimits.MAX }
                l.with(t, pct ?: bad("linkMaxSharePercent"))
            }
        }
    }
}
