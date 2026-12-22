package com.streamwizard.irl.net

/** Source of the bearer token for [AuthenticatedHttpClient]. */
interface AccessTokenProvider {
    /** The current access token, or null when signed out. */
    suspend fun accessToken(): String?

    /**
     * Called after a request with [rejectedToken] got a 401. Returns a token to retry with, or
     * null if none is available. If another caller already refreshed, returns that newer token
     * without refreshing again.
     */
    suspend fun refreshAccessToken(rejectedToken: String): String?
}
