package com.streamwizard.irl.phone

import com.streamwizard.irl.chat.ChatSocket
import com.streamwizard.irl.chat.ChatUpdate
import com.streamwizard.irl.chat.WsSubscriber
import com.streamwizard.irl.media.ViewerCountdown
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.media.gl.FLASH_MS
import com.streamwizard.irl.media.gl.FLASH_PEAK
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.media.gl.VIEWER_FLASH
import com.streamwizard.irl.media.gl.countdownRect
import com.streamwizard.irl.media.gl.flashOpacity
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** "Take a photo of my stream": the countdown, the moment, and saying why there is none. */
@OptIn(ExperimentalCoroutinesApi::class)
class StreamPhotoTest {
    private var state = StreamState(phase = StreamPhase.STREAMING)
    private var camera = true
    private val did = mutableListOf<String>()
    private val cues = mutableListOf<String>()

    private fun TestScope.photos() = StreamPhoto(
        object : PhotoStream {
            override fun problem() = state.photoProblem()
            override fun showViewers(seconds: Int) { did += "viewers $seconds" }
            override suspend fun shoot(id: String, keep: Boolean): Boolean { did += "shoot $id at $currentTime" + if (keep) ", keep" else ""; return camera }
        },
        object : PhotoCues {
            override fun tick(sound: Boolean, buzz: Boolean) { cues += "tick $sound $buzz at $currentTime" }
            override fun taken(sound: Boolean, buzz: Boolean) { cues += "taken $sound $buzz at $currentTime" }
        },
    ) { id, problem -> did += "no $id: ${problem.wire}" }

    private fun photo(id: String = "a", countdownS: Int = 0, viewersSee: Boolean = false, keep: Boolean = false) = PhoneCommand.Photo(id, countdownS, viewersSee, keep)

    @Test
    fun `at once, as soon as the camera is past that moment`() = runTest {
        photos().take(photo(keep = true))
        assertEquals(listOf("shoot a at 100, keep"), did)
    }

    @Test
    fun `counts down on the live view, viewers see nothing of it`() = runTest {
        val p = photos()
        backgroundScope.launch { p.take(photo(countdownS = 3)) }
        val seen = (1..3).map { runCurrent(); p.countdown.value.also { advanceTimeBy(1_000) } }
        assertEquals(listOf(3, 2, 1).map { PhotoCountdown(it, viewersSee = false) }, seen)
        advanceTimeBy(500)
        assertNull(p.countdown.value)
        assertEquals(listOf("shoot a at 3100"), did)
    }

    @Test
    fun `the number viewers see is gone before the photo's moment`() = runTest {
        photos().take(photo(countdownS = 3, viewersSee = true))
        assertEquals(listOf("viewers 3", "viewers 2", "viewers 1", "viewers 0", "shoot a at 3100", "viewers $VIEWER_FLASH", "viewers 0"), did)
    }

    @Test
    fun `sound and buzz go with every number, and with the flash after the photo`() = runTest {
        val p = photos()
        p.take(photo(countdownS = 3).copy(sound = true, buzz = true))
        assertEquals(listOf("tick true true at 0", "tick true true at 1000", "tick true true at 2000", "taken true true at 3100"), cues)
        assertEquals(1, p.taken.value)
        assertTrue("only the streamer sees this one", did.none { it.startsWith("viewers") })
    }

    @Test
    fun `no photo, no click and no flash`() = runTest {
        state = StreamState()
        val p = photos()
        p.take(photo(countdownS = 3, viewersSee = true).copy(sound = true, buzz = true))
        assertTrue(cues.isEmpty())
        assertEquals(0, p.taken.value)
        assertFalse("viewers $VIEWER_FLASH" in did)
    }

    @Test
    fun `without a countdown viewers see no flash, whatever the step says`() = runTest {
        photos().take(photo(viewersSee = true))
        assertEquals(listOf("viewers 0", "shoot a at 100"), did)
    }

    @Test
    fun `the flash starts bright, fades and ends`() {
        val steps = (0L..FLASH_MS step 50).map(::flashOpacity)
        assertEquals(FLASH_PEAK, steps.first(), 0f)
        assertEquals(steps.sortedDescending(), steps)
        assertEquals(0f, flashOpacity(FLASH_MS.toLong()), 0f)
        assertEquals(0f, flashOpacity(60_000), 0f)
    }

    @Test
    fun `the sounds are short, not too loud and end in silence`() {
        for (pcm in listOf(beepPcm(), shutterPcm())) {
            assertTrue(pcm.size in CUE_RATE / 20..CUE_RATE / 4)
            assertTrue(pcm.maxOf { kotlin.math.abs(it.toInt()) } in 8_000..24_000)
            assertTrue(pcm.takeLast(10).all { kotlin.math.abs(it.toInt()) < 1_000 })
        }
    }

    @Test
    fun `not live, covered or no picture, no photo and the reason at once`() = runTest {
        state = StreamState()
        photos().take(photo(countdownS = 10))
        state = StreamState(phase = StreamPhase.STREAMING, cover = StreamCover.Privacy)
        photos().take(photo("b"))
        state = StreamState(phase = StreamPhase.STREAMING)
        camera = false
        photos().take(photo("c"))
        assertEquals(listOf("no a: not_live", "no b: covered", "shoot c at 100", "no c: failed"), did)
        assertEquals("no countdown for nothing", 100L, currentTime)
    }

    @Test
    fun `the privacy screen during the countdown stops it, the number goes too`() = runTest {
        val p = photos()
        backgroundScope.launch { p.take(photo(countdownS = 5, viewersSee = true)) }
        advanceTimeBy(1_500)
        state = state.copy(cover = StreamCover.Privacy)
        advanceTimeBy(1_000)
        assertNull(p.countdown.value)
        assertEquals(listOf("viewers 5", "viewers 4", "viewers 0", "no a: covered"), did)
    }

    @Test
    fun `two at the same time are taken one after the other`() = runTest {
        val p = photos()
        launch { p.take(photo("a", countdownS = 3)) }
        launch { p.take(photo("b", countdownS = 3)) }
        advanceUntilIdle()
        assertEquals(listOf("shoot a at 3100", "shoot b at 6200"), did)
    }

    @Test
    fun `listens while it is wanted, and does a command that comes twice once`() = runTest {
        val channels = mutableListOf<List<String>>()
        val subscriber = WsSubscriber { asked, _ -> channels += asked; null as ChatSocket? }
        val listen = MutableStateFlow(false)
        PhoneCommands({ subscriber }, listen, photos(), {}, backgroundScope)
        runCurrent()
        assertTrue(channels.isEmpty())
        listen.value = true
        runCurrent()
        assertEquals(listOf(listOf(PHONE_CHANNEL)), channels)
        repeat(2) { subscriber.feed.apply(ChatUpdate.Phone(photo())) }
        subscriber.feed.apply(ChatUpdate.Phone(photo("b")))
        advanceTimeBy(1_000)
        assertEquals(listOf("shoot a at 100", "shoot b at 200"), did)
    }

    @Test
    fun `streams start ready for a countdown viewers see for a month after one`() {
        val day = 24L * 60 * 60 * 1_000
        assertFalse(ViewerCountdown.expected(askedMs = 0, nowMs = 100 * day))
        assertTrue(ViewerCountdown.expected(askedMs = 100 * day, nowMs = 129 * day))
        assertFalse(ViewerCountdown.expected(askedMs = 100 * day, nowMs = 131 * day))
    }

    @Test
    fun `the number is a square in the middle, whatever the stream's shape`() {
        for (size in listOf(VideoSize(1920, 1080), VideoSize(1080, 1920))) {
            val r = countdownRect(size)
            assertEquals((r.right - r.left) * size.width, (r.bottom - r.top) * size.height, 0.01f)
            assertEquals(0.5f, (r.left + r.right) / 2, 0.0001f)
        }
    }
}
