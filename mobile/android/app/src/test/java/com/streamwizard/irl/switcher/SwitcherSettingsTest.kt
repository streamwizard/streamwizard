package com.streamwizard.irl.switcher

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-491: the read model from `GET /api/auto-switcher`, parsed safely. */
class SwitcherSettingsTest {

    @Test
    fun `parses the server's read model`() {
        val s = parseSwitcherSettings(FULL)!!
        assertEquals(SwitcherSetup.ON, s.setup)
        assertEquals("city", s.place)
        assertEquals(5, s.frozenS)
        assertEquals(3, s.placeFrozenS)
        assertEquals(listOf("fixed", "city", "move", "remote"), s.places.map { it.id })
        assertEquals(SwitcherPlace("city", "City", "Walking in town", 3), s.placeCard)
        assertEquals(listOf(SwitcherScene("s-irl", "IRL")), s.live)
        assertEquals(SwitcherScene("s-brb", "BRB"), s.offline)
        assertNull(s.low)
        assertEquals(SwitcherHold("s-cam", "Cam 2", 1_765_886_400_000), s.hold)
        assertEquals(setOf("s-irl", "s-brb"), s.managedUuids)
    }

    @Test
    fun `missing fields and unknown words stay safe`() {
        assertEquals(SwitcherSetup.OFF, parseSwitcherSettings("""{"setup":"paused-forever","extra":[1]}""")!!.setup)
        assertEquals(SwitcherSetup.NONE, parseSwitcherSettings("""{"setup":"none"}""")!!.setup)
        // On, but nothing to draw: not a read model.
        assertNull(parseSwitcherSettings("""{"setup":"on"}"""))
        assertNull(parseSwitcherSettings("not json"))
        assertNull(parseSwitcherSettings("""{"setup":"on","frozen_s":"four"}"""))
        val odd = parseSwitcherSettings("""{"setup":"on","place":"beach","frozen_s":4,"hold":{"scene_uuid":"x","expires_at":"soon"}}""")!!
        assertNull(odd.placeCard)
        assertEquals(SwitcherHold("x", null, null), odd.hold)
    }

    @Test
    fun `a tap shows at once what the server will say`() {
        val s = parseSwitcherSettings(FULL)!!
        assertEquals(Triple("remote", 6, null), s.withPlace("remote").let { Triple(it.place, it.frozenS, it.placeFrozenS) })
        assertEquals(7, s.withPlace(SwitcherSettings.OWN_PLACE).frozenS)
        assertEquals(3 to null, s.withFrozen(3).let { it.frozenS to it.placeFrozenS })
        assertEquals(9 to 3, s.withFrozen(9).let { it.frozenS to it.placeFrozenS })
        assertEquals(60, s.withFrozen(99).frozenS)
        assertEquals(1, s.withFrozen(0).frozenS)
        // Own values have no place number to compare with.
        assertNull(s.withPlace(SwitcherSettings.OWN_PLACE).withFrozen(12).placeFrozenS)
    }

    companion object {
        val FULL = """
            {"setup":"on","place":"city","own_values":true,"own_frozen_s":7,"frozen_s":5,"place_frozen_s":3,
             "frozen_min_s":1,"frozen_max_s":60,"short_dip_switches_below_s":3,
             "places":[{"id":"fixed","title":"Fixed spot","blurb":"Home, café, venue","frozen_s":3},
                       {"id":"city","title":"City","blurb":"Walking in town","frozen_s":3},
                       {"id":"move","title":"On the move","blurb":"Car, train, bike","frozen_s":4},
                       {"id":"remote","title":"Remote","blurb":"Far from towns","frozen_s":6}],
             "scenes":{"live":[{"uuid":"s-irl","name":"IRL"}],"low":null,"offline":{"uuid":"s-brb","name":"BRB"}},
             "hold":{"scene_uuid":"s-cam","scene_name":"Cam 2","expires_at":"2025-12-16T12:00:00.000Z"}}
        """.trimIndent()
    }
}
