package com.streamwizard.irl.media.audio

import java.nio.ByteBuffer
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioCapturePumpTest {

    /**
     * A fake microphone: client frame n was captured at [trueUs]; each read returns 1024 frames
     * 5 ms after its newest sample, and the anchor is exact. Every frame's samples encode its
     * index (channel 0: index % 32000, channel 1: index / 32000), so a chunk's contents say which
     * frames it holds. Allocation-free.
     */
    private class FakeMic(val rate: Int = 48_000, val channels: Int = 2) : PcmSource {
        val t0Us = 1_000_000_000.0
        var nowUs = 0L
        var read = 0L
        var lostFrames = 0L
        var anchors = true

        fun trueUs(n: Long): Double = t0Us + (n + lostFrames) * 1e6 / rate

        override fun read(dst: ByteBuffer, bytes: Int): Int {
            val frames = minOf(1024, bytes / (2 * channels))
            for (f in 0 until frames) {
                val idx = read + f
                dst.putShort((f * channels) * 2, (idx % 32_000).toShort())
                if (channels > 1) dst.putShort((f * channels + 1) * 2, (idx / 32_000).toShort())
            }
            read += frames
            nowUs = (trueUs(read) + 5_000).toLong()
            return frames * 2 * channels
        }

        override fun timestamp(out: MutableAnchor): Boolean {
            if (!anchors) return false
            out.framePosition = read - 1
            out.timeUs = trueUs(read - 1).toLong()
            return true
        }
    }

    private fun firstFrameOf(c: PcmChunk): Long = c.data.getShort(0).toLong() + c.data.getShort(2).toLong() * 32_000

    private class Rig(pool: Int, waitForAnchorUs: Long = 500_000, gainDb: Float? = null) {
        val mic = FakeMic()
        val handoff = PcmHandoff(pool, 1024, 2)
        val timestamper = AudioTimestamper(48_000, waitForAnchorUs = waitForAnchorUs)
        val level = LevelMeter()
        val fast = LevelMeter()
        val gain = gainDb?.let { db -> MicGain().also { it.set(db) } }
        val pump = AudioCapturePump(mic, handoff, timestamper, PcmFormat(48_000, 2), { mic.nowUs }, level, gain, fast)
    }

    /** The capture timestamps of [n] steps, the encoder side taking every chunk at once. */
    private fun Rig.timestamps(n: Int): List<Long> = buildList {
        repeat(n) {
            pump.step()
            while (true) {
                val c = handoff.take() ?: break
                add(c.captureTsUs)
                handoff.recycle(c)
            }
        }
    }

    @Test
    fun `the input gain does not change any timestamp`() {
        val plain = Rig(pool = 8).timestamps(500)
        val loud = Rig(pool = 8, gainDb = 12f)
        val withGain = loud.timestamps(200).toMutableList()
        loud.gain!!.set(-20f) // a live change, too
        withGain += loud.timestamps(300)
        assertEquals(500, plain.size)
        assertEquals(plain, withGain)
    }

    @Test
    fun `both meters see the level after the gain`() {
        val plain = Rig(pool = 8)
        val quiet = Rig(pool = 8, gainDb = -20f)
        for (r in listOf(plain, quiet)) {
            r.timestamps(1) // the gain's ramp chunk
            r.level.take()
            r.fast.take()
            r.timestamps(50)
        }
        val ref = plain.level.take().rmsDbfs
        assertEquals(ref - 20, quiet.level.take().rmsDbfs, 0.1)
        assertEquals(ref - 20, quiet.fast.take().rmsDbfs, 0.1)
        assertEquals(ref, plain.fast.take().rmsDbfs, 1e-9)
    }

    /** Takes everything queued; checks each chunk's timestamp against the frames it holds. */
    private fun Rig.takeAll(out: MutableList<Pair<Long, Long>> = ArrayList(), check: Boolean = true): MutableList<Pair<Long, Long>> {
        while (true) {
            val c = handoff.take() ?: return out
            val first = firstFrameOf(c)
            if (check) assertEquals("chunk with frame $first", mic.trueUs(first), c.captureTsUs.toDouble(), 3.0)
            out += first to c.captureTsUs
            handoff.recycle(c)
        }
    }

    @Test
    fun `chunks carry the capture time of their first frame`() {
        val r = Rig(pool = 8)
        val out = ArrayList<Pair<Long, Long>>()
        repeat(2_000) {
            assertTrue(r.pump.step())
            r.takeAll(out)
        }
        assertEquals(2_000, out.size)
        assertEquals((0 until 2_000).map { it * 1024L }, out.map { it.first })
        assertEquals(0L, r.pump.droppedChunks)
        r.pump.copyStats()
        assertEquals(AudioTimestamper.Path.BOOTTIME_TIMESTAMP, r.pump.path)
        assertEquals(0L, r.pump.overruns)
        assertEquals(0L, r.pump.steps)
    }

    @Test
    fun `a mic that returns nothing does not count as a read (SWIRL-383 health)`() {
        val silent = object : PcmSource {
            override fun read(dst: ByteBuffer, bytes: Int): Int = 0
            override fun timestamp(out: MutableAnchor): Boolean = false
        }
        val pump = AudioCapturePump(silent, PcmHandoff(8, 1024, 2), AudioTimestamper(48_000), PcmFormat(48_000, 2), { 5_000_000L })
        repeat(10) { assertTrue(pump.step()) }
        assertEquals(0L, pump.lastReadUs)
    }

    @Test
    fun `hand-off off - meters and stamps go on, no PCM queued, back on continues the stamps (SWIRL-383)`() {
        val r = Rig(pool = 8)
        val out = ArrayList<Pair<Long, Long>>()
        for (round in 0 until 2) {
            r.pump.handOff = false // a pre-live run starts this way
            repeat(100) {
                assertTrue(r.pump.step())
                assertEquals("no PCM for the encoder while off", 0, r.handoff.queued)
                assertEquals(r.mic.nowUs, r.pump.lastReadUs)
            }
            if (round == 0) {
                // Fresh meters: anything above the floor came from the off stretch.
                assertTrue("meter moves while off", r.level.take().rmsDbfs > LevelMeter.FLOOR_DBFS)
                assertTrue("fast meter moves while off", r.fast.take().rmsDbfs > LevelMeter.FLOOR_DBFS)
            }
            r.pump.handOff = true
            repeat(10) {
                r.pump.step()
                r.takeAll(out) // checks every stamp against the true capture time of its first frame
            }
        }
        assertEquals(0L, r.pump.droppedChunks)
        // Each off stretch is a hole of 100 chunks; the stamps keep increasing across it.
        assertEquals((100 until 110).map { it * 1024L } + (210 until 220).map { it * 1024L }, out.map { it.first })
        assertTrue(out.zipWithNext().all { (a, b) -> b.second > a.second })
    }

    @Test
    fun `a stalled encoder loses the oldest chunks, timestamps stay right`() {
        val r = Rig(pool = 8)
        val out = ArrayList<Pair<Long, Long>>()
        repeat(20) {
            r.pump.step()
            r.takeAll(out)
        }
        // The encoder takes nothing for 30 reads: 8 fit, 22 are dropped (oldest first).
        repeat(30) { r.pump.step() }
        assertEquals(22L, r.pump.droppedChunks)
        assertEquals(22L * 1024, r.handoff.droppedFrames)
        r.takeAll(out) // the encoder catches up
        repeat(20) {
            r.pump.step()
            r.takeAll(out)
        }
        // What came out: reads 0..19, then 42..69 (20..41 dropped); every timestamp checked above.
        assertEquals((0 until 20).map { it * 1024L } + (42 until 70).map { it * 1024L }, out.map { it.first })
        // The hole is exactly the dropped duration.
        val gap = out[20].second - out[19].second
        assertEquals(23 * 1024 * 1e6 / 48_000, gap.toDouble(), 2.0)
        // Our own drops are not overruns or timestamp steps.
        r.pump.copyStats()
        assertEquals(0L, r.pump.overruns)
        assertEquals(0L, r.pump.steps)
    }

    @Test
    fun `chunks dropped while waiting for the first anchor are skipped in the timestamper`() {
        val r = Rig(pool = 8, waitForAnchorUs = 10_000_000)
        r.mic.anchors = false
        repeat(20) { r.pump.step() } // 8 held, 12 dropped unstamped
        assertFalse(r.timestamper.ready)
        assertEquals(12L, r.pump.droppedUnstamped)
        r.mic.anchors = true
        r.pump.step() // drops one more, then the model stamps the 8 held chunks
        assertEquals(13L, r.pump.droppedChunks)
        val out = r.takeAll()
        assertEquals((13 until 21).map { it * 1024L }, out.map { it.first })
        repeat(50) {
            r.pump.step()
            r.takeAll(out)
        }
        assertEquals((13 until 71).map { it * 1024L }, out.map { it.first })
    }

    @Test
    fun `an AudioRecord overrun is counted, with the lost duration`() {
        val r = Rig(pool = 8)
        repeat(500) {
            r.pump.step()
            r.takeAll()
        }
        r.mic.lostFrames += 600 // 12.5 ms lost by the device
        repeat(500) {
            r.pump.step()
            r.takeAll(check = false) // late by 12.5 ms until the next model update steps
        }
        repeat(100) {
            r.pump.step()
            r.takeAll() // right again
        }
        r.pump.copyStats()
        assertEquals(1L, r.pump.overruns)
        assertEquals(12_500.0, r.pump.overrunLostUs.toDouble(), 2.0)
        assertEquals(1L, r.pump.steps)
        assertEquals(0L, r.pump.droppedChunks)
    }

    @Test
    fun `a route change from another thread reaches the timestamper on the next read`() {
        val r = Rig(pool = 8)
        repeat(500) {
            r.pump.step()
            r.takeAll()
        }
        val t = Thread { r.pump.onRouteChanged() }
        t.start()
        t.join()
        assertEquals(0L, r.timestamper.routeChanges)
        r.pump.step()
        assertEquals(1L, r.timestamper.routeChanges)
        repeat(500) {
            r.pump.step()
            r.takeAll() // nothing moved: the stamps stay on the frames
        }
        r.pump.copyStats()
        assertEquals(1L, r.pump.routeChanges)
        assertEquals(0L, r.pump.steps)
    }

    @Test
    fun `input device types are logged by type only`() {
        assertEquals("built-in mic", audioDeviceTypeName(android.media.AudioDeviceInfo.TYPE_BUILTIN_MIC))
        assertEquals("wired headset", audioDeviceTypeName(android.media.AudioDeviceInfo.TYPE_WIRED_HEADSET))
        assertEquals("Bluetooth SCO", audioDeviceTypeName(android.media.AudioDeviceInfo.TYPE_BLUETOOTH_SCO))
        assertEquals("type 999", audioDeviceTypeName(999))
    }

    @Test
    fun `a read error ends capture`() {
        val handoff = PcmHandoff(4, 1024, 2)
        val source = object : PcmSource {
            override fun read(dst: ByteBuffer, bytes: Int) = -3
            override fun timestamp(out: MutableAnchor) = false
        }
        val pump = AudioCapturePump(source, handoff, AudioTimestamper(48_000), PcmFormat(48_000, 2), { 0L })
        assertFalse(pump.step())
        assertEquals(-3, pump.readError)
        // The chunk went back to the pool.
        repeat(4) { assertTrue(handoff.acquire() != null) }
    }

    @Test
    fun `the capture loop does not allocate`() {
        val bytes = allocatedBytesCounter() ?: return // not on this JVM
        val r = Rig(pool = 8, gainDb = 6f) // with the gain and both meters
        fun loop(n: Int) {
            for (i in 0 until n) {
                r.pump.step()
                // The encoder side (another thread on the phone): take and give back.
                val c = r.handoff.take()
                if (c != null) r.handoff.recycle(c)
            }
        }
        // The counter works: 1000 small arrays show up.
        val probe = bytes()
        repeat(1_000) { sink = ByteArray(16) }
        assertTrue(bytes() - probe >= 16_000)

        loop(5_000) // past the first anchor, drift baseline and model updates
        val overhead = bytes() - bytes()
        val before = bytes()
        loop(20_000) // ~7 min of audio: many reads, model updates and stats copies
        val allocated = bytes() - before - abs(overhead)
        assertTrue("capture loop allocated $allocated bytes in 20000 reads", allocated < 2_048)
    }

    private var sink: Any? = null

    /**
     * The current thread's allocated bytes (HotSpot's com.sun.management.ThreadMXBean), via
     * reflection because unit tests compile against android.jar; null if unavailable.
     */
    private fun allocatedBytesCounter(): (() -> Long)? = runCatching {
        val bean = Class.forName("java.lang.management.ManagementFactory").getMethod("getThreadMXBean").invoke(null)
        val method = Class.forName("com.sun.management.ThreadMXBean").getMethod("getCurrentThreadAllocatedBytes")
        val f = { method.invoke(bean) as Long }
        check(f() > 0)
        f
    }.getOrNull()
}
