package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.switcher.SwitcherSettingsTest
import com.streamwizard.irl.switcher.parseSwitcherSettings
import org.junit.Assert.assertEquals
import org.junit.Test

/** SWIRL-491: the sentence under the frozen time, from the server's numbers. */
class SwitcherTabTest {
    private val s = parseSwitcherSettings(SwitcherSettingsTest.FULL)!!

    @Test
    fun `what a short dip does, and the place's own number when changed`() {
        assertEquals("A short dip stays on your picture. Changed by you. City uses 3 s.", frozenSentence(s))
        assertEquals("A short dip also switches your scene. Changed by you. City uses 3 s.", frozenSentence(s.withFrozen(2)))
        assertEquals("A short dip stays on your picture.", frozenSentence(s.withFrozen(3)))
        assertEquals("A short dip stays on your picture.", frozenSentence(s.withPlace("own").withFrozen(9)))
    }
}
