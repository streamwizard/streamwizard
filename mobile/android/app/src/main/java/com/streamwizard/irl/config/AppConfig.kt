package com.streamwizard.irl.config

import com.streamwizard.irl.BuildConfig

/** Build-time client configuration (from local.properties via BuildConfig). Public values only. */
data class AppConfig(
    val supabaseUrl: String,
    val supabasePublishableKey: String,
    val restApiUrl: String,
    /** Our website, for the way back from signing in; null: the app's own scheme (SignInLink). */
    val signInHost: String?,
) {
    init {
        check(supabaseUrl.isNotBlank()) {
            "SUPABASE_URL is empty: set swirl.supabaseUrl in mobile/android/local.properties"
        }
        check(supabasePublishableKey.isNotBlank()) {
            "SUPABASE_PUBLISHABLE_KEY is empty: set swirl.supabaseKey in mobile/android/local.properties"
        }
        check(restApiUrl.isNotBlank()) {
            "REST_API_URL is empty: set swirl.restApiUrl in mobile/android/local.properties"
        }
    }

    companion object {
        fun fromBuildConfig() = AppConfig(
            supabaseUrl = BuildConfig.SUPABASE_URL.trimEnd('/'),
            supabasePublishableKey = BuildConfig.SUPABASE_PUBLISHABLE_KEY,
            restApiUrl = BuildConfig.REST_API_URL.trimEnd('/'),
            signInHost = BuildConfig.SIGN_IN_HOST.ifEmpty { null },
        )
    }
}
