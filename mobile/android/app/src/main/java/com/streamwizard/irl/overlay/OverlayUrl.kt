package com.streamwizard.irl.overlay

import io.ktor.http.encodeURLPathPart
import java.net.URI

/*
 * URL rules for web overlays (SWIRL-62). An overlay URL is a credential (slugs and third-party
 * URLs carry tokens): nothing here logs it or puts it in an exception message.
 */

/** Scheme (lower case) and host of an overlay URL: what its main frame is locked to. */
internal data class OverlayOrigin(val scheme: String, val host: String) {
    /** Host lock: a main-frame navigation may only go to the same scheme and host (case-insensitive). */
    fun allows(targetScheme: String?, targetHost: String?): Boolean =
        scheme.equals(targetScheme, ignoreCase = true) && host.equals(targetHost, ignoreCase = true)
}

/** The page of a StreamWizard overlay scene: `<base>/<slug>`. */
internal fun streamWizardOverlayUrl(base: String, slug: String): String = "${base.trimEnd('/')}/${slug.encodeURLPathPart()}"

/**
 * The origin of an overlay URL the app may load, or null: it must parse, have a host and be
 * `https`. [debug] builds also take `http://localhost` (the debug network config allows cleartext
 * there for `adb reverse`).
 */
internal fun allowedOverlayOrigin(url: String, debug: Boolean): OverlayOrigin? {
    val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return null
    val host = uri.host?.takeIf { it.isNotEmpty() } ?: return null
    val scheme = uri.scheme?.lowercase()
    val ok = scheme == "https" || (debug && scheme == "http" && host.equals("localhost", ignoreCase = true))
    return if (ok && scheme != null) OverlayOrigin(scheme, host) else null
}

/** The message under the URL field when [allowedOverlayOrigin] refuses it. */
internal fun overlayUrlProblem(debug: Boolean): String =
    if (debug) "Enter a full https:// address (or http://localhost in a debug build)." else "Enter a full https:// address."
