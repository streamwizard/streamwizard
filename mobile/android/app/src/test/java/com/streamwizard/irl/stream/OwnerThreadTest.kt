package com.streamwizard.irl.stream

import com.streamwizard.irl.net.NetTest
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** SW-863: stream state changes only on its own thread, or a debug build stops. */
class OwnerThreadTest {

    /** What [block] throws on a thread that owns nothing, or null. */
    private fun elsewhere(block: () -> Unit): Throwable? {
        var thrown: Throwable? = null
        thread(name = "elsewhere") { thrown = runCatching(block).exceptionOrNull() }.join()
        return thrown
    }

    private fun controller(control: QueueExecutor = QueueExecutor()) = StreamController(
        pipeline = FakePipeline(),
        api = FakeSessionApi(),
        foreground = FakeForeground(),
        scope = CoroutineScope(Dispatchers.Unconfined),
        control = control,
        log = {},
    )

    private class Counter(owner: OwnerThread) {
        var count by owner.field(0)
    }

    @Test
    fun `a field changes on its own thread and throws on another, which may read it`() {
        val counter = Counter(OwnerThread.current())
        counter.count = 1
        val thrown = elsewhere { counter.count = 2 }
        assertTrue("$thrown", thrown is IllegalStateException)
        assertTrue(thrown!!.message!!, "elsewhere" in thrown.message!!)
        assertEquals(1, counter.count)
        assertEquals(null, elsewhere { assertEquals(1, counter.count) })
    }

    @Test
    fun `a release build doesn't look`() {
        val counter = Counter(OwnerThread("main thread", enabled = false) { false })
        counter.count = 2
        assertEquals(2, counter.count)
    }

    @Test
    fun `the control thread is whatever runs in one of its tasks`() {
        val executor = Executors.newSingleThreadExecutor()
        val control = ControlThread(executor)
        val counter = Counter(control.owner)
        control.submit { counter.count = 1 }.get()
        assertEquals(1, counter.count)
        assertThrows(IllegalStateException::class.java) { counter.count = 2 }
        // Not even its own thread outside a task.
        assertThrows(ExecutionException::class.java) { executor.submit { counter.count = 2 }.get() }
        executor.shutdown()
    }

    @Test
    fun `the stream's main thread state stops a change from another thread`() {
        val c = controller()
        listOf<Pair<String, () -> Unit>>(
            "stop" to { c.stop() },
            "startPreview" to { c.startPreview(withAudio = false) },
            "stopPreview" to { c.stopPreview() },
            "prepare" to { c.prepare() },
            "start" to { c.start(null, allowSoftware = false, withAudio = false) },
            "setNetTest" to { c.setNetTest(NetTest.NO_SIGNAL) },
            "setVideoLane" to { c.setVideoLane(false) },
        ).forEach { (name, change) -> assertTrue(name, elsewhere(change) is IllegalStateException) }
        c.stop()
    }

    @Test
    fun `the pipeline's state changes only in a control task`() {
        val control = QueueExecutor()
        val c = controller(control)
        val run = PipelineRun(false, false, c.state.value.videoFormat, 128, c.micChoices.choice)
        assertThrows(IllegalStateException::class.java) { c.pipelineRuns.started(run) }
        c.control.execute { c.pipelineRuns.started(run) }
        control.runAll()
        assertTrue(c.pipelineRuns.running)
    }
}
