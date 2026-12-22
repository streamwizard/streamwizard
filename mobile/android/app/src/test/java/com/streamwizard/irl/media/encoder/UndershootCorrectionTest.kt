package com.streamwizard.irl.media.encoder

import com.streamwizard.irl.media.FrameType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UndershootCorrectionTest {

    /**
     * The encoder wrapper and an encoder at 30 fps with a 2 s GOP (a keyframe the size of six delta
     * frames). [model] gives the output rate from the codec setting [lagUs] ago and the target.
     * A meter reads output over target per 4 s (two whole GOPs) for the asserts.
     */
    private inner class Sim(
        startBps: Int = 6_000_000,
        private val lagUs: Long = 0,
        var model: (setting: Int, target: Int) -> Double,
    ) {
        val c = UndershootCorrection(startBps)
        var target = startBps
        val updates = mutableListOf<UndershootCorrection.Update>()
        var maxGain = 1.0

        /** Output over target of each whole meter window since [resetMeter]. */
        val windows = mutableListOf<Double>()
        private var tsUs = 0L
        private var frame = 0
        private val settings = mutableListOf(Long.MIN_VALUE to startBps)
        private var meterFrames = 0
        private var meterOut = 0.0
        private var meterTarget = 0.0

        private fun setCodec(bps: Int): Boolean = settings.add(tsUs to bps)

        private fun settingAt(us: Long) = settings.last { it.first <= us }.second

        fun retarget(bps: Int) {
            if (setCodec(c.codecBpsFor(bps))) c.retargeted(bps)
            target = bps
        }

        fun gap(us: Long) {
            tsUs += us
        }

        fun run(seconds: Double) {
            repeat((seconds * FPS).toInt()) { step() }
        }

        fun step() {
            tsUs += FRAME_US
            val key = frame % GOP == 0
            frame++
            // CBR: a GOP of 65 units, 6 for the keyframe and 1 for each of 59 deltas.
            val bits = model(settingAt(tsUs - lagUs), target) * GOP / FPS / 65 * (if (key) 6 else 1)
            meterOut += bits
            meterTarget += target.toDouble() / FPS
            if (++meterFrames == 2 * GOP) {
                windows += meterOut / meterTarget
                resetMeter()
            }
            c.onFrame(if (key) FrameType.KEY else FrameType.DELTA, tsUs, (bits / 8).toInt())?.let { u ->
                updates += u
                if (u.changed && setCodec(u.codecBps)) c.applied(u)
            }
            maxGain = maxOf(maxGain, c.gain)
        }

        /** Starts the meter at a GOP boundary, so its windows hold two whole GOPs. */
        fun resetMeter() {
            while (frame % GOP != 0) step()
            windows.clear()
            meterFrames = 0
            meterOut = 0.0
            meterTarget = 0.0
        }

        fun windowsOver(limit: Double) = windows.count { it > limit }
    }

    private fun cbr(efficiency: Double) = { setting: Int, _: Int -> setting * efficiency }

    /** Output follows the scene, not the setting: VBR, or an encoder that ignores the bitrate. */
    private fun ignoresSetting(ratio: Double) = { _: Int, target: Int -> target * ratio }

    @Test
    fun `an encoder 9 % short is corrected to within 3 % of the target`() {
        for (lag in listOf(0L, 300_000L)) {
            val sim = Sim(lagUs = lag, model = cbr(0.91))
            sim.run(12.0)
            assertEquals("lag $lag", 1 / 0.91, sim.c.gain, 0.01)
            assertTrue("lag $lag", sim.updates.none { it.note != null })
            sim.resetMeter()
            sim.run(20.0)
            assertTrue("lag $lag: ${sim.windows}", sim.windows.all { it in 0.97..1.03 })
        }
    }

    @Test
    fun `the gain settles and is not applied again for noise`() {
        val sim = Sim(lagUs = 300_000, model = cbr(0.92))
        sim.run(12.0)
        val n = sim.updates.size
        sim.run(20.0)
        assertTrue(sim.updates.size > n)
        assertTrue(sim.updates.drop(n).none { it.changed })
    }

    @Test
    fun `an encoder that delivers in full, or more, is left alone`() {
        for (e in listOf(1.0, 0.985, 1.1)) {
            val sim = Sim(model = cbr(e))
            sim.run(20.0)
            assertTrue(sim.updates.isNotEmpty())
            assertEquals("efficiency $e", 1.0, sim.maxGain, 0.0)
        }
    }

    @Test
    fun `the gain stops at its maximum`() {
        val sim = Sim(model = cbr(0.82))
        sim.run(20.0)
        assertEquals(1.15, sim.c.gain, 1e-9)
        assertEquals(6_900_000, sim.c.codecBps)
    }

    @Test
    fun `a scene that does not need the bits is no undershoot`() {
        val sim = Sim(model = cbr(0.91))
        sim.run(12.0)
        assertTrue(sim.c.gain > 1.05)
        sim.model = cbr(0.6)
        sim.run(10.0)
        assertEquals(1.0, sim.c.gain, 0.0)
    }

    @Test
    fun `no wind-up when the output does not follow the setting`() {
        val sim = Sim(model = ignoresSetting(0.95))
        sim.run(90.0)
        // One raise at a time from 1.0, each taken back after its check.
        assertEquals(1 / 0.95, sim.maxGain, 0.005)
        assertTrue(sim.updates.any { it.note != null })
        val raises = sim.updates.count { it.changed && it.gain > 1.0 }
        assertTrue("raises $raises", raises in 1..8)
        // A shortfall within the target's tolerance is never chased.
        val near = Sim(model = ignoresSetting(0.99))
        near.run(60.0)
        assertEquals(1.0, near.maxGain, 0.0)
    }

    @Test
    fun `an easy stretch leaves no gain for the next complex scene`() {
        val sim = Sim(lagUs = 300_000, model = ignoresSetting(0.95))
        sim.run(1.0)
        while (sim.c.gain == 1.0) sim.step()
        // The worst moment: right after a raise, the scene needs the bits again and the output
        // follows the setting.
        sim.model = cbr(1.0)
        sim.resetMeter()
        sim.run(30.0)
        assertTrue("${sim.windows}", sim.windowsOver(1.03) <= 1)
        assertEquals(1.0, sim.c.gain, 0.01)
    }

    @Test
    fun `any decrease drops the gain, and a chain of small cuts is not measured`() {
        val sim = Sim(lagUs = 300_000, model = cbr(0.91))
        sim.run(12.0)
        assertTrue(sim.c.gain > 1.05)
        sim.retarget(5_900_000) // under 2 %
        assertEquals(1.0, sim.c.gain, 0.0)
        assertEquals(5_900_000, sim.c.codecBps)
        sim.resetMeter()
        // Then 3 % cuts every second for 8 s, the ingest following a falling link.
        repeat(8) {
            sim.retarget((sim.target * 0.97).toInt())
            sim.run(1.0)
        }
        assertEquals(1.0, sim.c.gain, 0.0)
        assertTrue("${sim.windows}", sim.windowsOver(1.03) == 0)
        // Steady again: measured and corrected (to within the raise step, so to within 3 %).
        sim.run(16.0)
        assertTrue(sim.c.gain > 1.05)
        sim.resetMeter()
        sim.run(12.0)
        assertTrue("${sim.windows}", sim.windows.all { it in 0.97..1.03 })
    }

    @Test
    fun `a grow ramp is not read as an undershoot`() {
        // No undershoot at all, but the 300 ms lag behind a 40 %/s ramp reads as e = 0.9.
        val sim = Sim(startBps = 2_500_000, lagUs = 300_000, model = cbr(1.0))
        sim.run(1.0)
        while (sim.target < 6_000_000) {
            sim.retarget(minOf(6_000_000, (sim.target * 1.034).toInt())) // 10 steps a second
            sim.run(0.1)
        }
        sim.run(20.0)
        assertEquals(1.0, sim.maxGain, 0.0)
    }

    @Test
    fun `a raise of the target keeps the gain`() {
        val sim = Sim(startBps = 4_000_000, model = cbr(0.91))
        sim.run(12.0)
        val gain = sim.c.gain
        sim.retarget(5_000_000)
        assertEquals(gain, sim.c.gain, 0.0)
        assertEquals((5_000_000 * gain).toInt().toDouble(), sim.c.codecBps.toDouble(), 1.0)
    }

    @Test
    fun `nothing moves unless the codec took the value`() {
        val c = UndershootCorrection(6_000_000)
        // A new target the codec refused: still the old one, so a later cut is still a cut.
        assertEquals(6_600_000, c.codecBpsFor(6_600_000))
        assertEquals(5_000_000, c.codecBpsFor(5_000_000))
        assertEquals(6_000_000, c.codecBps)
        // A gain the codec refused.
        var ts = 0L
        var raised: UndershootCorrection.Update? = null
        for (frame in 0 until 8 * FPS) {
            ts += FRAME_US
            val key = frame % GOP == 0
            val bits = 0.9 * 6_000_000 * GOP / FPS / 65 * (if (key) 6 else 1)
            c.onFrame(if (key) FrameType.KEY else FrameType.DELTA, ts, (bits / 8).toInt())?.let { if (it.changed) raised = it }
        }
        assertTrue(raised!!.gain > 1.05)
        assertEquals(1.0, c.gain, 0.0)
        assertEquals(6_000_000, c.codecBps)
    }

    @Test
    fun `no update before the window is full, and a capture gap restarts it`() {
        val sim = Sim(model = cbr(0.91))
        // The first keyframe has no interval before it, so the first GOP starts at 2 s; the window
        // is full when the keyframe at 6 s closes the second.
        sim.run(4.0)
        assertTrue(sim.updates.isEmpty())
        sim.gap(500_000) // camera stall: half a second without frames
        sim.run(4.0)
        assertTrue(sim.updates.isEmpty())
        sim.run(4.0)
        assertTrue(sim.updates.any { it.changed })
    }

    @Test
    fun `config and audio frames are ignored`() {
        val c = UndershootCorrection(6_000_000)
        assertNull(c.onFrame(FrameType.CONFIG, 1_000, 40))
        assertNull(c.onFrame(FrameType.AUDIO, 2_000, 400))
        assertEquals(1.0, c.gain, 0.0)
    }

    @Test
    fun `the log line names output, asked, target, gain and codec`() {
        val u = UndershootCorrection.Update(6_000_000, 6_593_000, 1.099, true, 5_460_000, 6_000_000, 4_000_000)
        assertEquals(
            "undershoot: output 5460 kbit/s over 4.0 s = 91.0 % of the 6000 asked of the codec, 91.0 % of target 6000; " +
                "gain 1.099, codec 6593 kbit/s",
            u.line(),
        )
    }

    private companion object {
        const val FPS = 30
        const val GOP = 60
        const val FRAME_US = 33_333L
    }
}
