package com.streamwizard.irl.auth.storage

import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Encrypts values with a [SessionCipher] before handing them to a [BlobStore].
 *
 * A blob that can never be decrypted (Keystore key lost or invalidated, data corrupted or moved to
 * another slot) is wiped and reported as absent, so callers fall back to "logged out". A Keystore
 * that fails for another reason is tried again for a few seconds ([RETRY_DELAYS_MS]); if it still
 * fails, [read] throws and the blob stays for a later read.
 */
class EncryptedStore(
    private val cipher: SessionCipher,
    private val store: BlobStore,
    private val onUnreadable: (slot: String, cause: Throwable) -> Unit = { _, _ -> },
) {
    private val mutex = Mutex()

    suspend fun write(slot: String, plaintext: ByteArray) = mutex.withLock {
        store.write(slot, cipher.encrypt(plaintext, aad(slot)))
    }

    suspend fun read(slot: String): ByteArray? = mutex.withLock {
        val blob = store.read(slot) ?: return@withLock null
        try {
            decrypt(slot, blob)
        } catch (e: UnreadableBlobException) {
            wipe(slot, e)
        } catch (e: KeyMissingException) {
            wipe(slot, e)
        }
    }

    /** Whether [slot] holds something, readable or not. */
    suspend fun has(slot: String): Boolean = mutex.withLock { store.read(slot) != null }

    suspend fun delete(slot: String) = mutex.withLock { store.delete(slot) }

    private suspend fun decrypt(slot: String, blob: ByteArray): ByteArray {
        for (wait in RETRY_DELAYS_MS) {
            try {
                return cipher.decrypt(blob, aad(slot))
            } catch (e: UnreadableBlobException) {
                throw e
            } catch (e: Exception) {
                delay(wait) // the last try, below, throws what still fails
            }
        }
        return cipher.decrypt(blob, aad(slot))
    }

    private suspend fun wipe(slot: String, cause: Exception): ByteArray? {
        store.delete(slot)
        onUnreadable(slot, cause)
        return null
    }

    private fun aad(slot: String) = "swirl:$slot".encodeToByteArray()

    private companion object {
        /** Waits between the tries, about 4 s in all: the app shows its loading screen meanwhile. */
        val RETRY_DELAYS_MS = listOf(100L, 300L, 1_000L, 2_500L)
    }
}
