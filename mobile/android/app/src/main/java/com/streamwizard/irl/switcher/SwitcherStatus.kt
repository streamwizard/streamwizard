package com.streamwizard.irl.switcher

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

/** ws-server channel of the switcher's status (`@repo/schemas/auto-switcher/auto-switcher.ts`). */
const val SWITCHER_STATUS_CHANNEL = "streamwizard.auto_switcher_status"

/** The scene on air as the switcher sees it; [kind]: live, low, offline or other. */
data class SwitcherOnAir(val uuid: String, val name: String?, val kind: String?)

/** Time toward the next switch: [toward] fallback, offline or recover. */
data class SwitcherProgress(val toward: String?, val elapsedMs: Long, val neededMs: Long)

/**
 * The part of a status frame the live view uses. Enum words stay strings: a word this build does
 * not know shows nothing rather than breaking the frame.
 */
data class SwitcherStatus(
    val state: String?,
    val mode: String? = null,
    val pauseReason: String? = null,
    val actualScene: SwitcherOnAir? = null,
    val progress: SwitcherProgress? = null,
    val override: SwitcherHold? = null,
)

/** A frame's payload, or null without a `state` (not a status). */
fun parseSwitcherStatus(p: JsonObject): SwitcherStatus? {
    val state = p.text("state") ?: return null
    val actual = (p["actual_scene"] as? JsonObject)?.let { a -> a.text("uuid")?.let { SwitcherOnAir(it, a.text("name"), a.text("kind")) } }
    val progress = (p["progress"] as? JsonObject)?.let { g ->
        val needed = g.number("needed_ms") ?: return@let null
        SwitcherProgress(g.text("toward"), g.number("elapsed_ms") ?: 0, needed)
    }
    val override = (p["override"] as? JsonObject)?.let { o ->
        o.text("scene_uuid")?.let { SwitcherHold(it, o.text("scene_name"), parseInstantMs(o.text("expires_at"))) }
    }
    return SwitcherStatus(state, p.text("mode"), p.text("pause_reason"), actual, progress, override)
}

private fun JsonObject.text(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonObject.number(key: String): Long? =
    (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.let { it.longOrNull ?: it.content.toDoubleOrNull()?.toLong() }
