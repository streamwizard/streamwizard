package com.streamwizard.irl.crash

import com.streamwizard.irl.stream.AppLogFormat
import io.sentry.Breadcrumb
import io.sentry.SentryEvent

/**
 * Strips secrets from a crash report before it leaves the phone (SWIRL-125). Every text a report
 * carries goes through [text]: the secrets this process has handled ([LiveSecrets]) are masked,
 * then the event log's patterns ([AppLogFormat.redact]: srt URLs, Bearer and JWT tokens,
 * key/token/secret/passphrase values, session ids, UUIDs, coordinates, IP addresses).
 */
object CrashScrub {
    fun text(s: String): String = AppLogFormat.redact(LiveSecrets.mask(s))

    fun event(e: SentryEvent): SentryEvent {
        e.message?.let { m ->
            m.formatted = m.formatted?.let(::text)
            m.message = m.message?.let(::text)
            m.params = m.params?.map(::text)
        }
        e.exceptions?.forEach { x -> x.value = x.value?.let(::text) }
        e.breadcrumbs?.forEach { breadcrumb(it) }
        e.extras?.toMap()?.forEach { (k, v) -> e.setExtra(k, value(v)) }
        e.tags?.toMap()?.forEach { (k, v) -> e.setTag(k, text(v)) }
        e.transaction = e.transaction?.let(::text)
        return e
    }

    fun breadcrumb(b: Breadcrumb): Breadcrumb {
        b.message = b.message?.let(::text)
        for ((k, v) in b.data.toMap()) b.setData(k, value(v))
        return b
    }

    private fun value(v: Any): Any = if (v is Number || v is Boolean) v else text(v.toString())
}

/**
 * Secrets this process has handled (SWIRL-125), so a crash report masks them wherever they show
 * up, also where no pattern would catch them: the stream key and the session id. Memory only, the
 * [MAX] used most recently (the stream key is remembered again at every session start, so session
 * ids never push it out). Not the session secret: it is wiped after use and only ever travels as
 * `"session_secret": ...`, which [AppLogFormat.redact] catches by name.
 */
object LiveSecrets {
    private const val MAX = 16

    /** Shorter values are not masked: they would match ordinary words. */
    private const val MIN_LENGTH = 6
    private val values = ArrayDeque<String>()

    fun remember(vararg secrets: String?) = synchronized(values) {
        for (s in secrets) {
            if (s == null || s.length < MIN_LENGTH) continue
            values.remove(s)
            values.addLast(s)
            if (values.size > MAX) values.removeFirst()
        }
    }

    fun mask(text: String): String {
        // Longest first: a value that starts another one must not leave the other's tail behind.
        val now = synchronized(values) { values.sortedByDescending { it.length } }
        return now.fold(text) { t, s -> t.replace(s, AppLogFormat.PLACEHOLDER) }
    }
}
