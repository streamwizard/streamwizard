package com.streamwizard.irl.net

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Echoes sent to each region (SWIRL-314, §4.4). */
const val REGION_PINGS = 3

/** Answers a region needs to compete: one lucky answer says little. */
const val REGION_MIN_ANSWERS = 2

/** The whole Auto choice (network, resolve, pings) ends by then; later answers do not count. */
const val AUTO_DEADLINE_MS = 1_500L

/** The ingest's region ping echo to one region's ping target. */
fun interface RegionPinger {
    /** The round trips (µs) of the [REGION_PINGS] echoes [target] answered; empty when none, or the host did not resolve. */
    suspend fun rtts(target: IngestEndpoint): List<Long>
}

/** Where the pings go out: the host is resolved and the sockets made on one network. */
interface PingNetwork {
    /** Blocking. */
    fun resolve(host: String): InetAddress

    fun socket(): DatagramSocket

    companion object {
        /** The default network: unbound sockets. */
        val DEFAULT = object : PingNetwork {
            override fun resolve(host: String): InetAddress = InetAddress.getByName(host)

            override fun socket() = DatagramSocket()
        }
    }
}

/**
 * Auto's region (SWIRL-314): every region's ping target is pinged at once, and the region whose
 * answered echoes (at least [REGION_MIN_ANSWERS]) have the lowest median wins. Whatever has not
 * answered by [deadlineMs] does not count and is cancelled. Null when no region qualifies, or with
 * fewer than two ping targets (no choice; an ingest without the echo would cost the deadline).
 * Ties go to the server's order.
 */
suspend fun fastestRegion(regions: List<IngestRegion>, pinger: RegionPinger, deadlineMs: Long = AUTO_DEADLINE_MS): String? {
    val targets = regions.mapNotNull { r -> r.ping?.let { r.id to it } }
    if (targets.size < 2) return null
    val medians = ConcurrentHashMap<String, Long>()
    withTimeoutOrNull(deadlineMs) {
        for ((id, target) in targets) launch { median(pinger.rtts(target))?.let { medians[id] = it } }
    }
    return targets.mapNotNull { (id, _) -> medians[id]?.let { id to it } }.minByOrNull { it.second }?.first
}

private fun median(rtts: List<Long>): Long? = if (rtts.size < REGION_MIN_ANSWERS) null else rtts.sorted()[(rtts.size - 1) / 2]

/**
 * The echo over UDP on [network] (the stream's first link, else the default network): the host is
 * resolved once, then [REGION_PINGS] requests (`0xFF "SWLPING"` + nonce) go out at once, each on its
 * own socket, and each counts its first reply (`0xFF "SWLPONG"` + the same nonce) within [timeoutMs].
 * Cancellation (the deadline, Stop) returns at once: a pending resolve is left to finish alone, a
 * blocked receive ends by closing its socket.
 */
class UdpEchoPinger(
    private val timeoutMs: Int = 1000,
    private val network: suspend () -> PingNetwork = { PingNetwork.DEFAULT },
) : RegionPinger {
    override suspend fun rtts(target: IngestEndpoint): List<Long> = withContext(Dispatchers.IO) {
        val net = network()
        val addr = orNull { InetSocketAddress(detached { net.resolve(target.host) }, target.port) } ?: return@withContext emptyList()
        List(REGION_PINGS) { async { orNull { ping(net, addr) } } }.awaitAll().filterNotNull()
    }

    private suspend fun ping(net: PingNetwork, addr: InetSocketAddress): Long? {
        val socket = net.socket()
        return try {
            detached { exchange(socket, addr) }
        } finally {
            socket.close()
        }
    }

    private fun exchange(socket: DatagramSocket, addr: InetSocketAddress): Long? {
        socket.connect(addr)
        val nonce = ByteArray(8).also { random.nextBytes(it) }
        val request = REQUEST + nonce
        val expected = REPLY + nonce
        val buf = ByteArray(64)
        val start = System.nanoTime()
        val deadline = start + timeoutMs * 1_000_000L
        socket.send(DatagramPacket(request, request.size))
        var rtt: Long? = null
        while (rtt == null) {
            val leftMs = (deadline - System.nanoTime()) / 1_000_000
            if (leftMs <= 0) break
            socket.soTimeout = leftMs.toInt()
            val packet = DatagramPacket(buf, buf.size)
            socket.receive(packet) // SocketTimeoutException at the deadline: lost
            if (packet.length == expected.size && buf.copyOf(expected.size).contentEquals(expected)) {
                rtt = (System.nanoTime() - start) / 1_000
            }
        }
        return rtt
    }

    companion object {
        /** `0xFF "SWLPING"`, the request's first 8 bytes. */
        val REQUEST = byteArrayOf(0xFF.toByte()) + "SWLPING".toByteArray(Charsets.US_ASCII)

        /** `0xFF "SWLPONG"`, the reply's first 8 bytes. */
        val REPLY = byteArrayOf(0xFF.toByte()) + "SWLPONG".toByteArray(Charsets.US_ASCII)
        private val random = SecureRandom()
    }
}

/** Blocking [block] on an IO thread, awaited cancellably: a cancelled caller returns at once and the thread ends alone. */
private suspend fun <T> detached(block: () -> T): T {
    val result = CompletableDeferred<T>()
    Dispatchers.IO.asExecutor().execute { runCatching(block).fold(result::complete, result::completeExceptionally) }
    return result.await()
}

/** [block]'s value, or null when it fails with anything but cancellation. */
private suspend fun <T> orNull(block: suspend () -> T?): T? = try {
    block()
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    null
}
