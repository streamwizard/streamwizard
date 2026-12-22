package com.streamwizard.irl.stream

import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.ui.screens.live.ScenesView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-50: which scenes the streaming notification offers. */
class SceneNotificationTest {

    private val scenes = listOf(ObsScene("a", "Intro"), ObsScene("b", "Live"), ObsScene("c", "BRB"), ObsScene("d", "Outro"))

    @Test
    fun `the first three in OBS order, the on-air one marked`() {
        assertEquals(
            NotificationScenes(
                "BRB",
                listOf(NotificationSceneButton("a", "Intro", false), NotificationSceneButton("b", "Live", false), NotificationSceneButton("c", "● BRB", true)),
            ),
            notificationScenes(ScenesView(scenes, "c"), obsRunning = true),
        )
    }

    @Test
    fun `an on-air scene past the third shows only in the header`() {
        val n = notificationScenes(ScenesView(scenes, "d"), obsRunning = true)!!
        assertEquals("Scene: Outro", n.currentLine())
        assertEquals(listOf("Intro", "Live", "BRB"), n.buttons.map { it.label })
    }

    @Test
    fun `fewer scenes, fewer buttons, an unknown program scene has no header line`() {
        val n = notificationScenes(ScenesView(scenes.take(2), "z"), obsRunning = true)!!
        assertEquals(2, n.buttons.size)
        assertNull(n.currentLine())
    }

    @Test
    fun `nothing while Cloud OBS does not run or no list is known`() {
        assertNull(notificationScenes(ScenesView(scenes, "a"), obsRunning = false))
        assertNull(notificationScenes(ScenesView(), obsRunning = true))
    }

    @Test
    fun `a failed switch takes the scene line`() {
        val n = notificationScenes(ScenesView(scenes, "a", switchError = "Switch failed: Cloud OBS didn't answer"), obsRunning = true)!!
        assertEquals("Switch failed: Cloud OBS didn't answer", n.currentLine())
    }
}
