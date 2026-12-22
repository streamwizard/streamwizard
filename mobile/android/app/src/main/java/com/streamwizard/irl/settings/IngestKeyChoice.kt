package com.streamwizard.irl.settings

import com.streamwizard.irl.net.IngestKey
import com.streamwizard.irl.net.KeysResult

/**
 * What the account's ingest keys (SWIRL-400) leave to do before a stream: [READY] (one key, or a
 * saved pick that is still in the list), [NONE] (no key on the account), [PICK] (several, none
 * picked) or [UNKNOWN] (the list could not be read: Go live stays on, the server decides).
 */
enum class KeyStatus { READY, NONE, PICK, UNKNOWN }

/** A saved id that is no longer in [keys] counts as not picked. */
fun pickedKey(keys: List<IngestKey>, savedId: String?): IngestKey? = keys.firstOrNull { it.id == savedId }

fun keyStatus(result: KeysResult, savedId: String?): KeyStatus {
    val keys = (result as? KeysResult.Success)?.keys ?: return KeyStatus.UNKNOWN
    return when {
        keys.isEmpty() -> KeyStatus.NONE
        keys.size == 1 || pickedKey(keys, savedId) != null -> KeyStatus.READY
        else -> KeyStatus.PICK
    }
}

/** The words the Network tab, Home, the live view and the server's 422 answers share. */
object IngestKeyText {
    const val NO_KEY = "No ingest key on your account. Create one on streamwizard.org"
    const val PICK_KEY = "Pick an ingest key to go live"
}
