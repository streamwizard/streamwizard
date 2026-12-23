package com.streamwizard.irl.auth.storage

import java.security.ProviderException

/**
 * Test double for [SessionCipher]: reversible, binds the AAD, and can be told to fail like a
 * lost/invalidated Keystore key. Not encryption, only for JVM tests.
 */
class FakeCipher : SessionCipher {
    var failDecrypt = false

    /** This many decrypts fail with [temporaryFailure] first. */
    var temporaryFailures = 0
    var temporaryFailure: () -> Exception = { ProviderException("Keystore busy") }
    var encryptCalls = 0

    override fun encrypt(plaintext: ByteArray, associatedData: ByteArray): ByteArray {
        encryptCalls++
        val masked = ByteArray(plaintext.size) { i -> (plaintext[i].toInt() xor 0x5A).toByte() }
        return MAGIC + byteArrayOf(associatedData.size.toByte()) + associatedData + masked
    }

    override fun decrypt(blob: ByteArray, associatedData: ByteArray): ByteArray {
        if (temporaryFailures > 0) {
            temporaryFailures--
            throw temporaryFailure()
        }
        if (failDecrypt) throw UnreadableBlobException("key invalidated")
        if (blob.size < MAGIC.size + 1 || !blob.copyOfRange(0, MAGIC.size).contentEquals(MAGIC)) {
            throw UnreadableBlobException("bad blob")
        }
        val aadLen = blob[MAGIC.size].toInt()
        val aadStart = MAGIC.size + 1
        val aad = blob.copyOfRange(aadStart, aadStart + aadLen)
        if (!aad.contentEquals(associatedData)) throw UnreadableBlobException("aad mismatch")
        val masked = blob.copyOfRange(aadStart + aadLen, blob.size)
        return ByteArray(masked.size) { i -> (masked[i].toInt() xor 0x5A).toByte() }
    }

    private companion object {
        val MAGIC = byteArrayOf(0x7F, 0x46, 0x41, 0x4B)
    }
}

class InMemoryBlobStore : BlobStore {
    val blobs = mutableMapOf<String, ByteArray>()

    override suspend fun read(slot: String): ByteArray? = blobs[slot]?.copyOf()
    override suspend fun write(slot: String, blob: ByteArray) {
        blobs[slot] = blob.copyOf()
    }
    override suspend fun delete(slot: String) {
        blobs.remove(slot)
    }
}
