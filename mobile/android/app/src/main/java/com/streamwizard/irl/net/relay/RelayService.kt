package com.streamwizard.irl.net.relay

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.p2p.WifiP2pManager
import android.net.wifi.p2p.nsd.WifiP2pDnsSdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.telephony.TelephonyManager
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.MainActivity
import com.streamwizard.irl.R
import java.io.IOException
import java.net.DatagramSocket
import java.net.InetAddress
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the relay mode screen shows. */
data class RelayModeState(
    val running: Boolean = false,
    /** The Wi-Fi Direct group is up and advertised: a camera phone can find this one. */
    val ready: Boolean = false,
    /** What went wrong, or null. */
    val message: String? = null,
    val host: RelayHostState = RelayHostState(),
    /** Debug builds only: the upstream is Wi-Fi, not mobile data (a phone 2 without a SIM). */
    val wifiUpstream: Boolean = false,
)

/**
 * The relay's upstream transport: mobile data, or Wi-Fi when a debug build asks for it. A
 * ConnectivityManager request never returns the Wi-Fi Direct group (it is no Android Network), so
 * the upstream is never the link to the camera phone.
 */
internal fun upstreamTransport(wifiAsked: Boolean, debugBuild: Boolean): Int =
    if (wifiAsked && debugBuild) NetworkCapabilities.TRANSPORT_WIFI else NetworkCapabilities.TRANSPORT_CELLULAR

/**
 * Relay mode (SWIRL-72): this phone forwards a camera phone's stream over its own mobile data.
 * A foreground service (type connectedDevice) so it keeps going with the screen off: it requests
 * cellular, creates a Wi-Fi Direct group (this phone is the owner), advertises [RelayFinder.SERVICE_TYPE]
 * with the data port, and runs a [RelayHost] on the group owner's address. Holds a partial wake lock
 * while running. Never sees a key: it forwards encrypted datagrams unchanged.
 */
class RelayService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val main = Handler(Looper.getMainLooper())
    private var manager: WifiP2pManager? = null
    private var channel: WifiP2pManager.Channel? = null
    private var receiver: BroadcastReceiver? = null
    private var cellCallback: ConnectivityManager.NetworkCallback? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var host: RelayHost? = null
    private var hostJob: Job? = null

    @Volatile private var cellular: Network? = null

    /** A VPN without bypass refuses sockets bound to [cellular] (EPERM): nothing could be forwarded. */
    @Volatile private var blocked = false

    // Main thread.
    /** A remove + create of the group runs: its own "group gone" broadcasts are no loss. */
    private var creating = false

    /** The last createGroup failed: its message is the one shown, and Wi-Fi Direct coming back retries. */
    private var groupFailed = false
    private var discovering = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val ch = NotificationChannelCompat.Builder(CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_LOW).setName("Relay mode").setShowBadge(false).build()
        NotificationManagerCompat.from(this).createNotificationChannel(ch)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        val transport = upstreamTransport(intent?.getBooleanExtra(EXTRA_WIFI_UPSTREAM, false) == true, BuildConfig.DEBUG)
        // A second start while running keeps the running mode (its extra is ignored below).
        val wifi = if (_state.value.running) _state.value.wifiUpstream else transport == NetworkCapabilities.TRANSPORT_WIFI
        // Every startForegroundService needs its startForeground, also when already running.
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(wifi), foregroundType())
        } catch (e: RuntimeException) {
            // Not allowed now (background start) or a missing permission.
            Log.w(TAG, "relay foreground refused: ${e.javaClass.simpleName}")
            _state.value = RelayModeState(message = "Android did not allow relay mode.")
            stopSelf()
            return START_NOT_STICKY
        }
        if (_state.value.running) return START_NOT_STICKY
        _state.value = RelayModeState(running = true, wifiUpstream = wifi)
        acquireWakeLock()
        requestCellular(transport)
        startGroup()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        stopHost()
        receiver?.let { runCatching { unregisterReceiver(it) } }
        val ch = channel
        val m = manager
        if (m != null && ch != null) {
            m.clearLocalServices(ch, null)
            m.removeGroup(ch, object : WifiP2pManager.ActionListener {
                override fun onSuccess() = RelayFinder.closeChannel(ch)

                override fun onFailure(reason: Int) = RelayFinder.closeChannel(ch)
            })
        }
        cellCallback?.let { runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } }
        wakeLock?.takeIf { it.isHeld }?.release()
        scope.cancel()
        _state.update { RelayModeState(message = it.message) }
        super.onDestroy()
    }

    private fun requestCellular(transport: Int) {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return fail("No connectivity service.")
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                // shortcut: probed when the network comes, not when a VPN starts later; RelayHost then names it.
                blocked = !canBind(network)
                cellular = network
                if (BuildConfig.DEBUG) Log.d(TAG, "relay upstream network available (${if (_state.value.wifiUpstream) "Wi-Fi" else "cellular"}${if (blocked) ", blocked by a VPN" else ""})")
                // A blocked upstream reports "mobile data off" to the camera (no dead link there) and says why here.
                _state.update { it.copy(message = if (blocked) RelayHost.PROBLEM_VPN else it.message.takeIf { m -> m != RelayHost.PROBLEM_VPN }) }
                host?.cellularChanged()
            }

            override fun onLost(network: Network) {
                if (BuildConfig.DEBUG) Log.d(TAG, "relay upstream network lost")
                if (cellular == network) {
                    cellular = null
                    blocked = false
                }
                host?.cellularChanged()
            }
        }
        val request = NetworkRequest.Builder()
            .addTransportType(transport)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        try {
            cm.requestNetwork(request, cb)
            cellCallback = cb
        } catch (e: RuntimeException) {
            fail("Mobile data could not be requested.")
        }
    }

    @SuppressLint("MissingPermission") // RelayFinder.granted is checked by the screen before it starts the service
    private fun startGroup() {
        val m = getSystemService(WifiP2pManager::class.java) ?: return fail("This phone has no Wi-Fi Direct.")
        if (!RelayFinder.granted(this)) return fail("Allow nearby devices first.")
        if (RelayFinder.locationOff(this)) return fail(RelayFinder.LOCATION_OFF)
        val ch = m.initialize(this, Looper.getMainLooper(), null)
        manager = m
        channel = ch
        watchGroup(m, ch)
        createGroup(m, ch)
    }

    /** A new group with this phone as owner; a group left over would make createGroup fail, so it goes first. */
    @SuppressLint("MissingPermission")
    private fun createGroup(m: WifiP2pManager, ch: WifiP2pManager.Channel) {
        creating = true
        m.removeGroup(ch, object : WifiP2pManager.ActionListener {
            override fun onSuccess() = create()
            override fun onFailure(reason: Int) = create()

            fun create() = m.createGroup(ch, object : WifiP2pManager.ActionListener {
                override fun onSuccess() {
                    creating = false
                    // Clears only the group's own error; a mobile data error stays.
                    if (groupFailed) _state.update { it.copy(message = null) }
                    groupFailed = false
                    advertise(m, ch)
                }

                override fun onFailure(reason: Int) {
                    creating = false
                    groupFailed = true
                    fail("Wi-Fi Direct group failed ($reason). Is Wi-Fi on?")
                }
            })
        })
    }

    @SuppressLint("MissingPermission")
    private fun advertise(m: WifiP2pManager, ch: WifiP2pManager.Channel) {
        val info = WifiP2pDnsSdServiceInfo.newInstance(INSTANCE, RelayFinder.SERVICE_TYPE, mapOf(RelayFinder.TXT_PORT to "${RelayClient.DATA_PORT}"))
        m.clearLocalServices(ch, null)
        m.addLocalService(ch, info, null)
        if (discovering) return
        discovering = true
        keepDiscoverable(m, ch)
    }

    /** A phone answers service discovery only while it discovers itself; Android ends that after ~2 min. */
    @SuppressLint("MissingPermission")
    private fun keepDiscoverable(m: WifiP2pManager, ch: WifiP2pManager.Channel) {
        if (!_state.value.running) return
        if (!_state.value.host.cameraConnected) m.discoverPeers(ch, null)
        main.postDelayed({ keepDiscoverable(m, ch) }, DISCOVER_EVERY_MS)
    }

    private fun watchGroup(m: WifiP2pManager, ch: WifiP2pManager.Channel) {
        val r = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action == WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION) {
                    val on = intent.getIntExtra(WifiP2pManager.EXTRA_WIFI_STATE, 0) == WifiP2pManager.WIFI_P2P_STATE_ENABLED
                    if (on && groupFailed && host == null && !creating && _state.value.running) createGroup(m, ch)
                    return
                }
                m.requestConnectionInfo(ch) { info ->
                    val go = info?.groupOwnerAddress
                    if (info?.groupFormed == true && info.isGroupOwner && go != null) {
                        startHost(go)
                    } else if (host != null && !creating && _state.value.running) {
                        // The group went away (Wi-Fi off, group removed): no host on a dead address; a new group.
                        stopHost()
                        _state.update { it.copy(ready = false, host = RelayHostState()) }
                        createGroup(m, ch)
                    }
                }
            }
        }
        ContextCompat.registerReceiver(this, r, IntentFilter(WifiP2pManager.WIFI_P2P_CONNECTION_CHANGED_ACTION).apply { addAction(WifiP2pManager.WIFI_P2P_STATE_CHANGED_ACTION) }, ContextCompat.RECEIVER_NOT_EXPORTED)
        receiver = r
    }

    private fun startHost(address: InetAddress) {
        if (host != null || !_state.value.running) return
        val h = try {
            RelayHost(
                address, RelayClient.DATA_PORT,
                resolve = { name -> cellular?.getByName(name) },
                upstreamSocket = ::cellularSocket,
                cellular = ::cellularInfo,
                log = if (BuildConfig.DEBUG) { line -> Log.d(TAG, line) } else { _ -> },
            )
        } catch (e: IOException) {
            return fail("Relay port is busy.")
        }
        host = h
        h.start()
        _state.update { it.copy(ready = true) }
        hostJob = scope.launch { h.state.collect { s -> _state.update { it.copy(host = s) } } }
    }

    private fun stopHost() {
        hostJob?.cancel()
        host?.stop()
        host = null
    }

    /** A socket on the cellular network; throws when there is none (the host then forwards nothing). */
    private fun cellularSocket(): DatagramSocket {
        val net = cellular ?: throw IOException("no cellular network")
        val s = DatagramSocket()
        try {
            net.bindSocket(s)
        } catch (e: IOException) {
            s.close()
            throw e
        }
        return s
    }

    /** False when a socket bound to [network] is refused with EPERM (a VPN without bypass); other errors are retried by the host. */
    private fun canBind(network: Network): Boolean = try {
        DatagramSocket().use { network.bindSocket(it) }
        true
    } catch (e: IOException) {
        !RelayHost.isEperm(e)
    }

    private fun cellularInfo(): CellularInfo {
        val tm = getSystemService(TelephonyManager::class.java)
        val signal = if (Build.VERSION.SDK_INT >= 28) runCatching { tm?.signalStrength?.level }.getOrNull() else null
        // Wi-Fi upstream (debug): no carrier to report; the camera's relay row then reads "Wi-Fi (debug)".
        if (_state.value.wifiUpstream) return CellularInfo(up = cellular != null && !blocked, carrier = "Wi-Fi (debug)", signal = null)
        return CellularInfo(up = cellular != null && !blocked, carrier = tm?.networkOperatorName.orEmpty(), signal = signal)
    }

    private fun acquireWakeLock() {
        wakeLock = getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "swirl:relay")?.apply {
            setReferenceCounted(false)
            acquire()
        }
    }

    private fun fail(message: String) {
        Log.w(TAG, message)
        _state.update { it.copy(message = message) }
    }

    @SuppressLint("InlinedApi")
    private fun foregroundType(): Int = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0

    private fun notification(wifi: Boolean) = NotificationCompat.Builder(this, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_stat_streaming)
        .setContentTitle("Relay mode on")
        .setContentText(if (wifi) "Forwarding a camera phone over Wi-Fi (debug)." else "Forwarding a camera phone over mobile data.")
        .setOngoing(true)
        .setSilent(true)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
        .addAction(0, "Stop", PendingIntent.getService(this, 1, Intent(this, RelayService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE))
        .build()

    companion object {
        private const val TAG = "SwirlRelay"
        private const val CHANNEL_ID = "relay"
        private const val NOTIFICATION_ID = 72
        private const val ACTION_STOP = "com.streamwizard.irl.relay.STOP"
        private const val EXTRA_WIFI_UPSTREAM = "wifi_upstream"
        private const val INSTANCE = "StreamWizard relay"
        private const val DISCOVER_EVERY_MS = 60_000L

        private val _state = MutableStateFlow(RelayModeState())

        /** Process-wide: the relay mode screen watches it. */
        val state: StateFlow<RelayModeState> = _state.asStateFlow()

        /** From the relay mode screen (app in front: the foreground start is allowed). */
        /** The debug Wi-Fi upstream switch's last choice, so the screen shows it again (process lifetime). */
        var lastWifiUpstream = false
            private set

        fun start(context: Context, wifiUpstream: Boolean = false) {
            lastWifiUpstream = wifiUpstream
            _state.update { it.copy(message = null) }
            ContextCompat.startForegroundService(context, Intent(context, RelayService::class.java).putExtra(EXTRA_WIFI_UPSTREAM, wifiUpstream))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, RelayService::class.java))
        }
    }
}
