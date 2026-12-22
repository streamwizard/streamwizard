package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.layout.BoxScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.node.GlobalPositionAwareModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.unit.toSize
import com.streamwizard.irl.switcher.AutoSwitcher

/*
 * Where the auto switcher's line may go in the live view (SWIRL-491). The live view marks the
 * plates and controls the line must stay clear of ([switcherMark]); the line is drawn in a layer of
 * its own ([SwitcherLayer]) that places it from those bounds, so nothing in the live view moves for
 * it. A local, not parameters: LiveScreen.kt only marks and calls the layer.
 */

/** The live view's parts the line places itself against. */
internal object SwitcherMark {
    /** The bottom-left column: chat (when on the left) and links plate. */
    const val COLUMN = "column"

    /** The top-left plates' column, its edge padding included. */
    const val STATUS = "status"

    /** The whole top row of plates. */
    const val TOP_ROW = "top_row"
    const val RAIL = "rail"
    const val HINT = "hint"
    const val CHAT_RIGHT = "chat_right"
    const val MIC = "mic"
    const val UNLOCK = "unlock"
}

/** The bounds of the marked parts (root px) and the line's layer. */
@Stable
internal class LiveSwitcherSlot(val layer: @Composable BoxScope.(calm: Boolean, live: Boolean, chatKey: Any) -> Unit = { _, _, _ -> }) {
    /** A marked part's bounds while it is placed; gone when it leaves the screen. */
    val rects = mutableStateMapOf<String, Rect>()

    fun mark(key: String): Modifier = SwitcherMarkElement(key, this)
}

internal val LocalLiveSwitcher = staticCompositionLocalOf<LiveSwitcherSlot?> { null }

/** Gives the live view below it the switcher's line. */
@Composable
internal fun ProvideSwitcherLine(switcher: AutoSwitcher, scenes: CloudObsScenes?, content: @Composable () -> Unit) {
    val slot = remember(switcher, scenes) { LiveSwitcherSlot { calm, live, chatKey -> SwitcherStatusLine(switcher, scenes, calm, live, chatKey) } }
    CompositionLocalProvider(LocalLiveSwitcher provides slot, content = content)
}

/** Marks a part of the live view the switcher line stays clear of; nothing without a line. */
@Composable
internal fun switcherMark(key: String): Modifier = LocalLiveSwitcher.current?.mark(key) ?: Modifier

/** The line's layer over the whole live view (`calm`: locked or clean, no button; `live`: streaming; `chatKey`: the chat's size and side). */
@Composable
internal fun BoxScope.SwitcherLayer(calm: Boolean, live: Boolean, chatKey: Any) {
    LocalLiveSwitcher.current?.layer?.invoke(this, calm, live, chatKey)
}

private data class SwitcherMarkElement(val key: String, val slot: LiveSwitcherSlot) : ModifierNodeElement<SwitcherMarkNode>() {
    override fun create() = SwitcherMarkNode(key, slot)

    override fun update(node: SwitcherMarkNode) {
        if (node.key != key || node.slot !== slot) node.slot.rects.remove(node.key)
        node.key = key
        node.slot = slot
    }
}

private class SwitcherMarkNode(var key: String, var slot: LiveSwitcherSlot) : Modifier.Node(), GlobalPositionAwareModifierNode {
    override fun onGloballyPositioned(coordinates: LayoutCoordinates) {
        val rect = Rect(coordinates.positionInRoot(), coordinates.size.toSize())
        if (slot.rects[key] != rect) slot.rects[key] = rect
    }

    override fun onDetach() {
        slot.rects.remove(key)
    }
}
