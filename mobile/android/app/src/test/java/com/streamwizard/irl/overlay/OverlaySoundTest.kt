package com.streamwizard.irl.overlay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import com.streamwizard.irl.media.audio.OVERLAY_SYNC_DELAY_MS
import com.streamwizard.irl.media.audio.OverlayStreamMix
import com.streamwizard.irl.media.audio.PcmChunk
import org.junit.Test

/** SWIRL-359, SWIRL-363: slider to gain, the sound rule, which frames get the gain and tap, and where PCM goes. */
class OverlaySoundTest {
    private val posts = mutableListOf<Pair<String, String>>()
    private val link = OverlayGainLink<String> { frame, gain -> posts += frame to gain }

    private fun sentTo(gain: Float): List<String> {
        posts.clear()
        link.setGain(gain)
        return posts.map { it.first }
    }

    @Test
    fun `gain is the squared slider value, clamped`() {
        assertEquals(0f, overlayGain(0f))
        assertEquals(0.25f, overlayGain(0.5f))
        assertEquals(1f, overlayGain(1f))
        assertEquals(0f, overlayGain(-1f))
        assertEquals(1f, overlayGain(3f))
    }

    @Test
    fun `only me plays on the phone, only viewers in the stream, both in both`() {
        val o = Overlay("a", OverlayKind.CUSTOM, "A", "https://o.example/a", 1920, 1080, showOnPhone = true, volume = 0.5f)
        // mode to (plays on the phone, tap)
        val table = mapOf(
            OverlaySoundMode.MIC_ONLY to (true to false),
            OverlaySoundMode.STREAM_ONLY to (false to true),
            OverlaySoundMode.BOTH to (true to true),
        )
        for ((mode, want) in table) {
            val m = o.copy(soundMode = mode)
            assertEquals("$mode phone", want.first, overlayLocalPlays(m))
            assertEquals("$mode tap", want.second, overlayTapOn(m))
        }
    }

    @Test
    fun `mute silences both, each volume at 0 silences only its side`() {
        val o = Overlay("a", OverlayKind.CUSTOM, "A", "https://o.example/a", 1920, 1080, showOnPhone = true, volume = 0.5f, streamVolume = 0.5f)
        for (mode in OverlaySoundMode.entries) {
            val m = o.copy(soundMode = mode)
            val plays = overlayLocalPlays(m)
            val tap = overlayTapOn(m)
            assertFalse("$mode muted", overlayLocalPlays(m.copy(muted = true)))
            assertFalse("$mode muted tap", overlayTapOn(m.copy(muted = true)))
            assertFalse("$mode volume 0", overlayLocalPlays(m.copy(volume = 0f)))
            assertEquals("$mode volume 0 keeps the tap", tap, overlayTapOn(m.copy(volume = 0f)))
            assertFalse("$mode stream volume 0", overlayTapOn(m.copy(streamVolume = 0f)))
            assertEquals("$mode stream volume 0 keeps the phone", plays, overlayLocalPlays(m.copy(streamVolume = 0f)))
        }
    }

    @Test
    fun `saved overlays without a mode are stream only`() {
        val o = Overlay("a", OverlayKind.CUSTOM, "A", "https://o.example/a", 1920, 1080)
        assertEquals(OverlaySoundMode.STREAM_ONLY, o.soundMode)
        assertTrue(overlayTapOn(o))
        assertFalse(overlayLocalPlays(o))
    }

    @Test
    fun `a hello is answered with the current gain, silent before the first set`() {
        link.hello("main", mainFrame = true)
        link.setGain(0.5f)
        link.hello("child", mainFrame = false)
        assertEquals(listOf("main" to "0.0", "main" to "tap:0", "main" to "0.5", "child" to "0.5", "child" to "tap:0"), posts)
    }

    @Test
    fun `a change goes to every frame once`() {
        link.hello("main", mainFrame = true)
        link.hello("child", mainFrame = false)
        assertEquals(listOf("main", "child"), sentTo(0.25f))
        assertEquals(emptyList<String>(), sentTo(0.25f))
    }

    @Test
    fun `a second hello of the same main frame keeps its iframes`() {
        link.hello("main", mainFrame = true)
        link.hello("child", mainFrame = false)
        link.hello("main", mainFrame = true)
        assertEquals(listOf("main", "child"), sentTo(0.5f))
    }

    @Test
    fun `another main frame drops the frames of the old page`() {
        link.hello("main", mainFrame = true)
        link.hello("child", mainFrame = false)
        link.hello("main2", mainFrame = true)
        assertEquals(listOf("main2"), sentTo(0.5f))
    }

    @Test
    fun `an iframe's bye drops only that frame`() {
        link.hello("main", mainFrame = true)
        link.hello("a", mainFrame = false)
        link.hello("b", mainFrame = false)
        link.bye("a")
        assertEquals(listOf("main", "b"), sentTo(0.5f))
    }

    @Test
    fun `the main frame's bye clears its iframes`() {
        link.hello("main", mainFrame = true)
        link.hello("a", mainFrame = false)
        link.bye("main")
        assertEquals(emptyList<String>(), sentTo(1f))
        // The next page: its iframes may say hello before or after its main frame.
        link.hello("c", mainFrame = false)
        link.hello("main2", mainFrame = true)
        assertEquals(listOf("main2", "c"), sentTo(0.25f))
    }

    @Test
    fun `a live frame that says hello again outlasts the cap`() {
        link.hello("main", mainFrame = true)
        link.hello("alerts", mainFrame = false)
        repeat(OverlayGainLink.MAX_FRAMES) { link.hello("f$it", mainFrame = false) }
        link.hello("alerts", mainFrame = false)
        assertTrue("alerts" in sentTo(0.5f))
        assertFalse("f0" in sentTo(1f))
    }

    @Test
    fun `at most MAX_FRAMES iframes, the oldest dropped first`() {
        link.hello("main", mainFrame = true)
        repeat(OverlayGainLink.MAX_FRAMES + 2) { link.hello("f$it", mainFrame = false) }
        val sent = sentTo(0.5f)
        assertEquals(OverlayGainLink.MAX_FRAMES + 1, sent.size)
        assertEquals(listOf("main", "f2"), sent.take(2))
        assertEquals("f${OverlayGainLink.MAX_FRAMES + 1}", sent.last())
    }

    @Test
    fun `a frame whose post throws is dropped, the rest still get the gain`() {
        val failing = OverlayGainLink<String> { frame, gain -> if (frame == "gone") error("gone") else posts += frame to gain }
        failing.hello("gone", mainFrame = false)
        failing.hello("ok", mainFrame = false)
        failing.setGain(0.5f)
        posts.clear()
        failing.setGain(1f)
        assertEquals(listOf("ok" to "1.0"), posts)
    }

    private var now = 1_000_000L
    private val mix = OverlayStreamMix { now }
    private val tapped = OverlayGainLink<String>(mix) { frame, text -> posts += frame to text }

    /** A 10 ms 48 kHz mono block at 1000. */
    private val block = ByteArray(8 + 960).also {
        it[0] = 1
        it[1] = 1
        it[4] = 0x80.toByte()
        it[5] = 0xBB.toByte()
        for (i in 0 until 480) {
            it[8 + 2 * i] = 0xE8.toByte()
            it[9 + 2 * i] = 3
        }
    }

    /** What the stream gets for the block pushed just now (the mix runs at 48 kHz mono). */
    private fun streamed(): Int {
        val c = PcmChunk(480, 1).apply { frames = 480; captureTsUs = now - 10_000 + OVERLAY_SYNC_DELAY_MS * 1_000L }
        mix.mixInto(c, 48_000)
        return c.shorts.get(0).toInt()
    }

    // The encoder runs at 48 kHz mono.
    init {
        mix.mixInto(PcmChunk(1, 1).apply { frames = 1 }, 48_000)
    }

    /** One block from [frame], 10 ms after the last. */
    private fun send(frame: String): Int {
        now += 10_000
        tapped.pcm(frame, block)
        return streamed()
    }

    @Test
    fun `the tap state goes to every frame on change and with each hello`() {
        tapped.hello("main", mainFrame = true)
        tapped.hello("child", mainFrame = false)
        posts.clear()
        tapped.setTap(true, 1f)
        assertEquals(listOf("main" to "tap:1", "child" to "tap:1"), posts)
        posts.clear()
        tapped.setTap(true, 0.5f)
        assertEquals(emptyList<Pair<String, String>>(), posts)
        tapped.hello("late", mainFrame = false)
        assertEquals(listOf("late" to "0.0", "late" to "tap:1"), posts)
    }

    @Test
    fun `without a mix the tap stays off`() {
        link.hello("main", mainFrame = true)
        link.setTap(true, 1f)
        assertFalse(link.tap)
        assertEquals(listOf("main" to "0.0", "main" to "tap:0"), posts)
    }

    @Test
    fun `PCM reaches the stream only with the tap on, from frames that said hello`() {
        tapped.hello("main", mainFrame = true)
        assertEquals("tap off", 0, send("main"))
        tapped.setTap(true, 1f)
        assertEquals(1000, send("main"))
        assertEquals("no hello", 0, send("stranger"))
        tapped.setTap(true, overlayGain(0.5f))
        assertEquals(250, send("main"))
    }

    @Test
    fun `back from mic-only the tap is sent again and the sound reaches the stream`() {
        val o = Overlay("a", OverlayKind.CUSTOM, "A", "https://o.example/a", 1920, 1080, showOnPhone = true, streamVolume = 1f)
        // What applyOverlaySound does on each change.
        val apply = { m: Overlay -> tapped.setTap(overlayTapOn(m), overlayGain(m.streamVolume)) }
        tapped.hello("main", mainFrame = true)
        posts.clear()
        // Both -> Only me (unmuted) -> Both; then Only me muted, unmuted 2 s, muted -> Both muted -> unmute (SWIRL-363 S24 steps).
        apply(o.copy(soundMode = OverlaySoundMode.BOTH))
        assertEquals(1000, send("main"))
        apply(o.copy(soundMode = OverlaySoundMode.MIC_ONLY))
        assertEquals("only me: not in the stream", 0, send("main"))
        apply(o.copy(soundMode = OverlaySoundMode.BOTH))
        assertEquals(1000, send("main"))
        apply(o.copy(soundMode = OverlaySoundMode.MIC_ONLY, muted = true))
        apply(o.copy(soundMode = OverlaySoundMode.MIC_ONLY))
        apply(o.copy(soundMode = OverlaySoundMode.MIC_ONLY, muted = true))
        apply(o.copy(soundMode = OverlaySoundMode.BOTH, muted = true))
        assertEquals(0, send("main"))
        apply(o.copy(soundMode = OverlaySoundMode.BOTH))
        assertEquals(1000, send("main"))
        assertEquals(listOf("tap:1", "tap:0", "tap:1", "tap:0", "tap:1"), posts.map { it.second })
    }

    @Test
    fun `tap off, bye and close drop the queued sound`() {
        tapped.hello("main", mainFrame = true)
        tapped.hello("child", mainFrame = false)
        tapped.setTap(true, 1f)
        tapped.pcm("child", block)
        tapped.bye("child")
        assertEquals(0, streamed())
        tapped.pcm("main", block)
        tapped.setTap(false, 1f)
        assertEquals(0, streamed())
        tapped.setTap(true, 1f)
        tapped.pcm("main", block)
        tapped.close()
        assertEquals(0, streamed())
        assertEquals("closed: no frames left", 0, send("main"))
    }
}
