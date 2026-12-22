package com.streamwizard.irl.net

import org.junit.Assert.assertEquals
import org.junit.Test

class ValidatedNetworksTest {

    private val n = ValidatedNetworks<String>()

    @Test
    fun `a kind counts while one of its networks is validated`() {
        assertEquals(emptySet<LinkKind>(), n.kinds)
        n.onCapabilities("wifi", LinkKind.WIFI, isValidated = false)
        assertEquals("connected but not validated", emptySet<LinkKind>(), n.kinds)
        n.onCapabilities("wifi", LinkKind.WIFI, isValidated = true)
        n.onCapabilities("cell", LinkKind.CELLULAR, isValidated = true)
        assertEquals(setOf(LinkKind.WIFI, LinkKind.CELLULAR), n.kinds)
        n.onCapabilities("cell", LinkKind.CELLULAR, isValidated = false)
        assertEquals("validation lost", setOf(LinkKind.WIFI), n.kinds)
        n.onLost("wifi")
        assertEquals(emptySet<LinkKind>(), n.kinds)
    }

    @Test
    fun `with two networks of one kind the kind stays until both are gone`() {
        n.onCapabilities("cell1", LinkKind.CELLULAR, isValidated = true)
        n.onCapabilities("cell2", LinkKind.CELLULAR, isValidated = true)
        n.onLost("cell1")
        assertEquals(setOf(LinkKind.CELLULAR), n.kinds)
        n.onLost("cell2")
        assertEquals(emptySet<LinkKind>(), n.kinds)
    }

    @Test
    fun `other transports are not shown, and reset forgets everything`() {
        n.onCapabilities("bt", null, isValidated = true)
        assertEquals(emptySet<LinkKind>(), n.kinds)
        n.onCapabilities("wifi", LinkKind.WIFI, isValidated = true)
        n.reset()
        assertEquals(emptySet<LinkKind>(), n.kinds)
    }
}
