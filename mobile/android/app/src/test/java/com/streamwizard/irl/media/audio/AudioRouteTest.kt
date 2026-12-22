package com.streamwizard.irl.media.audio

import com.streamwizard.irl.media.audio.AudioRouteTracker.Companion.NONE
import com.streamwizard.irl.media.audio.AudioRouteTracker.Verdict
import org.junit.Assert.assertEquals
import org.junit.Test

class AudioRouteTest {
    private val mic = 7
    private val headset = 9

    @Test fun noneAtStartThenDeviceOnLaterPollIsLateOnceAndPollingStops() {
        val t = AudioRouteTracker()
        assertEquals(Verdict.NONE_AT_START, t.start(NONE))
        assertEquals(Verdict.POLL_AGAIN, t.poll(NONE, 100))
        assertEquals(Verdict.LATE, t.poll(mic, 200))
        assertEquals(Verdict.STOP, t.poll(mic, 300))
        assertEquals(Verdict.DUPLICATE, t.onRoute(mic))
    }

    @Test fun listenerAndPollSeeingSameDeviceReportOnce() {
        val t = AudioRouteTracker()
        t.start(NONE)
        assertEquals(Verdict.LATE, t.onRoute(mic))
        assertEquals(Verdict.STOP, t.poll(mic, 100))

        val u = AudioRouteTracker()
        u.start(NONE)
        assertEquals(Verdict.LATE, u.poll(mic, 100))
        assertEquals(Verdict.DUPLICATE, u.onRoute(mic))
    }

    @Test fun stillNoneAtDeadlineGivesUp() {
        val t = AudioRouteTracker(giveUpMs = 3_000)
        t.start(NONE)
        assertEquals(Verdict.POLL_AGAIN, t.poll(NONE, 2_999))
        assertEquals(Verdict.GIVE_UP, t.poll(NONE, 3_000))
        assertEquals(Verdict.STOP, t.poll(NONE, 3_100))
        // after giving up the route is taken as the built-in mic: a device after that is a change
        assertEquals(Verdict.CHANGED, t.onRoute(mic))
        assertEquals(Verdict.CHANGED, t.onRoute(NONE))
    }

    @Test fun deviceAtStartNeedsNoPolling() {
        val t = AudioRouteTracker()
        assertEquals(Verdict.AT_START, t.start(mic))
        assertEquals(Verdict.STOP, t.poll(mic, 100))
        assertEquals(Verdict.DUPLICATE, t.onRoute(mic))
    }

    @Test fun laterRealChangeIsReportedAsChange() {
        val t = AudioRouteTracker()
        t.start(NONE)
        assertEquals(Verdict.LATE, t.poll(mic, 100))
        assertEquals(Verdict.CHANGED, t.onRoute(headset))
        assertEquals(Verdict.CHANGED, t.onRoute(mic))

        val u = AudioRouteTracker()
        u.start(mic)
        assertEquals(Verdict.CHANGED, u.onRoute(headset))
    }

    @Test fun listenerBeforeStartIsNotReportedTwice() {
        val t = AudioRouteTracker()
        assertEquals(Verdict.LATE, t.onRoute(mic))
        assertEquals(Verdict.DUPLICATE, t.start(mic))
    }

    @Test fun nothingAfterStop() {
        val t = AudioRouteTracker()
        t.start(NONE)
        t.stop()
        assertEquals(Verdict.STOP, t.poll(mic, 100))
        assertEquals(Verdict.DUPLICATE, t.onRoute(mic))
    }
}
