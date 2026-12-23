package com.streamwizard.irl.auth.storage

import io.github.jan.supabase.auth.exception.NoSessionFoundException
import io.github.jan.supabase.auth.user.UserInfo
import io.github.jan.supabase.auth.user.UserSession
import java.security.ProviderException
import kotlin.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class SecureSessionManagerTest {

    private val cipher = FakeCipher()
    private val blobs = InMemoryBlobStore()
    private val wiped = mutableListOf<String>()
    private val store = EncryptedStore(cipher, blobs) { slot, _ -> wiped += slot }
    private val manager = SecureSessionManager(store)

    private val session = UserSession(
        accessToken = "access-token-value",
        refreshToken = "refresh-token-value",
        expiresIn = 3600,
        tokenType = "bearer",
        user = UserInfo(
            aud = "authenticated",
            id = "user-123",
            email = "streamer@example.com",
            userMetadata = buildJsonObject { put("full_name", JsonPrimitive("CoolStreamer")) },
        ),
        expiresAt = Instant.fromEpochSeconds(1_900_000_000),
    )

    @Test
    fun `session round trips through the encrypted store`() = runTest {
        manager.saveSession(session)

        assertEquals(session, manager.loadSession())
        assertEquals(1, cipher.encryptCalls)
    }

    @Test
    fun `expiresAt is stored, not recomputed on load`() = runTest {
        manager.saveSession(session)

        assertEquals(Instant.fromEpochSeconds(1_900_000_000), manager.loadSession().expiresAt)
    }

    @Test
    fun `stored blob does not contain tokens in plaintext`() = runTest {
        manager.saveSession(session)

        val raw = blobs.blobs.getValue(SecureSessionManager.SLOT).decodeToString()
        assertFalse(raw.contains("access-token-value"))
        assertFalse(raw.contains("refresh-token-value"))
    }

    @Test
    fun `no stored session throws NoSessionFoundException`() = runTest {
        assertNoSession()
        assertNull(manager.loadSessionOrNull())
    }

    @Test
    fun `decrypt failure wipes the stored session and reports logged out`() = runTest {
        manager.saveSession(session)
        cipher.failDecrypt = true

        assertNoSession()
        assertFalse(blobs.blobs.containsKey(SecureSessionManager.SLOT))
        assertEquals(listOf(SecureSessionManager.SLOT), wiped)

        // Stays logged out (nothing left to decrypt) even once the cipher works again.
        cipher.failDecrypt = false
        assertNull(manager.loadSessionOrNull())
    }

    @Test
    fun `a Keystore that fails for a moment keeps the session`() = runTest {
        manager.saveSession(session)
        cipher.temporaryFailures = 2

        assertEquals(session, manager.loadSession())
        assertTrue(wiped.isEmpty())
    }

    @Test
    fun `a Keystore that keeps failing keeps the stored session for the next start`() = runTest {
        manager.saveSession(session)
        cipher.temporaryFailures = Int.MAX_VALUE

        try {
            manager.loadSession()
            fail("expected the Keystore's own error")
        } catch (e: ProviderException) {
            // expected
        }
        assertTrue(store.has(SecureSessionManager.SLOT))
        assertTrue(wiped.isEmpty())

        cipher.temporaryFailures = 0
        assertEquals(session, manager.loadSession())
    }

    @Test
    fun `a key that is missing only for a moment keeps the session, one that stays missing wipes it`() = runTest {
        manager.saveSession(session)
        cipher.temporaryFailures = 1
        cipher.temporaryFailure = { KeyMissingException() }
        assertEquals(session, manager.loadSession())

        cipher.temporaryFailures = Int.MAX_VALUE
        assertNoSession()
        assertFalse(store.has(SecureSessionManager.SLOT))
        assertEquals(listOf(SecureSessionManager.SLOT), wiped)
    }

    @Test
    fun `corrupted ciphertext wipes the stored session`() = runTest {
        blobs.blobs[SecureSessionManager.SLOT] = byteArrayOf(1, 2, 3)

        assertNoSession()
        assertTrue(blobs.blobs.isEmpty())
    }

    @Test
    fun `undecodable plaintext wipes the stored session`() = runTest {
        store.write(SecureSessionManager.SLOT, "{not json".encodeToByteArray())

        assertNoSession()
        assertTrue(blobs.blobs.isEmpty())
    }

    @Test
    fun `blob moved to another slot does not decrypt`() = runTest {
        manager.saveSession(session)
        blobs.blobs[SecureCodeVerifierCache.SLOT] = blobs.blobs.getValue(SecureSessionManager.SLOT)

        assertNull(SecureCodeVerifierCache(store).loadCodeVerifier())
        assertFalse(blobs.blobs.containsKey(SecureCodeVerifierCache.SLOT))
    }

    @Test
    fun `deleteSession removes the stored session`() = runTest {
        manager.saveSession(session)
        manager.deleteSession()

        assertTrue(blobs.blobs.isEmpty())
        assertNoSession()
    }

    @Test
    fun `code verifier round trips and can be deleted`() = runTest {
        val cache = SecureCodeVerifierCache(store)
        cache.saveCodeVerifier("verifier-abc")

        assertEquals("verifier-abc", cache.loadCodeVerifier())
        assertFalse(blobs.blobs.getValue(SecureCodeVerifierCache.SLOT).decodeToString().contains("verifier-abc"))

        cache.deleteCodeVerifier()
        assertNull(cache.loadCodeVerifier())
    }

    private suspend fun assertNoSession() {
        try {
            manager.loadSession()
            fail("expected NoSessionFoundException")
        } catch (e: NoSessionFoundException) {
            // expected
        }
    }
}
