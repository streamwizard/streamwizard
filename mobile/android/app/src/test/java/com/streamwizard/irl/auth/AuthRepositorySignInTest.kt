package com.streamwizard.irl.auth

import android.content.Intent
import android.net.Uri
import io.github.jan.supabase.annotations.SupabaseExperimental
import io.github.jan.supabase.auth.Auth
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.FlowType
import io.github.jan.supabase.auth.MemoryCodeVerifierCache
import io.github.jan.supabase.auth.MemorySessionManager
import io.github.jan.supabase.auth.UrlLauncher
import io.github.jan.supabase.createSupabaseClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import java.security.MessageDigest
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** SW-805: signing in with Twitch, from the page the browser opens to the session. */
@OptIn(SupabaseExperimental::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AuthRepositorySignInTest {
    private val scope = CoroutineScope(Job() + Dispatchers.Default)
    private val opened = mutableListOf<Uri>()
    private val tokenRequests = mutableListOf<String>()
    private var tokenStatus = HttpStatusCode.OK

    private suspend fun repository(link: SignInLink): AuthRepository {
        val supabase = createSupabaseClient("https://project.example.com", "publishable") {
            httpEngine = MockEngine { request ->
                assertTrue(request.url.toString(), request.url.encodedPath.endsWith("/auth/v1/token"))
                assertEquals("pkce", request.url.parameters["grant_type"])
                tokenRequests += request.body.toByteArray().decodeToString()
                val body = if (tokenStatus == HttpStatusCode.OK) SESSION else """{"code":400,"error_code":"bad_code_verifier","msg":"no"}"""
                respond(body, tokenStatus, headersOf(HttpHeaders.ContentType, "application/json"))
            }
            install(Auth) {
                flowType = FlowType.PKCE
                autoLoadFromStorage = false
                alwaysAutoRefresh = false
                enableLifecycleCallbacks = false
                sessionManager = MemorySessionManager()
                codeVerifierCache = MemoryCodeVerifierCache()
                urlLauncher = UrlLauncher { _, url -> opened += Uri.parse(url) }
            }
        }
        // Its start-up sets "signed out" on another thread, also over a sign-in that was faster.
        supabase.auth.awaitInitialization()
        return AuthRepository(supabase, scope, link)
    }

    private fun AuthRepository.comeBack(uri: String) = handleDeeplink(Intent(Intent.ACTION_VIEW, Uri.parse(uri)))

    private suspend fun AuthRepository.awaitSignedIn() = withTimeout(10_000) { authState.first { it is AuthState.SignedIn } }

    @After
    fun tearDown() = scope.cancel()

    @Test
    fun `sign-in opens Twitch with the way back to our website and a challenge`() = runBlocking {
        repository(SignInLink("streamwizard.org")).signInWithTwitch()
        val url = opened.single()
        assertEquals("twitch", url.getQueryParameter("provider"))
        assertEquals("https://streamwizard.org/auth/callback/app", url.getQueryParameter("redirect_to"))
        assertEquals("s256", url.getQueryParameter("code_challenge_method")?.lowercase())
    }

    @Test
    fun `the website's link signs in with the code and the verifier of this app`() = runBlocking {
        val repository = repository(SignInLink("streamwizard.org"))
        repository.signInWithTwitch()
        repository.comeBack("https://streamwizard.org/auth/callback/app?code=one-time")
        repository.awaitSignedIn()

        val sent = Json.parseToJsonElement(tokenRequests.single()).jsonObject
        assertEquals("one-time", sent.getValue("auth_code").jsonPrimitive.content)
        val verifier = sent.getValue("code_verifier").jsonPrimitive.content
        val hash = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray())
        assertEquals(opened.single().getQueryParameter("code_challenge"), Base64.getUrlEncoder().withoutPadding().encodeToString(hash))
        withTimeout(10_000) { repository.signInStatus.first { it == SignInStatus.Idle } }
        Unit
    }

    @Test
    fun `the button on the website's page signs in too`() = runBlocking {
        val repository = repository(SignInLink("streamwizard.org"))
        repository.signInWithTwitch()
        repository.comeBack("com.streamwizard.irl://login-callback?code=one-time")
        repository.awaitSignedIn()
        assertEquals(1, tokenRequests.size)
    }

    @Test
    fun `a refused code says that signing in did not work`() = runBlocking {
        tokenStatus = HttpStatusCode.BadRequest
        val repository = repository(SignInLink("streamwizard.org"))
        repository.signInWithTwitch()
        repository.comeBack("https://streamwizard.org/auth/callback/app?code=one-time")
        val failed = withTimeout(10_000) { repository.signInStatus.first { it is SignInStatus.Failed } }
        assertEquals(SignInStatus.Failed("Sign-in could not be completed. Please try again."), failed)
    }

    @Test
    fun `another address is not a sign-in`() = runBlocking {
        val repository = repository(SignInLink("streamwizard.org"))
        repository.comeBack("https://example.com/auth/callback/app?code=one-time")
        assertEquals(SignInStatus.Idle, repository.signInStatus.value)
        assertEquals(emptyList<String>(), tokenRequests)
    }

    private companion object {
        const val SESSION = """{"access_token":"access","refresh_token":"refresh","expires_in":3600,"token_type":"bearer",
            "user":{"id":"00000000-0000-4000-8000-000000000001","aud":"authenticated"}}"""
    }
}
