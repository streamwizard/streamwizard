package com.streamwizard.irl.stream

import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.streamwizard.irl.BuildConfig
import com.streamwizard.irl.R
import com.streamwizard.irl.net.AndroidCarrierReader
import com.streamwizard.irl.net.HotspotAnswerer
import com.streamwizard.irl.net.HotspotPeer
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.NetworkInterface
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Phone 2 of the hotspot relay (SWIRL-43): while its hotspot carries the camera phone, it answers
 * the camera phone's [HotspotPeer] queries with this phone's carrier and bars. A UDP socket on
 * [HotspotPeer.PORT]; only private IPv4 sources it reaches through its hotspot get a reply ([HotspotAnswerer]). Runs until Stop (switch or notification).
 */
class HotspotHelperService : Service() {
    @Volatile private var socket: DatagramSocket? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val channel = NotificationChannelCompat.Builder(CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_LOW)
            .setName("Hotspot helper")
            .setShowBadge(false)
            .build()
        NotificationManagerCompat.from(this).createNotificationChannel(channel)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (socket != null) return START_NOT_STICKY
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), foregroundType())
        } catch (e: RuntimeException) {
            // ForegroundServiceStartNotAllowedException, ForegroundServiceTypeException, SecurityException.
            Log.w(TAG, "hotspot helper could not start (${e.javaClass.simpleName})")
            stopSelf()
            return START_NOT_STICKY
        }
        val s = try {
            DatagramSocket(HotspotPeer.PORT)
        } catch (e: IOException) {
            Log.w(TAG, "hotspot helper port busy (${e.javaClass.simpleName})")
            stopSelf()
            return START_NOT_STICKY
        }
        socket = s
        _running.value = true
        Thread({ serve(s) }, "HotspotHelper").start()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        socket?.close() // ends serve()
        socket = null
        _running.value = false
        super.onDestroy()
    }

    private fun serve(s: DatagramSocket) {
        val answerer = HotspotAnswerer(
            ::ownAddresses, ::routeSource, AndroidCarrierReader(this)::read, SystemClock::elapsedRealtime,
            onDrop = if (BuildConfig.DEBUG) { reason -> Log.d(TAG, "no answer: $reason") } else null,
        )
        if (BuildConfig.DEBUG) Log.d(TAG, "start: own=${ownAddresses()} interfaces=${interfacesForLog()}")
        val buf = ByteArray(HotspotPeer.MAX_PACKET + 1)
        while (!s.isClosed) {
            try {
                val packet = DatagramPacket(buf, buf.size)
                s.receive(packet)
                val reply = answerer.answer(buf, packet.length, packet.address) ?: continue
                s.send(DatagramPacket(reply, reply.size, packet.socketAddress))
                if (BuildConfig.DEBUG) Log.d(TAG, "answered ${packet.address}")
            } catch (e: IOException) {
                if (s.isClosed) return // stopped
                if (BuildConfig.DEBUG) Log.d(TAG, "receive/send failed: $e")
            }
        }
    }

    /**
     * Addresses of every network the app can see (cellular, a joined Wi-Fi, VPN); null when unreadable
     * (answers nobody). A local network (API 35+, maybe the hotspot itself one day) is not own.
     */
    private fun ownAddresses(): Set<InetAddress>? = runCatching {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return null
        @Suppress("DEPRECATION") // allNetworks: the one call that lists every network the app can see
        cm.allNetworks.filterNot { n -> isLocalNetwork(cm, n) }
            .flatMap { n -> cm.getLinkProperties(n)?.linkAddresses.orEmpty().map { it.address } }.toSet()
    }.getOrNull()

    private fun isLocalNetwork(cm: ConnectivityManager, n: Network): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM &&
            cm.getNetworkCapabilities(n)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_LOCAL_NETWORK) == true

    /** The local address a reply to [to] leaves from: the kernel's route choice (UDP connect sends nothing). */
    private fun routeSource(to: InetAddress): InetAddress? = runCatching {
        DatagramSocket().use { it.connect(to, HotspotPeer.PORT); it.localAddress }
    }.getOrNull()

    /** Debug only: what the app sandbox lists, to compare with `ip addr`. */
    private fun interfacesForLog(): String = runCatching {
        NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
            .joinToString { i -> "${i.name}=${i.interfaceAddresses.map { "${it.address.hostAddress}/${it.networkPrefixLength}" }}" }
    }.getOrElse { "failed: $it" }

    private fun foregroundType(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0

    private fun notification() = NotificationCompat.Builder(this, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_stat_streaming)
        .setContentTitle("Hotspot helper on")
        .setContentText("Sharing carrier and signal with the camera phone")
        .setOngoing(true)
        .setSilent(true)
        .setShowWhen(false)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .addAction(
            0, "Stop",
            PendingIntent.getService(this, 0, stopIntent(this), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT),
        )
        .build()

    companion object {
        private const val TAG = "SwirlHotspot"
        private const val CHANNEL_ID = "hotspot_helper"
        private const val NOTIFICATION_ID = 43
        private const val ACTION_STOP = "com.streamwizard.irl.HOTSPOT_HELPER_STOP"

        private val _running = MutableStateFlow(false)

        /** The service answers queries now; the Settings switch shows it. */
        val running: StateFlow<Boolean> = _running.asStateFlow()

        fun start(context: Context) =
            ContextCompat.startForegroundService(context, Intent(context, HotspotHelperService::class.java))

        fun stop(context: Context) {
            context.stopService(Intent(context, HotspotHelperService::class.java))
        }

        private fun stopIntent(context: Context) = Intent(context, HotspotHelperService::class.java).setAction(ACTION_STOP)
    }
}
