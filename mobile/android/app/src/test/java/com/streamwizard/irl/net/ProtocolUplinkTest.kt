package com.streamwizard.irl.net

import com.streamwizard.irl.media.AudioCodec
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.FrameType
import com.streamwizard.irl.media.VideoCodec
import com.streamwizard.irl.media.VideoEncoderControl
import java.nio.ByteBuffer
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private val SECRET = ByteArray(32) { (it * 7 + 1).toByte() }

internal fun session(id: String = "9f3c2a71e04b5d18") =
    LiveSession(id, SECRET.copyOf(), 1, listOf(IngestEndpoint("ingest.local", 7000)), Instant.EPOCH)

private fun directFrame(type: FrameType, ts: Long, bytes: ByteArray): EncodedFrame {
    val buf = ByteBuffer.allocateDirect(bytes.size).put(bytes).also { it.flip() }.asReadOnlyBuffer()
    return EncodedFrame(type, if (type.isAudio) AudioCodec.AAC_LC else VideoCodec.HEVC, ts, buf)
}

class ProtocolUplinkTest {

    private val native = FakeSenderNative()
    private val encoder = FakeEncoder()
    private val logs = CopyOnWriteArrayList<String>()
    private val uplink = ProtocolUplink(encoder, native, Dispatchers.IO, log = { logs += it })
    private val endpoint = IngestEndpoint("10.0.2.2", 7000)

    private fun started(s: LiveSession = session()): LiveSession {
        assertTrue(runBlocking { uplink.start(s, endpoint) })
        return s
    }

    @Test
    fun `the sender runs on the session's latency budget`() {
        val s = LiveSession("9f3c2a71e04b5d18", SECRET.copyOf(), 1, listOf(IngestEndpoint("ingest.local", 7000)), Instant.EPOCH, latencyMs = 4_000)
        started(s)
        assertEquals(4_000, native.created.single().latencyMs)
        assertEquals(4_000, uplink.status.value.latencyMs)
        assertFalse(uplink.status.value.latencyIsFallback)
    }

    @Test
    fun `with auto-grow the sender runs at the max, the status keeps the start delay`() {
        val s = LiveSession("9f3c2a71e04b5d18", SECRET.copyOf(), 1, listOf(IngestEndpoint("ingest.local", 7000)), Instant.EPOCH, latencyMs = 2_000, latencyMaxMs = 10_000)
        started(s)
        assertEquals(10_000, native.created.single().latencyMs)
        assertEquals(2_000, uplink.status.value.latencyMs)
    }

    @Test
    fun `the delay reset reaches the running sender only (SWIRL-391)`() {
        uplink.resetLatency()
        assertTrue("no sender yet", native.latencyResets.isEmpty())
        started()
        uplink.resetLatency()
        assertEquals(listOf(42L), native.latencyResets.toList())
        native.statsArray = LongArray(SenderStats.LEN).also { it[0] = 1; it[46] = 7_500 }
        uplink.close()
        assertEquals(7_500L, uplink.stats.value!!.ingestLatencyMs)
    }

    @Test
    fun `the privacy scene reaches the running sender only, a missing call does not crash (SWIRL-441)`() {
        uplink.setPrivacy("scene-a")
        assertTrue("no sender yet", native.privacyCalls.isEmpty())
        started()
        uplink.setPrivacy("scene-a")
        uplink.setPrivacy(null)
        assertEquals(listOf(42L to "scene-a", 42L to null), native.privacyCalls.toList())

        val missing = object : SenderNative by native {
            override fun setPrivacy(handle: Long, sceneUuid: String?): Boolean = throw UnsatisfiedLinkError("nativeSetPrivacy")
        }
        val old = ProtocolUplink(encoder, missing, Dispatchers.IO, log = { logs += it })
        assertTrue(runBlocking { old.start(session(), endpoint) })
        old.setPrivacy("scene-a")
        assertTrue(logs.any { it.startsWith("privacy call missing") })
    }

    @Test
    fun `start passes the session and consumes its secret`() {
        val s = started()
        val c = native.created.single()
        assertEquals("9f3c2a71e04b5d18", c.sessionIdHex)
        assertArrayEquals(SECRET, c.secretCopy)
        assertEquals("10.0.2.2", c.host)
        assertEquals(7000, c.port)
        // No latency_ms in the session: the fallback, shown as such.
        assertEquals(LiveSession.FALLBACK_LATENCY_MS, c.latencyMs)
        assertEquals(2_000, uplink.status.value.latencyMs)
        assertTrue(uplink.status.value.latencyIsFallback)
        assertTrue("zero-filled by native", s.secret.all { it == 0.toByte() })
        assertTrue(s.isSpent)
        assertThrows(IllegalStateException::class.java) { s.takeSecret() }
        s.wipe() // still safe
        assertEquals(UplinkState.CONNECTING, uplink.status.value.state)
    }

    @Test
    fun `a spent session never starts a second sender`() {
        val s = session()
        s.takeSecret()
        assertFalse(runBlocking { uplink.start(s, endpoint) })
        assertTrue(native.created.isEmpty())
        assertEquals(UplinkState.FAILED, uplink.status.value.state)
        assertTrue(uplink.status.value.error!!.contains("already"))

        val wiped = session().also { it.wipe() }
        val other = ProtocolUplink(encoder, native, Dispatchers.IO, log = {})
        assertFalse(runBlocking { other.start(wiped, endpoint) })
        assertTrue(native.created.isEmpty())
    }

    @Test
    fun `start twice throws`() {
        started()
        assertThrows(IllegalStateException::class.java) { runBlocking { uplink.start(session("0123456789abcdef"), endpoint) } }
        assertEquals(1, native.created.size)
    }

    @Test
    fun `create failure reports the reason and leaves the secret wiped`() {
        native.createError = IllegalStateException("cannot resolve the ingest host")
        val s = session()
        assertFalse(runBlocking { uplink.start(s, endpoint) })
        assertEquals(UplinkState.FAILED, uplink.status.value.state)
        assertTrue(uplink.status.value.error!!.contains("cannot resolve"))
        assertTrue(s.secret.all { it == 0.toByte() })
        assertFalse(uplink.send(directFrame(FrameType.KEY, 1, byteArrayOf(1))))
        assertTrue(native.sent.isEmpty())
    }

    @Test
    fun `the secret is wiped even if native never zero-filled it`() {
        native.zeroFillSecret = false
        native.createError = IllegalStateException("x")
        val s = session()
        assertFalse(runBlocking { uplink.start(s, endpoint) })
        assertTrue(s.secret.all { it == 0.toByte() })
        // A missing library surfaces as a LinkageError; the uplink reports it instead of crashing.
        val missing = object : SenderNative by native {
            override fun createLinked(
                sessionIdHex: String,
                secret: ByteArray,
                host: String,
                port: Int,
                latencyMs: Int,
                startBitrateKbps: Int,
                minBitrateKbps: Int,
                maxBitrateKbps: Int,
                linkId: Int,
                linkKind: Int,
                networkHandle: Long,
                callbacks: NativeSender.Callbacks,
                power: NativeSender.PowerSwitches,
            ): Long = throw UnsatisfiedLinkError("no ffi")
        }
        val u = ProtocolUplink(encoder, missing, Dispatchers.IO, log = {})
        val s2 = session()
        assertFalse(runBlocking { u.start(s2, endpoint) })
        assertTrue(u.status.value.error!!.contains("native library missing"))
        assertTrue(s2.secret.all { it == 0.toByte() })
    }

    @Test
    fun `native state callbacks drive the status, also before create returns`() {
        native.stateBeforeReturn = 0
        started()
        val cb = native.callbacks!!
        assertEquals(UplinkState.CONNECTING, uplink.status.value.state)
        cb.onState(1)
        assertEquals(UplinkState.CONNECTED, uplink.status.value.state)
        cb.onState(2)
        assertEquals(UplinkState.DISCONNECTED, uplink.status.value.state)
        cb.onState(1)
        assertEquals(UplinkState.CONNECTED, uplink.status.value.state)
        cb.onState(4)
        assertEquals(UplinkState.FAILED, uplink.status.value.state)
        val stats = LongArray(SenderStats.LEN).also {
            it[0] = 4
            it[1] = 2
        }
        cb.onStats(stats)
        assertEquals(SenderFailReason.COUNTER_EXHAUSTED, uplink.status.value.failReason)
    }

    @Test
    fun `keyframe requests and bitrate targets go to the encoder until closed`() {
        started()
        val cb = native.callbacks!!
        cb.onKeyframeRequest()
        cb.onKeyframeRequest()
        cb.onBitrateTarget(4_500)
        cb.onBitrateTarget(0) // ignored
        cb.onBitrateTarget(-1) // ignored
        cb.onBitrateTarget(Int.MAX_VALUE) // clamped to the streamer's maximum, no overflow
        assertEquals(2, encoder.keyframes.size)
        assertEquals("capped at the default streamer maximum", listOf(4_500_000, 6_000_000), encoder.bitrates)
        assertEquals(2, uplink.status.value.keyframeRequestsForwarded)
        assertEquals(6_000, uplink.status.value.bitrateTargetKbps)

        uplink.close()
        cb.onKeyframeRequest()
        cb.onBitrateTarget(1_000)
        assertEquals(2, encoder.keyframes.size)
        assertEquals(2, encoder.bitrates.size)
    }

    @Test
    fun `the sender starts at the start bitrate with the floor and the streamer's maximum`() {
        started()
        val c = native.created.single()
        assertEquals(2_500, c.startBitrateKbps)
        assertEquals(200, c.minBitrateKbps)
        assertEquals("the highest streamer maximum (SWIRL-118)", 8_000, c.maxBitrateKbps)
        assertEquals(2_500, uplink.status.value.startBitrateKbps)
        assertEquals(6_000, uplink.status.value.bitrateMaxKbps)
    }

    @Test
    fun `a given start bitrate is passed on, clamped to the limits`() {
        // After a session switch: the encoder's current bitrate.
        assertTrue(runBlocking { uplink.start(session(), endpoint, 1_400) })
        assertEquals(1_400, native.created.single().startBitrateKbps)
        val other = ProtocolUplink(encoder, native, Dispatchers.IO, log = {}, limits = BitrateLimits(minKbps = 800, maxKbps = 4_000))
        assertTrue(runBlocking { other.start(session("0123456789abcdef"), endpoint, 9_000) })
        assertEquals(4_000, native.created[1].startBitrateKbps)
        assertEquals(800, native.created[1].minBitrateKbps)
        assertEquals(4_000, native.created[1].maxBitrateKbps)
        val third = ProtocolUplink(encoder, native, Dispatchers.IO, log = {})
        assertTrue(runBlocking { third.start(session("00000000000000aa"), endpoint, 100) })
        assertEquals(200, native.created[2].startBitrateKbps)
    }

    @Test
    fun `bitrate targets are clamped to the limits before the encoder`() {
        val u = ProtocolUplink(encoder, native, Dispatchers.IO, log = {}, limits = BitrateLimits(minKbps = 800, maxKbps = 4_000))
        assertTrue(runBlocking { u.start(session(), endpoint) })
        val cb = native.callbacks!!
        cb.onBitrateTarget(300)
        cb.onBitrateTarget(3_000)
        cb.onBitrateTarget(5_000)
        assertEquals(listOf(800_000, 3_000_000, 4_000_000), encoder.bitrates)
        assertEquals(4_000, u.status.value.bitrateTargetKbps)
        assertThrows(IllegalArgumentException::class.java) { BitrateLimits(minKbps = 0) }
        assertThrows(IllegalArgumentException::class.java) { BitrateLimits(minKbps = 5_000, maxKbps = 4_000) }
    }

    @Test
    fun `the streamer's maximum set before start caps the start and every target`() {
        uplink.setStreamerMax(3_000)
        assertEquals(3_000, uplink.status.value.bitrateMaxKbps)
        assertTrue(runBlocking { uplink.start(session(), endpoint, 4_000) })
        val c = native.created.single()
        assertEquals("start under the maximum", 3_000, c.startBitrateKbps)
        assertEquals("the native ceiling stays the highest step", 8_000, c.maxBitrateKbps)
        assertEquals(3_000, uplink.status.value.bitrateMaxKbps)
        native.callbacks!!.onBitrateTarget(5_000)
        native.callbacks!!.onBitrateTarget(2_000)
        assertEquals("5000 is capped at the 3000 the encoder already has; 2000 is below it", listOf(2_000_000), encoder.bitrates)
    }

    @Test
    fun `changing the maximum while live reaches the encoder at once, without a new sender`() {
        started()
        val cb = native.callbacks!!
        cb.onBitrateTarget(5_500) // the ingest wants 5.5 Mbit/s
        assertEquals(listOf(5_500_000), encoder.bitrates)

        uplink.setStreamerMax(3_000) // lower: cut now
        assertEquals(listOf(5_500_000, 3_000_000), encoder.bitrates)
        assertEquals(3_000, uplink.status.value.bitrateMaxKbps)
        assertEquals(3_000, uplink.status.value.bitrateTargetKbps)
        cb.onBitrateTarget(5_600) // the ingest keeps growing: capped, no change
        assertEquals(2, encoder.bitrates.size)

        uplink.setStreamerMax(8_000) // higher: up to the ingest's target
        assertEquals(5_600_000, encoder.bitrates.last())
        cb.onBitrateTarget(7_500)
        assertEquals("above the old 6000 default: the sender passes it through", 7_500_000, encoder.bitrates.last())
        uplink.setStreamerMax(20_000) // clamped to the sender's ceiling
        assertEquals(8_000, uplink.status.value.bitrateMaxKbps)

        assertEquals("one sender for all of it", 1, native.created.size)
        assertTrue(native.destroyed.isEmpty())
        uplink.close()
        uplink.setStreamerMax(2_000)
        assertEquals("no-op after close", 7_500_000, encoder.bitrates.last())
    }

    @Test
    fun `maximum changes and targets from two threads never leave the encoder above the maximum`() {
        started()
        val cb = native.callbacks!!
        val done = CountDownLatch(1)
        val t = Thread {
            repeat(2_000) { cb.onBitrateTarget(if (it % 2 == 0) 7_000 else 5_000) }
            done.countDown()
        }
        t.start()
        repeat(500) { uplink.setStreamerMax(if (it % 2 == 0) 2_000 else 8_000) }
        uplink.setStreamerMax(2_000)
        assertTrue(done.await(10, TimeUnit.SECONDS))
        // Encoder calls happen under the same lock as the decisions: the last one is the state.
        assertEquals(uplink.status.value.bitrateTargetKbps!! * 1_000, encoder.bitrates.last())
        assertTrue(encoder.bitrates.last() <= 2_000_000)
        cb.onBitrateTarget(9_000)
        assertEquals(2_000_000, encoder.bitrates.last())
    }

    @Test
    fun `send passes wire type, timestamp and the read-only direct view of the frame`() {
        started()
        val bytes = byteArrayOf(0, 0, 0, 1, 0x40, 1, 2, 3)
        assertTrue(uplink.send(directFrame(FrameType.CONFIG, 1_000, bytes)))
        assertTrue(uplink.send(directFrame(FrameType.AUDIO_CONFIG, 1_000, byteArrayOf(0x11, 0x90.toByte()))))
        // A frame made from a slice: offset/length are relative to the view EncodedFrame hands out.
        val backing = ByteBuffer.allocateDirect(16).apply { repeat(16) { put(it.toByte()) } }
        backing.position(5).limit(9)
        val sliced = EncodedFrame(FrameType.DELTA, VideoCodec.HEVC, 2_000, backing)
        native.acceptFrames = false
        assertFalse(uplink.send(sliced))
        val s = native.sent
        assertEquals(listOf(3, 5, 2), s.map { it.frameType })
        assertEquals(listOf(1_000L, 1_000L, 2_000L), s.map { it.captureTsUs })
        assertArrayEquals(bytes, s[0].bytes)
        assertArrayEquals(byteArrayOf(5, 6, 7, 8), s[2].bytes)
        assertTrue(s.all { it.direct && it.offset == 0 })
        uplink.refreshCounters()
        assertEquals(2, uplink.status.value.framesQueued)
        assertEquals(1, uplink.status.value.framesDropped)
    }

    @Test
    fun `invalid frames are counted, not thrown into the encoder thread`() {
        started()
        native.sendError = IllegalArgumentException("data must be a direct ByteBuffer")
        assertFalse(uplink.send(directFrame(FrameType.KEY, 1, byteArrayOf(1))))
        assertEquals(1, uplink.status.value.framesRejected)
        assertTrue(logs.single().contains("direct ByteBuffer"))
    }

    @Test
    fun `send before start and after close does not reach native`() {
        assertFalse(uplink.send(directFrame(FrameType.AUDIO, 1, byteArrayOf(1))))
        started()
        uplink.close()
        assertFalse(uplink.send(directFrame(FrameType.AUDIO, 2, byteArrayOf(1))))
        assertTrue(native.sent.isEmpty())
    }

    @Test
    fun `close fetches final stats, destroys once and is idempotent`() {
        started()
        native.statsArray = LongArray(SenderStats.LEN) { it.toLong() }.also { it[0] = 1; it[1] = 0 }
        uplink.close()
        uplink.close()
        assertEquals(listOf(42L), native.destroyed)
        assertEquals(1, native.statsCalls.size)
        val st = uplink.stats.value!!
        assertEquals(4L, st.framesSent)
        assertEquals(30L, st.srttUs)
        assertEquals(UplinkState.STOPPED, uplink.status.value.state)
    }

    @Test
    fun `close before start wipes the session without creating a sender`() {
        uplink.close()
        val s = session()
        assertFalse(runBlocking { uplink.start(s, endpoint) })
        assertTrue(native.created.isEmpty())
        assertTrue(s.isSpent)
        assertTrue(s.secret.all { it == 0.toByte() })
    }

    @Test
    fun `close while nativeCreate runs destroys the sender as soon as it exists`() = runBlocking {
        val gate = CountDownLatch(1)
        native.createGate = gate
        val result = async(Dispatchers.Default) { uplink.start(session(), endpoint) }
        assertTrue(native.createEntered.await(5, TimeUnit.SECONDS))
        assertEquals(UplinkState.STARTING, uplink.status.value.state)
        uplink.close() // must not block on the pending create
        assertTrue(native.destroyed.isEmpty())
        gate.countDown()
        assertFalse(result.await())
        assertEquals(listOf(42L), native.destroyed)
        assertFalse(uplink.send(directFrame(FrameType.KEY, 1, byteArrayOf(1))))
    }

    @Test
    fun `stats array maps by the README layout`() {
        val v = LongArray(SenderStats.LEN) { 1_000L + it }
        v[0] = 1
        v[1] = 0
        val s = SenderStats.from(v)!!
        assertEquals(UplinkState.CONNECTED, s.state)
        assertNull(s.failReason)
        assertEquals(1_003L, s.framesAccepted)
        assertEquals(1_004L, s.framesSent)
        assertEquals(1_016L, s.retransmits)
        assertEquals(1_025L, s.nacks)
        assertEquals(1_027L, s.keyframeRequests)
        assertEquals(1_029L, s.bitrateTargetKbps)
        assertEquals(1_030L, s.srttUs)
        assertEquals(1_033L, s.rebinds)
        assertEquals(1_034L, s.framesDroppedPacer)
        assertEquals(1_035L, s.pacerQueueUs)
        assertEquals(1_036L, s.pacerQueuedPackets)
        assertEquals(1_037L, s.pacingRateKbps)
        assertEquals(1_038L, s.bitrateKbps)
        assertEquals(1_039L, s.bitrateSourceCode)
        assertEquals(1_040L, s.bitrateFallbackSteps)
        assertEquals(1_041L, s.sendRateKbps)
        assertNull(SenderStats.from(LongArray(SenderStats.LEN - 1)))
        assertEquals(1_041L, SenderStats.from(LongArray(SenderStats.LEN + 3) { if (it == 41) 1_041L else 0 })!!.sendRateKbps)
        val src = LongArray(SenderStats.LEN)
        assertEquals(BitrateSource.NONE, SenderStats.from(src)!!.bitrateSource)
        src[39] = 1
        assertEquals(BitrateSource.INGEST, SenderStats.from(src)!!.bitrateSource)
        src[39] = 2
        assertEquals(BitrateSource.FALLBACK, SenderStats.from(src)!!.bitrateSource)
        assertEquals(
            listOf(UplinkState.CONNECTING, UplinkState.CONNECTED, UplinkState.DISCONNECTED, UplinkState.STOPPED, UplinkState.FAILED, UplinkState.FAILED),
            listOf(0, 1, 2, 3, 4, 9).map(UplinkState::fromNative),
        )
        assertEquals(SenderFailReason.NO_ANSWER, SenderFailReason.fromNative(1))
        assertEquals(SenderFailReason.INTERNAL, SenderFailReason.fromNative(3))
        assertNull(SenderFailReason.fromNative(0))
    }

    /** The README table is the contract; keep the Kotlin field order next to it. */
    @Test
    fun `stats field order matches crates phone-ffi README`() {
        val readme = generateSequence(java.io.File("").absoluteFile) { it.parentFile }
            .map { java.io.File(it, "crates/phone-ffi/README.md") }
            .firstOrNull { it.isFile }
            ?: throw AssertionError("crates/phone-ffi/README.md not found above ${java.io.File("").absolutePath}")
        val rows = readme.readLines().mapNotNull { line ->
            val cells = line.split('|').map(String::trim).filter(String::isNotEmpty)
            val index = cells.getOrNull(0)?.toIntOrNull() ?: return@mapNotNull null
            index to cells[1]
        }
        assertEquals(SenderStats.LEN, rows.size)
        val getters: Map<String, (SenderStats) -> Long> = mapOf(
            "handshake_us" to { it.handshakeUs }, "frames_accepted" to { it.framesAccepted },
            "frames_sent" to { it.framesSent }, "frames_dropped_queue_full" to { it.framesDroppedQueueFull },
            "frames_dropped_not_connected" to { it.framesDroppedNotConnected },
            "frames_dropped_gated" to { it.framesDroppedGated }, "frames_rejected" to { it.framesRejected },
            "queued_frames" to { it.queuedFrames }, "queued_bytes" to { it.queuedBytes },
            "media_bytes_sent" to { it.mediaBytesSent }, "datagrams_sent" to { it.datagramsSent },
            "datagrams_filtered" to { it.datagramsFiltered }, "send_errors" to { it.sendErrors },
            "data_sent" to { it.dataSent }, "retransmits" to { it.retransmits }, "tail_probes" to { it.tailProbes },
            "control_sent" to { it.controlSent }, "received" to { it.received },
            "received_on_socket" to { it.receivedOnSocket }, "open_errors" to { it.openErrors },
            "rx_dropped" to { it.rxDropped }, "recv_errors" to { it.recvErrors }, "acks" to { it.acks },
            "nacks" to { it.nacks }, "probes" to { it.probes }, "keyframe_requests" to { it.keyframeRequests },
            "local_keyframe_requests" to { it.localKeyframeRequests },
            "bitrate_target_kbps" to { it.bitrateTargetKbps }, "srtt_us" to { it.srttUs },
            "unacked" to { it.unacked }, "unacked_bytes" to { it.unackedBytes }, "rebinds" to { it.rebinds },
            "frames_dropped_pacer" to { it.framesDroppedPacer }, "pacer_queue_us" to { it.pacerQueueUs },
            "pacer_queued_packets" to { it.pacerQueuedPackets }, "pacing_rate_kbps" to { it.pacingRateKbps },
            "bitrate_kbps" to { it.bitrateKbps }, "bitrate_source" to { it.bitrateSourceCode },
            "bitrate_fallback_steps" to { it.bitrateFallbackSteps }, "send_rate_kbps" to { it.sendRateKbps },
            "fec_parity_pct" to { it.fecParityPct }, "fec_repairs_sent" to { it.fecRepairsSent },
            "fec_audio_copies" to { it.fecAudioCopies },
            "frames_dropped_startup" to { it.framesDroppedStartup }, "ingest_latency_ms" to { it.ingestLatencyMs },
            "sender_wakes" to { it.senderWakes }, "send_syscalls" to { it.sendSyscalls },
            "frames_in_video" to { it.framesInVideo }, "frames_in_audio" to { it.framesInAudio },
            "standby_wakes" to { it.standbyWakes!! }, "standby_dormant" to { it.standbyDormant!! },
        )
        assertEquals(listOf("state", "fail_reason"), rows.take(2).map { it.second })
        // Value i at index i: each named field must read its README index.
        val parsed = SenderStats.from(LongArray(SenderStats.LEN) { if (it < 2) 0 else 1_000L + it })!!
        for ((index, name) in rows.drop(2)) {
            val getter = getters[name] ?: throw AssertionError("README field $name has no SenderStats property")
            assertEquals(name, 1_000L + index, getter(parsed))
        }
        assertEquals(SenderStats.LEN - 2, getters.size)
    }
}

class LiveSessionSecretTest {
    @Test
    fun `takeSecret hands the secret over once and wipe blocks it`() {
        val s = session()
        assertFalse(s.isSpent)
        assertTrue(s.takeSecret() === s.secret)
        assertTrue(s.isSpent)
        assertThrows(IllegalStateException::class.java) { s.takeSecret() }
        s.wipe()
        s.wipe()
        assertTrue(s.secret.all { it == 0.toByte() })

        val w = session().also { it.wipe() }
        assertTrue(w.isSpent)
        assertThrows(IllegalStateException::class.java) { w.takeSecret() }
    }

    @Test
    fun `takeSecret error does not contain the secret`() {
        val s = session()
        s.takeSecret()
        val e = assertThrows(IllegalStateException::class.java) { s.takeSecret() }
        assertFalse(e.message!!.contains(SECRET.joinToString(", ")))
    }
}
