package com.streamwizard.irl.settings

import android.content.Context
import com.streamwizard.irl.net.IngestRegion
import com.streamwizard.irl.net.LiveSession
import com.streamwizard.irl.net.LiveSessionClient
import com.streamwizard.irl.net.LiveSessionResult
import com.streamwizard.irl.net.RegionPinger
import com.streamwizard.irl.net.RegionsResult
import com.streamwizard.irl.net.UdpEchoPinger
import com.streamwizard.irl.net.fastestRegion
import java.util.UUID
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/**
 * The streamer's ingest server choice (SWIRL-313): a region id from `GET /api/live/regions`, or
 * null for Auto (the server's default). The last region list is kept too, so the setting shows
 * labels offline. Also the other choices every create request carries: the stream delay (SWIRL-374)
 * and the ingest key id (SWIRL-400; the id only, never a key value).
 */
interface IngestRegionStore {
    fun loadRegion(): String?

    fun saveRegion(id: String?)

    /** The saved stream delay, [StreamDelay.normalize]d (the default when none was saved). */
    fun loadStreamDelayMs(): Int

    fun saveStreamDelayMs(ms: Int)

    /** Auto-grow delay (SWIRL-392); off when none was saved. */
    fun loadAutoGrow(): Boolean

    fun saveAutoGrow(on: Boolean)

    fun loadCachedRegions(): List<IngestRegion>

    /** The picked ingest key's id (SWIRL-400); null: none picked (the account's only key). */
    fun loadKeyId(): String?

    fun saveKeyId(id: String?)

    fun saveCachedRegions(regions: List<IngestRegion>)
}

/** Keeps the choice for the process only (tests, previews). */
class InMemoryIngestRegions(
    private var region: String? = null,
    private var delayMs: Int? = null,
    private var keyId: String? = null,
    private var autoGrow: Boolean = false,
) : IngestRegionStore {
    private var cached = emptyList<IngestRegion>()

    override fun loadAutoGrow() = autoGrow

    override fun saveAutoGrow(on: Boolean) {
        autoGrow = on
    }

    override fun loadKeyId() = keyId

    override fun saveKeyId(id: String?) {
        keyId = id
    }

    override fun loadRegion() = region

    override fun saveRegion(id: String?) {
        region = id
    }

    override fun loadStreamDelayMs() = StreamDelay.normalize(delayMs)

    override fun saveStreamDelayMs(ms: Int) {
        delayMs = StreamDelay.normalize(ms)
    }

    override fun loadCachedRegions() = cached

    override fun saveCachedRegions(regions: List<IngestRegion>) {
        cached = regions
    }
}

/** In the `stream_settings` file, so Reset settings (SWIRL-126) clears it too. */
class SharedPreferencesIngestRegions(context: Context) : IngestRegionStore {
    private val prefs = SharedPreferencesStreamSettings.prefs(context)

    override fun loadRegion(): String? = prefs.getString(KEY_REGION, null)

    override fun saveRegion(id: String?) {
        prefs.edit().apply { if (id == null) remove(KEY_REGION) else putString(KEY_REGION, id) }.apply()
    }

    override fun loadStreamDelayMs(): Int = StreamDelay.normalize(prefs.getInt(KEY_DELAY, StreamDelay.DEFAULT_MS))

    override fun saveStreamDelayMs(ms: Int) {
        prefs.edit().putInt(KEY_DELAY, StreamDelay.normalize(ms)).apply()
    }

    override fun loadAutoGrow(): Boolean = prefs.getBoolean(KEY_AUTO_GROW, false)

    override fun saveAutoGrow(on: Boolean) {
        prefs.edit().putBoolean(KEY_AUTO_GROW, on).apply()
    }

    override fun loadKeyId(): String? = prefs.getString(KEY_KEY_ID, null)

    override fun saveKeyId(id: String?) {
        prefs.edit().apply { if (id == null) remove(KEY_KEY_ID) else putString(KEY_KEY_ID, id) }.apply()
    }

    override fun loadCachedRegions(): List<IngestRegion> =
        prefs.getString(KEY_CACHE, null)?.let { runCatching { json.decodeFromString(LIST, it) }.getOrNull() }.orEmpty()

    override fun saveCachedRegions(regions: List<IngestRegion>) {
        prefs.edit().putString(KEY_CACHE, json.encodeToString(LIST, regions)).apply()
    }

    private companion object {
        const val KEY_REGION = "ingest_region"
        const val KEY_CACHE = "ingest_regions_cache"
        const val KEY_KEY_ID = "ingest_key_id"
        val KEY_DELAY = Destination.CURRENT.key(Destination.DELAY_MS)
        val KEY_AUTO_GROW = Destination.CURRENT.key(Destination.AUTO_GROW)
        val LIST = ListSerializer(IngestRegion.serializer())
        val json = Json { ignoreUnknownKeys = true }
    }
}

/** The `latency_max_ms` a create request asks for (SWIRL-392): [StreamDelay.AUTO_GROW_MAX_MS] with auto-grow on, else null. */
fun IngestRegionStore.autoGrowMaxMs(): Int? = if (loadAutoGrow()) StreamDelay.AUTO_GROW_MAX_MS else null

/**
 * The regions the setting offers (Auto not included): [regions], plus the saved [savedId] when it
 * is not among them (with its label from [cached], or the id itself), so the choice stays visible.
 */
fun regionOptions(regions: List<IngestRegion>, savedId: String?, cached: List<IngestRegion>): List<IngestRegion> =
    if (savedId == null || regions.any { it.id == savedId }) {
        regions
    } else {
        regions + (cached.firstOrNull { it.id == savedId } ?: IngestRegion(savedId, savedId))
    }

/**
 * Creates a session with the saved ingest key (SWIRL-400) and stream delay (SWIRL-374) in the saved region, or with Auto in the region that answers [pinger] fastest
 * (SWIRL-314; none when the list or every ping fails: the server default). When the server used
 * another region than the saved one (it no longer knows it), the choice goes back to Auto, unless
 * it was changed meanwhile. A saved key id the server refuses (deleted key, other account) is
 * treated as not picked: asked once more without it, and dropped only when that answer is about the
 * account's keys (a session, no key, key required); otherwise the id is kept and the 403 returned.
 * For a person who goes live: every call is a new stream (SW-882, [LiveSession.streamId]).
 */
suspend fun LiveSessionClient.createSessionIn(
    store: IngestRegionStore,
    pinger: RegionPinger = UdpEchoPinger(),
): LiveSessionResult {
    val saved = store.loadRegion()
    val region = saved ?: (listRegions() as? RegionsResult.Success)?.let { fastestRegion(it.regions, pinger) }
    val delayMs = store.loadStreamDelayMs()
    val maxMs = store.autoGrowMaxMs()
    var keyId = store.loadKeyId()
    val streamId = UUID.randomUUID().toString()
    var result = createSession(keyId, region, delayMs, maxMs, streamId)
    if (keyId != null && result == LiveSessionResult.InvalidStreamKey) {
        val retry = createSession(null, region, delayMs, maxMs, streamId)
        // Only an answer about the account's keys proves the id was the problem; 429, 503 or a network error prove nothing.
        if (retry is LiveSessionResult.Success || retry == LiveSessionResult.NoKey || retry == LiveSessionResult.KeyRequired) {
            if (store.loadKeyId() == keyId) store.saveKeyId(null)
            keyId = null
            result = retry
        }
    }
    (result as? LiveSessionResult.Success)?.session?.let {
        it.askedLatencyMs = delayMs
        it.askedLatencyMaxMs = maxMs
        it.askedKeyId = keyId
        it.streamId = streamId
        // The server names the key it used (also an auto-picked one); an older one does not.
        if (it.keyId == null) it.keyId = keyId
    }
    if (saved != null && result is LiveSessionResult.Success && result.session.region != saved && store.loadRegion() == saved) {
        store.saveRegion(null)
    }
    return result
}
