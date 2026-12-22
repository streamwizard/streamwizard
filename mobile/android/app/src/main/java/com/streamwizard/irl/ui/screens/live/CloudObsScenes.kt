package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.net.ObsScenes
import android.os.SystemClock
import com.streamwizard.irl.obs.ObsSceneChange
import com.streamwizard.irl.obs.ObsSceneEvent
import com.streamwizard.irl.obs.ObsSceneItem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.consumeEach
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The scene list in the live view (SWIRL-419). [switching]: a switch to that scene is on its way.
 * [items]: the sources of scene [itemsScene] (SWIRL-50); [toggling]: their ids with a toggle on its way.
 * [switchError]: why the last switch failed, for the notification (it has no hint); gone after
 * [SWITCH_ERROR_MS] or the next scene change.
 */
data class ScenesView(
    val scenes: List<ObsScene> = emptyList(),
    val currentUuid: String? = null,
    val loading: Boolean = false,
    val switching: String? = null,
    val items: List<ObsSceneItem> = emptyList(),
    val itemsScene: String? = null,
    val toggling: Set<Int> = emptySet(),
    val switchError: String? = null,
    /** The privacy button's OBS side (SWIRL-51); while it holds, a tap on a scene does not switch. */
    val privacy: PrivacyObs = PrivacyObs.OFF,
) {
    /** The program scene's sources; null until they are loaded (an older scene's are not shown). */
    val sources: List<ObsSceneItem>? get() = items.takeIf { itemsScene != null && itemsScene == currentUuid }
}

/** A switch event for this phone's switch on its way, or within this long after its answer, is its own. */
internal const val OWN_SWITCH_MS = 5_000L

/** A tap on a scene while the privacy hold has OBS on the privacy scene (SWIRL-51). */
internal const val PRIVACY_HOLDS_SCENE = "Turn off privacy to switch scenes"

/** How long the notification shows a failed switch. */
internal const val SWITCH_ERROR_MS = 10_000L

/** The live view's notice for a program scene switch this phone did not make (SWIRL-50; who: SWIRL-61). */
internal fun switchedElsewhere(name: String) = "Scene → $name · switched elsewhere"

/** The short notice for a failed command. */
internal fun obsCommandMessage(error: ObsCommandError): String = when (error) {
    ObsCommandError.NOT_SIGNED_IN -> "Sign in again to switch scenes"
    ObsCommandError.NO_INSTANCE -> "No Cloud OBS on this account"
    ObsCommandError.NOT_RUNNING -> "Cloud OBS isn't running"
    ObsCommandError.UNKNOWN_SCENE -> "That scene is gone, list updated"
    ObsCommandError.RATE_LIMITED -> "Too many switches, wait a moment"
    ObsCommandError.UNREACHABLE -> "Cloud OBS didn't answer"
    ObsCommandError.OBS_REFUSED -> "OBS refused the request"
    ObsCommandError.FAILED -> "Couldn't reach Cloud OBS"
}

/** The short notice for a failed source toggle. */
internal fun sourceCommandMessage(error: ObsCommandError): String = when (error) {
    ObsCommandError.UNKNOWN_SCENE -> "That source is gone, list updated"
    ObsCommandError.NOT_SIGNED_IN -> "Sign in again to switch sources"
    else -> obsCommandMessage(error)
}

/**
 * Cloud OBS scenes (SWIRL-419, SWIRL-431): [load] and [switch] go over the OBS socket; the current
 * scene also follows its events ([follow]), so a switch made elsewhere shows too. The program
 * scene's sources (SWIRL-50) load while [follow] runs and toggle with [toggle].
 * Main thread only, like [CloudObsControl]. One per process.
 */
class CloudObsScenes(
    private val list: suspend () -> ObsCommandResult<ObsScenes>,
    private val requestSwitch: suspend (String) -> ObsCommandResult<String>,
    private val listItems: suspend (sceneUuid: String) -> ObsCommandResult<List<ObsSceneItem>>,
    private val requestToggle: suspend (sceneUuid: String, itemId: Int, enabled: Boolean) -> ObsCommandResult<Unit>,
    /** Outlives the screens, so a switch on its way still lands (the app's scope on Main). */
    private val scope: CoroutineScope,
    private val nowMs: () -> Long = SystemClock::elapsedRealtime,
    /**
     * A tap's scene is on air (uuid, name, switched: the tap switched OBS, else it was on air): the
     * auto switcher holds it (SWIRL-491). Not after a failed switch, nor for privacy.
     */
    private val onTap: (String, String?, Boolean) -> Unit = { _, _, _ -> },
) {
    private val _view = MutableStateFlow(ScenesView())
    val view: StateFlow<ScenesView> = _view.asStateFlow()

    private val _errors = MutableSharedFlow<String>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** A short message per failed command, for the live view's hint. */
    val errors: SharedFlow<String> = _errors

    private val _notices = MutableSharedFlow<String>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    /** "Scene → BRB · switched elsewhere" for a program scene switch this phone did not ask for. */
    val notices: SharedFlow<String> = _notices

    /** Bumped by every scene event: an answer to a request sent before one does not undo it. */
    private var events = 0

    /** The same for the sources: bumped by every source event. */
    private var itemEvents = 0

    /** This phone's last switch: its scene uuid and when its answer came. */
    private var ownSwitch: Pair<String, Long>? = null
    private var switchErrorJob: Job? = null

    /** A source reload is due; [follow] does them, one at a time. */
    private val itemReloads = Channel<Unit>(Channel.CONFLATED)

    /** Asks for the scenes; a failure keeps the last list (false). [quiet]: no notice for a failure (a background reload). */
    suspend fun load(quiet: Boolean = false): Boolean {
        val since = events
        _view.update { it.copy(loading = true) }
        val result = try {
            list()
        } finally {
            _view.update { it.copy(loading = false) }
        }
        when (result) {
            is ObsCommandResult.Ok -> {
                _view.update { it.copy(scenes = result.value.scenes, currentUuid = if (events == since) result.value.currentUuid else it.currentUuid) }
                // Sources changed while the socket was down show too.
                itemReloads.trySend(Unit)
            }
            is ObsCommandResult.Failed -> if (!quiet) _errors.tryEmit(obsCommandMessage(result.error))
        }
        return result is ObsCommandResult.Ok
    }

    /** Reloads quietly each time the OBS socket gets [connected]: changes missed while it was down show. */
    suspend fun reloadOnConnect(connected: Flow<Boolean>) = connected.filter { it }.collect { load(quiet = true) }

    /**
     * The OBS socket's scene events: the program scene moves at once; a changed list reloads quietly
     * on its own path, a burst of them is one reload after the one in flight. The sources follow
     * the program scene: they load when it changes and reload quietly the same way.
     */
    suspend fun follow(events: Flow<ObsSceneEvent>): Unit = coroutineScope {
        val reloads = Channel<Unit>(Channel.CONFLATED)
        launch { reloads.consumeEach { load(quiet = true) } }
        // Not consumeEach: the channel outlives this follow.
        launch { for (u in itemReloads) loadItems() }
        launch { _view.map { it.currentUuid }.distinctUntilChanged().collect { itemReloads.trySend(Unit) } }
        events.collect {
            when (it) {
                is ObsSceneEvent.Changed -> onSceneChanged(it.change)
                ObsSceneEvent.ListChanged -> reloads.trySend(Unit)
                is ObsSceneEvent.ItemEnabled -> onItemEnabled(it.sceneUuid, it.itemId, it.enabled)
                is ObsSceneEvent.ItemsChanged -> if (it.sceneUuid == _view.value.currentUuid) {
                    itemEvents++
                    itemReloads.trySend(Unit)
                }
            }
        }
    }

    /** The program scene's sources; quiet, a failure keeps the last ones. */
    private suspend fun loadItems() {
        val uuid = _view.value.currentUuid ?: return
        val since = itemEvents
        val result = listItems(uuid)
        if (result !is ObsCommandResult.Ok || _view.value.currentUuid != uuid) return
        // An event since the ask: this answer may be older than it, so ask again.
        if (itemEvents != since) itemReloads.trySend(Unit) else _view.update { it.copy(items = result.value, itemsScene = uuid) }
    }

    /** A tap on a source's switch; null when its sources are not shown or a toggle of it is on its way. */
    fun toggle(itemId: Int, enabled: Boolean): Job? {
        val v = _view.value
        val uuid = v.itemsScene?.takeIf { v.sources != null } ?: return null
        if (itemId in v.toggling) return null
        _view.update { it.copy(toggling = it.toggling + itemId) }
        val since = itemEvents
        return scope.launch {
            try {
                when (val result = requestToggle(uuid, itemId, enabled)) {
                    is ObsCommandResult.Ok -> if (itemEvents == since) setItem(uuid, itemId, enabled)
                    is ObsCommandResult.Failed -> {
                        _errors.tryEmit(sourceCommandMessage(result.error))
                        if (result.error == ObsCommandError.UNKNOWN_SCENE) itemReloads.trySend(Unit)
                    }
                }
            } finally {
                _view.update { it.copy(toggling = it.toggling - itemId) }
            }
        }
    }

    /** OBS's SceneItemEnableStateChanged; one in another scene (or a group's child) is ignored. */
    fun onItemEnabled(sceneUuid: String, itemId: Int, enabled: Boolean) {
        if (sceneUuid != _view.value.currentUuid) return
        itemEvents++
        setItem(sceneUuid, itemId, enabled)
    }

    private fun setItem(sceneUuid: String, itemId: Int, enabled: Boolean) = _view.update { v ->
        if (v.itemsScene != sceneUuid) v else v.copy(items = v.items.map { if (it.id == itemId) it.copy(enabled = enabled) else it })
    }

    /** Sign-out: nothing of this account stays. */
    fun clear() {
        events++
        itemEvents++
        ownSwitch = null
        switchErrorJob?.cancel()
        // The privacy hold sets its own state; it follows the cover, not the account.
        _view.value = ScenesView(privacy = _view.value.privacy)
    }

    /** The privacy hold's state (SWIRL-51), for the cover pill and the block on scene taps. */
    fun setPrivacy(privacy: PrivacyObs) = _view.update { it.copy(privacy = privacy) }

    /** A short notice in the live view's hint and the notification. */
    fun say(message: String) {
        _errors.tryEmit(message)
        setSwitchError(message)
    }

    /**
     * A tap on a scene; null when it is current already, a switch is on its way or the privacy hold has the scene.
     * [hold]: once it is on air the scene is also held for the auto switcher (SWIRL-491), also the
     * current one; "Go back" does not hold.
     */
    fun switch(uuid: String, hold: Boolean = true): Job? {
        val v = _view.value
        if (v.switching != null) return null
        if (v.privacy.holds) {
            if (v.currentUuid != uuid) say(PRIVACY_HOLDS_SCENE)
            return null
        }
        val name = v.scenes.find { it.uuid == uuid }?.name
        if (v.currentUuid == uuid) {
            if (hold) onTap(uuid, name, false)
            return null
        }
        return send(uuid)?.let { go -> scope.launch { if (go() is ObsCommandResult.Ok && hold) onTap(uuid, name, true) } }
    }

    /**
     * The privacy hold's switch (SWIRL-51): past its own block, quiet (the hold says what goes wrong),
     * and it waits for the answer. Null when not sent: current already or a switch is on its way.
     * Runs in [scope]: when privacy goes off meanwhile, the answer still lands, so the way back sees it.
     */
    suspend fun switchForPrivacy(uuid: String): ObsCommandResult<String>? = send(uuid, quiet = true)?.let { scope.async { it() }.await() }

    /** Marks the switch on its way at once (a second tap is refused); the returned part waits for the answer. */
    private fun send(uuid: String, quiet: Boolean = false): (suspend () -> ObsCommandResult<String>)? {
        val v = _view.value
        if (v.switching != null || v.currentUuid == uuid) return null
        setSwitchError(null)
        _view.update { it.copy(switching = uuid) }
        val since = events
        return {
            val result = try {
                requestSwitch(uuid).also { r ->
                    when (r) {
                        is ObsCommandResult.Ok -> if (events == since) _view.update { it.copy(currentUuid = r.value) }
                        is ObsCommandResult.Failed -> if (!quiet) {
                            _errors.tryEmit(obsCommandMessage(r.error))
                            setSwitchError("Switch failed: ${obsCommandMessage(r.error)}")
                        }
                    }
                }
            } finally {
                // From the answer: its event may come just after it.
                ownSwitch = uuid to nowMs()
                _view.update { it.copy(switching = null) }
            }
            if ((result as? ObsCommandResult.Failed)?.error == ObsCommandError.UNKNOWN_SCENE) load(quiet)
            result
        }
    }

    /** OBS's CurrentProgramSceneChanged; the socket is to the account's one Cloud OBS. */
    fun onSceneChanged(change: ObsSceneChange) {
        events++
        setSwitchError(null)
        val v = _view.value
        val own = v.switching == change.sceneUuid ||
            ownSwitch?.let { (uuid, at) -> uuid == change.sceneUuid && nowMs() - at <= OWN_SWITCH_MS } == true
        if (own) ownSwitch = null
        if (!own && v.currentUuid != change.sceneUuid) {
            _notices.tryEmit(switchedElsewhere(change.sceneName.ifBlank { v.scenes.find { it.uuid == change.sceneUuid }?.name ?: "another scene" }))
        }
        _view.update { v ->
        // A rename since the last list shows at once.
            v.copy(currentUuid = change.sceneUuid, scenes = v.scenes.map { if (it.uuid == change.sceneUuid && change.sceneName.isNotBlank()) it.copy(name = change.sceneName) else it })
        }
    }

    private fun setSwitchError(message: String?) {
        switchErrorJob?.cancel()
        _view.update { it.copy(switchError = message) }
        if (message != null) {
            switchErrorJob = scope.launch {
                delay(SWITCH_ERROR_MS)
                _view.update { it.copy(switchError = null) }
            }
        }
    }
}
