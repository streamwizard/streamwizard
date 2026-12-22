package com.streamwizard.irl.auth.storage

import androidx.test.ext.junit.runners.AndroidJUnit4
import java.security.GeneralSecurityException
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/** Real AndroidKeyStore round trip. Run on a device/emulator: `./gradlew connectedDebugAndroidTest`. */
@RunWith(AndroidJUnit4::class)
class KeystoreSessionCipherTest {

    private val cipher = KeystoreSessionCipher(keyAlias = "com.streamwizard.irl.test.cipher")
    private val aad = "swirl:session".encodeToByteArray()

    @After
    fun tearDown() = cipher.deleteKey()

    @Test
    fun roundTrip() {
        val plaintext = """{"access_token":"abc"}""".encodeToByteArray()
        val blob = cipher.encrypt(plaintext, aad)

        assertArrayEquals(plaintext, cipher.decrypt(blob, aad))
    }

    @Test
    fun freshIvPerEncryption() {
        val plaintext = "same".encodeToByteArray()
        val a = cipher.encrypt(plaintext, aad)
        val b = cipher.encrypt(plaintext, aad)

        assertFalse(a.copyOfRange(2, 14).contentEquals(b.copyOfRange(2, 14)))
    }

    @Test
    fun tamperedBlobFails() {
        val blob = cipher.encrypt("secret".encodeToByteArray(), aad)
        blob[blob.size - 1] = (blob[blob.size - 1].toInt() xor 1).toByte()

        assertDecryptFails(blob, aad)
    }

    @Test
    fun wrongAssociatedDataFails() {
        val blob = cipher.encrypt("secret".encodeToByteArray(), aad)

        assertDecryptFails(blob, "swirl:other".encodeToByteArray())
    }

    @Test
    fun deletedKeyFails() {
        val blob = cipher.encrypt("secret".encodeToByteArray(), aad)
        cipher.deleteKey()

        assertDecryptFails(blob, aad)
    }

    private fun assertDecryptFails(blob: ByteArray, aad: ByteArray) {
        try {
            cipher.decrypt(blob, aad)
            fail("expected decryption to fail")
        } catch (e: GeneralSecurityException) {
            // expected (AEADBadTagException is a GeneralSecurityException)
        }
    }
}
