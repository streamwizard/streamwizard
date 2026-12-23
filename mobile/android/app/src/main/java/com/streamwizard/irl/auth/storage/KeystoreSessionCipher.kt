package com.streamwizard.irl.auth.storage

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * AES-256-GCM with a non-exportable key held in AndroidKeyStore. Platform crypto only.
 *
 * Blob layout: `[version=1][ivLength][iv][ciphertext || 128-bit tag]`. The Keystore generates a
 * fresh random IV for every encryption (randomized encryption is required by the key).
 */
class KeystoreSessionCipher(
    private val keyAlias: String = DEFAULT_KEY_ALIAS,
) : SessionCipher {

    private val lock = Any()

    override fun encrypt(plaintext: ByteArray, associatedData: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        cipher.updateAAD(associatedData)
        val iv = cipher.iv
        check(iv.size == GCM_IV_BYTES) { "Unexpected IV length" }
        val ciphertext = cipher.doFinal(plaintext)
        return byteArrayOf(FORMAT_VERSION, iv.size.toByte()) + iv + ciphertext
    }

    override fun decrypt(blob: ByteArray, associatedData: ByteArray): ByteArray {
        if (blob.size < HEADER_BYTES + GCM_IV_BYTES + GCM_TAG_BYTES ||
            blob[0] != FORMAT_VERSION ||
            blob[1].toInt() != GCM_IV_BYTES
        ) {
            throw UnreadableBlobException("Unsupported or truncated blob")
        }
        // Never create a key on the decrypt path: a missing key means the data is unrecoverable.
        val key = existingKey() ?: throw KeyMissingException()
        val iv = blob.copyOfRange(HEADER_BYTES, HEADER_BYTES + GCM_IV_BYTES)
        try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BYTES * 8, iv))
            cipher.updateAAD(associatedData)
            return cipher.doFinal(blob, HEADER_BYTES + GCM_IV_BYTES, blob.size - HEADER_BYTES - GCM_IV_BYTES)
        } catch (e: AEADBadTagException) {
            throw UnreadableBlobException("Wrong key, slot or data", e)
        } catch (e: KeyPermanentlyInvalidatedException) {
            throw UnreadableBlobException("Keystore key invalidated", e)
        }
    }

    /** Removes the Keystore key. Anything encrypted with it becomes unreadable. */
    fun deleteKey() = synchronized(lock) {
        keyStore().deleteEntry(keyAlias)
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }

    private fun existingKey(): SecretKey? =
        (keyStore().getEntry(keyAlias, null) as? KeyStore.SecretKeyEntry)?.secretKey

    private fun getOrCreateKey(): SecretKey = synchronized(lock) {
        val existing = try {
            existingKey()
        } catch (e: GeneralSecurityException) {
            // Unusable entry (e.g. invalidated): a new key replaces it. Not deleted first: when the
            // Keystore only fails for a moment, the old key still reads what is stored.
            null
        }
        existing ?: generateKey()
    }

    private fun generateKey(): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                keyAlias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }

    companion object {
        const val DEFAULT_KEY_ALIAS = "com.streamwizard.irl.session.v1"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val FORMAT_VERSION: Byte = 1
        private const val HEADER_BYTES = 2
        private const val GCM_IV_BYTES = 12
        private const val GCM_TAG_BYTES = 16
    }
}
