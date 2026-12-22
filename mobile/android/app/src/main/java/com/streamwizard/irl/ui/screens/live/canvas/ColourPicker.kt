package com.streamwizard.irl.ui.screens.live.canvas

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.streamwizard.irl.ui.screens.live.liveText
import com.streamwizard.irl.ui.theme.SwTheme
import kotlin.math.roundToInt

/** A colour as hue (0..360°), saturation and brightness (0..1). */
internal data class Hsv(val h: Float, val s: Float, val v: Float) {
    /** Opaque 0xAARRGGBB. */
    val argb: Long get() = android.graphics.Color.HSVToColor(floatArrayOf(h, s, v)).toLong() and 0xFFFFFFFFL
}

internal fun hsvOf(argb: Long): Hsv = FloatArray(3).also { android.graphics.Color.colorToHSV(argb.toInt(), it) }.let { Hsv(it[0], it[1], it[2]) }

/** Full-strength colour of [hue] (0..360) as 0xAARRGGBB. */
internal fun hueColour(hue: Float): Long = Hsv(hue, 1f, 1f).argb

/** "#7F3FD6": the colour's red, green and blue, no alpha. */
internal fun hexOf(argb: Long): String = "#%06X".format(argb and 0xFFFFFFL)

/**
 * Six hex digits, with or without "#" (any case, spaces around ignored), as an opaque 0xAARRGGBB;
 * eight only with an opaque "FF" alpha first. Anything else null.
 */
internal fun parseHex(text: String): Long? {
    val t = text.trim().removePrefix("#").let { if (it.length == 8 && it.startsWith("FF", ignoreCase = true)) it.drop(2) else it }
    if (t.length != 6 || !t.all { it.isHexDigit() }) return null
    return 0xFF000000L or t.toLong(16)
}

private fun Char.isHexDigit() = this in '0'..'9' || this in 'a'..'f' || this in 'A'..'F'

/**
 * [argb] in words (SWIRL-514, SWIRL-515), so no one has to tell colours apart by sight: "Black",
 * "White", the greys, else its hue, "Greyish …" when dull, "Dark …" when dim and "Light …" when
 * pale ("Light purple").
 */
internal fun hueName(argb: Long): String {
    val (h, s, v) = hsvOf(argb)
    if (v < 0.15f || (v < 0.2f && s < 0.5f)) return "Black"
    if (s < 0.15f) {
        return when {
            v > 0.9f -> "White"
            v > 0.65f -> "Light grey"
            v > 0.4f -> "Grey"
            else -> "Dark grey"
        }
    }
    val hue = HUE_NAMES.first { h < it.first }.second
    return when {
        s < 0.3f && v <= 0.8f -> "Greyish ${hue.lowercase()}"
        v < 0.5f -> "Dark ${hue.lowercase()}"
        s < 0.5f && v > 0.8f -> "Light ${hue.lowercase()}"
        else -> hue
    }
}

private val HUE_NAMES = listOf(15f to "Red", 45f to "Orange", 70f to "Yellow", 160f to "Green", 200f to "Cyan", 255f to "Blue", 285f to "Purple", 320f to "Magenta", 340f to "Pink", 361f to "Red")

/**
 * The custom border colour (SWIRL-515): a saturation/brightness square, a hue bar, the colour in
 * words and hex, a hex field and the [recent] colours. Drags preview through [onEdit] and save at
 * [onEditEnd]; TalkBack, the hex field and a recent colour save at once ([onSet]). When it leaves
 * after a change, the colour goes to the recent ones ([onUsed]): once per visit, not per drag.
 */
@OptIn(ExperimentalLayoutApi::class) // FlowRow
@Composable
internal fun ColourPicker(argb: Long, recent: List<Long>, onEdit: (Long) -> Unit, onEditEnd: () -> Unit, onSet: (Long) -> Unit, onUsed: (Long) -> Unit) {
    // Held here: a grey or black has no hue of its own, so the hue must not jump while dragging through one.
    var held by remember { mutableStateOf(hsvOf(argb)) }
    var changed by remember { mutableStateOf(false) }
    val hsv = held.takeIf { it.argb == argb } ?: hsvOf(argb)
    val edit = { c: Hsv -> held = c; changed = true; onEdit(c.argb) }
    val set = { c: Long -> changed = true; onSet(c) }
    val latest by rememberUpdatedState(argb)
    val latestEnd by rememberUpdatedState(onEditEnd)
    val latestUsed by rememberUpdatedState(onUsed)
    DisposableEffect(Unit) {
        onDispose {
            latestEnd()
            if (changed) latestUsed(latest)
        }
    }
    SvSquare(hsv, edit, onEditEnd) { held = it; set(it.argb) }
    HueBar(hsv, edit, onEditEnd) { held = it; set(it.argb) }
    ColourLine(argb)
    HexField(argb, set)
    if (recent.isNotEmpty()) {
        PanelLabel("Recent")
        FlowRow(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (c in recent) Swatch("Recent colour: ${hueName(c).lowercase()}, ${hexOf(c)}", SolidColor(Color(c)), c == argb) { set(c) }
        }
    }
}

/** Saturation left to right, brightness bottom to top, in [hsv]'s hue; a ring at the colour. */
@Composable
private fun SvSquare(hsv: Hsv, onEdit: (Hsv) -> Unit, onEnd: () -> Unit, onSet: (Hsv) -> Unit) {
    val now by rememberUpdatedState(hsv)
    val edit by rememberUpdatedState(onEdit)
    val set by rememberUpdatedState(onSet)
    val end by rememberUpdatedState(onEnd)
    val focus = LocalFocusManager.current
    val hue = Color(hueColour(hsv.h))
    val word = hueName(hsv.argb).lowercase()
    Box(
        Modifier.fillMaxWidth().height(140.dp)
            .pickGestures(horizontalOnly = false, { focus.clearFocus() }, { p, sz -> set(now.atSv(p, sz)) }, { p, sz -> edit(now.atSv(p, sz)) }) { end() }
            .drawBehind {
                val r = CornerRadius(8.dp.toPx())
                drawRoundRect(hue, cornerRadius = r)
                drawRoundRect(WHITE_TO_CLEAR, cornerRadius = r)
                drawRoundRect(CLEAR_TO_BLACK, cornerRadius = r)
                drawThumb(Offset(hsv.s * size.width, (1f - hsv.v) * size.height))
            },
    ) {
        // TalkBack cannot drag a square: two sliders instead, one per half.
        Box(Modifier.fillMaxWidth().fillMaxHeight(0.5f).align(Alignment.TopCenter).adjustable("Saturation", hsv.s, 0f..1f, "${percent(hsv.s)}%, $word") { set(now.copy(s = it)) })
        Box(Modifier.fillMaxWidth().fillMaxHeight(0.5f).align(Alignment.BottomCenter).adjustable("Brightness", hsv.v, 0f..1f, "${percent(hsv.v)}%, $word") { set(now.copy(v = it)) })
    }
}

private fun Hsv.atSv(p: Offset, size: IntSize) = copy(s = (p.x / size.width).coerceIn(0f, 1f), v = 1f - (p.y / size.height).coerceIn(0f, 1f))

/** Every hue, left to right; a ring at [hsv]'s. Only a sideways drag: an up or down one scrolls the panel. */
@Composable
private fun HueBar(hsv: Hsv, onEdit: (Hsv) -> Unit, onEnd: () -> Unit, onSet: (Hsv) -> Unit) {
    val now by rememberUpdatedState(hsv)
    val edit by rememberUpdatedState(onEdit)
    val set by rememberUpdatedState(onSet)
    val end by rememberUpdatedState(onEnd)
    val focus = LocalFocusManager.current
    val at = { p: Offset, sz: IntSize -> now.copy(h = (p.x / sz.width).coerceIn(0f, 1f) * 360f) }
    Box(
        Modifier.fillMaxWidth().height(48.dp)
            .pickGestures(horizontalOnly = true, { focus.clearFocus() }, { p, sz -> set(at(p, sz)) }, { p, sz -> edit(at(p, sz)) }) { end() }
            .adjustable("Hue", hsv.h, 0f..360f, "${hsv.h.roundToInt()}°, ${hueName(hueColour(hsv.h)).lowercase()}") { set(now.copy(h = it)) }
            .drawBehind {
                val track = 16.dp.toPx()
                drawRoundRect(RAINBOW, Offset(0f, (size.height - track) / 2), Size(size.width, track), CornerRadius(track / 2))
                drawThumb(Offset(hsv.h / 360f * size.width, size.height / 2))
            },
    )
}

/** The colour as a dot, its name and its hex; one line for TalkBack. */
@Composable
private fun ColourLine(argb: Long) {
    val c = SwTheme.colors.onScrim
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(36.dp).clip(CircleShape).background(Color(argb)).border(1.5.dp, c.copy(alpha = 0.5f), CircleShape))
        Column {
            Text(hueName(argb), color = c, style = liveText(14, 700), maxLines = 1)
            Text(hexOf(argb), color = c.copy(alpha = 0.72f), style = liveText(12, 600), maxLines = 1)
        }
    }
}

/** Six hex digits; a valid one applies at once ([onSet]), a wrong one says so once it is long enough or on Done. */
@Composable
private fun HexField(argb: Long, onSet: (Long) -> Unit) {
    var text by remember { mutableStateOf(hexOf(argb).drop(1)) }
    var done by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    // A drag or a recent colour changed it: show that colour, unless the field already says it (in any case).
    LaunchedEffect(argb) {
        if (parseHex(text) != argb) {
            text = hexOf(argb).drop(1)
            done = false
        }
    }
    val digits = text.trim().removePrefix("#")
    val bad = parseHex(text) == null && (done || digits.length >= 6 || !digits.all { it.isHexDigit() })
    val c = SwTheme.colors.onScrim
    // By itself only the cursor scrolls above the keyboard: bring the whole field, with its error line.
    var focused by remember { mutableStateOf(false) }
    val inView = remember { BringIntoViewRequester() }
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current)
    LaunchedEffect(focused, bad, keyboard) {
        if (focused) {
            withFrameNanos { } // laid out with the new line and keyboard first
            inView.bringIntoView()
        }
    }
    OutlinedTextField(
        value = text,
        onValueChange = { t ->
            text = t
            done = false
            parseHex(t)?.takeIf { it != argb }?.let(onSet)
        },
        label = { Text("Hex colour") },
        prefix = { Text("#") },
        isError = bad,
        supportingText = if (bad) ({ Text("Use 6 digits: 0-9 and A-F") }) else null,
        singleLine = true,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = {
            done = true
            parseHex(text)?.let {
                onSet(it)
                focus.clearFocus()
            }
        }),
        textStyle = liveText(14, 700),
        colors = OutlinedTextFieldDefaults.colors(
            focusedTextColor = c, unfocusedTextColor = c, cursorColor = c,
            focusedBorderColor = c, unfocusedBorderColor = c.copy(alpha = 0.5f),
            focusedLabelColor = c, unfocusedLabelColor = c.copy(alpha = 0.72f),
            focusedPrefixColor = c, unfocusedPrefixColor = c.copy(alpha = 0.72f),
        ),
        modifier = Modifier.fillMaxWidth().bringIntoViewRequester(inView).onFocusChanged { focused = it.isFocused },
    )
}

/**
 * A tap picks at once ([onTap]); a drag past the touch slop previews ([onMove]) and saves at its
 * end ([onEnd]); a bare touch-down does nothing, so a scroll that starts here changes nothing.
 * [horizontalOnly]: only a sideways drag, an up or down one stays the panel's scroll. [onStart]:
 * a tap or a drag begins (the hex field's keyboard goes).
 */
private fun Modifier.pickGestures(
    horizontalOnly: Boolean,
    onStart: () -> Unit,
    onTap: (Offset, IntSize) -> Unit,
    onMove: (Offset, IntSize) -> Unit,
    onEnd: () -> Unit,
) = pointerInput(Unit) { detectTapGestures { onStart(); onTap(it, size) } }
    .pointerInput(Unit) {
        val move = { c: PointerInputChange ->
            c.consume()
            onMove(c.position, size)
        }
        if (horizontalOnly) {
            detectHorizontalDragGestures({ onStart() }, onEnd, onEnd) { c, _ -> move(c) }
        } else {
            detectDragGestures({ onStart() }, onEnd, onEnd) { c, _ -> move(c) }
        }
    }

/** A slider for TalkBack: [name], its value in words ([state]), swipe up/down or set by [onSet]; a double tap does nothing. */
private fun Modifier.adjustable(name: String, value: Float, range: ClosedFloatingPointRange<Float>, state: String, onSet: (Float) -> Unit) = semantics {
    contentDescription = name
    stateDescription = state
    progressBarRangeInfo = ProgressBarRangeInfo(value, range)
    setProgress { onSet(it.coerceIn(range)); true }
    // A double tap would land in the middle and jump the colour there: TalkBack changes it by swiping.
    onClick { true }
}

/** A ring readable on any colour: white between two dark lines. */
private fun DrawScope.drawThumb(at: Offset) {
    val r = 10.dp.toPx()
    val line = 1.5.dp.toPx()
    val dark = Color.Black.copy(alpha = 0.6f)
    drawCircle(dark, r + line * 1.5f, at, style = Stroke(line))
    drawCircle(Color.White, r, at, style = Stroke(line * 2))
    drawCircle(dark, r - line * 1.5f, at, style = Stroke(line))
}

private fun percent(f: Float) = (f * 100).roundToInt()

private val WHITE_TO_CLEAR = Brush.horizontalGradient(listOf(Color.White, Color.Transparent))
private val CLEAR_TO_BLACK = Brush.verticalGradient(listOf(Color.Transparent, Color.Black))

private val RAINBOW by lazy { Brush.horizontalGradient(listOf(0f, 60f, 120f, 180f, 240f, 300f, 360f).map { Color(hueColour(it)) }) }
