package com.streamwizard.irl.switcher

import android.os.SystemClock
import com.streamwizard.irl.chat.WsSubscriber
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** The rest-api calls the switcher makes; [AutoSwitcherApi] in the app, a fake in tests. */
interface SwitcherBackend {
    suspend fun read(): SwitcherResult
    suspend fun change(change: SwitcherChange): SwitcherResult
    suspend fun hold(sceneUuid: String, sceneName: String?): SwitcherResult
    suspend fun release(): SwitcherResult
}

/** UNKNOWN: not asked yet; OFFLINE: the last read failed (the last known values stay); UNSUPPORTED: an older server. */
enum class SwitcherReach { UNKNOWN, LOADING, OK, OFFLINE, UNSUPPORTED }

/** A status frame and when it came ([atMs], elapsed realtime). */
data class SwitcherFrame(val status: SwitcherStatus, val atMs: Long)

/**
 * The auto switcher on the phone (SWIRL-491): the read model for the Switcher tab and the live
 * view, the status frames from the ws-server socket while the live view shows, and the hold a
 * scene tap makes. One per process; main thread ([scope] on Main).
 *
 * Order: holds and releases go out one at a time, and of several waiting only the newest; a read
 * that started before a write never overwrites what the write answered. Sign-out ([clear])
 * cancels everything on its way, and an answer for the old account lands nowhere.
 */
class AutoSwitcher(
    private val backend: SwitcherBackend,
    scope: CoroutineScope,
    /** The app's ws-server socket; null when it may not open. */
    private val subscriber: () -> WsSubscriber?,
    /** A short notice in the live view's hint and the notification (`CloudObsScenes.say`). */
    private val say: (String) -> Unit,
    private val elapsedMs: () -> Long = SystemClock::elapsedRealtime,
) {
    /** The account's work (reads, writes, saves): [clear] cancels it. */
    private val work = scope + SupervisorJob(scope.coroutineContext[Job])
    private val main = scope

    private val _settings = MutableStateFlow<SwitcherSettings?>(null)

    /** The last values the server gave; kept when offline. */
    val settings: StateFlow<SwitcherSettings?> = _settings.asStateFlow()

    private val _reach = MutableStateFlow(SwitcherReach.UNKNOWN)
    val reach: StateFlow<SwitcherReach> = _reach.asStateFlow()

    private val _frame = MutableStateFlow<SwitcherFrame?>(null)
    val frame: StateFlow<SwitcherFrame?> = _frame.asStateFlow()

    private val _actedAtMs = MutableStateFlow<Long?>(null)

    /** When this phone last held or released (elapsed realtime); the saved row wins for a moment after it. */
    val actedAtMs: StateFlow<Long?> = _actedAtMs.asStateFlow()

    private val _releasing = MutableStateFlow(false)
    val releasing: StateFlow<Boolean> = _releasing.asStateFlow()

    val editor = SwitcherEditor(work, settings, save = ::saveChange)

    private var liveShown = false
    private var frames: Job? = null
    private var reading: Job? = null
    private var lastReadAtMs: Long? = null

    /** Bumped by [clear]: an answer for an older account is dropped. */
    private var generation = 0

    /** Bumped as a write starts and as it ends: a read that saw it change is older than the write. */
    private var writes = 0
    private var writesInFlight = 0

    /** A read was dropped for a write: read again once no write is on its way. */
    private var readAgain = false

    private val holdOrder = Mutex()
    private var holdIntents = 0

    /** The live view shows (true) or not: status frames are asked for only then, and only while the switcher is on. */
    fun setLiveShown(shown: Boolean) {
        liveShown = shown
        if (shown) {
            subscriber()?.let { s -> if (frames == null) frames = main.launch { s.feed.switcher.collect(::onStatus) } }
            refresh()
        }
        updateSocket()
    }

    /**
     * Reads the settings again (the tab opens, the live view shows, a write found the switcher off).
     * Not when a read started less than [maxAgeMs] ago.
     */
    fun refresh(maxAgeMs: Long = 0) {
        if (reading?.isActive == true) return
        val now = elapsedMs()
        if (maxAgeMs > 0 && lastReadAtMs?.let { now - it < maxAgeMs } == true) return
        lastReadAtMs = now
        if (_settings.value == null) _reach.value = SwitcherReach.LOADING
        val gen = generation
        val since = writes
        reading = work.launch {
            val result = backend.read()
            if (gen != generation) return@launch
            when (result) {
                // A write started or ended meanwhile: its answer is newer than this one.
                is SwitcherResult.Ok -> if (since == writes) accept(result.settings) else dropped()
                SwitcherResult.Unsupported -> {
                    _settings.value = null
                    _reach.value = SwitcherReach.UNSUPPORTED
                }
                else -> _reach.value = SwitcherReach.OFFLINE
            }
            updateSocket()
            // Dropped for a write that has ended meanwhile: read once more.
            if (readAgain && writesInFlight == 0) {
                readAgain = false
                reading = null
                refresh()
            }
        }
    }

    /**
     * While the live view leans on the saved row (no status frames): read it again, at most once a
     * minute, so a hold released elsewhere goes. Runs until cancelled.
     */
    suspend fun refreshWhileNoFrames() {
        while (true) {
            refresh(maxAgeMs = NO_FRAMES_REFRESH_MS)
            delay(NO_FRAMES_REFRESH_MS)
        }
    }

    /**
     * A tap in the scene list or the notification (SWIRL-491) whose scene is on air: while the
     * switcher is on, it also holds that scene, like the deck, so the switcher does not take it
     * back. [switched]: the tap switched OBS (else the scene was on air already). Privacy makes
     * none (`CloudObsScenes` does not call this for it).
     */
    fun holdTapped(sceneUuid: String, sceneName: String?, switched: Boolean = true) {
        if (_settings.value?.setup != SwitcherSetup.ON) return
        ordered(release = false, send = { backend.hold(sceneUuid, sceneName) }) { result ->
            when (result) {
                is SwitcherResult.Ok -> acted(result.settings)
                SwitcherResult.Off, SwitcherResult.NoSetup -> refresh()
                SwitcherResult.NoPlan -> say(if (switched) HOLD_NO_PLAN else HOLD_NOT_SET_NO_PLAN)
                else -> say(if (switched) HOLD_FAILED else HOLD_NOT_SET)
            }
        }
    }

    /** The live view's Release. */
    fun release() {
        if (_releasing.value) return
        _releasing.value = true
        ordered(release = true, send = { backend.release() }) { result ->
            when (result) {
                is SwitcherResult.Ok -> acted(result.settings)
                SwitcherResult.Off, SwitcherResult.NoSetup -> refresh()
                else -> say(RELEASE_FAILED)
            }
        }
    }

    /** Sign-out: nothing of this account stays, and nothing on its way lands. */
    fun clear() {
        generation++
        readAgain = false
        work.coroutineContext[Job]?.cancelChildren()
        editor.reset()
        _settings.value = null
        _frame.value = null
        _actedAtMs.value = null
        _releasing.value = false
        _reach.value = SwitcherReach.UNKNOWN
        lastReadAtMs = null
        updateSocket()
    }

    internal fun onStatus(status: SwitcherStatus) {
        _frame.value = SwitcherFrame(status, elapsedMs())
    }

    /**
     * One hold or release at a time, in order; of several waiting only the newest goes out. [handle]
     * runs after the write has ended, so a read it starts counts as newer than the write.
     */
    private fun ordered(release: Boolean, send: suspend () -> SwitcherResult, handle: (SwitcherResult) -> Unit) {
        val intent = ++holdIntents
        val gen = generation
        work.launch {
            try {
                holdOrder.withLock {
                    if (intent != holdIntents || gen != generation) return@withLock
                    val result = writing { send() }
                    if (gen == generation) handle(result)
                }
            } finally {
                if (release && gen == generation) _releasing.value = false
            }
        }
    }

    private suspend fun saveChange(change: SwitcherChange): SwitcherResult {
        val gen = generation
        val result = writing { backend.change(change) }
        if (gen == generation) {
            when (result) {
                is SwitcherResult.Ok -> accept(result.settings)
                SwitcherResult.Off, SwitcherResult.NoSetup, SwitcherResult.Changed -> refresh()
                else -> Unit
            }
        }
        return result
    }

    private suspend fun <T> writing(block: suspend () -> T): T {
        writes++
        writesInFlight++
        try {
            return block()
        } finally {
            writes++
            writesInFlight--
            // A read dropped for this write: read again now it has ended, whatever it answered.
            if (writesInFlight == 0 && readAgain) {
                readAgain = false
                refresh()
            }
        }
    }

    /** A read answered for a write that started or ended meanwhile: read again once no write is on its way. */
    private fun dropped() {
        _reach.value = SwitcherReach.OK
        readAgain = true
    }

    private fun acted(settings: SwitcherSettings) {
        _actedAtMs.value = elapsedMs()
        accept(settings)
    }

    private fun accept(settings: SwitcherSettings) {
        _settings.value = settings
        _reach.value = SwitcherReach.OK
        updateSocket()
    }

    private fun updateSocket() {
        subscriber()?.setSwitcher(liveShown && _settings.value?.setup == SwitcherSetup.ON)
    }

    companion object {
        /** The saved row is read again at most this often while no status frames come. */
        const val NO_FRAMES_REFRESH_MS = 60_000L
        const val HOLD_FAILED = "Scene switched, but the hold did not stick. Tap the scene again."
        const val HOLD_NOT_SET = "The hold did not stick. Tap the scene again."
        const val HOLD_NO_PLAN = "Scene switched, but not held. A hold needs an active Cloud OBS plan."
        const val HOLD_NOT_SET_NO_PLAN = "Scene not held. A hold needs an active Cloud OBS plan."
        const val RELEASE_FAILED = "Could not release the hold. Try again."
    }
}
