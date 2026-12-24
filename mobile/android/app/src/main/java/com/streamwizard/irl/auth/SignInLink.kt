package com.streamwizard.irl.auth

import android.net.Uri

/**
 * The address the browser opens when the user has signed in with Twitch.
 *
 * With a [webHost] it is a page of our own website. Android opens this app for that address once it
 * has seen on the website that the app is ours (`android:autoVerify`, `assetlinks.json`). Before that
 * the page itself opens, and its button hands the sign-in over on the app's own scheme. Without a
 * [webHost] (debug builds on a local Supabase) the browser goes to the app's own scheme straight away.
 * AndroidManifest.xml has the filters for both.
 */
class SignInLink(private val webHost: String?) {

    val redirectUrl: String = if (webHost == null) "$APP_SCHEME://$APP_HOST" else "https://$webHost$WEB_PATH"

    /** Whether [uri] brings a sign-in back: from the website, or on the app's own scheme. */
    fun matches(uri: Uri): Boolean = when (uri.scheme) {
        APP_SCHEME -> uri.host == APP_HOST
        "https" -> webHost != null && uri.host == webHost && uri.path == WEB_PATH
        else -> false
    }

    private companion object {
        const val APP_SCHEME = "com.streamwizard.irl"
        const val APP_HOST = "login-callback"

        /** A page of apps/web-streamwizard. */
        const val WEB_PATH = "/auth/callback/app"
    }
}
