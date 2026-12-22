package com.streamwizard.irl.auth.storage

import android.content.Context
import androidx.core.content.edit
import java.util.Base64
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Raw byte storage keyed by slot name. Holds ciphertext only; never plaintext secrets. */
interface BlobStore {
    suspend fun read(slot: String): ByteArray?
    suspend fun write(slot: String, blob: ByteArray)
    suspend fun delete(slot: String)
}

/**
 * App-private SharedPreferences file (MODE_PRIVATE), excluded from backup and device transfer
 * via `data_extraction_rules.xml`. Writes use commit() so a session survives a process kill.
 */
class SharedPreferencesBlobStore(
    context: Context,
    fileName: String = FILE_NAME,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) : BlobStore {

    private val prefs = context.applicationContext.getSharedPreferences(fileName, Context.MODE_PRIVATE)

    override suspend fun read(slot: String): ByteArray? = withContext(io) {
        prefs.getString(slot, null)?.let { encoded ->
            try {
                Base64.getDecoder().decode(encoded)
            } catch (e: IllegalArgumentException) {
                null
            }
        }
    }

    override suspend fun write(slot: String, blob: ByteArray) {
        withContext(io) {
            prefs.edit(commit = true) { putString(slot, Base64.getEncoder().encodeToString(blob)) }
        }
    }

    override suspend fun delete(slot: String) {
        withContext(io) { prefs.edit(commit = true) { remove(slot) } }
    }

    companion object {
        const val FILE_NAME = "swirl_secure_store"
    }
}
