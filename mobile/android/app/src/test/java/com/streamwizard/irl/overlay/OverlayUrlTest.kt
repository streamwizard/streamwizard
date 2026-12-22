package com.streamwizard.irl.overlay

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** SWIRL-62: overlay URL build, https-only (debug: also http://localhost), host lock. */
class OverlayUrlTest {

    @Test
    fun `StreamWizard url is base slash slug, also with a trailing slash on the base`() {
        assertEquals("https://overlay.streamwizard.org/main-abc", streamWizardOverlayUrl("https://overlay.streamwizard.org", "main-abc"))
        assertEquals("https://overlay.streamwizard.org/main-abc", streamWizardOverlayUrl("https://overlay.streamwizard.org/", "main-abc"))
    }

    @Test
    fun `a slug cannot add a path or a query`() {
        val url = streamWizardOverlayUrl("https://o.example", "a/b?c")
        assertTrue(url, url.startsWith("https://o.example/a"))
        assertFalse(url, url.contains("/b") || url.contains("?"))
    }

    @Test
    fun `https with a host is allowed in both builds`() {
        for (debug in listOf(false, true)) {
            assertEquals(OverlayOrigin("https", "alerts.example.com"), allowedOverlayOrigin("https://alerts.example.com/widget?token=x", debug))
            assertEquals(OverlayOrigin("https", "Alerts.Example.com"), allowedOverlayOrigin("  HTTPS://Alerts.Example.com  ", debug))
        }
    }

    @Test
    fun `http, no host, other schemes and junk are refused`() {
        for (debug in listOf(false, true)) {
            for (bad in listOf("http://alerts.example.com/", "https:///path", "file:///sdcard/x.html", "javascript:alert(1)", "alerts.example.com", "", "https://exa mple.com")) {
                assertNull(bad, allowedOverlayOrigin(bad, debug))
            }
        }
    }

    @Test
    fun `http localhost only in a debug build`() {
        assertEquals(OverlayOrigin("http", "localhost"), allowedOverlayOrigin("http://localhost:3000/overlay/x", debug = true))
        assertNull(allowedOverlayOrigin("http://localhost:3000/overlay/x", debug = false))
        assertNull(allowedOverlayOrigin("http://localhost.evil.com/", debug = true))
        assertNull(allowedOverlayOrigin("http://127.0.0.1:3000/", debug = true))
    }

    @Test
    fun `the problem message names the localhost exception only in debug`() {
        assertTrue(overlayUrlProblem(debug = true).contains("localhost"))
        assertFalse(overlayUrlProblem(debug = false).contains("localhost"))
    }

    @Test
    fun `host lock allows the overlay's own scheme and host only, case-insensitive`() {
        val origin = OverlayOrigin("https", "alerts.example.com")
        assertTrue(origin.allows("https", "alerts.example.com"))
        assertTrue(origin.allows("HTTPS", "ALERTS.example.COM"))
        assertFalse(origin.allows("http", "alerts.example.com"))
        assertFalse(origin.allows("https", "evil.com"))
        assertFalse(origin.allows("https", "sub.alerts.example.com"))
        assertFalse(origin.allows("https", null))
        assertFalse(origin.allows(null, "alerts.example.com"))
        assertFalse(origin.allows("about", null))
    }
}
