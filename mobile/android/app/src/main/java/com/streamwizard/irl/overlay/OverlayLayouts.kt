package com.streamwizard.irl.overlay

import android.content.Context
import com.streamwizard.irl.media.gl.PipLook
import java.util.UUID
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer

/** One overlay in a [Layout] (SWIRL-65): on or off, sent with the stream, and where it sits. */
@Serializable
data class LayoutEntry(val showOnPhone: Boolean = false, val inStream: Boolean = false, val placement: OverlayPlacement? = null)

/**
 * A saved set of overlays ("Walking", "Bike"), SWIRL-65: per overlay id its [LayoutEntry]. Ids and
 * switches only, never a URL. [pip]: the small picture's place and look (SWIRL-514); null (saved
 * before it, or a new layout) keeps the one in use.
 */
@Serializable
data class Layout(val id: String, val name: String, val entries: Map<String, LayoutEntry> = emptyMap(), val pip: PipLook? = null)

/** Every layout, in the picker's order, and the one in use. */
data class Layouts(val list: List<Layout>, val activeId: String) {
    val active: Layout get() = list.firstOrNull { it.id == activeId } ?: list.first()
}

/** The overlay list as a layout's entries: every overlay, on or off, with its placement. */
internal fun layoutEntries(overlays: List<Overlay>): Map<String, LayoutEntry> =
    overlays.associate { it.id to LayoutEntry(it.showOnPhone, it.inStream && it.showOnPhone, it.placement) }

/** [layout] applied to the overlay list: each overlay takes its entry; one not in the layout goes off. */
internal fun List<Overlay>.withLayout(layout: Layout): List<Overlay> = map { o ->
    val e = layout.entries[o.id] ?: return@map o.copy(showOnPhone = false, inStream = false)
    o.copy(showOnPhone = e.showOnPhone, inStream = e.inStream && e.showOnPhone, placement = e.placement?.clamped())
}

/**
 * The saved layouts (SWIRL-65), in the overlays' prefs file. The overlay list ([OverlayPrefs])
 * stays the live state that every reader follows; the active layout IS that list, so every
 * overlay change is saved in it at once (the overlay list's own save). Its entries here are
 * written from the list when another layout takes over (switch, new, delete) or it is copied.
 * Ids of removed overlays leave every layout at the next layout write. Not while live: the
 * callers (the edit canvas) only exist then. [save] gets the overlay list too when a layout
 * takes over, to write both in one go (a kill between two writes would mix two layouts).
 * The PiP look (SWIRL-514) works as the overlay list: the live one is the PiP settings'
 * ([pipNow]), saved into the active layout when another takes over, which hands its own to [pipApply].
 */
class OverlayLayouts(
    private val prefs: OverlayPrefs,
    load: () -> Layouts?,
    private val save: (Layouts, List<Overlay>?) -> Unit,
    private val pipNow: () -> PipLook? = { null },
    private val pipApply: (PipLook) -> Unit = {},
) {
    private val current: MutableStateFlow<Layouts>
    val state: StateFlow<Layouts>

    init {
        val loaded = load()?.takeIf { it.list.isNotEmpty() }
        // First start with layouts (or a broken save): "Layout 1" is the list as it is.
        current = MutableStateFlow(
            loaded?.let { if (it.list.any { l -> l.id == it.activeId }) it else it.copy(activeId = it.list.first().id) }
                ?: Layout(newId(), "Layout 1", layoutEntries(prefs.state.value)).let { Layouts(listOf(it), it.id) }.also { save(it, null) },
        )
        state = current.asStateFlow()
    }

    /** [id] takes over: the active one keeps the list as it is now, then the list follows [id]'s entries. */
    fun switchTo(id: String) {
        val now = current.value
        if (id == now.activeId) return
        val target = now.list.firstOrNull { it.id == id } ?: return
        takeOver(withActiveSaved(now).copy(activeId = id), target)
    }

    /** A new layout with every overlay off, in use at once; its id. */
    fun create(): String {
        val saved = withActiveSaved(current.value)
        val layout = Layout(newId(), nextName(saved.list))
        takeOver(saved.copy(list = saved.list + layout, activeId = layout.id), layout)
        return layout.id
    }

    /** A copy of the active layout, after it in the list and in use (the overlays stay as they are). */
    fun duplicate() {
        val now = withActiveSaved(current.value)
        val active = now.active
        val copy = active.copy(id = newId(), name = "${active.name} copy".take(MAX_NAME))
        val at = now.list.indexOf(active) + 1
        commit(Layouts(now.list.toMutableList().apply { add(at, copy) }, copy.id))
    }

    /** A blank name is ignored. */
    fun rename(id: String, name: String) {
        val clean = name.trim().take(MAX_NAME)
        if (clean.isEmpty()) return
        commit(current.value.let { l -> l.copy(list = l.list.map { if (it.id == id) it.copy(name = clean) else it }) })
    }

    /** Never the last one; the active one hands over to its neighbour first. False when not deleted. */
    fun delete(id: String): Boolean {
        val now = current.value
        if (now.list.size < 2) return false
        val index = now.list.indexOfFirst { it.id == id }
        if (index < 0) return false
        val rest = now.list.filterNot { it.id == id }
        if (id == now.activeId) {
            val heir = now.list[if (index > 0) index - 1 else 1]
            takeOver(Layouts(rest, heir.id), heir)
        } else {
            commit(now.copy(list = rest))
        }
        return true
    }

    /** Sign-out: one fresh "Layout 1" from the list as it is now (empty then), saved. */
    fun reset() {
        val fresh = Layout(newId(), "Layout 1", layoutEntries(prefs.state.value), pipNow())
        commit(Layouts(listOf(fresh), fresh.id))
    }

    private fun withActiveSaved(l: Layouts): Layouts =
        l.copy(list = l.list.map { if (it.id == l.activeId) it.copy(entries = layoutEntries(prefs.state.value), pip = pipNow() ?: it.pip) else it })

    /**
     * [next] (with [target] in use) and the overlay list following [target]'s entries, in one
     * write; then [target]'s PiP look. shortcut: the PiP look is saved in another file, so a kill
     * between the two keeps the old look in the new layout; one prefs file if that ever matters.
     */
    private fun takeOver(next: Layouts, target: Layout) {
        prefs.update({ it.withLayout(target) }) { list -> commit(next, list) }
        target.pip?.let(pipApply)
    }

    /** Saved with the entries of removed overlays dropped; [overlays]: the new list, written in the same go. */
    private fun commit(next: Layouts, overlays: List<Overlay>? = null) {
        val ids = (overlays ?: prefs.state.value).mapTo(HashSet()) { it.id }
        val pruned = next.copy(list = next.list.map { l -> l.copy(entries = l.entries.filterKeys { it in ids }) })
        current.value = pruned
        save(pruned, overlays)
    }

    companion object {
        internal const val KEY_LAYOUTS = "layouts_json"
        internal const val KEY_ACTIVE = "active_layout"
        const val MAX_NAME = 40
        private val serializer = ListSerializer(Layout.serializer())

        private fun newId() = UUID.randomUUID().toString()

        /** "Layout n" with the lowest n not taken. */
        internal fun nextName(list: List<Layout>): String {
            val names = list.mapTo(HashSet()) { it.name }
            return generateSequence(1) { it + 1 }.map { "Layout $it" }.first { it !in names }
        }

        internal fun encode(list: List<Layout>): String = OverlayPrefs.json.encodeToString(serializer, list)

        /** A broken or missing value is none: a new "Layout 1" is made. */
        internal fun decode(text: String?, active: String?): Layouts? {
            val list = text?.let { runCatching { OverlayPrefs.json.decodeFromString(serializer, it) }.getOrNull() } ?: return null
            return Layouts(list, active.orEmpty())
        }

        /** Same app-private file as [OverlayPrefs.sharedPreferences] ([OverlayPrefs.FILE]); writes are asynchronous. */
        fun sharedPreferences(context: Context, prefs: OverlayPrefs, pipNow: () -> PipLook? = { null }, pipApply: (PipLook) -> Unit = {}): OverlayLayouts {
            val p = context.applicationContext.getSharedPreferences(OverlayPrefs.FILE, Context.MODE_PRIVATE)
            return OverlayLayouts(
                prefs,
                load = { decode(p.getString(KEY_LAYOUTS, null), p.getString(KEY_ACTIVE, null)) },
                save = { layouts, overlays ->
                    val edit = p.edit().putString(KEY_LAYOUTS, encode(layouts.list)).putString(KEY_ACTIVE, layouts.activeId)
                    if (overlays != null) edit.putString(OverlayPrefs.KEY_LIST, OverlayPrefs.encode(overlays))
                    edit.apply()
                },
                pipNow,
                pipApply,
            )
        }

        /** For the process only (tests, previews); the overlay list lives in [prefs]' state. */
        fun inMemory(prefs: OverlayPrefs, pipNow: () -> PipLook? = { null }, pipApply: (PipLook) -> Unit = {}): OverlayLayouts {
            var saved: Layouts? = null
            return OverlayLayouts(prefs, { saved }, { l, _ -> saved = l }, pipNow, pipApply)
        }
    }
}
