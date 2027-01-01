package com.streamwizard.irl.settings

import android.app.Application
import com.streamwizard.irl.net.LiveSessionClient
import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.net.IngestRegion
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.RegionPinger
import com.streamwizard.irl.net.RegionsResult
import com.streamwizard.irl.stream.FakeSessionApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

// A plain Application: the real one clears the saved key id in the background while signed out.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class IngestRegionChoiceTest {
    private val eu = IngestRegion("eu-west", "EU West")

    @Test
    fun `saved choice and cached list survive a new store (app restart)`() {
        val context = RuntimeEnvironment.getApplication()
        val first = SharedPreferencesIngestRegions(context)
        assertNull(first.loadRegion())
        assertEquals(emptyList<IngestRegion>(), first.loadCachedRegions())
        first.saveRegion("eu-west")
        first.saveCachedRegions(listOf(eu))

        val second = SharedPreferencesIngestRegions(context)
        assertEquals("eu-west", second.loadRegion())
        assertEquals(listOf(eu), second.loadCachedRegions())
        second.saveRegion(null)
        assertNull(SharedPreferencesIngestRegions(context).loadRegion())
    }

    @Test
    fun `stream delay is saved on the grid inside the range and survives a restart`() {
        val context = RuntimeEnvironment.getApplication()
        assertEquals(StreamDelay.DEFAULT_MS, SharedPreferencesIngestRegions(context).loadStreamDelayMs())
        SharedPreferencesIngestRegions(context).saveStreamDelayMs(7_500)
        assertEquals(7_500, SharedPreferencesIngestRegions(context).loadStreamDelayMs())
        SharedPreferencesIngestRegions(context).saveStreamDelayMs(60_000)
        assertEquals(10_000, SharedPreferencesIngestRegions(context).loadStreamDelayMs())
    }

    @Test
    fun `create asks for the saved stream delay`() = runTest {
        val api = FakeSessionApi()
        api.createSessionIn(InMemoryIngestRegions("eu-west"))
        api.createSessionIn(InMemoryIngestRegions("eu-west", delayMs = 7_500))
        assertEquals(listOf<Int?>(StreamDelay.DEFAULT_MS, 7_500), api.createLatencies)
    }

    @Test
    fun `auto-grow is off by default, survives a restart, and create asks for the max only when on`() = runTest {
        val context = RuntimeEnvironment.getApplication()
        assertFalse(SharedPreferencesIngestRegions(context).loadAutoGrow())
        SharedPreferencesIngestRegions(context).saveAutoGrow(true)
        assertTrue(SharedPreferencesIngestRegions(context).loadAutoGrow())

        val api = FakeSessionApi()
        api.createSessionIn(InMemoryIngestRegions("eu-west"))
        val on = api.createSessionIn(InMemoryIngestRegions("eu-west", autoGrow = true)) as LiveSessionResult.Success
        assertEquals(listOf<Int?>(null, StreamDelay.AUTO_GROW_MAX_MS), api.createMaxes)
        assertEquals(StreamDelay.AUTO_GROW_MAX_MS, on.session.askedLatencyMaxMs)
        assertTrue(on.session.usableFor(StreamDelay.DEFAULT_MS, null, StreamDelay.AUTO_GROW_MAX_MS))
        assertFalse("auto-grow turned off since: stale", on.session.usableFor(StreamDelay.DEFAULT_MS, null, null))
        assertTrue(on.session.isSpent)
    }

    @Test
    fun `options keep a saved id the list lacks`() {
        assertEquals(listOf(eu), regionOptions(listOf(eu), null, emptyList()))
        assertEquals(listOf(eu), regionOptions(listOf(eu), "eu-west", emptyList()))
        assertEquals(listOf(eu), regionOptions(emptyList(), "eu-west", listOf(eu)))
        assertEquals(listOf(IngestRegion("x", "x")), regionOptions(emptyList(), "x", listOf(eu)))
    }

    @Test
    fun `create sends the saved region and keeps it when the server used it`() = runTest {
        val api = FakeSessionApi()
        val store = InMemoryIngestRegions("eu-west")
        assertTrue(api.createSessionIn(store) is LiveSessionResult.Success)
        assertEquals(listOf<String?>("eu-west"), api.createRegions)
        assertEquals("eu-west", store.loadRegion())
    }

    @Test
    fun `a region the server no longer knows goes back to Auto`() = runTest {
        val api = FakeSessionApi().apply { answerRegion = { null } }
        val store = InMemoryIngestRegions("gone")
        api.createSessionIn(store)
        assertNull(store.loadRegion())

        api.answerRegion = { "eu-west" }
        store.saveRegion("gone")
        api.createSessionIn(store)
        assertNull(store.loadRegion())
    }

    @Test
    fun `a choice changed during the request is not reset`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val api = FakeSessionApi().apply {
            answerRegion = { null }
            createGate = gate
        }
        val store = InMemoryIngestRegions("gone")
        val call = async { api.createSessionIn(store) }
        runCurrent()
        store.saveRegion("us-east") // the streamer picked another one meanwhile
        gate.complete(Unit)
        assertTrue(call.await() is LiveSessionResult.Success)
        assertEquals("us-east", store.loadRegion())
    }

    private fun pinged(id: String, port: Int) = IngestRegion(id, id, IngestEndpoint("10.0.0.1", port))

    /** RTT by port (µs), answering all 3 echoes; every region pinged is counted. */
    private class FakePinger(val rtt: Map<Int, Long>) : RegionPinger {
        var pinged = 0

        override suspend fun rtts(target: IngestEndpoint): List<Long> {
            synchronized(this) { pinged++ }
            return rtt[target.port]?.let { listOf(it, it, it) }.orEmpty()
        }
    }

    @Test
    fun `Auto sends the region that answers fastest`() = runTest {
        val api = FakeSessionApi().apply { regions = RegionsResult.Success(listOf(pinged("eu-west", 1), pinged("us-east", 2)), "eu-west") }
        val pinger = FakePinger(mapOf(1 to 80_000L, 2 to 20_000L))
        val auto = InMemoryIngestRegions()
        assertTrue(api.createSessionIn(auto, pinger) is LiveSessionResult.Success)
        assertEquals(listOf<String?>("us-east"), api.createRegions)
        assertEquals(2, pinger.pinged)
        assertNull("Auto stays Auto", auto.loadRegion())
    }

    @Test
    fun `Auto with every ping lost or no list sends no region, a saved choice pings nothing`() = runTest {
        val two = RegionsResult.Success(listOf(pinged("eu-west", 1), pinged("us-east", 2)), "eu-west")
        val api = FakeSessionApi().apply { regions = two }
        val lost = FakePinger(emptyMap())
        api.createSessionIn(InMemoryIngestRegions(), lost)
        assertEquals(2, lost.pinged)
        api.regions = RegionsResult.Failure
        api.createSessionIn(InMemoryIngestRegions(), lost)
        assertEquals(listOf<String?>(null, null), api.createRegions)
        assertEquals(2, lost.pinged)

        api.regions = two
        val unused = FakePinger(mapOf(1 to 1L))
        api.createSessionIn(InMemoryIngestRegions("us-east"), unused)
        assertEquals("us-east", api.createRegions.last())
        assertEquals(0, unused.pinged)
    }

    @Test
    fun `Auto sends no region, a failed create keeps the choice`() = runTest {
        val api = FakeSessionApi().apply { answerRegion = { "eu-west" } }
        val auto = InMemoryIngestRegions()
        api.createSessionIn(auto)
        assertNull(api.createRegions.single())
        assertNull(auto.loadRegion())

        api.createResult = LiveSessionResult.Unavailable
        val saved = InMemoryIngestRegions("us-east")
        api.createSessionIn(saved)
        assertEquals("us-east", saved.loadRegion())
    }

    @Test
    fun `the picked key id is saved, survives a restart and is sent`() = runTest {
        val context = RuntimeEnvironment.getApplication()
        SharedPreferencesIngestRegions(context).saveKeyId("k-1")
        val store = SharedPreferencesIngestRegions(context)
        assertEquals("k-1", store.loadKeyId())
        val api = FakeSessionApi()
        val r = api.createSessionIn(store) as LiveSessionResult.Success
        assertEquals(listOf<String?>("k-1"), api.createKeys)
        assertEquals("k-1", r.session.keyId)
        store.saveKeyId(null)
        assertNull(SharedPreferencesIngestRegions(context).loadKeyId())
    }

    @Test
    fun `a refused saved key id is asked once more without it and dropped`() = runTest {
        val api = FakeSessionApi()
        val refusing = object : LiveSessionClient by api {
            override suspend fun createSession(streamKeyId: String?, region: String?, latencyMs: Int?, latencyMaxMs: Int?, streamId: String?, recovering: Boolean) =
                if (streamKeyId != null) LiveSessionResult.InvalidStreamKey.also { api.createKeys += streamKeyId }
                else api.createSession(null, region, latencyMs, latencyMaxMs, streamId, recovering)
        }
        val store = InMemoryIngestRegions(keyId = "gone")
        val r = refusing.createSessionIn(store) as LiveSessionResult.Success
        assertEquals(listOf<String?>("gone", null), api.createKeys)
        assertNull(store.loadKeyId())
        assertNull(r.session.keyId)
    }

    @Test
    fun `every go live is a new stream, also its second try without the key id`() = runTest {
        val api = FakeSessionApi()
        val first = (api.createSessionIn(InMemoryIngestRegions()) as LiveSessionResult.Success).session
        val second = (api.createSessionIn(InMemoryIngestRegions()) as LiveSessionResult.Success).session
        assertEquals(listOf(first.streamId to false, second.streamId to false), api.createStreams)
        assertNotNull(first.streamId)
        assertNotEquals(first.streamId, second.streamId)

        val refused = FakeSessionApi().apply { createResult = LiveSessionResult.InvalidStreamKey }
        refused.createSessionIn(InMemoryIngestRegions(keyId = "gone"))
        assertEquals(2, refused.createStreams.size)
        assertEquals(1, refused.createStreams.toSet().size)
    }

    @Test
    fun `a key id refused also without it (no plan) is kept`() = runTest {
        val api = FakeSessionApi().apply { createResult = LiveSessionResult.InvalidStreamKey }
        val store = InMemoryIngestRegions(keyId = "k-1")
        assertEquals(LiveSessionResult.InvalidStreamKey, api.createSessionIn(store))
        assertEquals(listOf<String?>("k-1", null), api.createKeys)
        assertEquals("k-1", store.loadKeyId())
    }

    @Test
    fun `a 403 key id whose retry says nothing about keys (429) is kept and the 403 returned`() = runTest {
        val api = FakeSessionApi()
        val refusing = object : LiveSessionClient by api {
            override suspend fun createSession(streamKeyId: String?, region: String?, latencyMs: Int?, latencyMaxMs: Int?, streamId: String?, recovering: Boolean): LiveSessionResult {
                api.createKeys += streamKeyId
                return if (streamKeyId != null) LiveSessionResult.InvalidStreamKey else LiveSessionResult.RateLimited(30)
            }
        }
        val store = InMemoryIngestRegions(keyId = "k-1")
        assertEquals(LiveSessionResult.InvalidStreamKey, refusing.createSessionIn(store))
        assertEquals(listOf<String?>("k-1", null), api.createKeys)
        assertEquals("k-1", store.loadKeyId())
    }

    @Test
    fun `a retry that says the account needs a pick drops the refused id`() = runTest {
        val api = FakeSessionApi()
        val refusing = object : LiveSessionClient by api {
            override suspend fun createSession(streamKeyId: String?, region: String?, latencyMs: Int?, latencyMaxMs: Int?, streamId: String?, recovering: Boolean) =
                if (streamKeyId != null) LiveSessionResult.InvalidStreamKey else LiveSessionResult.KeyRequired
        }
        val store = InMemoryIngestRegions(keyId = "gone")
        assertEquals(LiveSessionResult.KeyRequired, refusing.createSessionIn(store))
        assertNull(store.loadKeyId())
    }

    @Test
    fun `the session keeps the key the server picked, else the sent id`() = runTest {
        val api = FakeSessionApi().apply { answerKeyId = { "auto-1" } }
        val s = api.createSessionIn(InMemoryIngestRegions()) as LiveSessionResult.Success
        assertEquals("auto-1", s.session.keyId)
        assertNull("asked without one", s.session.askedKeyId)
        api.answerKeyId = { null } // an older rest-api
        assertEquals("k-1", (api.createSessionIn(InMemoryIngestRegions(keyId = "k-1")) as LiveSessionResult.Success).session.keyId)
    }

    @Test
    fun `reset settings clears the picked key id`() {
        val context = RuntimeEnvironment.getApplication()
        SharedPreferencesIngestRegions(context).saveKeyId("k-1")
        com.streamwizard.irl.stream.Diagnostics.resetSettings(context)
        assertNull(SharedPreferencesIngestRegions(context).loadKeyId())
    }
}
