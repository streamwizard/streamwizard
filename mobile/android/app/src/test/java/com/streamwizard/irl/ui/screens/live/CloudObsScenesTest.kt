package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.net.ObsScenes
import com.streamwizard.irl.obs.ObsSceneChange
import com.streamwizard.irl.obs.ObsSceneEvent
import com.streamwizard.irl.obs.ObsSceneItem
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-419: the scene list's state. */
class CloudObsScenesTest {

    private val a = ObsScene("a", "Intro")
    private val b = ObsScene("b", "Live")
    private val c = ObsScene("c", "BRB")
    private var listAnswer: ObsCommandResult<ObsScenes> = ObsCommandResult.Ok(ObsScenes("a", listOf(a, b, c)))
    private var lists = 0
    private var switchAnswer: suspend (String) -> ObsCommandResult<String> = { ObsCommandResult.Ok(it) }

    /** Unconfined: a switch runs to its end (or first real suspension) before switch() returns. */
    private val scope = CoroutineScope(UnconfinedTestDispatcher())
    private var now = 0L
    private val itemAnswers = mutableMapOf<String, ObsCommandResult<List<ObsSceneItem>>>()
    private val itemAsks = mutableListOf<String>()
    private var itemGate: CompletableDeferred<Unit>? = null
    private var toggleAnswer: suspend () -> ObsCommandResult<Unit> = { ObsCommandResult.Ok(Unit) }
    private val toggles = mutableListOf<Triple<String, Int, Boolean>>()

    private fun make(list: suspend () -> ObsCommandResult<ObsScenes>, switch: suspend (String) -> ObsCommandResult<String>) = CloudObsScenes(
        list,
        switch,
        { uuid ->
            itemAsks += uuid
            itemGate?.await()
            itemAnswers[uuid] ?: ObsCommandResult.Failed(ObsCommandError.UNREACHABLE)
        },
        { uuid, id, on -> toggles += Triple(uuid, id, on); toggleAnswer() },
        scope,
        nowMs = { now },
    )

    private val scenes = make({ lists++; listAnswer }, { switchAnswer(it) })
    private val errors = mutableListOf<String>()
    private val notices = mutableListOf<String>()

    private fun collectErrors() = scope.launch { scenes.errors.collect { errors += it } }

    @Test
    fun `load shows the list and the current scene`() = runTest {
        scenes.load()
        assertEquals(ScenesView(listOf(a, b, c), "a"), scenes.view.value)
    }

    @Test
    fun `a failed load keeps the last list and says why`() = runTest {
        collectErrors()
        scenes.load()
        listAnswer = ObsCommandResult.Failed(ObsCommandError.NOT_RUNNING)
        scenes.load()
        assertEquals(ScenesView(listOf(a, b, c), "a"), scenes.view.value)
        assertEquals(listOf("Cloud OBS isn't running"), errors)
    }

    @Test
    fun `the ws event moves the highlight and carries a rename`() = runTest {
        scenes.load()
        scenes.onSceneChanged(ObsSceneChange("b", "Live 2"))
        assertEquals(ScenesView(listOf(a, b.copy(name = "Live 2"), c), "b"), scenes.view.value)
        // A scene made after the list is current; nothing in the list is highlighted.
        scenes.onSceneChanged(ObsSceneChange("z", "New"))
        assertEquals("z", scenes.view.value.currentUuid)
    }

    @Test
    fun `a switch shows its answer, one at a time, not to the current scene`() = runTest {
        scenes.load()
        assertNull(scenes.switch("a"))
        val gate = CompletableDeferred<Unit>()
        switchAnswer = { gate.await(); ObsCommandResult.Ok(it) }
        scenes.switch("b")
        assertEquals("b", scenes.view.value.switching)
        // c is neither current nor on its way: only the busy switch keeps it out.
        assertNull("a second tap waits", scenes.switch("c"))
        gate.complete(Unit)
        assertEquals(ScenesView(listOf(a, b, c), "b"), scenes.view.value)
    }

    @Test
    fun `a switch answer does not undo a ws event that came after the tap`() = runTest {
        scenes.load()
        val gate = CompletableDeferred<Unit>()
        switchAnswer = { gate.await(); ObsCommandResult.Ok(it) }
        scenes.switch("b")
        scenes.onSceneChanged(ObsSceneChange("c", "BRB"))
        gate.complete(Unit)
        assertEquals("c", scenes.view.value.currentUuid)
        assertNull(scenes.view.value.switching)
    }

    @Test
    fun `a list answer does not undo a ws event that came after the request, but still brings the list`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val slow = make({ gate.await(); listAnswer }, { ObsCommandResult.Ok(it) })
        val job = scope.launch { slow.load() }
        slow.onSceneChanged(ObsSceneChange("b", "Live"))
        gate.complete(Unit)
        job.join()
        assertEquals(ScenesView(listOf(a, b, c), "b"), slow.view.value)
    }

    @Test
    fun `each open of the scene socket reloads quietly`() = runTest {
        collectErrors()
        val connected = MutableStateFlow(false)
        val job = scope.launch { scenes.reloadOnConnect(connected) }
        assertEquals(0, lists)
        connected.value = true
        assertEquals(1, lists)
        connected.value = false
        listAnswer = ObsCommandResult.Failed(ObsCommandError.UNREACHABLE)
        connected.value = true
        assertEquals(2, lists)
        assertEquals("a background reload shows no notice", emptyList<String>(), errors)
        job.cancel()
    }

    @Test
    fun `scene events move the highlight, a changed list reloads quietly`() = runTest {
        collectErrors()
        scenes.load()
        val events = MutableSharedFlow<ObsSceneEvent>()
        val job = scope.launch { scenes.follow(events) }
        events.emit(ObsSceneEvent.Changed(ObsSceneChange("c", "BRB")))
        assertEquals("c", scenes.view.value.currentUuid)
        listAnswer = ObsCommandResult.Failed(ObsCommandError.UNREACHABLE)
        events.emit(ObsSceneEvent.ListChanged)
        assertEquals(2, lists)
        assertEquals("a background reload shows no notice", emptyList<String>(), errors)
        job.cancel()
    }

    /** A CloudObsScenes whose list waits for [gate] (once completed, later lists answer at once). */
    private fun gated(gate: CompletableDeferred<Unit>) = make({ lists++; gate.await(); listAnswer }, { ObsCommandResult.Ok(it) })

    @Test
    fun `a program scene change is applied while a list reload is in flight`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val slow = gated(gate)
        val events = MutableSharedFlow<ObsSceneEvent>()
        val job = scope.launch { slow.follow(events) }
        events.emit(ObsSceneEvent.ListChanged)
        assertEquals(1, lists)
        events.emit(ObsSceneEvent.Changed(ObsSceneChange("c", "BRB")))
        assertEquals("c", slow.view.value.currentUuid)
        gate.complete(Unit)
        assertEquals("the older list answer does not undo the event", ScenesView(listOf(a, b, c), "c"), slow.view.value)
        job.cancel()
    }

    @Test
    fun `a burst of list events during a reload is one more reload`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val slow = gated(gate)
        val events = MutableSharedFlow<ObsSceneEvent>()
        val job = scope.launch { slow.follow(events) }
        events.emit(ObsSceneEvent.ListChanged)
        repeat(5) { events.emit(ObsSceneEvent.ListChanged) }
        assertEquals(1, lists)
        gate.complete(Unit)
        assertEquals(2, lists)
        job.cancel()
    }

    @Test
    fun `sign-out clears the list`() = runTest {
        scenes.load()
        scenes.clear()
        assertEquals(ScenesView(), scenes.view.value)
    }

    @Test
    fun `a failed switch keeps the scene and says why`() = runTest {
        collectErrors()
        scenes.load()
        switchAnswer = { ObsCommandResult.Failed(ObsCommandError.RATE_LIMITED) }
        scenes.switch("b")
        assertEquals(ScenesView(listOf(a, b, c), "a", switchError = "Switch failed: Too many switches, wait a moment"), scenes.view.value)
        assertEquals(listOf("Too many switches, wait a moment"), errors)
        assertEquals(1, lists)
    }

    @Test
    fun `an unknown scene says so and loads the list again`() = runTest {
        collectErrors()
        scenes.load()
        listAnswer = ObsCommandResult.Ok(ObsScenes("a", listOf(a)))
        switchAnswer = { ObsCommandResult.Failed(ObsCommandError.UNKNOWN_SCENE) }
        scenes.switch("b")
        assertEquals(2, lists)
        assertEquals(listOf(a), scenes.view.value.scenes)
        assertEquals("a", scenes.view.value.currentUuid)
        assertEquals(listOf(obsCommandMessage(ObsCommandError.UNKNOWN_SCENE)), errors)
    }

    // SWIRL-50: the program scene's sources.

    private val cam = ObsSceneItem(1, "Camera", true)
    private val alerts = ObsSceneItem(2, "Alerts", false)

    /** [scenes] loaded with "a" on air and following [events]. */
    private suspend fun following(events: MutableSharedFlow<ObsSceneEvent>) = scope.launch { scenes.follow(events) }.also { scenes.load() }

    @Test
    fun `the sources of the program scene load, and the new scene's when it changes`() = runTest {
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam, alerts))
        itemAnswers["b"] = ObsCommandResult.Ok(listOf(alerts))
        val events = MutableSharedFlow<ObsSceneEvent>()
        val job = following(events)
        assertEquals(listOf(cam, alerts), scenes.view.value.sources)
        events.emit(ObsSceneEvent.Changed(ObsSceneChange("b", "Live")))
        assertEquals(listOf(alerts), scenes.view.value.sources)
        assertEquals(listOf("a", "b"), itemAsks.distinct())
        job.cancel()
    }

    @Test
    fun `an older scene's sources are not shown while the new ones load`() = runTest {
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam))
        val events = MutableSharedFlow<ObsSceneEvent>()
        val job = following(events)
        itemGate = CompletableDeferred()
        events.emit(ObsSceneEvent.Changed(ObsSceneChange("b", "Live")))
        assertNull(scenes.view.value.sources)
        job.cancel()
    }

    @Test
    fun `a toggle shows its answer, a failure says why and keeps the state`() = runTest {
        collectErrors()
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam, alerts))
        val job = following(MutableSharedFlow())
        scenes.toggle(2, true)
        assertEquals(listOf(Triple("a", 2, true)), toggles)
        assertEquals(listOf(cam, alerts.copy(enabled = true)), scenes.view.value.sources)
        toggleAnswer = { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) }
        scenes.toggle(1, false)
        assertEquals(listOf(cam, alerts.copy(enabled = true)), scenes.view.value.sources)
        assertEquals(listOf(obsCommandMessage(ObsCommandError.UNREACHABLE)), errors)
        assertEquals(emptySet<Int>(), scenes.view.value.toggling)
        job.cancel()
    }

    @Test
    fun `a gone source says so and reloads the sources`() = runTest {
        collectErrors()
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam, alerts))
        val job = following(MutableSharedFlow())
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam))
        toggleAnswer = { ObsCommandResult.Failed(ObsCommandError.UNKNOWN_SCENE) }
        scenes.toggle(2, true)
        assertEquals(listOf("That source is gone, list updated"), errors)
        assertEquals(listOf(cam), scenes.view.value.sources)
        job.cancel()
    }

    @Test
    fun `a toggle answer does not undo a source event that came after the tap, one toggle per source at a time`() = runTest {
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam, alerts))
        val job = following(MutableSharedFlow())
        val gate = CompletableDeferred<Unit>()
        toggleAnswer = { gate.await(); ObsCommandResult.Ok(Unit) }
        scenes.toggle(1, false)
        assertNull("a second tap waits", scenes.toggle(1, false))
        assertEquals(setOf(1), scenes.view.value.toggling)
        scenes.onItemEnabled("a", 1, true)
        gate.complete(Unit)
        assertEquals(listOf(cam, alerts), scenes.view.value.sources)
        job.cancel()
    }

    @Test
    fun `source events - one item moves, a changed list of the program scene reloads, other scenes change nothing`() = runTest {
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam, alerts))
        val events = MutableSharedFlow<ObsSceneEvent>()
        val job = following(events)
        events.emit(ObsSceneEvent.ItemEnabled("a", 2, true))
        assertEquals(listOf(cam, alerts.copy(enabled = true)), scenes.view.value.sources)
        events.emit(ObsSceneEvent.ItemEnabled("group", 1, false))
        assertEquals(listOf(cam, alerts.copy(enabled = true)), scenes.view.value.sources)
        val asks = itemAsks.size
        events.emit(ObsSceneEvent.ItemsChanged("other"))
        assertEquals(asks, itemAsks.size)
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(alerts))
        events.emit(ObsSceneEvent.ItemsChanged("a"))
        assertEquals(listOf(alerts), scenes.view.value.sources)
        job.cancel()
    }

    @Test
    fun `a source list asked before a source event is asked again`() = runTest {
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam, alerts))
        val events = MutableSharedFlow<ObsSceneEvent>()
        val job = following(events)
        itemGate = CompletableDeferred()
        events.emit(ObsSceneEvent.ItemsChanged("a"))
        val asks = itemAsks.size
        events.emit(ObsSceneEvent.ItemEnabled("a", 2, true))
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam, alerts.copy(enabled = true)))
        itemGate!!.complete(Unit)
        assertEquals(asks + 1, itemAsks.size)
        assertEquals(listOf(cam, alerts.copy(enabled = true)), scenes.view.value.sources)
        job.cancel()
    }

    // SWIRL-50: the activity line.

    @Test
    fun `a switch made elsewhere is a notice, this phone's own switch is not`() = runTest {
        scope.launch { scenes.notices.collect { notices += it } }
        scenes.load()
        val gate = CompletableDeferred<Unit>()
        switchAnswer = { gate.await(); ObsCommandResult.Ok(it) }
        scenes.switch("b")
        now += 1_000
        scenes.onSceneChanged(ObsSceneChange("b", "Live"))
        gate.complete(Unit)
        assertEquals("own switch, its event within 5 s", emptyList<String>(), notices)
        scenes.onSceneChanged(ObsSceneChange("c", "BRB"))
        assertEquals(listOf("Scene → BRB · switched elsewhere"), notices)
        // An event for the scene already on air is no switch.
        scenes.onSceneChanged(ObsSceneChange("c", "BRB"))
        assertEquals(1, notices.size)
    }

    @Test
    fun `an event to another scene, or 5 s after the own switch's answer, counts as elsewhere`() = runTest {
        scope.launch { scenes.notices.collect { notices += it } }
        scenes.load()
        val gate = CompletableDeferred<Unit>()
        switchAnswer = { gate.await(); ObsCommandResult.Ok(it) }
        scenes.switch("b")
        scenes.onSceneChanged(ObsSceneChange("c", ""))
        gate.complete(Unit)
        now += OWN_SWITCH_MS + 1
        scenes.onSceneChanged(ObsSceneChange("b", "Live"))
        assertEquals(listOf(switchedElsewhere("BRB"), switchedElsewhere("Live")), notices)
    }

    @Test
    fun `a quiet reload that finds another scene on air is no notice`() = runTest {
        scope.launch { scenes.notices.collect { notices += it } }
        scenes.load()
        listAnswer = ObsCommandResult.Ok(ObsScenes("c", listOf(a, b, c)))
        scenes.load(quiet = true)
        assertEquals("c", scenes.view.value.currentUuid)
        assertEquals(emptyList<String>(), notices)
    }

    @Test
    fun `a slow own switch is own, its event while on its way or within 5 s of the answer`() = runTest {
        scope.launch { scenes.notices.collect { notices += it } }
        scenes.load()
        val gate = CompletableDeferred<Unit>()
        switchAnswer = { gate.await(); ObsCommandResult.Ok(it) }
        scenes.switch("b")
        // LTE: 15 s on the way, the event before the answer.
        now += 15_000
        scenes.onSceneChanged(ObsSceneChange("b", "Live"))
        gate.complete(Unit)
        assertEquals(emptyList<String>(), notices)
        // The event after a slow answer.
        val gate2 = CompletableDeferred<Unit>()
        switchAnswer = { gate2.await(); ObsCommandResult.Ok(it) }
        scenes.switch("c")
        now += 15_000
        gate2.complete(Unit)
        now += 4_000
        scenes.onSceneChanged(ObsSceneChange("c", "BRB"))
        assertEquals(emptyList<String>(), notices)
    }

    @Test
    fun `a source event of another scene or a group does not hold up the source list`() = runTest {
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam, alerts))
        val events = MutableSharedFlow<ObsSceneEvent>()
        val job = following(events)
        itemGate = CompletableDeferred()
        events.emit(ObsSceneEvent.ItemsChanged("a"))
        val asks = itemAsks.size
        itemAnswers["a"] = ObsCommandResult.Ok(listOf(cam))
        events.emit(ObsSceneEvent.ItemEnabled("group", 5, true))
        events.emit(ObsSceneEvent.ItemEnabled("b", 1, false))
        itemGate!!.complete(Unit)
        assertEquals("no second ask", asks, itemAsks.size)
        assertEquals(listOf(cam), scenes.view.value.sources)
        job.cancel()
    }

    @Test
    fun `a failed switch is kept for the notification until the next scene change`() = runTest {
        scenes.load()
        switchAnswer = { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) }
        scenes.switch("b")
        assertEquals("Switch failed: Cloud OBS didn't answer", scenes.view.value.switchError)
        scenes.onSceneChanged(ObsSceneChange("c", "BRB"))
        assertNull(scenes.view.value.switchError)
    }
}
