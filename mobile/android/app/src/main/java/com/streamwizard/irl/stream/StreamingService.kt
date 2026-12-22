package com.streamwizard.irl.stream

import android.Manifest
import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.MainActivity
import com.streamwizard.irl.R
import com.streamwizard.irl.SwirlApplication
import com.streamwizard.irl.auth.TokenHealth
import com.streamwizard.irl.media.audio.MicNotice
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.power.PipePowerReadout
import com.streamwizard.irl.power.PipePowerSwitches
import com.streamwizard.irl.power.wifiLockMode
import com.streamwizard.irl.power.wifiLockName
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import com.streamwizard.irl.overlay.streamOverlays
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * Foreground service for a running stream (SWIRL-98): keeps camera, microphone and network
 * going with the screen off or the app in the background. It owns nothing of the stream itself:
 * [StreamController] does; the service watches its state.
 *
 * - Started by [Starter] from [StreamController.start] (the app is in front: camera and
 *   microphone count as while-in-use). [onStartCommand] calls `startForeground` at once with
 *   type CAMERA, plus MICROPHONE when RECORD_AUDIO is granted. If that throws (not allowed,
 *   missing permission), the stream is stopped with a message instead of crashing.
 * - While in the foreground it holds a partial wake lock and a Wi-Fi lock (low latency on API 29+,
 *   else high performance); both are released when it leaves the foreground and in [onDestroy].
 * - Ongoing low-importance notification: sender state, elapsed time, bitrate and links (SWIRL-305;
 *   at most every ~5 s, at once on a state change, never for a bitrate step), tap opens the app, Stop ends the stream, Mute / Unmute switches the microphone
 *   (SWIRL-114; the text says "mic muted" while muted). Never a key, secret or token. While
 *   the account token is not fine it adds a line about it ([accountNotificationLine]).
 * - While live, a [HeadsetMuteSession] lets the headset's media key mute and unmute (best effort).
 * - While in the foreground it runs the wall-clock [com.streamwizard.irl.auth.TokenWatchdog]
 *   (SWIRL-94), which keeps the access token fresh for the session end call; it never touches
 *   the stream.
 * - After Stop it stays in the foreground until the session end call has gone through or
 *   [END_GRACE_MS] passed (network with the screen off), then stops itself. Retries after that
 *   continue in the controller's scope ([endSessionWithRetry]).
 * - Swiping the app away keeps the stream (`stopWithTask="false"`).
 * - LOCATION type (SWIRL-390, all builds): `startForeground` adds it only while location is wanted
 *   ([streamLocationWanted]: the stream overlay shares location (SWIRL-387), or a debug build with
 *   the location log switch on) AND fine/coarse location is granted ([streamForegroundTypes];
 *   otherwise the types are exactly CAMERA and MICROPHONE). When the stream overlay's shareLocation
 *   changes while in the foreground, [updateForegroundTypes] calls `startForeground` again with the
 *   new types; if the system refuses LOCATION it retries without it, and a failed update never
 *   stops the stream. No background location.
 * - Debug location log (SWIRL-198, [LocationLog]): with the switch on and the LOCATION type held, a
 *   [LocationRecorder] runs while the stream is live; it stops when the stream is no longer live,
 *   the switch or the type goes, the service leaves the foreground and in [onDestroy]. The overlay
 *   alone never starts it.
 * - Debug phone recording (SWIRL-199, [PhoneRecording]): it starts with the pipeline (the
 *   controller's hook) and stops with it; leaving the foreground and [onDestroy] also stop it
 *   ([PhoneStreamRecorder.stop], off the main thread). No change to the foreground types.
 * - Debug app log file (SWIRL-200, [AppLog]): with the switch on, an [AppLogRecorder] starts
 *   when the service enters the foreground for a stream and stops when it leaves it (stream over,
 *   error paths included) and in [onDestroy]. Its work runs on its own threads.
 *   "Record diagnostics" (SWIRL-497, [com.streamwizard.irl.diagnostics.DiagnosticsRecorder]) starts and stops with it, in every build.
 * - Cloud OBS scenes (SWIRL-50, [applySceneControls]): while in the foreground and Cloud OBS runs,
 *   the expanded notification shows the program scene and buttons for the first three scenes; it
 *   keeps the socket to Cloud OBS open ([com.streamwizard.irl.ui.screens.live.CloudObsLink]).
 */
class StreamingService : Service() {

    private val container get() = (application as SwirlApplication).container
    private val controller get() = container.streamController
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val throttle = NotificationThrottle(NOTIFICATION_UPDATE_MS)

    // Main thread only.
    private var inForeground = false
    private var lastStartId = 0
    private var watchJob: Job? = null
    private var graceJob: Job? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var headsetKey: HeadsetMuteSession? = null
    /** The types of the last `startForeground` the system accepted (SWIRL-390). */
    private var appliedTypes = 0
    private val locationType get() = appliedTypes and LOCATION_TYPE != 0
    private var locationRecorder: LocationRecorder? = null
    private var appLogRecorder: AppLogRecorder? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val channel = NotificationChannelCompat.Builder(CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_LOW)
            .setName(getString(R.string.streaming_channel_name))
            .setShowBadge(false)
            .build()
        NotificationManagerCompat.from(this).createNotificationChannel(channel)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        lastStartId = startId
        if (intent?.action == ACTION_STOP) {
            Log.i(TAG, "stop from the notification")
            controller.stop()
            if (!inForeground) stopSelf(startId)
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_MUTE || intent?.action == ACTION_UNMUTE) {
            // An explicit target state, so a stale notification never toggles the wrong way.
            val mute = intent.action == ACTION_MUTE
            Log.i(TAG, "${if (mute) "mute" else "unmute"} from the notification")
            controller.setMicMuted(mute)
            if (!inForeground) stopSelf(startId)
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_SWITCH_SCENE) {
            Log.i(TAG, "scene switch from the notification")
            intent.getStringExtra(EXTRA_SCENE_UUID)?.let { container.cloudObsScenes.switch(it) }
            if (!inForeground) stopSelf(startId)
            return START_NOT_STICKY
        }
        if (!enterForeground()) return START_NOT_STICKY
        startAppLog()
        acquireLocks()
        container.tokenWatchdog.start()
        watch()
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // stopWithTask="false": the stream outlives the task; only Stop ends it.
        Log.i(TAG, "task removed; the stream keeps running")
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        stopLocationLog()
        stopAppLog()
        container.phoneRecorder.stop()
        container.tokenWatchdog.stop()
        container.cloudObsLink.streaming(false)
        releaseHeadsetKey()
        releaseLocks()
        scope.cancel()
        super.onDestroy()
    }

    private fun currentNotification(): Notification = buildNotification(
        controller.state.value,
        accountNotificationLine(container.authRepository.tokenHealth.value),
        notificationScenes(container.cloudObsScenes.view.value, container.cloudObs.view.value.state == CloudObsState.RUNNING),
    )

    /** `startForeground` right away; false (and the stream stopped) when the system refuses. */
    private fun enterForeground(): Boolean {
        val wanted = foregroundTypes(micGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
        // A refused LOCATION type never blocks the stream: retry without it.
        val (types, why) = startForegroundWith(foregroundTypeTries(wanted))
        if (types != null) {
            inForeground = true
            container.cloudObsLink.streaming(true)
            appliedTypes = types
            if (!locationType) stopLocationLog()
            return true
        }
        val message = "Streaming service could not start (${why?.javaClass?.simpleName})"
        Log.w(TAG, message, why)
        controller.stop(message)
        stopSelf(lastStartId)
        return false
    }

    private fun streamOverlaySharesLocation() = container.overlayPrefs.state.value.streamOverlays().any { it.shareLocation }

    private fun foregroundTypes(micGranted: Boolean): Int {
        val wanted = streamLocationWanted(BuildConfig.DEBUG, LocationLog.enabled, streamOverlaySharesLocation())
        // The permission is only checked when wanted: without it nothing changes.
        return streamForegroundTypes(micGranted, wanted, locationGranted = wanted && LocationLog.permissionGranted(this))
    }

    /**
     * SWIRL-390: the stream overlay's shareLocation changed while in the foreground. `startForeground`
     * again with the new types (the microphone bit as it is); if LOCATION is refused (Android 14+
     * while-in-use rules) retry without it. A failure keeps the old types and never stops the stream.
     * Only while the app is in front: 14+ re-checks camera/microphone on every `startForeground`, so a
     * call from the background could cost them.
     * shortcut: a change in the background (sign-out empties the list) keeps the old types until the next change in front or the next stream; harmless, the overlay page that asked for location is gone.
     */
    private fun updateForegroundTypes() {
        if (!inForeground || !appInFront()) return
        val wanted = foregroundTypes(micGranted = appliedTypes and MIC_TYPE != 0)
        if (wanted == appliedTypes) return
        startForegroundWith(foregroundTypeTries(wanted)).first?.let {
            appliedTypes = it
            Log.i(TAG, "foreground types now $it")
        }
        if (!locationType) stopLocationLog()
    }

    /** `startForeground` with the first of [tries] the system accepts: its types, or null and the last refusal. */
    private fun startForegroundWith(tries: List<Int>): Pair<Int?, RuntimeException?> {
        var why: RuntimeException? = null
        for (types in tries) {
            try {
                ServiceCompat.startForeground(this, NOTIFICATION_ID, currentNotification(), types)
                return types to null
            } catch (e: RuntimeException) {
                // IllegalState (not allowed 12+ / type 14+), Security (permission, not while in use 14+), IllegalArgument.
                Log.w(TAG, "foreground types $types refused (${e.javaClass.simpleName})")
                why = e
            }
        }
        return null to why
    }

    /** The app's own UI is in front (not only this service). */
    private fun appInFront(): Boolean =
        ActivityManager.RunningAppProcessInfo().also(ActivityManager::getMyMemoryState).importance <=
            ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND

    /** SWIRL-198: the debug location log runs while the stream is live (session known, or streaming). */
    private fun updateLocationLog(state: StreamState) {
        if (!state.isLive || !BuildConfig.DEBUG || !LocationLog.enabled) {
            stopLocationLog()
            return
        }
        if (!locationType || locationRecorder != null) return
        if (state.session == null && state.phase != StreamPhase.STREAMING) return
        locationRecorder = try {
            LocationRecorder(this, state.session?.sessionId).also { it.start() }
        } catch (e: RuntimeException) {
            Log.w(TAG, "no location log: ${e.javaClass.simpleName}")
            null
        }
    }

    /** SWIRL-200: one app log file per stay in the foreground; a second Start in it keeps the file. SWIRL-497: "Record diagnostics" too. */
    private fun startAppLog() {
        container.diagnosticsRecorder.start()
        if (!BuildConfig.DEBUG || !AppLog.enabled || appLogRecorder != null) return
        appLogRecorder = AppLogRecorder(this).also { it.start() }
    }

    private fun stopAppLog() {
        container.diagnosticsRecorder.stop()
        val recorder = appLogRecorder ?: return
        appLogRecorder = null
        recorder.stop()
    }

    private fun stopLocationLog() {
        val recorder = locationRecorder ?: return
        locationRecorder = null
        runCatching { recorder.stop() }
    }

    private fun watch() {
        if (watchJob?.isActive == true) return
        watchJob = scope.launch {
            // SWIRL-390: the first value matches enterForeground's types, so it changes nothing.
            launch {
                container.overlayPrefs.state.map { list -> list.streamOverlays().any { it.shareLocation } }
                    .distinctUntilChanged()
                    .collect { updateForegroundTypes() }
            }
            // MicNotice (SWIRL-115) only triggers a post; buildNotification reads its value.
            combine(controller.state, container.authRepository.tokenHealth, MicNotice.text, container.cloudObsScenes.view, container.cloudObs.view) { s, h, _, scenes, obs ->
                Triple(s, h, notificationScenes(scenes, obs.state == CloudObsState.RUNNING))
            }.collect { (state, health, scenes) -> onState(state, health, scenes) }
        }
    }

    private fun onState(state: StreamState, health: TokenHealth, scenes: NotificationScenes?) {
        if (!inForeground) return
        if (!state.needsForeground) {
            leaveForeground("stream over")
            return
        }
        updateHeadsetKey(state)
        updateLocationLog(state)
        if (state.isLive) {
            graceJob?.cancel()
            graceJob = null
        } else if (graceJob == null) {
            graceJob = scope.launch {
                delay(END_GRACE_MS)
                leaveForeground("session end still pending after ${END_GRACE_MS / 1_000} s; retries continue in the background")
            }
        }
        if (throttle.shouldPost(streamNotificationKey(state, health, MicNotice.text.value) to scenes, SystemClock.elapsedRealtime())) {
            post(state, accountNotificationLine(health), scenes)
        }
    }

    /** The headset media key session (SWIRL-114) exists while the stream is live. */
    private fun updateHeadsetKey(state: StreamState) {
        if (!state.isLive) {
            releaseHeadsetKey()
            return
        }
        val key = headsetKey ?: try {
            HeadsetMuteSession(this, muted = { controller.state.value.micMuted }, setMuted = controller::setMicMuted)
                .also { headsetKey = it }
        } catch (e: RuntimeException) {
            Log.w(TAG, "no headset key: ${e.javaClass.simpleName}")
            return
        }
        key.update(state.micMuted)
    }

    private fun releaseHeadsetKey() {
        headsetKey?.let { runCatching { it.release() } }
        headsetKey = null
    }

    private fun leaveForeground(reason: String) {
        Log.i(TAG, "leaving the foreground: $reason")
        graceJob?.cancel()
        graceJob = null
        watchJob?.cancel()
        watchJob = null
        container.tokenWatchdog.stop()
        container.cloudObsLink.streaming(false)
        releaseHeadsetKey()
        stopLocationLog()
        stopAppLog()
        container.phoneRecorder.stop()
        try {
            releaseLocks()
        } finally {
            inForeground = false
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf(lastStartId)
        }
    }

    @SuppressLint("WakelockTimeout") // held exactly as long as the stream; released in releaseLocks()
    private fun acquireLocks() {
        if (wakeLock == null) {
            wakeLock = try {
                getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG)
                    ?.apply {
                        setReferenceCounted(false)
                        acquire()
                    }
            } catch (e: RuntimeException) {
                Log.w(TAG, "no wake lock: ${e.javaClass.simpleName}")
                null
            }
        }
        if (wifiLock == null) {
            // SWIRL-476: the debug wifi_lock switch; its default is low latency on API 29+, else high performance.
            val mode = wifiLockMode(PipePowerSwitches.read(this).wifiLock, Build.VERSION.SDK_INT)
            wifiLock = if (mode == null) null else try {
                applicationContext.getSystemService(WifiManager::class.java)?.createWifiLock(mode, WIFI_LOCK_TAG)
                    ?.apply {
                        setReferenceCounted(false)
                        acquire()
                    }
            } catch (e: RuntimeException) {
                Log.w(TAG, "no Wi-Fi lock: ${e.javaClass.simpleName}")
                null
            }
            // Only when a lock is taken: a repeated start keeps the held lock and its logged mode.
            PipePowerReadout.wifiLock = wifiLockName(mode.takeIf { wifiLock?.isHeld == true }, Build.VERSION.SDK_INT)
        }
        PipePowerReadout.start(this) { controller.state.value.links }
    }

    private fun releaseLocks() {
        PipePowerReadout.stop()
        val wake = wakeLock
        val wifi = wifiLock
        wakeLock = null
        wifiLock = null
        try {
            if (wake?.isHeld == true) wake.release()
        } finally {
            if (wifi?.isHeld == true) wifi.release()
        }
    }

    private fun post(state: StreamState, accountLine: String?, scenes: NotificationScenes?) {
        // Android 13+: without the permission the notification is hidden (the service still runs).
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        try {
            NotificationManagerCompat.from(this).notify(NOTIFICATION_ID, buildNotification(state, accountLine, scenes))
        } catch (e: SecurityException) {
            Log.w(TAG, "notification not posted: ${e.javaClass.simpleName}")
        }
    }

    private fun buildNotification(state: StreamState, accountLine: String?, scenes: NotificationScenes?): Notification {
        val text = streamNotificationText(state, MicNotice.text.value)
        val open = PendingIntent.getActivity(
            this,
            REQUEST_OPEN,
            Intent(this, MainActivity::class.java).setAction(ACTION_OPEN_LIVE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stop = PendingIntent.getService(
            this,
            REQUEST_STOP,
            Intent(this, StreamingService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_streaming)
            .setContentTitle(streamNotificationTitle(state))
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open)
            // The scene buttons and Mute work on the lock screen (Stop asks to unlock); it shows no key or secret.
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        // Mute / Unmute before Stop, so Stop stays where it always was: at the end of the row.
        notificationMuteAction(state)?.let { action ->
            val mute = action == NotificationMuteAction.MUTE
            val intent = PendingIntent.getService(
                this,
                if (mute) REQUEST_MUTE else REQUEST_UNMUTE,
                Intent(this, StreamingService::class.java).setAction(if (mute) ACTION_MUTE else ACTION_UNMUTE),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val label = if (mute) R.string.streaming_notification_mute else R.string.streaming_notification_unmute
            builder.addAction(0, getString(label), intent)
        }
        // Public on the lock screen (scene buttons, mute), but a pocket tap must not end the stream.
        builder.addAction(NotificationCompat.Action.Builder(0, getString(R.string.streaming_notification_stop), stop).setAuthenticationRequired(true).build())
        // Expanded: the whole stream line (the stats can make it wider than the collapsed one), and
        // the account line below it; collapsed with an account line: "account" in the header.
        val bigText = listOfNotNull(text, accountLine).joinToString("\n")
        if (scenes == null) builder.setStyle(NotificationCompat.BigTextStyle().bigText(bigText)) else applySceneControls(builder, scenes, bigText)
        // The account issue first; else the program scene ("Scene: BRB", SWIRL-50) in the collapsed header.
        (if (accountLine != null) getString(R.string.streaming_notification_account) else scenes?.currentLine())?.let(builder::setSubText)
        return builder.build()
    }

    /** [StreamForeground] that starts this service; must run while the app is in front. */
    class Starter(context: Context) : StreamForeground {
        private val appContext = context.applicationContext

        override fun start(): String? = try {
            ContextCompat.startForegroundService(appContext, Intent(appContext, StreamingService::class.java).setAction(ACTION_START))
            null
        } catch (e: IllegalStateException) {
            // ForegroundServiceStartNotAllowedException (12+): the app is not in front.
            "Streaming service not allowed to start now (${e.javaClass.simpleName})"
        } catch (e: SecurityException) {
            "Streaming service not allowed to start (${e.javaClass.simpleName})"
        }
    }

    companion object {
        private const val TAG = "SwirlStreamService"
        const val ACTION_START = "com.streamwizard.irl.action.START_STREAM_SERVICE"
        const val ACTION_STOP = "com.streamwizard.irl.action.STOP_STREAM"
        const val ACTION_MUTE = "com.streamwizard.irl.action.MUTE_MIC"
        const val ACTION_UNMUTE = "com.streamwizard.irl.action.UNMUTE_MIC"

        /** A notification scene button (SWIRL-50): switch Cloud OBS to [EXTRA_SCENE_UUID]. */
        const val ACTION_SWITCH_SCENE = "com.streamwizard.irl.action.SWITCH_SCENE"
        const val EXTRA_SCENE_UUID = "scene_uuid"

        /** The notification's tap: the app opens on the stream screen while a stream runs (SWIRL-365). */
        const val ACTION_OPEN_LIVE = "com.streamwizard.irl.action.OPEN_LIVE"
        const val CHANNEL_ID = "streaming"
        const val NOTIFICATION_ID = 98
        const val NOTIFICATION_UPDATE_MS = 5_000L

        /** After Stop: how long the service keeps the foreground (and network) for the end call. */
        const val END_GRACE_MS = 30_000L
        const val WAKE_LOCK_TAG = "swirl:stream"
        const val WIFI_LOCK_TAG = "swirl:stream-wifi"
        private const val REQUEST_OPEN = 0
        private const val REQUEST_STOP = 1
        private const val REQUEST_MUTE = 2
        private const val REQUEST_UNMUTE = 3

        /** Scene button i's request code is this + i. */
        internal const val REQUEST_SCENE_BASE = 10

        @SuppressLint("InlinedApi") // only compared and masked; ServiceCompat masks per API level
        private const val LOCATION_TYPE = ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
        @SuppressLint("InlinedApi")
        private const val MIC_TYPE = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    }
}
