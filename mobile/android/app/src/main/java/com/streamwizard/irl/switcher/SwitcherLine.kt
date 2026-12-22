package com.streamwizard.irl.switcher

import kotlin.math.ceil

/*
 * The live view's switcher line (SWIRL-491): the same words and meaning as the website's
 * `packages/obs-web/src/auto-switcher-{status-text,view}.ts`, but calm: nothing while all is well,
 * a line only when a switch builds up, OBS shows another scene, or the switcher is paused or held.
 * Pure, so it is tested without a screen.
 */

/** What the line is about; each kind has its own icon, never colour alone. */
enum class SwitcherLineKind { STARTUP, DEGRADED, OFFLINE, PAUSED, HOLD }

sealed interface SwitcherAction {
    /** Back to the first live scene (a plain switch, no hold). */
    data class GoBack(val sceneUuid: String, val sceneName: String) : SwitcherAction
    data object Release : SwitcherAction
}

data class SwitcherLine(val kind: SwitcherLineKind, val title: String, val detail: String?, val action: SwitcherAction? = null)

/** What the line is worked out from. Times: [nowMs] wall clock; ages in ms. */
data class SwitcherLineInput(
    val settings: SwitcherSettings?,
    val frame: SwitcherStatus?,
    /** Age of [frame]. */
    val frameAgeMs: Long = 0,
    val nowMs: Long,
    /** Since this phone last held or released; null: not this run. */
    val actedAgoMs: Long? = null,
    /** OBS's scenes (uuid to name) and its program scene, from the app's own Cloud OBS socket. */
    val obsScenes: Map<String, String> = emptyMap(),
    val obsCurrentUuid: String? = null,
    /** Privacy holds the scene (SWIRL-51): it comes first and has its own pill. */
    val privacy: Boolean = false,
    /** This phone is streaming; not: a lost connection is no news, only a hold or a pause shows. */
    val live: Boolean = true,
)

/** A frame older than this is no status: the switcher sends one at least every 5 s while it watches a stream. */
const val SWITCHER_STATUS_STALE_MS = 15_000L

/** After a hold or release here the saved row is newer than the frames for this long. */
const val SWITCHER_ROW_WINS_MS = 10_000L

fun switcherLine(i: SwitcherLineInput): SwitcherLine? {
    val s = i.settings ?: return null
    if (s.setup != SwitcherSetup.ON || i.privacy) return null
    val frame = i.frame?.takeIf { i.frameAgeMs < SWITCHER_STATUS_STALE_MS }
    if (frame?.mode == "obs_unavailable" || frame?.mode == "unconfigured") return null
    if (frame?.state == "privacy" || frame?.mode == "privacy") return null
    held(i, frame, s)?.let { return holdLine(it, i.nowMs) }
    if (frame == null) {
        // Without a frame: OBS on a scene outside the switcher's own pauses it, as a frame would say.
        val picked = i.obsCurrentUuid?.takeIf { it !in s.managedUuids } ?: return null
        return pausedLine(i.obsScenes[picked], goBack(i, s))
    }
    if (frame.state == "paused" || frame.mode == "paused") {
        return when (frame.pauseReason) {
            "unmanaged_scene" -> pausedLine(pausedName(i, frame), goBack(i, s))
            "manual_change" -> SwitcherLine(SwitcherLineKind.PAUSED, "You changed the scene yourself", "It stays until your connection changes.")
            else -> SwitcherLine(SwitcherLineKind.PAUSED, "Paused", null)
        }
    }
    if (!i.live) return null
    val countdown = countdown(frame, i.frameAgeMs)
    return when (frame.state) {
        "startup" -> countdown?.let { SwitcherLine(SwitcherLineKind.STARTUP, "Starting up", it) }
        "live" -> when (frame.progress?.toward) {
            "offline" -> SwitcherLine(SwitcherLineKind.OFFLINE, "No picture coming in", countdown ?: "OBS switches scene if this goes on.")
            "fallback" -> SwitcherLine(SwitcherLineKind.DEGRADED, "Bad connection", countdown ?: "OBS switches scene if this goes on.")
            else -> null
        }
        "degraded" -> SwitcherLine(SwitcherLineKind.DEGRADED, "Bad connection", countdown ?: "OBS shows another scene until your connection is good again.")
        "offline" -> SwitcherLine(SwitcherLineKind.OFFLINE, "Connection lost", countdown ?: "OBS shows the connection-lost scene until your stream is back.")
        else -> null
    }
}

/**
 * The countdown to the next switch ("OBS switches scene in 3 s."), or null when nothing builds up.
 * No samples means no new frames, but the time toward the connection-lost scene runs on.
 */
private fun countdown(frame: SwitcherStatus, frameAgeMs: Long): String? {
    val p = frame.progress ?: return null
    val toward = p.toward ?: return null
    if (p.neededMs <= 0 || toward !in setOf("fallback", "offline", "recover")) return null
    // Starting up, OBS is on the fallback scene already: only the way back counts.
    if (frame.state == "startup" && toward != "recover") return null
    // The way back has not begun while the connection is still bad: no countdown that stands still.
    if (toward == "recover" && p.elapsedMs <= 0 && frame.state != "startup") return null
    val elapsed = p.elapsedMs + if (toward == "offline") maxOf(0, frameAgeMs) else 0
    val left = maxOf(1, ceil((p.neededMs - minOf(elapsed, p.neededMs)) / 1000.0).toLong())
    return if (toward == "recover") "Back to live in $left s." else "OBS switches scene in $left s."
}

/** The hold on now: a frame says so, unless this phone held or released just now; else the saved row. */
private fun held(i: SwitcherLineInput, frame: SwitcherStatus?, s: SwitcherSettings): SwitcherHold? {
    val actedRecently = i.actedAgoMs != null && i.actedAgoMs < SWITCHER_ROW_WINS_MS
    val hold = if (frame != null && !actedRecently) frame.override else s.hold
    return hold?.takeIf { it.activeAt(i.nowMs) }
}

private fun holdLine(h: SwitcherHold, nowMs: Long): SwitcherLine {
    val name = h.sceneName?.takeIf { it.isNotBlank() } ?: "a scene"
    val detail = h.expiresAtMs?.let { "The switcher takes over again in ${formatRemaining(it - nowMs)}." } ?: "The switcher waits until you release it."
    return SwitcherLine(SwitcherLineKind.HOLD, "Holding $name", detail, SwitcherAction.Release)
}

private fun pausedLine(sceneName: String?, goBack: SwitcherAction?) = SwitcherLine(
    SwitcherLineKind.PAUSED,
    if (sceneName != null) "Paused, you picked the scene $sceneName" else "Paused, you picked another scene",
    "It starts again when you go to one of its own scenes.",
    goBack,
)

private fun pausedName(i: SwitcherLineInput, frame: SwitcherStatus): String? =
    frame.actualScene?.let { i.obsScenes[it.uuid] ?: it.name } ?: i.obsCurrentUuid?.let { i.obsScenes[it] }

/** The first live scene under OBS's current name; none while OBS does not list it. */
private fun goBack(i: SwitcherLineInput, s: SwitcherSettings): SwitcherAction? {
    val first = s.live.firstOrNull() ?: return null
    return i.obsScenes[first.uuid]?.let { SwitcherAction.GoBack(first.uuid, it) }
}

/** "4m 5s" or "45s", as the website. */
fun formatRemaining(ms: Long): String {
    val total = maxOf(0L, Math.round(ms / 1000.0))
    val m = total / 60
    val s = total % 60
    return if (m > 0) "${m}m ${s}s" else "${s}s"
}
