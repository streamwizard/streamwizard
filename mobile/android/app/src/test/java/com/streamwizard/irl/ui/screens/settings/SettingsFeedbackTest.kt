package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.net.FakeSenderNative
import com.streamwizard.irl.net.IngestKey
import com.streamwizard.irl.net.IngestRegion
import com.streamwizard.irl.net.KeysResult
import com.streamwizard.irl.net.ProtocolUplink
import com.streamwizard.irl.net.RegionsResult
import com.streamwizard.irl.settings.InMemoryIngestRegions
import com.streamwizard.irl.settings.InMemoryStreamSettings
import com.streamwizard.irl.settings.pickedKey
import com.streamwizard.irl.stream.FakeCameraAvailability
import com.streamwizard.irl.stream.FakeForeground
import com.streamwizard.irl.stream.FakePipeline
import com.streamwizard.irl.stream.FakeSessionApi
import com.streamwizard.irl.stream.QueueExecutor
import com.streamwizard.irl.stream.StreamController
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/** SWIRL-400: the ingest key list and pick; SWIRL-370: the ingest server row says when the list is loading or offline. */
@OptIn(ExperimentalCoroutinesApi::class)
class SettingsFeedbackTest {
    private var keys: KeysResult = KeysResult.Failure
    private val regions = InMemoryIngestRegions()
    private val got = mutableListOf<String>()

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() = Dispatchers.resetMain()

    private fun TestScope.vm(loadRegions: suspend () -> RegionsResult = { RegionsResult.Failure }): SettingsViewModel {
        val controller = StreamController(
            pipeline = FakePipeline(),
            api = FakeSessionApi(),
            foreground = FakeForeground(),
            scope = backgroundScope,
            control = QueueExecutor(),
            newUplink = { ProtocolUplink(it, FakeSenderNative(), EmptyCoroutineContext, log = {}) },
            log = {},
            settings = InMemoryStreamSettings(),
            cameraAvailability = FakeCameraAvailability(),
        )
        val vm = SettingsViewModel(controller, loadKeys = { keys }, regions = regions, loadRegions = loadRegions, io = Dispatchers.Main)
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.messages.flow.collect { got += it.text } }
        return vm
    }

    @Test
    fun `a picked key is saved as its id, a pick no longer on the account is dropped`() = runTest {
        val one = IngestKey("k-1", "Main")
        val two = IngestKey("k-2", "Backup")
        keys = KeysResult.Success(listOf(one, two))
        val vm = vm()
        assertNull("not loaded before the screen shows", vm.state.value.keys)
        vm.refresh()
        assertEquals(keys, vm.state.value.keys)
        vm.setKeyId("k-2")
        assertEquals("k-2", regions.loadKeyId())
        assertEquals(two, pickedKey(listOf(one, two), vm.state.value.keyId))

        keys = KeysResult.Success(listOf(one)) // k-2 deleted on the website
        vm.refresh()
        assertNull(regions.loadKeyId())
        assertNull(vm.state.value.keyId)
    }

    @Test
    fun `a failed key list keeps the saved pick`() = runTest {
        regions.saveKeyId("k-1")
        val vm = vm()
        vm.refresh()
        assertEquals(KeysResult.Failure, vm.state.value.keys)
        assertEquals("k-1", regions.loadKeyId())
    }

    @Test
    fun `the server list goes from loading to loaded`() = runTest {
        val answer = CompletableDeferred<RegionsResult>()
        val vm = vm { answer.await() }
        vm.refresh()
        assertEquals(RegionStatus.LOADING, vm.state.value.regionStatus)
        assertEquals("Loading servers…", regionSupporting(vm.state.value.regionStatus, vm.state.value.regionOptions.isEmpty()))
        answer.complete(RegionsResult.Success(listOf(IngestRegion("eu-west", "EU West")), null))
        assertEquals(RegionStatus.LOADED, vm.state.value.regionStatus)
        vm.refresh() // back on the screen: the shown list does not flash "Loading" again
        assertEquals(RegionStatus.LOADED, vm.state.value.regionStatus)
    }

    @Test
    fun `a failed fetch is offline, with the saved list or only Auto`() = runTest {
        val answer = CompletableDeferred<RegionsResult>()
        val vm = vm { answer.await() }
        vm.refresh()
        assertEquals(RegionStatus.LOADING, vm.state.value.regionStatus)
        answer.complete(RegionsResult.Failure)
        val s = vm.state.value
        assertEquals(RegionStatus.OFFLINE, s.regionStatus)
        assertEquals("Offline: only Auto is available.", regionSupporting(s.regionStatus, s.regionOptions.isEmpty()))
        assertEquals("Offline: showing saved servers.", regionSupporting(RegionStatus.OFFLINE, noList = false))
    }
}
