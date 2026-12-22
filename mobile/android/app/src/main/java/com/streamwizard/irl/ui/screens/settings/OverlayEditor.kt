package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.overlay.Overlay
import com.streamwizard.irl.overlay.OverlayKind
import com.streamwizard.irl.overlay.OverlayPrefs
import com.streamwizard.irl.overlay.OverlayScene
import com.streamwizard.irl.overlay.allowedOverlayOrigin
import com.streamwizard.irl.overlay.overlayUrlProblem
import com.streamwizard.irl.overlay.streamWizardOverlayUrl
import com.streamwizard.irl.overlay.withInStream
import com.streamwizard.irl.overlay.withShareLocation
import com.streamwizard.irl.overlay.withShown
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The user's StreamWizard scenes for the "Add overlay" dropdown. */
sealed interface ScenesState {
    data object Loading : ScenesState
    data class Loaded(val scenes: List<OverlayScene>) : ScenesState
    data object Failed : ScenesState
}

/** The Overlays tab's list and its "Add overlay" (SWIRL-62); [SettingsViewModel] owns it. */
class OverlayEditor(
    private val prefs: OverlayPrefs,
    private val loadScenes: suspend () -> List<OverlayScene>,
    private val scope: CoroutineScope,
    private val overlayBaseUrl: String,
    private val debug: Boolean,
    /** Where the add, remove and switch notes go (the Settings snackbar, SWIRL-370). */
    val messages: SettingsMessages = SettingsMessages(),
) {
    val overlays: StateFlow<List<Overlay>> = prefs.state
    private val sceneState = MutableStateFlow<ScenesState>(ScenesState.Loading)
    val scenes: StateFlow<ScenesState> = sceneState.asStateFlow()
    private var scenesJob: Job? = null

    /** The tab opened or Retry: a load already running is kept. */
    fun reloadScenes() {
        if (scenesJob?.isActive == true) return
        sceneState.value = ScenesState.Loading
        scenesJob = scope.launch {
            sceneState.value = try {
                ScenesState.Loaded(loadScenes())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                ScenesState.Failed
            }
        }
    }

    /** Any number on (SWIRL-464). Off also takes it out of the stream. */
    fun setShown(id: String, on: Boolean) {
        val was = prefs.state.value.firstOrNull { it.id == id } ?: return
        prefs.update { it.withShown(id, on) }
        if (!on && was.isStreamOverlay()) messages.show("${was.name} is no longer sent with the stream.")
    }

    /** SWIRL-358: into the stream or out; any number of overlays (SWIRL-464). */
    fun setInStream(id: String, on: Boolean) = prefs.update { it.withInStream(id, on) }

    /** SWIRL-387: the caller turns it on only once a location permission is granted. */
    fun setShareLocation(id: String, on: Boolean) = prefs.update { it.withShareLocation(id, on) }

    /** Removed at once; the snackbar's Undo puts it back ([restore]). */
    fun remove(id: String) {
        val before = prefs.state.value
        val index = before.indexOfFirst { it.id == id }
        if (index < 0) return
        val removed = before[index]
        prefs.update { list -> list.filterNot { it.id == id } }
        messages.show("Removed ${removed.name}", "Undo") { restore(removed, index) }
    }

    /** Puts [overlay] back at [index] with its switches. */
    internal fun restore(overlay: Overlay, index: Int) {
        val list = prefs.state.value
        // Same id, or the same scene added again since the remove: putting it back would duplicate it.
        if (list.any { it.id == overlay.id || (overlay.kind == OverlayKind.STREAMWIZARD && it.url == overlay.url) }) return
        prefs.update { it.toMutableList().apply { add(index.coerceIn(0, size), overlay) } }
    }

    /** The URL [addScene] saves for [scene]; a scene with this URL in the list is not added again. */
    fun sceneUrl(scene: OverlayScene) = streamWizardOverlayUrl(overlayBaseUrl, scene.slug)

    fun addScene(scene: OverlayScene) {
        val url = sceneUrl(scene)
        if (prefs.state.value.any { it.url == url }) return messages.show("${scene.name} is already in the list.")
        add(OverlayKind.STREAMWIZARD, scene.name, url, scene.width.coerceIn(SIZE_RANGE), scene.height.coerceIn(SIZE_RANGE))
    }

    /** Null when added; else the message to show (the URL itself is never in it). */
    fun addCustom(name: String, url: String, width: Int?, height: Int?): String? {
        if (allowedOverlayOrigin(url, debug) == null) return overlayUrlProblem(debug)
        if (width == null || height == null || width !in SIZE_RANGE || height !in SIZE_RANGE) return "Width and height: $MIN_SIZE to $MAX_SIZE."
        add(OverlayKind.CUSTOM, name.trim().ifEmpty { "Custom overlay" }, url.trim(), width, height)
        return null
    }

    private fun add(kind: OverlayKind, name: String, url: String, width: Int, height: Int) {
        prefs.update { list -> list + Overlay(UUID.randomUUID().toString(), kind, name, url, width, height, showOnPhone = true) }
        messages.show("Added $name.")
    }

    private fun Overlay.isStreamOverlay() = showOnPhone && inStream

    companion object {
        const val DEFAULT_WIDTH = 1920
        const val DEFAULT_HEIGHT = 1080
        private const val MIN_SIZE = 16
        private const val MAX_SIZE = 3840
        private val SIZE_RANGE = MIN_SIZE..MAX_SIZE
    }
}
