package com.streamwizard.irl.stream

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import com.streamwizard.irl.net.FrameTimingTrace
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * Debug switch for the field-test location log (SWIRL-198): while it is on, every stream started
 * from then on writes one JSON line per location fix ([LocationRecorder], format in
 * [locationFixLine]) into the app-private `files/frame-traces` (the frame trace's directory,
 * never external storage), so drops and bitrate can be matched to the walked route afterwards.
 * Off by default and not saved: a new process starts with it off. Debug builds only (the switch
 * is on the debug part of the Stream test screen, and the location permissions are only in the
 * debug manifest). Pull the files with
 * `adb exec-out run-as com.streamwizard.irl cat files/frame-traces/<location-….jsonl> > <file>`.
 */
object LocationLog {
    private const val TAG = "SwirlLocationLog"

    @Volatile
    var enabled: Boolean = false
        private set

    /** The directory while it is on (for a screen opened again), else null. */
    val currentDir: String? get() = if (enabled) dirPath else null

    @Volatile
    private var dirPath: String? = null

    fun dir(context: Context): File = FrameTimingTrace.dir(context)

    /** Turns it on or off for the streams started from now on; returns the directory when on. */
    fun set(context: Context, on: Boolean): String? {
        dirPath = dir(context).absolutePath
        enabled = on
        Log.i(TAG, if (on) "location log on for the next stream" else "location log off")
        return currentDir
    }

    /** Fine or coarse location granted (either is enough for the foreground service's LOCATION type). */
    fun permissionGranted(context: Context): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
}

/**
 * One stream's location log (SWIRL-198): platform [LocationManager] only (no Play Services),
 * updates about once a second (minTime 1000 ms, minDistance 0) from GPS and, on API 31+ where the
 * device has it, the fused provider. The file is opened, the fixes are formatted and written, and
 * the file is closed on its own [HandlerThread] ("swl-location"): never the main thread or a media
 * thread. [start] and [stop] only post to it and return at once.
 *
 * Named after the session the stream started with ([locationLogFileName]); a session switch in
 * the stream keeps the file. Logcat gets the file name, provider names and the fix count, never a
 * coordinate. Missing providers, a missing permission (`SecurityException`) and I/O errors end
 * in a log line, never in an exception: the stream does not depend on it.
 *
 * [start] once, then [stop] once (from the same thread; the service's main thread).
 */
class LocationRecorder(context: Context, private val sessionIdHex: String?) {
    private val appContext = context.applicationContext
    private val thread = HandlerThread("swl-location")
    private lateinit var handler: Handler

    // Recorder thread only.
    private var manager: LocationManager? = null
    private var sink: LocationLogSink? = null
    private var fileName: String? = null
    private val fixesByProvider = LinkedHashMap<String, Int>()

    private val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) = onFix(location)

        // Abstract before API 30 (minSdk 26): the platform calls them there.
        @Deprecated("Deprecated in API 29")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
        override fun onProviderEnabled(provider: String) = Unit
        override fun onProviderDisabled(provider: String) = Unit
    }

    fun start() {
        thread.start()
        handler = Handler(thread.looper)
        handler.post(::open)
    }

    fun stop() {
        if (!::handler.isInitialized) return
        handler.post(::close)
        thread.quitSafely()
    }

    @SuppressLint("MissingPermission") // checked in LocationLog.permissionGranted; SecurityException caught below
    private fun open() {
        val wallMs = System.currentTimeMillis()
        val bootUs = SystemClock.elapsedRealtimeNanos() / 1_000
        val opened = try {
            val dir = LocationLog.dir(appContext).apply { mkdirs() }
            var file = File(dir, locationLogFileName(sessionIdHex, wallMs))
            var n = 1
            while (file.exists()) file = File(dir, locationLogFileName(sessionIdHex, wallMs).removeSuffix(".jsonl") + "-${n++}.jsonl")
            file to FileOutputStream(file)
        } catch (e: IOException) {
            Log.w(TAG, "location log: file not opened (${e.javaClass.simpleName})")
            null
        } catch (e: SecurityException) {
            Log.w(TAG, "location log: file not opened (${e.javaClass.simpleName})")
            null
        } ?: return
        val s = LocationLogSink(opened.second).also { sink = it }
        fileName = opened.first.name
        s.header(locationLogHeader(sessionIdHex, wallMs, bootUs))

        val lm = appContext.getSystemService(LocationManager::class.java)
        manager = lm
        val requested = mutableListOf<String>()
        if (lm != null) {
            for (provider in providers(lm)) {
                try {
                    lm.requestLocationUpdates(provider, MIN_TIME_MS, 0f, listener, thread.looper)
                    requested += provider
                } catch (e: SecurityException) {
                    Log.w(TAG, "location log: no updates from $provider (${e.javaClass.simpleName})")
                } catch (e: IllegalArgumentException) {
                    Log.w(TAG, "location log: no updates from $provider (${e.javaClass.simpleName})")
                }
            }
        }
        if (requested.isEmpty()) {
            Log.w(TAG, "location log: no location provider, file $fileName stays empty")
            close()
            return
        }
        Log.i(TAG, "location log on, file $fileName, providers ${requested.joinToString(",")}")
    }

    private fun providers(lm: LocationManager): List<String> = buildList {
        fun has(name: String): Boolean = try {
            if (Build.VERSION.SDK_INT >= 31) lm.hasProvider(name) else name in lm.allProviders
        } catch (e: RuntimeException) {
            false
        }
        if (has(LocationManager.GPS_PROVIDER)) add(LocationManager.GPS_PROVIDER)
        if (Build.VERSION.SDK_INT >= 31 && has(LocationManager.FUSED_PROVIDER)) add(LocationManager.FUSED_PROVIDER)
    }

    private fun onFix(location: Location) {
        val s = sink ?: return
        val provider = location.provider
        val line = locationFixLine(
            wallMs = System.currentTimeMillis(),
            bootUs = location.elapsedRealtimeNanos / 1_000,
            lat = location.latitude,
            lon = location.longitude,
            accM = if (location.hasAccuracy()) location.accuracy else null,
            speedMps = if (location.hasSpeed()) location.speed else null,
            provider = provider,
        )
        val wasTruncated = s.truncated
        if (s.fix(line)) {
            val key = provider ?: "unknown"
            fixesByProvider[key] = (fixesByProvider[key] ?: 0) + 1
        } else if (s.truncated && !wasTruncated) {
            Log.w(TAG, "location log: file $fileName reached ${LOCATION_LOG_MAX_BYTES / (1024 * 1024)} MiB, no more fixes")
        }
    }

    private fun close() {
        manager?.let { lm -> runCatching { lm.removeUpdates(listener) } }
        manager = null
        val s = sink ?: return
        sink = null
        s.close()
        val counts = fixesByProvider.entries.joinToString(", ") { "${it.key} ${it.value}" }.ifEmpty { "none" }
        Log.i(TAG, "location log off, file $fileName: ${s.fixes} fixes ($counts)" + (if (s.failed) ", write error" else "") + (if (s.truncated) ", truncated" else ""))
    }

    private companion object {
        const val TAG = "SwirlLocationLog"
        const val MIN_TIME_MS = 1_000L
    }
}
