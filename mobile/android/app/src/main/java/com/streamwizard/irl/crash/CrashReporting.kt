package com.streamwizard.irl.crash

import android.app.Application
import android.os.Build
import android.util.Log
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.net.NativeSender
import io.sentry.Sentry
import io.sentry.SentryOptions
import io.sentry.android.core.SentryAndroid

/**
 * Crash and ANR reports (SWIRL-125) to StreamWizard's Sentry: Kotlin crashes, ANRs, native crashes
 * (the Rust core included, through sentry-native) and Rust panics ([rustPanic], from the panic hook
 * in `crates/phone-ffi`). Off when the build has no DSN (`swirl.sentryDsn` in local.properties).
 *
 * A report holds the stack trace and exception message, app version and build type, device model,
 * Android version, device state (memory, battery, network type) and breadcrumbs (screens, app
 * foreground/background, network and battery changes). Never the stream key, session id or secret,
 * tokens, ingest addresses or locations: every event and breadcrumb passes [CrashScrub] first. No
 * screenshots, no view hierarchy, no user name or IP address ([SentryOptions.isSendDefaultPii] off).
 *
 * A native crash is written by sentry-native at crash time and skips `beforeSend`; it carries only
 * the native stack and the breadcrumbs, which were scrubbed when they were added.
 */
object CrashReporting {
    private const val TAG = "SwirlCrash"

    /** From [com.streamwizard.irl.SwirlApplication.onCreate], before anything else. */
    fun init(app: Application) {
        val dsn = BuildConfig.SENTRY_DSN
        // Robolectric starts SwirlApplication too: unit tests never report.
        if (dsn.isBlank() || Build.FINGERPRINT == "robolectric") {
            Log.i(TAG, "crash reporting off (no Sentry DSN in this build)")
            return
        }
        SentryAndroid.init(app) { o ->
            o.dsn = dsn
            o.environment = BuildConfig.BUILD_TYPE
            o.isAttachScreenshot = false
            o.isAttachViewHierarchy = false
            // Without the Compose integration a tap only names the root view: no use, so off.
            o.isEnableUserInteractionBreadcrumbs = false
            configure(o)
        }
        // The panic hook from the start: the denoiser loads the library without NativeSender.
        runCatching { NativeSender.nativeInstallPanicReporter() }
    }

    /** The privacy part of the options; the JVM test runs the same. */
    fun configure(o: SentryOptions) {
        o.isSendDefaultPii = false
        o.isAttachServerName = false
        o.beforeSend = SentryOptions.BeforeSendCallback { event, _ -> CrashScrub.event(event) }
        o.beforeBreadcrumb = SentryOptions.BeforeBreadcrumbCallback { crumb, _ -> CrashScrub.breadcrumb(crumb) }
    }

    /** A Rust panic on any thread, before it unwinds ([NativeSender.onRustPanic]). Never throws. */
    fun rustPanic(text: String) {
        runCatching { Sentry.captureException(RustPanic(text)) }
    }

    /** Debug screen: a caught Rust panic (reported through the hook); the app goes on. */
    fun testRustPanic() {
        runCatching { NativeSender.nativeDebugPanic() }
    }
}

/** A Rust panic as a report: the message names the thread, the source location and the panic message. */
class RustPanic(message: String) : RuntimeException(message)
