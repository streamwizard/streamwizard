package com.streamwizard.irl.media.audio

import kotlin.math.abs
import kotlin.math.roundToLong
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioTimestamperTest {

    /**
     * A simulated microphone: client frame n was captured at [trueUs] (BOOTTIME), reads of 1024
     * frames return [latencyUs] (+ jitter) after their newest sample, and anchors report a recent
     * frame's exact capture time.
     */
    private class Mic(
        val rate: Int = 48_000,
        val driftPpm: Double = 0.0,
        val t0Us: Double = 5_000_000_000.0,
        var latencyUs: Double = 8_000.0,
        val jitterUs: Double = 3_000.0,
        seed: Int = 1,
    ) {
        val random = Random(seed)
        var lostFrames = 0L // frames the device dropped before the next client frame (overrun)
        var read = 0L
        val chunk = 1024

        fun trueUs(n: Long): Double = t0Us + (n + lostFrames) * 1e6 / rate * (1 + driftPpm / 1e6)

        /** Next read: (count, read return time, anchor) with the anchor at the read's newest frame. */
        fun next(anchor: Boolean = true): Triple<Int, Long, AudioTimestamper.Anchor?> {
            val start = read
            read += chunk
            val newest = read - 1
            val returnUs = trueUs(read) + latencyUs + random.nextDouble() * jitterUs
            val a = if (anchor) AudioTimestamper.Anchor(newest, trueUs(newest).toLong()) else null
            return Triple(chunk, returnUs.toLong(), a).also { check(start >= 0) }
        }
    }

    /** Runs [reads] reads, stamping each buffer as soon as possible; returns (ts, true ts) pairs. */
    private fun run(
        mic: Mic,
        t: AudioTimestamper,
        reads: Int,
        anchorAt: (Int) -> Boolean = { true },
        beforeRead: (Int) -> Unit = {},
    ): List<Pair<Long, Double>> {
        val out = ArrayList<Pair<Long, Double>>()
        val queued = ArrayDeque<Long>() // first frame of buffers waiting for a model
        for (i in 0 until reads) {
            beforeRead(i)
            val first = mic.read
            val (count, ret, anchor) = mic.next(anchorAt(i))
            t.onRead(count, ret, anchor)
            queued.addLast(first)
            while (t.ready && queued.isNotEmpty()) {
                val f = queued.removeFirst()
                out += t.next(count) to mic.trueUs(f)
            }
        }
        return out
    }

    private fun assertIncreasingAndSmooth(out: List<Pair<Long, Double>>, nominalUs: Double, maxDevFraction: Double = 0.0055) {
        for (i in 1 until out.size) {
            val d = out[i].first - out[i - 1].first
            assertTrue("ts went backwards at $i: $d", d > 0)
            assertTrue("spacing $d at $i is not within ${maxDevFraction * 100} % of $nominalUs", abs(d - nominalUs) <= nominalUs * maxDevFraction + 1)
        }
    }

    @Test
    fun `exact BOOTTIME anchors give the capture time of the first sample`() {
        val mic = Mic()
        val t = AudioTimestamper(48_000)
        val out = run(mic, t, 500)
        assertEquals(AudioTimestamper.Path.BOOTTIME_TIMESTAMP, t.path)
        for ((ts, truth) in out) assertEquals(truth, ts.toDouble(), 1.0)
        assertEquals(0, t.steps)
        assertTrue(t.inputLatencyUs!! in 8_000..11_100)
    }

    @Test
    fun `audio clock drift is measured and tracked over 30 minutes`() {
        val mic = Mic(driftPpm = 80.0)
        val t = AudioTimestamper(48_000)
        val reads = 30 * 60 * 48_000 / 1024
        val out = run(mic, t, reads)
        assertEquals(80.0, t.driftPpm, 0.5)
        assertTrue(t.driftMeasured)
        // Without drift tracking the end would be 144 ms off.
        val worst = out.drop(500).maxOf { abs(it.first - it.second) }
        assertTrue("worst error $worst us", worst < 300)
        assertIncreasingAndSmooth(out, 1024 * 1e6 / 48_000)
        assertEquals(0, t.steps)
    }

    @Test
    fun `buffers wait for the first anchor and are stamped retroactively`() {
        val mic = Mic()
        val t = AudioTimestamper(48_000)
        val out = run(mic, t, 50, anchorAt = { it >= 4 })
        assertEquals(50, out.size)
        for ((ts, truth) in out) assertEquals(truth, ts.toDouble(), 1.0)
    }

    @Test
    fun `read-time fallback without anchors, then a smooth switch to BOOTTIME`() {
        val mic = Mic(latencyUs = 15_000.0, driftPpm = -40.0)
        val t = AudioTimestamper(48_000)
        val switchAt = 3 * 47 // about 3 s without getTimestamp
        val out = run(mic, t, switchAt + 60 * 47, anchorAt = { it >= switchAt })
        assertEquals(AudioTimestamper.Path.BOOTTIME_TIMESTAMP, t.path)
        // Fallback ignores the input latency: late by about that much.
        val fallbackErr = out[switchAt - 5].let { it.first - it.second }
        assertTrue("fallback error $fallbackErr", fallbackErr in 10_000.0..20_000.0)
        // Slewed out within ~10 s, never stepped or reversed.
        val settled = out.drop(switchAt + 15 * 47)
        assertTrue(settled.all { abs(it.first - it.second) < 500 })
        assertIncreasingAndSmooth(out, 1024 * 1e6 / 48_000)
        assertEquals(0, t.steps)
    }

    @Test
    fun `without any anchor the fallback is used and tracks drift`() {
        val mic = Mic(latencyUs = 5_000.0, jitterUs = 4_000.0, driftPpm = 50.0)
        val t = AudioTimestamper(48_000)
        val out = run(mic, t, 10 * 60 * 47, anchorAt = { false })
        assertEquals(AudioTimestamper.Path.READ_TIME_FALLBACK, t.path)
        assertFalse(t.anchorsAccepted > 0)
        assertEquals(50.0, t.driftPpm, 5.0)
        // Late by the latency, with jitter filtered out.
        out.drop(10 * 47).forEach { assertEquals(5_000.0, it.first - it.second, 1_500.0) }
        assertIncreasingAndSmooth(out, 1024 * 1e6 / 48_000)
    }

    @Test
    fun `lost samples step the timestamps forward once`() {
        val mic = Mic()
        val t = AudioTimestamper(48_000)
        val out = run(mic, t, 30 * 47, beforeRead = { if (it == 10 * 47) mic.lostFrames += 4_800 })
        assertEquals(1, t.steps)
        // After at most one update interval the timestamps include the 100 ms gap.
        out.drop(12 * 47).forEach { assertEquals(it.second, it.first.toDouble(), 1.0) }
        for (i in 1 until out.size) assertTrue(out[i].first > out[i - 1].first)
    }

    @Test
    fun `lost samples are counted as an overrun with the lost duration`() {
        val mic = Mic()
        val t = AudioTimestamper(48_000)
        run(mic, t, 30 * 47, beforeRead = {
            if (it == 10 * 47) mic.lostFrames += 4_800 // 100 ms
            if (it == 20 * 47) mic.lostFrames += 240 // 5 ms: below the step threshold, still an overrun
        })
        assertEquals(2, t.overruns)
        assertEquals(105_000.0, t.overrunLostUs.toDouble(), 3.0)
        assertEquals(1, t.steps)
    }

    @Test
    fun `drift and anchor jitter are not overruns`() {
        // 30 min at 80 ppm drift, anchors jittering by up to 1.5 ms.
        val mic = Mic(driftPpm = 80.0)
        val t = AudioTimestamper(48_000)
        val jitter = Random(7)
        repeat(30 * 60 * 47) {
            val (count, ret, a) = mic.next()
            t.onRead(count, ret, a!!.copy(timeUs = a.timeUs + (jitter.nextDouble() * 3_000 - 1_500).toLong()))
            t.next(count)
        }
        assertEquals(0, t.overruns)
        assertEquals(0, t.steps)
    }

    @Test
    fun `short anchor excursions of a few ms are not overruns`() {
        // As on the S24: anchors +4 ms for 0.4 s, then back; and -5 ms for 0.3 s.
        val mic = Mic()
        val t = AudioTimestamper(48_000)
        for (i in 0 until 30 * 47) {
            val (count, ret, a) = mic.next()
            val offset = when (i) {
                in 5 * 47 until 5 * 47 + 19 -> 4_000L
                in 15 * 47 until 15 * 47 + 14 -> -5_000L
                else -> 0L
            }
            t.onRead(count, ret, a!!.copy(timeUs = a.timeUs + offset))
            t.next(count)
        }
        assertEquals(0, t.overruns)
    }

    /**
     * Runs [reads] reads with every anchor's time moved by [offsetAt] (an anchor excursion), stamping
     * every buffer; returns (ts, true ts) pairs.
     */
    private fun runWithAnchorOffset(
        mic: Mic,
        t: AudioTimestamper,
        reads: Int,
        beforeRead: (Int) -> Unit = {},
        offsetAt: (Int) -> Long,
    ): List<Pair<Long, Double>> {
        val out = ArrayList<Pair<Long, Double>>()
        for (i in 0 until reads) {
            beforeRead(i)
            val first = mic.read
            val (count, ret, a) = mic.next()
            t.onRead(count, ret, a!!.copy(timeUs = a.timeUs + offsetAt(i)))
            out += t.next(count) to mic.trueUs(first)
        }
        return out
    }

    @Test
    fun `a single anchor excursion of 10 to 15 ms under 1 s does not move the timestamps`() {
        // SWIRL-191, as on the S24: an accepted anchor 11 ms late once, two minutes into a clean
        // stream ("stepped forward 11 ms ... (samples lost?)", then "slewing -13 ms"). The
        // excursion is placed at every phase against the once-per-second model update, so one
        // of the runs hits the update with the late anchor. Input latency 20 ms, so the late
        // anchors pass validation (a later anchor than the read is rejected).
        val nominal = 1024 * 1e6 / 48_000
        for (size in listOf(10_500L, 15_000L)) {
            for (len in listOf(1, 5, 20, 45)) { // 21 ms to 0.96 s
                for (phase in 0 until 48 step (if (len == 1) 1 else 3)) {
                    val mic = Mic(latencyUs = 20_000.0)
                    val t = AudioTimestamper(48_000)
                    val at = 5 * 47 + phase
                    val out = runWithAnchorOffset(mic, t, 12 * 47) { if (it in at until at + len) size else 0L }
                    val what = "excursion +${size / 1000.0} ms for $len reads at read $at"
                    assertEquals("$what: anchors rejected", 0, t.anchorsRejected)
                    assertEquals("$what: steps", 0, t.steps)
                    assertEquals("$what: overruns", 0, t.overruns)
                    val worst = out.maxOf { abs(it.first - it.second) }
                    assertTrue("$what: worst error $worst us", worst <= 1.0)
                    assertIncreasingAndSmooth(out, nominal)
                }
            }
        }
    }

    @Test
    fun `anchor excursions on top of drift and jitter leave the timestamps as without them`() {
        // 10 min at 80 ppm, anchors jittering by up to 1.5 ms; every ~4.5 s one anchor 11 ms late,
        // every ~26 s anchors 13 ms late for 0.5 s (periods that are no multiple of the ~47 reads
        // between model updates, so the excursions meet the updates at different phases).
        fun worst(excursions: Boolean): Pair<Double, AudioTimestamper> {
            val mic = Mic(driftPpm = 80.0, latencyUs = 20_000.0)
            val t = AudioTimestamper(48_000)
            val jitter = Random(7)
            val out = runWithAnchorOffset(mic, t, 10 * 60 * 47) { i ->
                val j = (jitter.nextDouble() * 3_000 - 1_500).toLong()
                val e = when {
                    !excursions || i < 5 * 47 -> 0L
                    i % 211 == 0 -> 11_000L
                    i % 1201 < 23 -> 13_000L
                    else -> 0L
                }
                j + e
            }
            assertIncreasingAndSmooth(out, 1024 * 1e6 / 48_000)
            return out.drop(500).maxOf { abs(it.first - it.second) } to t
        }
        val (clean, _) = worst(excursions = false)
        val (withExcursions, t) = worst(excursions = true)
        assertEquals(0, t.steps)
        assertEquals(0, t.overruns)
        assertTrue("held steps ${t.heldSteps}: the excursions must meet model updates", t.heldSteps >= 5)
        // The jittery anchors alone leave the model ~1.3 ms off at worst; the excursions add nothing
        // like the 10+ ms of a step.
        assertTrue("worst error $withExcursions us (clean $clean us)", withExcursions - clean < 200)
    }

    @Test
    fun `a real loss of 10 to 15 ms is stepped once the overrun is confirmed`() {
        // The anchors stay later for good: the overrun detector confirms after 1 s, the model
        // steps then, and the timestamps are true again on both sides of the hole.
        for (lostMs in listOf(10.5, 12.0, 15.0)) {
            val mic = Mic(latencyUs = 20_000.0)
            val t = AudioTimestamper(48_000)
            val lossAt = 10 * 47
            val lostFrames = (lostMs * 48).toLong()
            val out = runWithAnchorOffset(mic, t, 30 * 47, beforeRead = { if (it == lossAt) mic.lostFrames += lostFrames }) { 0L }
            assertEquals("$lostMs ms: steps", 1, t.steps)
            assertEquals("$lostMs ms: overruns", 1, t.overruns)
            assertEquals(lostMs * 1000, t.overrunLostUs.toDouble(), 3.0)
            // Before the hole: true.
            out.take(lossAt).forEach { assertEquals(it.second, it.first.toDouble(), 1.0) }
            // Until the step (the detector's 1 s hold): early by at most the lost time.
            out.subList(lossAt, lossAt + 47).forEach { assertTrue(it.first - it.second in -lostMs * 1000 - 1.5..1.0) }
            // From the confirmation on (1 s plus a read or two): true again.
            out.drop(lossAt + 50).forEach { assertEquals("$lostMs ms", it.second, it.first.toDouble(), 1.0) }
            for (i in 1 until out.size) assertTrue(out[i].first > out[i - 1].first)
        }
    }

    @Test
    fun `skipped buffers keep the following stamps on the right frames`() {
        val mic = Mic()
        val t = AudioTimestamper(48_000, waitForAnchorUs = 10_000_000)
        // Five reads without anchors (no model), the caller drops the first two unstamped.
        repeat(5) {
            val (c, r, _) = mic.next(anchor = false)
            t.onRead(c, r, null)
        }
        t.skip(1024)
        t.skip(1024)
        val (c, r, a) = mic.next()
        t.onRead(c, r, a)
        assertTrue(t.ready)
        for (n in 2 until 6) assertEquals(mic.trueUs(n * 1024L), t.next(1024).toDouble(), 1.0)
    }

    @Test
    fun `implausible anchors are rejected`() {
        val mic = Mic()
        val t = AudioTimestamper(48_000)
        // An anchor that puts the samples after the read returned (data from the future).
        val (count, ret, _) = mic.next()
        t.onRead(count, ret, AudioTimestamper.Anchor(0, ret + 50_000))
        assertEquals(1, t.anchorsRejected)
        assertFalse(t.ready)
        // And one that is seconds old.
        val (c2, r2, _) = mic.next()
        t.onRead(c2, r2, AudioTimestamper.Anchor(0, r2 - 5_000_000))
        assertEquals(2, t.anchorsRejected)
        assertEquals(AudioTimestamper.Path.WAITING, t.path)
    }

    @Test
    fun `losing getTimestamp for 5 s falls back to read time`() {
        val mic = Mic()
        val t = AudioTimestamper(48_000)
        val out = run(mic, t, 20 * 47, anchorAt = { it < 5 * 47 })
        assertEquals(AudioTimestamper.Path.READ_TIME_FALLBACK, t.path)
        for (i in 1 until out.size) assertTrue(out[i].first > out[i - 1].first)
    }

    // ---- SWIRL-191 parts 2 and 3: path changes and route changes ----

    private val nominalUs = 1024 * 1e6 / 48_000

    /** The largest |spacing − nominal| between consecutive stamps, µs. */
    private fun largestStepUs(out: List<Pair<Long, Double>>, from: Int = 1, until: Int = out.size): Double =
        (maxOf(from, 1) until until).maxOf { abs(out[it].first - out[it - 1].first - nominalUs) }

    /** The slew bound: at most [AudioTimestamper.MAX_SLEW_PPM] plus the drift, and a µs of rounding. */
    private fun slewBoundUs(driftPpm: Double) = nominalUs * (AudioTimestamper.MAX_SLEW_PPM + abs(driftPpm)) / 1e6 + 1.0

    @Test
    fun `anchors lost and back with a 40 ms offset between the models step nothing`() {
        // Input latency 40 ms: the read-time model is 40 ms later than the anchored one. Anchors
        // valid for 20 s, missing for 8 or 30 s (the fallback takes over after 5 s), then valid
        // again, at 0 and ±80 ppm. Before SWIRL-191 the switch to the fallback stepped 40 ms.
        for (drift in listOf(0.0, 80.0, -80.0)) {
            for (gapS in listOf(8, 30)) {
                val mic = Mic(latencyUs = 40_000.0, driftPpm = drift)
                val t = AudioTimestamper(48_000)
                val lostAt = 20 * 47
                val backAt = lostAt + gapS * 47
                val paths = ArrayList<AudioTimestamper.Path>()
                val out = run(mic, t, backAt + 30 * 47, anchorAt = { it !in lostAt until backAt }, beforeRead = { if (paths.lastOrNull() != t.path) paths += t.path })
                val what = "drift $drift ppm, gap $gapS s"
                assertEquals(what, listOf(AudioTimestamper.Path.WAITING, AudioTimestamper.Path.BOOTTIME_TIMESTAMP, AudioTimestamper.Path.READ_TIME_FALLBACK, AudioTimestamper.Path.BOOTTIME_TIMESTAMP), paths)
                assertEquals("$what: path changes", 2, t.pathChanges)
                assertEquals("$what: steps", 0, t.steps)
                assertEquals("$what: offset", -40_000.0, t.anchorOffsetUs, 500.0)
                val step = largestStepUs(out)
                assertTrue("$what: largest step $step us", step <= 1_000.0)
                assertTrue("$what: largest step $step us over the slew bound", step <= slewBoundUs(drift))
                // The fallback keeps the anchored offset: on the true timeline throughout, not 40 ms late.
                val worst = out.drop(2 * 47).maxOf { abs(it.first - it.second) }
                assertTrue("$what: worst error $worst us", worst < 1_000.0)
                println("SWIRL-191 path change, $what: largest step ${step.roundToLong()} us, worst error ${worst.roundToLong()} us")
            }
        }
    }

    @Test
    fun `path and route changes log one line each with the offset between the models`() {
        val logs = ArrayList<String>()
        val mic = Mic(latencyUs = 40_000.0)
        val t = AudioTimestamper(48_000, log = { logs += it })
        run(mic, t, 40 * 47, anchorAt = { it !in 10 * 47 until 20 * 47 }, beforeRead = { if (it == 30 * 47) t.onRouteChanged(mic.trueUs(mic.read).toLong()) })
        logs.forEach { println("SWIRL-191 log: $it") }
        val toFallback = logs.single { it.startsWith("audio timestamps: no valid getTimestamp") }
        assertTrue(toFallback, toFallback.contains("anchored minus read-time model -40.0 ms (kept)") && toFallback.contains("slewed, not stepped (#1)"))
        val back = logs.single { it.startsWith("audio timestamps: BOOTTIME getTimestamp (was READ_TIME_FALLBACK)") }
        assertTrue(back, back.contains("anchored minus read-time model -40.") && back.contains("(#2)"))
        val route = logs.single { it.startsWith("audio timestamps: route change") }
        assertTrue(route, route.contains("on BOOTTIME_TIMESTAMP, anchored minus read-time model was -40.0 ms, re-learning (#1)"))
    }

    @Test
    fun `never anchored, the fallback stays monotonic and sample-continuous`() {
        val mic = Mic(latencyUs = 12_000.0, jitterUs = 4_000.0, driftPpm = 80.0)
        val t = AudioTimestamper(48_000)
        val out = run(mic, t, 2 * 60 * 47, anchorAt = { false })
        assertEquals(AudioTimestamper.Path.READ_TIME_FALLBACK, t.path)
        assertTrue(t.anchorOffsetUs.isNaN())
        assertEquals(0, t.steps)
        for (i in 1 until out.size) assertTrue(out[i].first > out[i - 1].first)
        val step = largestStepUs(out)
        assertTrue("largest step $step us", step <= slewBoundUs(80.0))
        // Late by the input latency: there is no platform figure to subtract.
        out.drop(10 * 47).forEach { assertEquals(12_000.0, it.first - it.second, 1_500.0) }
    }

    private class RouteRun(val out: List<Pair<Long, Double>>, val t: AudioTimestamper, val changeAt: Int, val anchored: List<Double>, val logs: List<String>)

    /**
     * 20 s clean, then a route change at read 20·47: [lostMs] of samples lost there, and every
     * anchor from then on moved by [shiftUs] (the new route's latency report). Returns the stamps
     * and the anchored truth (true capture time plus the shift) per buffer.
     */
    private fun routeRun(shiftUs: Long, lostMs: Double = 0.0, drift: Double = 0.0, seconds: Int = 45): RouteRun {
        val mic = Mic(latencyUs = 45_000.0, driftPpm = drift) // so +30 ms anchors stay plausible
        val logs = ArrayList<String>()
        val t = AudioTimestamper(48_000, log = { logs += it })
        val changeAt = 20 * 47
        val out = runWithAnchorOffset(mic, t, seconds * 47, beforeRead = {
            if (it == changeAt) {
                mic.lostFrames += (lostMs * 48).toLong()
                t.onRouteChanged((mic.trueUs(mic.read) + mic.latencyUs).toLong())
            }
        }) { if (it >= changeAt) shiftUs else 0L }
        val anchored = out.mapIndexed { i, p -> p.second + if (i >= changeAt) shiftUs else 0L }
        return RouteRun(out, t, changeAt, anchored, logs)
    }

    /** Seconds after the route change until the stamps stay within 1 ms of the anchored truth. */
    private fun RouteRun.convergenceS(): Double {
        val last = out.indices.last { abs(out[it].first - anchored[it]) >= 1_000.0 }
        assertTrue("never converged", last < out.size - 47)
        return (last + 1 - changeAt) * nominalUs / 1e6
    }

    @Test
    fun `a route change that moves the anchors 30 ms is slewed to, not stepped`() {
        for (drift in listOf(0.0, 80.0)) {
            for (shift in listOf(30_000L, -30_000L)) {
                val r = routeRun(shift, drift = drift)
                val what = "shift ${shift / 1000} ms, drift $drift ppm"
                assertEquals("$what: steps", 0, r.t.steps)
                assertEquals("$what: overruns", 0, r.t.overruns)
                assertEquals(1, r.t.routeChanges)
                // Sample-continuous: true up to the change (once drift is measured), no step after it.
                r.out.subList(500, r.changeAt).forEach { assertEquals(it.second, it.first.toDouble(), if (drift == 0.0) 1.0 else 300.0) }
                val step = largestStepUs(r.out)
                assertTrue("$what: largest step $step us", step <= 1_000.0)
                assertTrue("$what: largest step $step us over the slew bound", step <= slewBoundUs(drift))
                // The slew rate bounds the convergence from below; the 1 s overrun check (+30 ms
                // only), the 5 ms/s slew and the 2 s phase horizon's tail from above.
                val conv = r.convergenceS()
                val atMaxRate = abs(shift) / (AudioTimestamper.MAX_SLEW_PPM / 1e6) / 1e6
                assertTrue("$what: converged in $conv s, faster than the slew allows ($atMaxRate s)", conv >= atMaxRate)
                assertTrue("$what: converged in $conv s", conv <= 1.0 + atMaxRate + 2 * AudioTimestamper.PHASE_HORIZON_US / 1e6)
                // The anchor offset was learned anew.
                assertEquals("$what: offset", -45_000.0 + shift, r.t.anchorOffsetUs, 1_000.0)
                println("SWIRL-191 route change, $what: largest step ${step.roundToLong()} us, converged in ${"%.1f".format(conv)} s")
            }
        }
    }

    @Test
    fun `a real sample loss at a route change is still detected and stepped`() {
        // +30 ms anchor shift with 50 ms lost: anchors +80, read times +50 → 50 ms lost, 30 slewed.
        // −30 ms with 50 ms lost: anchors +20, read times +50 → the anchors show 20 ms of it.
        for ((shift, expectLostMs) in listOf(30_000L to 50.0, -30_000L to 20.0)) {
            val r = routeRun(shift, lostMs = 50.0)
            val what = "shift ${shift / 1000} ms + 50 ms lost"
            assertEquals("$what: overruns", 1, r.t.overruns)
            assertEquals("$what: lost", expectLostMs * 1000, r.t.overrunLostUs.toDouble(), 3_000.0)
            assertEquals("$what: steps", 1, r.t.steps)
            // One step (the hole) of about the loss, about 1 s after the change; nothing else.
            val steps = (1 until r.out.size).filter { abs(r.out[it].first - r.out[it - 1].first - nominalUs) > 1_000.0 }
            assertEquals("$what: stepped at $steps", 1, steps.size)
            assertTrue("$what: step at ${steps[0]}", steps[0] - r.changeAt in 45..52)
            assertEquals(expectLostMs * 1000, r.out[steps[0]].first - r.out[steps[0] - 1].first - nominalUs, 3_000.0)
            for (i in 1 until r.out.size) assertTrue(r.out[i].first > r.out[i - 1].first)
            r.convergenceS() // and on the anchors in the end
            r.logs.forEach { println("SWIRL-191 $what log: $it") }
        }
    }

    @Test
    fun `a route change that loses the anchors and adds latency steps nothing`() {
        // The new route is 30 ms slower and getTimestamp fails for 8 s: the fallback (with the
        // old offset) sees the read times 30 ms later, which it cannot tell from a loss.
        val mic = Mic(latencyUs = 20_000.0)
        val t = AudioTimestamper(48_000)
        val changeAt = 20 * 47
        val backAt = changeAt + 8 * 47
        val out = run(mic, t, backAt + 30 * 47, anchorAt = { it !in changeAt until backAt }, beforeRead = {
            if (it == changeAt) {
                t.onRouteChanged((mic.trueUs(mic.read) + mic.latencyUs).toLong())
                mic.latencyUs = 50_000.0
            }
        })
        assertEquals(0, t.steps)
        assertEquals(2, t.pathChanges)
        val step = largestStepUs(out)
        assertTrue("largest step $step us", step <= slewBoundUs(0.0))
        out.drop(backAt + 15 * 47).forEach { assertEquals(it.second, it.first.toDouble(), 1_000.0) }
        assertEquals(-50_000.0, t.anchorOffsetUs, 1_000.0)
    }

    @Test
    fun `timestamps are pushed forward rather than repeated`() {
        val t = AudioTimestamper(48_000)
        t.onRead(1024, 1_000_000, AudioTimestamper.Anchor(1023, 990_000))
        val a = t.next(0) // zero-length stamps would repeat the frame index
        val b = t.next(1024)
        assertTrue(b > a)
        assertEquals(1, t.clamped)
    }
}
