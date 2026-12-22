package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.settings.KeyStatus
import androidx.lifecycle.ViewModelStore
import com.streamwizard.irl.net.ChannelInfo
import com.streamwizard.irl.net.ChannelInfoSource
import com.streamwizard.irl.net.FakeAvailableNetworks
import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.HotspotPeerProbe
import com.streamwizard.irl.net.PeerLink
import com.streamwizard.irl.net.PeerRadio
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.settings.InMemoryStreamSettings
import com.streamwizard.irl.stream.FakeCameraAvailability
import com.streamwizard.irl.stream.FakeForeground
import com.streamwizard.irl.stream.FakePipeline
import com.streamwizard.irl.stream.FakeSessionApi
import com.streamwizard.irl.stream.QueueExecutor
import com.streamwizard.irl.stream.StreamController
import com.streamwizard.irl.stream.StreamPhase
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit.SECONDS
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class LiveViewModelTest {
    private val pipeline = FakePipeline()
    private val control = QueueExecutor()
    private var keyStatus = KeyStatus.NONE
    private val loadKeyStatus: suspend () -> KeyStatus = { keyStatus }
    private val networks = FakeAvailableNetworks()
    private val api = FakeSessionApi()

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() = Dispatchers.resetMain()

    private fun TestScope.controller() = StreamController(
        pipeline = pipeline,
        api = api,
        foreground = FakeForeground(),
        scope = backgroundScope,
        control = control,
        newUplink = { ProtocolUplink(it, FakeSenderNative(), EmptyCoroutineContext, log = {}) },
        clockUs = { testScheduler.currentTime * 1_000 },
        log = {},
        settings = InMemoryStreamSettings(),
        cameraAvailability = FakeCameraAvailability(),
    )

    private fun TestScope.settle() = repeat(5) {
        runCurrent()
        control.runAll()
    }

    private fun saveKey() {
        keyStatus = KeyStatus.READY
    }

    @Test
    fun `the live noise reduction switch is the saved setting Settings shows`() = runTest {
        val c = controller()
        val vm = LiveViewModel(c, loadKeyStatus, networks)
        vm.audio.setNoiseReduction(true)
        assertTrue(c.state.value.micProcessing.noiseReduction)
        assertTrue(c.micProcessingStore.load().noiseReduction)
        vm.audio.setNoiseReduction(false)
        assertFalse(c.micProcessingStore.load().noiseReduction)
    }

    @Test
    fun `go live needs a saved key and the camera permission`() = runTest {
        val c = controller()
        val vm = LiveViewModel(c, loadKeyStatus, networks)
        vm.refreshKeyStatus()
        settle()
        vm.goLive()
        assertEquals("no camera permission yet", StreamPhase.IDLE, c.state.value.phase)
        vm.onPermissionResult(camera = true, mic = true)
        vm.goLive()
        assertEquals("no ingest key", StreamPhase.IDLE, c.state.value.phase)

        // A key made on the website or picked in Settings meanwhile counts once the screen shows again.
        saveKey()
        vm.refreshKeyStatus()
        settle()
        vm.goLive()
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
    }

    @Test
    fun `a start the server refuses for its key checks the account's keys again`() = runTest {
        val c = controller()
        saveKey()
        var loads = 0
        val vm = LiveViewModel(c, { loads++; keyStatus }, networks)
        vm.refreshKeyStatus()
        vm.onPermissionResult(camera = true, mic = true)
        settle()
        api.createResult = LiveSessionResult.NoKey
        keyStatus = KeyStatus.NONE // the key was removed on the website
        vm.goLive()
        settle()
        assertEquals(StreamPhase.IDLE, c.state.value.phase)
        assertEquals(2, loads)
        assertEquals(KeyStatus.NONE, vm.state.value.keyStatus)
    }

    @Test
    fun `leaving the screen does not stop a live stream`() = runTest {
        val c = controller()
        saveKey()
        val store = ViewModelStore()
        val vm = LiveViewModel(c, loadKeyStatus, networks).also { store.put("live", it) }
        vm.refreshKeyStatus()
        vm.onPermissionResult(camera = true, mic = true)
        settle()
        vm.goLive()
        settle()
        store.clear()
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertFalse(pipeline.calls.contains("stop"))
        c.stop()
        settle()
    }

    @Test
    fun `camera and mic run while the screen shows, with the permissions it has`() = runTest {
        val c = controller()
        val vm = LiveViewModel(c, loadKeyStatus, networks)
        fun starts() = pipeline.calls.count { it == "start" }
        vm.onVisible(true)
        settle()
        assertEquals("no camera permission yet", 0, starts())
        vm.onPermissionResult(camera = true, mic = false)
        settle()
        assertEquals(1, starts())
        assertEquals(false, pipeline.lastStartWithAudio)

        vm.onVisible(false)
        settle()
        assertEquals("stop", pipeline.calls.last())
        vm.onPermissionResult(camera = true, mic = true)
        settle()
        assertEquals("not while away", 1, starts())
        vm.onVisible(true)
        settle()
        assertEquals(2, starts())
        assertEquals(true, pipeline.lastStartWithAudio)
        vm.onVisible(false)
        settle()
    }

    @Test
    fun `networks are watched only while the screen shows`() = runTest {
        val c = controller()
        val store = ViewModelStore()
        val vm = LiveViewModel(c, loadKeyStatus, networks).also { store.put("live", it) }
        assertFalse(networks.watching)
        vm.onVisible(true)
        assertTrue(networks.watching)
        networks.kinds.value = setOf(LinkKind.WIFI)
        settle()
        assertEquals(setOf(LinkKind.WIFI), vm.state.value.networks)
        vm.onVisible(false)
        assertFalse(networks.watching)
        vm.onVisible(true)
        store.clear()
        assertFalse("stopped when the view model is cleared", networks.watching)
        settle()
    }

    @Test
    fun `viewers are asked only while streaming with the screen shown, every half minute`() = runTest {
        val c = controller()
        var asks = 0L
        var fail = false
        val source = ChannelInfoSource {
            asks++
            if (fail) error("Twitch down") else ChannelInfo(asks, "title")
        }
        val vm = LiveViewModel(c, loadKeyStatus, networks, channelInfo = source)
        saveKey()
        vm.refreshKeyStatus()
        vm.onPermissionResult(camera = true, mic = true)
        vm.onVisible(true)
        settle()
        assertEquals("not live: not asked", 0L, asks)
        assertNull(vm.state.value.channel)

        vm.goLive()
        settle()
        assertEquals(StreamPhase.STREAMING, c.state.value.phase)
        assertEquals(ChannelInfo(1, "title"), vm.state.value.channel)
        advanceTimeBy(ChannelInfoSource.REFRESH_MS)
        settle()
        assertEquals(2L, vm.state.value.channel?.viewers)

        fail = true
        advanceTimeBy(ChannelInfoSource.REFRESH_MS)
        settle()
        assertEquals("one failed ask keeps the last answer", 3L, asks)
        assertEquals(2L, vm.state.value.channel?.viewers)
        advanceTimeBy(ChannelInfoSource.REFRESH_MS)
        settle()
        assertNull("two in a row show nothing", vm.state.value.channel)

        // An answer resets the count: one more failure keeps it again.
        fail = false
        advanceTimeBy(ChannelInfoSource.REFRESH_MS)
        settle()
        assertEquals(5L, vm.state.value.channel?.viewers)
        fail = true
        advanceTimeBy(ChannelInfoSource.REFRESH_MS)
        settle()
        assertEquals(5L, vm.state.value.channel?.viewers)

        fail = false
        vm.onVisible(false)
        settle()
        assertNull(vm.state.value.channel)
        val before = asks
        advanceTimeBy(3 * ChannelInfoSource.REFRESH_MS)
        settle()
        assertEquals("not asked while away", before, asks)
        c.stop()
        settle()
    }

    /** One shared registration like AndroidPeerLink: a second open is a no-op, close ends it for all. */
    private class BlockingPeerLink : PeerLink {
        @Volatile var registered = false
        val entered = Semaphore(0)
        val release = CountDownLatch(1)
        val closes = Semaphore(0)
        override fun open() { registered = true }
        override fun close() { registered = false; closes.release() }
        override fun gateway() = if (registered) 1 else null
        override fun ask(generation: Int): PeerRadio? {
            entered.release()
            release.await()
            return null
        }
    }

    @Test
    fun `a fast hide and show waits for the old probe run, so the new one keeps Wi-Fi`() = runTest {
        val link = BlockingPeerLink()
        val store = ViewModelStore()
        // No pause between queries: real threads, no virtual time.
        val vm = LiveViewModel(controller(), loadKeyStatus, networks, radioProbe = HotspotPeerProbe(link, { null }, intervalMs = 0))
            .also { store.put("live", it) }
        try {
            vm.onVisible(true)
            assertTrue("first run asks", link.entered.tryAcquire(5, SECONDS))
            // The first run still blocks in its query.
            vm.onVisible(false)
            vm.onVisible(true)
            Thread.sleep(200) // room for a new run that does not wait to open early
            link.release.countDown()
            assertTrue("the old run closed", link.closes.tryAcquire(5, SECONDS))
            link.entered.drainPermits()
            // At most one query was already under way when the old run closed; more mean the new run owns Wi-Fi.
            assertTrue("the new run still sees Wi-Fi and asks", link.entered.tryAcquire(3, 5, SECONDS))
        } finally {
            link.release.countDown()
            store.clear()
            // The run ends on an IO thread; it must be done before the test resets Dispatchers.Main.
            assertTrue("the new run closed", link.closes.tryAcquire(5, SECONDS))
        }
    }
}
