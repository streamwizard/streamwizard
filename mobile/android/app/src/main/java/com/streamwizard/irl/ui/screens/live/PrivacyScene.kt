package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.settings.PrivacySceneChoice
import com.streamwizard.irl.stream.InMemoryPrivacyStore
import com.streamwizard.irl.stream.PrivacyStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** The privacy button's OBS side (§7.2 layer 2, SWIRL-51). [holds]: a tap on a scene does not switch. */
enum class PrivacyObs(val holds: Boolean) {
    /** Privacy is off (or going back to the scene from before). */
    OFF(false),

    /** Privacy is on, no privacy scene is set: only the cover. */
    NO_SCENE(false),

    /** The switch to the privacy scene is on its way. */
    SWITCHING(true),

    /** OBS's program scene is the privacy scene. */
    ON_SCENE(true),

    /** Not confirmed: the switch failed and is retried, or the socket to OBS is down. */
    UNCONFIRMED(true),

    /** OBS does not know the privacy scene: no more tries, only the cover. */
    GONE(false),
}

/** The wait between tries, doubling from the first to the last. */
internal const val PRIVACY_RETRY_MIN_MS = 1_000L
internal const val PRIVACY_RETRY_MAX_MS = 5_000L

/** Added to the stream delay before going back: the plugin's own buffer and decoding (capture latency ~2.1 s at a 2 s delay). */
internal const val PRIVACY_FEED_MARGIN_MS = 500L

/** Said when privacy is off but the way back is not made yet: it goes on by itself. */
internal const val PRIVACY_BACK_RETRYING = "OBS is still on the privacy scene, trying to switch back"

/** Said when privacy is off and there is no way back: the scene from before is unknown or gone. */
internal const val PRIVACY_NO_WAY_BACK = "OBS is still on the privacy scene. Pick a scene."

/** Held this long without a switch away: the next one is answered at once again. */
internal const val PRIVACY_CALM_MS = 10_000L

/**
 * Layer 2 of the privacy button (SWIRL-51): while the cover is [StreamCover.Privacy] and a privacy
 * scene is set, switches Cloud OBS to it over the socket and holds it there: a failed or lost
 * switch is retried with backoff (one at a time), a switch elsewhere is switched back, a reconnect
 * re-checks. Privacy off: back to the scene from before, if OBS is still on the privacy scene and
 * that scene still exists. Runs in the app's scope, so it works with the live view closed.
 * [connected]: the socket to Cloud OBS is up. [scope] is main-thread confined, like [scenes].
 * The scene from before and a way back still pending are saved in [store] (SWIRL-441): privacy
 * still on after an app restart goes back to the saved scene, and a way back the socket could
 * not make before the app stopped is made once it is up.
 */
class PrivacyScene(
    private val scenes: CloudObsScenes,
    cover: Flow<StreamCover>,
    choice: Flow<PrivacySceneChoice?>,
    connected: Flow<Boolean>,
    scope: CoroutineScope,
    /** How late the phone's feed reaches OBS now (0 when not live): it still shows the cover card that long after privacy goes off. */
    private val feedDelayMs: () -> Long = { 0L },
    /** Kept across a restart (SWIRL-441): the scene from before, a way back still pending. */
    private val store: PrivacyStore = InMemoryPrivacyStore(),
) {
    private var on = false

    /** No privacy change seen yet in this process: privacy on now is still on from before a restart. */
    private var first = true

    /** The saved scene from before while privacy is still on from before a restart: the way back, whatever scene OBS is on now. */
    private var resumed: String? = null

    /** The scene the hold last switched to or held: the way back starts there, whatever the setting says now. */
    private var lastHeld: String? = null

    /** The program scene when privacy went on; [captured] once it is known. Saved. */
    private var before: String? = store.sceneBefore
        set(v) {
            if (field != v) store.sceneBefore = v
            field = v
        }
    /** A way back pending from before a restart has its scene from before already. */
    private var captured = store.restoreFrom != null

    /** The privacy scene to leave after privacy went off; null: nothing to put back. Saved, so a restart still makes it. */
    private var restoreFrom: String? = store.restoreFrom
        set(v) {
            if (field != v) store.restoreFrom = v
            field = v
        }

    /** This way back has said that it is still trying ([PRIVACY_BACK_RETRYING]): once is enough. */
    private var saidRetrying = false

    /** OBS said it does not know this scene: no more tries until privacy goes on again. */
    private var gone: String? = null

    init {
        scope.launch {
            combine(cover.map { it == StreamCover.Privacy }.distinctUntilChanged(), choice.map { it?.uuid }.distinctUntilChanged(), connected) { o, t, c -> Triple(o, t, c) }
                .collectLatest { (o, target, up) -> follow(o, target, up) }
        }
    }

    private suspend fun follow(privacy: Boolean, target: String?, up: Boolean) {
        if (privacy && !on) {
            // A way back still pending (socket down, retrying): OBS may still be on the privacy scene, keep where it came from.
            if (restoreFrom == null) {
                // Still on from before a restart (SWIRL-441): OBS may still be held on the privacy scene, the saved scene is the way back.
                resumed = before.takeIf { first }
                before = resumed
                captured = false
                lastHeld = null
                // Else the last program scene known now: the socket may be down, and the ingest's backup switch OBS meanwhile.
                if (resumed == null) scenes.view.value.takeIf { it.switching == null }?.currentUuid?.takeIf { it != target }?.let { before = it; captured = true }
            }
            restoreFrom = null
            gone = null
            // A way back even if the hold never runs (socket down): restore() acts only while OBS is on it.
            if (lastHeld == null) lastHeld = target
        }
        first = false
        val wentOff = !privacy && on
        if (wentOff) {
            restoreFrom = lastHeld
            saidRetrying = false
        }
        on = privacy
        when {
            !privacy -> {
                scenes.setPrivacy(PrivacyObs.OFF)
                // Back to the camera scene only once the feed shows the camera, or viewers see the cover card there.
                if (wentOff && restoreFrom != null) delay(feedDelayMs())
                restoreFrom?.let { if (up) restore(it, fresh = wentOff) else if (scenes.view.value.currentUuid == it) sayRetrying() }
            }
            target == null -> scenes.setPrivacy(PrivacyObs.NO_SCENE)
            target == gone -> scenes.setPrivacy(PrivacyObs.GONE)
            !up -> {
                // The ingest's backup holds OBS on the setting now: the way back starts there.
                lastHeld = target
                scenes.setPrivacy(PrivacyObs.UNCONFIRMED)
            }
            else -> hold(target)
        }
    }

    private suspend fun hold(target: String) {
        scenes.setPrivacy(PrivacyObs.SWITCHING)
        var wait = PRIVACY_RETRY_MIN_MS
        // Before answering a switch away: 0 after a calm hold, then 1 s doubling to 5 s.
        var backOff = 0L
        var tried = false
        var asked = false
        while (true) {
            // One switch at a time: also none while another one is on its way.
            val v = scenes.view.first { it.switching == null }
            if (!captured && v.currentUuid == null && !asked) {
                // On before the first scene list (pre-live, OBS booting): ask where OBS is, or the way back is lost.
                asked = true
                scenes.load(quiet = true)
                continue
            }
            if (!captured && v.currentUuid != null) {
                // Still on from before a restart: the saved scene wins, even over where OBS is now (a "connection lost" scene after a drop).
                before = resumed ?: v.currentUuid.takeIf { it != target }
                captured = true
            }
            if (v.currentUuid == target) {
                lastHeld = target
                scenes.setPrivacy(PrivacyObs.ON_SCENE)
                wait = PRIVACY_RETRY_MIN_MS
                tried = false
                // Switched elsewhere (or a reconnect's reload says so): back to it. The phone wins, but backs
                // off when switched away again soon, so it does not fight another switcher at full speed.
                if (withTimeoutOrNull(PRIVACY_CALM_MS) { scenes.view.first { it.currentUuid != target } } == null) {
                    backOff = 0
                    scenes.view.first { it.currentUuid != target }
                }
                if (backOff > 0) {
                    scenes.setPrivacy(PrivacyObs.UNCONFIRMED)
                    delay(backOff)
                }
                backOff = (backOff * 2).coerceIn(PRIVACY_RETRY_MIN_MS, PRIVACY_RETRY_MAX_MS)
                continue
            }
            scenes.setPrivacy(if (tried) PrivacyObs.UNCONFIRMED else PrivacyObs.SWITCHING)
            tried = true
            lastHeld = target
            val result = scenes.switchForPrivacy(target)
            if ((result as? ObsCommandResult.Failed)?.error == ObsCommandError.UNKNOWN_SCENE) {
                gone = target
                scenes.setPrivacy(PrivacyObs.GONE)
                scenes.say(obsCommandMessage(ObsCommandError.UNKNOWN_SCENE))
                return
            }
            if (scenes.view.value.currentUuid == target) continue
            // No answer, an error (RATE_LIMITED too) or an answer older than a scene event: wait, then again.
            scenes.setPrivacy(PrivacyObs.UNCONFIRMED)
            delay(wait)
            wait = (wait * 2).coerceAtMost(PRIVACY_RETRY_MAX_MS)
        }
    }

    /**
     * Back from [from] to [before]. [fresh]: straight from the tap with the socket up, the view is
     * current. Else (a reconnect, a restart) it may be stale: OBS is asked first, and while it does
     * not answer the way back stays pending (backoff, or the next reconnect), never cleared on a guess.
     */
    private suspend fun restore(from: String, fresh: Boolean) {
        var wait = PRIVACY_RETRY_MIN_MS
        var known = fresh && scenes.view.value.currentUuid != null
        while (true) {
            if (!known) {
                known = scenes.load(quiet = true)
                if (!known) {
                    delay(wait)
                    wait = (wait * 2).coerceAtMost(PRIVACY_RETRY_MAX_MS)
                    continue
                }
            }
            val v = scenes.view.first { it.switching == null }
            val back = before
            // Moved on already: OBS stays as it is.
            if (v.currentUuid != from) break
            // Nothing (left) to go back to: only the streamer can pick a scene now.
            if (back == null || back == from || v.scenes.none { it.uuid == back }) {
                scenes.say(PRIVACY_NO_WAY_BACK)
                break
            }
            val result = scenes.switchForPrivacy(back)
            if (scenes.view.value.currentUuid != from) break
            if ((result as? ObsCommandResult.Failed)?.error == ObsCommandError.UNKNOWN_SCENE) {
                scenes.say(PRIVACY_NO_WAY_BACK)
                break
            }
            sayRetrying()
            delay(wait)
            wait = (wait * 2).coerceAtMost(PRIVACY_RETRY_MAX_MS)
        }
        restoreFrom = null
    }

    private fun sayRetrying() {
        if (saidRetrying) return
        saidRetrying = true
        scenes.say(PRIVACY_BACK_RETRYING)
    }
}
