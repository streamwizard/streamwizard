package com.streamwizard.irl.auth.storage

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Encrypts values with a [SessionCipher] before handing them to a [BlobStore].
 *
 * A blob that can't be decrypted (Keystore key lost or invalidated, data corrupted or moved to
 * another slot) is wiped and reported as absent, so callers fall back to "logged out".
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
            cipher.decrypt(blob, aad(slot))
        } catch (e: Exception) {
            store.delete(slot)
            onUnreadable(slot, e)
            null
        }
    }

    suspend fun delete(slot: String) = mutex.withLock { store.delete(slot) }

    private fun aad(slot: String) = "swirl:$slot".encodeToByteArray()
}
