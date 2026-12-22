package com.streamwizard.irl.overlay

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

@Serializable
enum class OverlayKind { STREAMWIZARD, CUSTOM }

/** Where an overlay's sound goes (SWIRL-363): only the phone plays it (the mic hears a speaker), only the stream gets it, or both. */
@Serializable
enum class OverlaySoundMode { MIC_ONLY, STREAM_ONLY, BOTH }

/**
 * A web overlay on the live view (SWIRL-62): a StreamWizard scene or a custom URL, its page size
 * in CSS pixels. [url] is a credential: [toString] leaves it out. [volume] (0..1, the mixer
 * slider) and [muted] are its sound on the phone (SWIRL-359); [soundMode] and [streamVolume]
 * (0..1) its sound in the stream audio (SWIRL-363); [muted] silences both. [inStream] (SWIRL-358):
 * while [showOnPhone], also drawn into the outgoing video; any number of them (SWIRL-464).
 * [shareLocation] (SWIRL-387): the page may read the phone's position; off by default.
 * [placement] (SWIRL-65): its place and size in the video frame; null fills the frame, fitted and centred.
 */
@Serializable
data class Overlay(
    val id: String,
    val kind: OverlayKind,
    val name: String,
    val url: String,
    val width: Int,
    val height: Int,
    val showOnPhone: Boolean = false,
    val volume: Float = 1f,
    val muted: Boolean = false,
    val inStream: Boolean = false,
    val soundMode: OverlaySoundMode = OverlaySoundMode.STREAM_ONLY,
    val streamVolume: Float = 1f,
    val shareLocation: Boolean = false,
    val placement: OverlayPlacement? = null,
) {
    override fun toString() =
        "Overlay(id=$id, kind=$kind, name=$name, ${width}x$height, showOnPhone=$showOnPhone, volume=$volume, muted=$muted, inStream=$inStream, " +
            "soundMode=$soundMode, streamVolume=$streamVolume, shareLocation=$shareLocation, placement=$placement)"
}

/** [id] switched [on] or off; no cap (SWIRL-464). Off also takes it out of the stream. */
internal fun List<Overlay>.withShown(id: String, on: Boolean): List<Overlay> =
    map { if (it.id == id) it.copy(showOnPhone = on, inStream = it.inStream && on) else it }

/** [id]'s mixer volume, clamped to 0..1. */
internal fun List<Overlay>.withVolume(id: String, volume: Float): List<Overlay> =
    map { if (it.id == id) it.copy(volume = volume.coerceIn(0f, 1f)) else it }

/** [id]'s stream volume (SWIRL-363), clamped to 0..1. */
internal fun List<Overlay>.withStreamVolume(id: String, volume: Float): List<Overlay> =
    map { if (it.id == id) it.copy(streamVolume = volume.coerceIn(0f, 1f)) else it }

internal fun List<Overlay>.withSoundMode(id: String, mode: OverlaySoundMode): List<Overlay> =
    map { if (it.id == id) it.copy(soundMode = mode) else it }

internal fun List<Overlay>.withMuted(id: String, muted: Boolean): List<Overlay> =
    map { if (it.id == id) it.copy(muted = muted) else it }

internal fun List<Overlay>.withShareLocation(id: String, on: Boolean): List<Overlay> =
    map { if (it.id == id) it.copy(shareLocation = on) else it }

/** [id]'s placement (SWIRL-65), clamped; null puts it back to the fitted, centred look. */
internal fun List<Overlay>.withPlacement(id: String, placement: OverlayPlacement?): List<Overlay> =
    map { if (it.id == id) it.copy(placement = placement?.clamped()) else it }

/** [id] into the stream ([on]) or out of it; the others keep theirs (SWIRL-464). */
internal fun List<Overlay>.withInStream(id: String, on: Boolean): List<Overlay> =
    map { if (it.id == id) it.copy(inStream = on) else it }

/** The overlays drawn into the stream (SWIRL-358, SWIRL-464), in list order (bottom first). */
internal fun List<Overlay>.streamOverlays(): List<Overlay> = filter { it.showOnPhone && it.inStream }

/** The overlays the live screen shows as its own WebViews: the stream's ones are drawn by the GL stage instead. */
internal fun List<Overlay>.phoneLayer(): List<Overlay> = filter { it.showOnPhone && !it.inStream }

/**
 * The saved overlay list, shared by the live and settings screens. App-private SharedPreferences
 * ([sharedPreferences]), one JSON string; backups are off for the app.
 */
class OverlayPrefs(load: () -> List<Overlay>, private val save: (List<Overlay>) -> Unit) {
    private val current = MutableStateFlow(load())
    val state: StateFlow<List<Overlay>> = current.asStateFlow()

    fun update(change: (List<Overlay>) -> List<Overlay>) = save(current.updateAndGet(change))

    /** [change] in memory, written by [persist] instead of this store's own save: one write with other keys (layouts, SWIRL-65). */
    internal fun update(change: (List<Overlay>) -> List<Overlay>, persist: (List<Overlay>) -> Unit) = persist(current.updateAndGet(change))

    companion object {
        internal const val FILE = "overlays"
        internal const val KEY_LIST = "overlays_json"
        // coerceInputValues: an unknown enum value (a newer app's mode) takes the field's default, not the whole list.
        internal val json = Json {
            ignoreUnknownKeys = true
            coerceInputValues = true
        }
        private val serializer = ListSerializer(Overlay.serializer())

        internal fun encode(list: List<Overlay>): String = json.encodeToString(serializer, list)

        /** A broken or missing value is an empty list. */
        internal fun decode(text: String?): List<Overlay> =
            text?.let { runCatching { json.decodeFromString(serializer, it) }.getOrNull() }.orEmpty()

        /** App-private file [FILE] (MODE_PRIVATE); writes are asynchronous. */
        fun sharedPreferences(context: Context): OverlayPrefs {
            val p = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)
            return OverlayPrefs(
                load = { decode(p.getString(KEY_LIST, null)) },
                save = { p.edit().putString(KEY_LIST, encode(it)).apply() },
            )
        }

        /** For the process only (tests, previews); kept as the same JSON the file holds. */
        fun inMemory(initial: List<Overlay> = emptyList()): OverlayPrefs {
            var saved = encode(initial)
            return OverlayPrefs({ decode(saved) }, { saved = encode(it) })
        }
    }
}
