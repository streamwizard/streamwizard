package com.streamwizard.irl.ui.screens.settings

import com.streamwizard.irl.settings.PrivacySceneChoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-51: the privacy scene row's options. */
class PrivacySceneOptionsTest {
    private val live = PrivacySceneChoice("a", "Live")
    private val privacy = PrivacySceneChoice("p", "Privacy")

    @Test
    fun `none first, the saved scene selected by uuid so a rename shows`() {
        val (options, selected) = privacySceneOptions(listOf(live, privacy.copy(name = "Hidden")), privacy)
        assertEquals(listOf(null, live, privacy.copy(name = "Hidden")), options)
        assertEquals(privacy.copy(name = "Hidden"), selected)
    }

    @Test
    fun `a saved scene missing from the list still shows, nothing saved selects none`() {
        assertEquals(listOf(null, privacy) to privacy, privacySceneOptions(emptyList(), privacy))
        val (options, selected) = privacySceneOptions(listOf(live), null)
        assertEquals(listOf(null, live), options)
        assertNull(selected)
    }
}
