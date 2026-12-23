package com.streamwizard.irl.auth.storage

import io.github.jan.supabase.auth.CodeVerifierCache
import io.github.jan.supabase.auth.SessionManager
import io.github.jan.supabase.auth.exception.NoSessionFoundException
import io.github.jan.supabase.auth.user.UserSession
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

/** JSON form of a [UserSession]. `encodeDefaults` keeps `expiresAt` so it is not recomputed on load. */
internal val sessionJson = Json {
    encodeDefaults = true
    ignoreUnknownKeys = true
}

/**
 * supabase-kt [SessionManager] that keeps the session encrypted with a Keystore key.
 * A session that can never be read is wiped and reported as "no session" (logged out); while the
 * Keystore fails [loadSession] throws its error and the session stays stored ([EncryptedStore]).
 */
class SecureSessionManager(
    private val store: EncryptedStore,
    private val json: Json = sessionJson,
) : SessionManager {

    override suspend fun saveSession(session: UserSession) {
        store.write(SLOT, json.encodeToString(UserSession.serializer(), session).encodeToByteArray())
    }

    override suspend fun loadSession(): UserSession {
        val bytes = store.read(SLOT) ?: throw NoSessionFoundException()
        return try {
            json.decodeFromString(UserSession.serializer(), bytes.decodeToString())
        } catch (e: SerializationException) {
            store.delete(SLOT)
            throw NoSessionFoundException()
        } catch (e: IllegalArgumentException) {
            store.delete(SLOT)
            throw NoSessionFoundException()
        }
    }

    override suspend fun deleteSession() = store.delete(SLOT)

    companion object {
        const val SLOT = "session"
    }
}

/** PKCE code verifier, kept encrypted like the session while the browser login is in flight. */
class SecureCodeVerifierCache(private val store: EncryptedStore) : CodeVerifierCache {

    override suspend fun saveCodeVerifier(codeVerifier: String) =
        store.write(SLOT, codeVerifier.encodeToByteArray())

    override suspend fun loadCodeVerifier(): String? = store.read(SLOT)?.decodeToString()

    override suspend fun deleteCodeVerifier() = store.delete(SLOT)

    companion object {
        const val SLOT = "pkce_code_verifier"
    }
}
