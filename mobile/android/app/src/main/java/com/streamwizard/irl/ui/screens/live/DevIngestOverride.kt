package com.streamwizard.irl.ui.screens.live

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import com.streamwizard.irl.net.IngestEndpoint
import com.streamwizard.irl.ui.screens.parseIngestOverride

/**
 * Debug builds only: the Stream test screen's last ingest override and cellular link override
 * (`host:port`, SWIRL-35), so the live view reaches a local ingest the session's own address does
 * not (the local rest-api hands out 127.0.0.1), and its cellular link reaches it through the router
 * (SWIRL-138). The caller checks BuildConfig.DEBUG. Saved at start, even if that start then fails:
 * debug only, and the Stream test fields show them, so a wrong one is easy to fix.
 */
class DevIngestOverride(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /** Blank or null clears one: a Stream test start without override means the session's address. */
    fun save(text: String?, cellular: String?) = prefs.edit {
        put(KEY, text)
        put(KEY_CELLULAR, cellular)
    }

    fun read(): IngestEndpoint? = parseIngestOverride(text())

    fun readCellular(): IngestEndpoint? = parseIngestOverride(cellularText())

    /** The saved `host:port`, "" when none: Stream test prefills its field with it. */
    fun text(): String = prefs.getString(KEY, null).orEmpty()

    fun cellularText(): String = prefs.getString(KEY_CELLULAR, null).orEmpty()

    private fun SharedPreferences.Editor.put(key: String, text: String?) {
        if (text.isNullOrBlank()) remove(key) else putString(key, text.trim())
    }

    companion object {
        const val FILE = "dev_ingest_override"
        private const val KEY = "ingest"
        private const val KEY_CELLULAR = "cellular"
    }
}
