package com.streamwizard.irl.ui.screens.live

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import com.streamwizard.irl.switcher.SwitcherProgress
import com.streamwizard.irl.switcher.SwitcherStatus
import java.io.File
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * SWIRL-491: pictures of the switcher line for a review, written only when the environment
 * variable SWIRL491_SHOTS names a folder (nothing is committed). Skipped otherwise.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SwitcherLineShotsTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val fixture = SwitcherLineTestFixture(rule)
    private val dir = System.getenv("SWIRL491_SHOTS")

    private fun shot(name: String, qualifiers: String, chat: TestChat, countdown: Boolean = false) {
        assumeTrue(dir != null)
        RuntimeEnvironment.setQualifiers(qualifiers)
        if (countdown) {
            fixture.switcher.onStatus(SwitcherStatus("live", progress = SwitcherProgress("fallback", 1_200, 4_000)))
        }
        fixture.show(chat)
        // The window drawn into a bitmap (captureToImage waits for a PixelCopy Robolectric does not give).
        val view = rule.activity.window.decorView
        val image = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
        File(dir!!).mkdirs()
        File(dir, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun largeChatHold() = shot("1-large-chat-hold", "w915dp-h412dp-land", TestChat.LARGE)

    @Test fun smallChatCountdown() = shot("2-small-chat-countdown", "w915dp-h412dp-land", TestChat.SMALL, countdown = true)

    @Test fun chatRight() = shot("3-chat-right", "w915dp-h412dp-land", TestChat.RIGHT)

    @Test fun portrait() = shot("4-portrait", "w412dp-h915dp-port", TestChat.SMALL)
}
