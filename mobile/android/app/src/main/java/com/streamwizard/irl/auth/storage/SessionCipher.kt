package com.streamwizard.irl.auth.storage

/**
 * Authenticated encryption for small secrets at rest. The returned blob is self-contained
 * (format version, IV and ciphertext+tag). [associatedData] binds a blob to its slot, so a blob
 * copied into another slot fails to decrypt.
 *
 * The production implementation is [KeystoreSessionCipher]; tests use a fake.
 */
interface SessionCipher {
    fun encrypt(plaintext: ByteArray, associatedData: ByteArray): ByteArray

    /** @throws java.security.GeneralSecurityException (or another exception) if the blob can't be decrypted. */
    fun decrypt(blob: ByteArray, associatedData: ByteArray): ByteArray
}
