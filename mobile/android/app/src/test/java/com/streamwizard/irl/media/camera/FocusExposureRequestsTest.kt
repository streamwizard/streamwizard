package com.streamwizard.irl.media.camera

import com.streamwizard.irl.media.camera.CameraFixtures.BACK_FOCUS
import com.streamwizard.irl.media.camera.CameraFixtures.FRONT_FOCUS
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FocusExposureRequestsTest {
    private val point = FocusExposure(FocusMode.POINT, 0.3f, 0.6f)
    private val locked = point.copy(mode = FocusMode.LOCKED)
    private val cancelStart = listOf(AF_TRIGGER_CANCEL, AF_TRIGGER_START)
    private val none = emptyList<Int>()

    @Test
    fun `a tap sends cancel then start once, the repeating request has no trigger`() {
        val r = FocusExposureRequests()
        assertTrue(r.request(point, newTap = true))
        assertEquals(cancelStart, r.take(afPoint = true))
        assertEquals(point, r.applied)
        assertTrue(r.request(point.copy(evIndex = 3), newTap = false))
        assertEquals("an EV change sends no trigger", none, r.take(afPoint = true))
        assertEquals(3, r.applied.evIndex)
    }

    @Test
    fun `back to auto cancels AF once`() {
        val r = FocusExposureRequests()
        r.request(point, newTap = true)
        r.take(afPoint = true)
        r.request(FocusExposure(), newTap = false)
        assertEquals(listOf(AF_TRIGGER_CANCEL), r.take(afPoint = true))
        r.request(FocusExposure(evIndex = 1), newTap = false)
        assertEquals(none, r.take(afPoint = true))
    }

    @Test
    fun `slider changes coalesce, a tap among them is not lost`() {
        val r = FocusExposureRequests()
        assertTrue(r.request(point, newTap = true))
        assertFalse("already posted", r.request(point.copy(evIndex = 1), newTap = false))
        assertFalse(r.request(point.copy(evIndex = 2), newTap = false))
        assertEquals(cancelStart, r.take(afPoint = true))
        assertEquals(2, r.applied.evIndex)
        assertTrue("posts again after the take", r.request(point, newTap = false))
    }

    @Test
    fun `without an AF point (fixed focus, no AF region) no triggers, the tap only meters`() {
        val r = FocusExposureRequests()
        r.request(point, newTap = true)
        assertEquals(none, r.take(afPoint = false))
        assertEquals(point, r.applied)
        assertEquals(none, r.newSession(afPoint = false))
        r.request(FocusExposure(), newTap = false)
        assertEquals(none, r.take(afPoint = false))
    }

    @Test
    fun `AF point needs AF auto and an AF region, and a known array`() {
        assertTrue(BACK_FOCUS.afPoint)
        assertFalse(FRONT_FOCUS.afPoint)
        assertFalse(BACK_FOCUS.copy(maxAfRegions = 0).afPoint)
        val plan = planCapture(CameraFixtures.caps("0", Facing.BACK))!!
        assertTrue(plan.afPointUsable)
        assertFalse(plan.copy(activeArrayWidth = 0).afPointUsable)
        assertFalse(planCapture(CameraFixtures.caps("1", Facing.FRONT))!!.afPointUsable)
    }

    @Test
    fun `a long press meters first and locks AE after the delay`() {
        val r = FocusExposureRequests()
        r.request(locked, newTap = true)
        assertEquals(cancelStart, r.take(afPoint = true))
        assertEquals(FocusMode.POINT, r.applied.mode)
        assertTrue(r.waitingForLock)
        val token = r.lockToken
        // An EV change in the wait keeps it unlocked.
        r.request(locked.copy(evIndex = 1), newTap = false)
        r.take(afPoint = true)
        assertEquals(FocusMode.POINT, r.applied.mode)
        assertTrue(r.lockNow(token))
        assertEquals(locked.copy(evIndex = 1), r.applied)
        assertFalse("once", r.lockNow(token))
        // Later EV changes keep the lock.
        r.request(locked.copy(evIndex = 2), newTap = false)
        r.take(afPoint = true)
        assertEquals(FocusMode.LOCKED, r.applied.mode)
    }

    @Test
    fun `a newer request cancels a waiting lock`() {
        val r = FocusExposureRequests()
        r.request(locked, newTap = true)
        r.take(afPoint = true)
        val token = r.lockToken
        r.request(point, newTap = true)
        assertFalse("not yet taken", r.lockNow(token))
        r.take(afPoint = true)
        assertFalse(r.waitingForLock)
        assertFalse(r.lockNow(token))
        assertEquals(FocusMode.POINT, r.applied.mode)
    }

    @Test
    fun `a new long press makes the older delayed lock do nothing`() {
        val r = FocusExposureRequests()
        r.request(locked, newTap = true)
        r.take(afPoint = true)
        val first = r.lockToken
        r.request(locked.copy(x = 0.9f), newTap = true)
        r.take(afPoint = true)
        assertFalse("the first press's timer", r.lockNow(first))
        assertTrue(r.lockNow(r.lockToken))
    }

    @Test
    fun `a new session scans the point again`() {
        val r = FocusExposureRequests()
        assertEquals("auto: nothing", none, r.newSession(afPoint = true))
        r.request(point, newTap = true)
        r.take(afPoint = true)
        assertEquals(cancelStart, r.newSession(afPoint = true))
        assertEquals(point, r.applied)
        assertFalse(r.waitingForLock)
    }

    @Test
    fun `a new session unlocks and waits for AE again, the old timer does nothing`() {
        val r = FocusExposureRequests()
        r.request(locked, newTap = true)
        r.take(afPoint = true)
        assertTrue(r.lockNow(r.lockToken))
        assertEquals(FocusMode.LOCKED, r.applied.mode)
        assertEquals(cancelStart, r.newSession(afPoint = true))
        assertEquals(FocusMode.POINT, r.applied.mode)
        assertTrue(r.waitingForLock)
        assertTrue(r.lockNow(r.lockToken))
        assertEquals(locked, r.applied)
    }

    @Test
    fun `a tap taken before the session exists gets its scan from the new session`() {
        // Source restart: the request is taken while no session runs, so its triggers are dropped.
        val r = FocusExposureRequests()
        r.request(locked, newTap = true)
        r.take(afPoint = true)
        val early = r.lockToken
        // The early timer fires before the session: it would lock too soon.
        assertEquals(cancelStart, r.newSession(afPoint = true))
        assertFalse(r.lockNow(early))
        assertEquals(FocusMode.POINT, r.applied.mode)
        assertTrue(r.lockNow(r.lockToken))
    }
}
