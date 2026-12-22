package com.streamwizard.irl.net

import com.streamwizard.irl.BuildConfig
import io.ktor.client.HttpClient
import io.ktor.client.HttpClientConfig
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.UserAgent
import io.ktor.client.plugins.api.Send
import io.ktor.client.plugins.api.createClientPlugin
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url

/**
 * A backend the app trusts with the user's access token. Requests to any other origin go out
 * without credentials.
 *
 * @param apiKey optional `apikey` header value (the Supabase publishable key for Supabase endpoints).
 */
class ApiOrigin(baseUrl: String, val apiKey: String? = null) {
    private val origin = Url(baseUrl)

    fun matches(url: Url): Boolean =
        url.protocol == origin.protocol &&
            url.host.equals(origin.host, ignoreCase = true) &&
            url.port == origin.port
}

class BearerAuthConfig {
    var tokenProvider: AccessTokenProvider? = null
    var origins: List<ApiOrigin> = emptyList()
}

/**
 * Adds `Authorization: Bearer <access token>` (and `apikey` where configured) to requests for
 * trusted [ApiOrigin]s. On a 401 it asks the [AccessTokenProvider] for a refreshed token once
 * and retries the request once; a second 401 is returned to the caller as-is.
 */
val BearerAuth = createClientPlugin("SwirlBearerAuth", ::BearerAuthConfig) {
    val tokens = requireNotNull(pluginConfig.tokenProvider) { "BearerAuth needs a tokenProvider" }
    val origins = pluginConfig.origins.toList()

    on(Send) { request ->
        val origin = origins.firstOrNull { it.matches(request.url.build()) }
            ?: return@on proceed(request)
        origin.apiKey?.let { request.headers[API_KEY_HEADER] = it }

        val token = tokens.accessToken()
        if (token == null) {
            request.headers.remove(HttpHeaders.Authorization)
            return@on proceed(request)
        }
        request.setBearer(token)
        val call = proceed(request)
        if (call.response.status != HttpStatusCode.Unauthorized) return@on call

        val retryToken = tokens.refreshAccessToken(token) ?: return@on call
        request.setBearer(retryToken)
        proceed(request)
    }
}

private const val API_KEY_HEADER = "apikey"

/** The rest-api reads the build from this product token and refuses one below its minimum (SWIRL-149). */
const val APP_USER_AGENT = "streamwizard-live-android/" + BuildConfig.VERSION_NAME

private fun HttpRequestBuilder.setBearer(token: String) {
    headers[HttpHeaders.Authorization] = "Bearer $token"
}

/**
 * The app's HTTP client for authenticated API calls (Supabase today, rest-api later).
 * No Ktor `Logging` plugin: headers carry the access token.
 */
fun createAuthenticatedHttpClient(
    engine: HttpClientEngine,
    tokenProvider: AccessTokenProvider,
    origins: List<ApiOrigin>,
    configure: HttpClientConfig<*>.() -> Unit = {},
): HttpClient = HttpClient(engine) {
    expectSuccess = false
    install(UserAgent) { agent = APP_USER_AGENT }
    install(HttpTimeout) {
        requestTimeoutMillis = 15_000
        connectTimeoutMillis = 10_000
    }
    install(BearerAuth) {
        this.tokenProvider = tokenProvider
        this.origins = origins
    }
    configure()
}
