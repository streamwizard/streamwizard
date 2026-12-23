package com.streamwizard.irl.auth.storage

import java.security.GeneralSecurityException

/** This blob can never be decrypted: corrupted, not from this slot, or its key was invalidated. */
class UnreadableBlobException(message: String, cause: Throwable? = null) : GeneralSecurityException(message, cause)

/** No key to decrypt with. The Keystore also says this while it does not answer, so it only counts once it lasts. */
class KeyMissingException : GeneralSecurityException("Keystore key missing")

/**
 * Authenticated encryption for small secrets at rest. The returned blob is self-contained
 * (format version, IV and ciphertext+tag). [associatedData] binds a blob to its slot, so a blob
 * copied into another slot fails to decrypt.
 *
 * The production implementation is [KeystoreSessionCipher]; tests use a fake.
 */
interface SessionCipher {
    fun encrypt(plaintext: ByteArray, associatedData: ByteArray): ByteArray

    /**
     * @throws UnreadableBlobException if the blob can never be decrypted.
     * @throws KeyMissingException if there is no key.
     * Any other exception: it can't be decrypted now, a later try may work.
     */
    fun decrypt(blob: ByteArray, associatedData: ByteArray): ByteArray
}
