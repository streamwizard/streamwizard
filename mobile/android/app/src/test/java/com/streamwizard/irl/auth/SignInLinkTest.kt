package com.streamwizard.irl.auth

import android.content.Intent
import android.net.Uri
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.MainActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** SW-805: where the browser brings a sign-in back. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SignInLinkTest {
    private val web = SignInLink("streamwizard.org")
    private val local = SignInLink(null)

    private fun SignInLink.matches(uri: String) = matches(Uri.parse(uri))

    private fun opens(uri: String): String? {
        val view = Intent(Intent.ACTION_VIEW, Uri.parse(uri)).addCategory(Intent.CATEGORY_BROWSABLE)
        val app = RuntimeEnvironment.getApplication()
        return app.packageManager.resolveActivity(view.setPackage(app.packageName), 0)?.activityInfo?.name
    }

    @Test
    fun `the browser goes to our website, or to the app's own scheme without one`() {
        assertEquals("https://streamwizard.org/auth/callback/app", web.redirectUrl)
        assertEquals("com.streamwizard.irl://login-callback", local.redirectUrl)
    }

    @Test
    fun `the website's page and the app's own scheme both bring a sign-in back`() {
        assertTrue(web.matches("https://streamwizard.org/auth/callback/app?code=abc"))
        assertTrue(web.matches("com.streamwizard.irl://login-callback?code=abc"))
        assertTrue(local.matches("com.streamwizard.irl://login-callback?code=abc"))
    }

    @Test
    fun `no other address does`() {
        listOf(
            "http://streamwizard.org/auth/callback/app?code=abc",
            "https://streamwizard.org.example.com/auth/callback/app?code=abc",
            "https://streamwizard.org/auth/callback?code=abc",
            "https://streamwizard.org/auth/callback/app/more?code=abc",
            "com.streamwizard.irl://other?code=abc",
            "com.streamwizard.irl:login-callback?code=abc",
        ).forEach { assertFalse(it, web.matches(it)) }
        assertFalse(local.matches("https://streamwizard.org/auth/callback/app?code=abc"))
    }

    @Test
    fun `the manifest opens the app for both, and for no other page of the website`() {
        val host = BuildConfig.SIGN_IN_HOST.ifEmpty { "sign-in.invalid" }
        assertEquals(MainActivity::class.java.name, opens("${SignInLink(host).redirectUrl}?code=abc"))
        assertEquals(MainActivity::class.java.name, opens("${local.redirectUrl}?code=abc"))
        assertEquals(null, opens("https://$host/dashboard"))
    }
}
