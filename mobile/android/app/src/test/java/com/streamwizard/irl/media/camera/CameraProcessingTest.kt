package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.FULL_HD
import com.streamwizard.irl.media.camera.CameraFixtures.s24Lenses
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-112: stabilisation and noise reduction modes, only from what the camera lists. */
class CameraProcessingTest {
    private val base = CameraFixtures.caps("0", Facing.BACK)
    private val full = base.copy(
        videoStabilizationModes = setOf(VIDEO_STABILIZATION_OFF, VIDEO_STABILIZATION_ON, VIDEO_STABILIZATION_PREVIEW),
        opticalStabilizationModes = setOf(OPTICAL_STABILIZATION_OFF, OPTICAL_STABILIZATION_ON),
        noiseReductionModes = setOf(0, 1, 2),
    )
    private val on = ProcessingSettings()

    @Test
    fun `eis prefers preview stabilization on api 33 and up`() {
        assertEquals(VIDEO_STABILIZATION_PREVIEW, chooseProcessing(full.processingModes, on, 33).videoStabilizationMode)
        assertEquals(VIDEO_STABILIZATION_ON, chooseProcessing(full.processingModes, on, 32).videoStabilizationMode)
    }

    @Test
    fun `eis falls back to on, then off`() {
        val onOnly = full.copy(videoStabilizationModes = setOf(VIDEO_STABILIZATION_OFF, VIDEO_STABILIZATION_ON))
        assertEquals(VIDEO_STABILIZATION_ON, chooseProcessing(onOnly.processingModes, on, 36).videoStabilizationMode)
        val none = full.copy(videoStabilizationModes = setOf(VIDEO_STABILIZATION_OFF))
        assertEquals(VIDEO_STABILIZATION_OFF, chooseProcessing(none.processingModes, on, 36).videoStabilizationMode)
        assertFalse(none.processingModes.support(36).electronicStabilization)
    }

    @Test
    fun `eis off is off`() {
        val off = chooseProcessing(full.processingModes, on.copy(electronicStabilization = false), 36)
        assertEquals(VIDEO_STABILIZATION_OFF, off.videoStabilizationMode)
    }

    @Test
    fun `ois is set only when the lens lists it`() {
        assertEquals(OPTICAL_STABILIZATION_ON, chooseProcessing(full.processingModes, on, 36).opticalStabilizationMode)
        assertEquals(OPTICAL_STABILIZATION_OFF, chooseProcessing(full.processingModes, on.copy(opticalStabilization = false), 36).opticalStabilizationMode)
        val noOis = full.copy(opticalStabilizationModes = setOf(OPTICAL_STABILIZATION_OFF))
        assertNull(chooseProcessing(noOis.processingModes, on, 36).opticalStabilizationMode)
        assertNull(chooseProcessing(noOis.processingModes, on.copy(opticalStabilization = false), 36).opticalStabilizationMode)
        assertFalse(noOis.processingModes.support(36).opticalStabilization)
        assertTrue(full.processingModes.support(36).opticalStabilization)
    }

    @Test
    fun `nr default sets nothing`() {
        assertNull(chooseProcessing(full.processingModes, on, 36).noiseReductionMode)
    }

    @Test
    fun `nr takes the wish when listed and the nearest otherwise, never off for a wish of nr`() {
        fun nr(want: NoiseReduction, listed: Set<Int>) =
            chooseProcessing(full.copy(noiseReductionModes = listed).processingModes, on.copy(noiseReduction = want), 36).noiseReductionMode
        assertEquals(2, nr(NoiseReduction.HIGH_QUALITY, setOf(0, 1, 2)))
        assertEquals(1, nr(NoiseReduction.HIGH_QUALITY, setOf(0, 1)))
        assertEquals(2, nr(NoiseReduction.FAST, setOf(0, 2)))
        assertNull(nr(NoiseReduction.FAST, setOf(0)))
        assertEquals(0, nr(NoiseReduction.OFF, setOf(0, 1)))
        assertNull(nr(NoiseReduction.OFF, setOf(1)))
        assertNull(nr(NoiseReduction.HIGH_QUALITY, emptySet()))
    }

    @Test
    fun `support lists only the nr modes the camera has`() {
        val support = full.copy(noiseReductionModes = setOf(0, 1)).processingModes.support(36)
        assertEquals(listOf(NoiseReduction.DEFAULT, NoiseReduction.OFF, NoiseReduction.FAST), support.noiseReduction)
    }

    @Test
    fun `settings default to today's behaviour`() {
        assertEquals(ProcessingSettings(true, true, NoiseReduction.DEFAULT), CameraSettings().processing)
        assertEquals(NoiseReduction.DEFAULT, NoiseReduction.fromKey(null))
        assertEquals(NoiseReduction.DEFAULT, NoiseReduction.fromKey("bogus"))
        NoiseReduction.entries.forEach { assertEquals(it, NoiseReduction.fromKey(it.key)) }
    }

    @Test
    fun `plans carry the advertised modes and the request resolves them`() {
        val plan = planCapture(full)!!
        assertEquals(full.processingModes, plan.processing)
        assertTrue(VIDEO_STABILIZATION_ON in plan.processing.videoStabilization)
        val chosen = chooseProcessing(plan.processing, on.copy(noiseReduction = NoiseReduction.FAST), 36)
        assertEquals(CameraProcessing(VIDEO_STABILIZATION_PREVIEW, OPTICAL_STABILIZATION_ON, 1), chosen)
        assertEquals("eis preview, ois on, nr fast", chosen.toString())
        assertEquals("eis off, ois n/a, nr default", CameraProcessing().toString())
    }

    @Test
    fun `a change is saved, shown and repeats the camera's request`() {
        val fake = FakeCameraPort()
        val support = full.processingModes.support(36)
        val port = object : CameraDevicePort by fake {
            override fun processingSupport(lens: LensOption) = support
        }
        val settings = InMemoryCameraSettings()
        val s = CameraSwitcher(port, settings, Executor { it.run() }, 36).also { it.load(s24Lenses, it.startLens(s24Lenses), FULL_HD) }
        assertEquals(support, s.state.value.processingSupport)
        assertEquals("defaults: no extra request at load", 0, fake.imageChanges)
        s.updateProcessing { it.copy(opticalStabilization = false) }
        s.updateProcessing { it.copy(noiseReduction = NoiseReduction.HIGH_QUALITY) }
        s.updateProcessing { it } // no change: nothing sent
        val want = ProcessingSettings(opticalStabilization = false, noiseReduction = NoiseReduction.HIGH_QUALITY)
        assertEquals(want, s.state.value.processing)
        assertEquals(want, settings.stored.processing)
        assertEquals(2, fake.imageChanges)

        val fresh = CameraSwitcher(fake, settings, Executor { it.run() }, 36)
        assertEquals("the saved choice is there before load: a camera's first request uses it", want, fresh.state.value.processing)
        val reloaded = fresh.also { it.load(s24Lenses, it.startLens(s24Lenses), FULL_HD) }
        assertEquals(want, reloaded.state.value.processing)
        assertEquals("a port without support info offers nothing", ProcessingSupport(), reloaded.state.value.processingSupport)
    }

    @Test
    fun `eis stays fixed while settings change within one encoder`() {
        val latch = EisLatch()
        var settings = ProcessingSettings()
        latch.latch(settings) // encoder start with EIS on
        val requests = mutableListOf<CameraProcessing>()
        fun request() = chooseProcessing(full.processingModes, latch.apply(settings), 36).also { requests += it }
        request()
        settings = settings.copy(electronicStabilization = false)
        request() // live toggle: a new repeating request
        settings = settings.copy(opticalStabilization = false, noiseReduction = NoiseReduction.HIGH_QUALITY)
        request() // OIS/NR change, or a session rebuild for the preview
        assertEquals(listOf(VIDEO_STABILIZATION_PREVIEW), requests.map { it.videoStabilizationMode }.distinct())
        assertEquals(CameraProcessing(VIDEO_STABILIZATION_PREVIEW, OPTICAL_STABILIZATION_OFF, 2), requests.last())

        latch.latch(settings) // the next encoder takes the new choice
        assertEquals(VIDEO_STABILIZATION_OFF, request().videoStabilizationMode)
        assertEquals("before any latch the settings pass through", settings, EisLatch().apply(settings))
    }
}
