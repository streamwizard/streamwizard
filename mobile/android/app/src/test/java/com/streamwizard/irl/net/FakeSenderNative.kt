package com.streamwizard.irl.net

import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CopyOnWriteArrayList

/** A [SenderNative] that behaves like the JNI contract (`crates/phone-ffi/README.md`) without a library. */
class FakeSenderNative : SenderNative {
    data class Created(
        val sessionIdHex: String,
        val secretCopy: ByteArray,
        val host: String,
        val port: Int,
        val latencyMs: Int,
        val startBitrateKbps: Int,
        val minBitrateKbps: Int,
        val maxBitrateKbps: Int,
        val linkId: Int = 0,
        val linkKind: Int = LinkKind.WIFI.wireValue,
        val networkHandle: Long = 0,
        val power: NativeSender.PowerSwitches = NativeSender.PowerSwitches(),
    )

    data class LinkCall(val op: String, val handle: Long, val linkId: Int, val linkKind: Int = 0, val networkHandle: Long = 0, val host: String? = null, val port: Int = 0)

    data class Sent(val handle: Long, val frameType: Int, val captureTsUs: Long, val bytes: ByteArray, val offset: Int, val length: Int, val direct: Boolean)

    val created = CopyOnWriteArrayList<Created>()
    val sent = CopyOnWriteArrayList<Sent>()
    val destroyed = CopyOnWriteArrayList<Long>()
    val ended = CopyOnWriteArrayList<Long>()
    val skippedEnd = CopyOnWriteArrayList<Long>()
    val latencyResets = CopyOnWriteArrayList<Long>()

    /** `nativeSetPrivacy` calls: `(handle, sceneUuid)`. */
    val privacyCalls = CopyOnWriteArrayList<Pair<Long, String?>>()

    /** `nativeSetNetTest` calls: `(handle, value)`. */
    val netTestCalls = CopyOnWriteArrayList<Pair<Long, Int>>()
    val statsCalls = CopyOnWriteArrayList<Long>()
    val linkCalls = CopyOnWriteArrayList<LinkCall>()

    /** `nativeSetLinkShares` calls: `(handle, ids, shares)`. */
    val shareCalls = CopyOnWriteArrayList<Triple<Long, List<Int>, List<Int>>>()

    /** `nativeSetLinkLimits` calls: `(handle, ids, limits, whenAlone)`. */
    data class LimitCall(val handle: Long, val ids: List<Int>, val limits: List<Int>, val whenAlone: Int)

    val limitCalls = CopyOnWriteArrayList<LimitCall>()

    /** What [addLink] returns. */
    @Volatile var addLinkResult = LinkResult.OK
    @Volatile var linkStatsArray: LongArray = LongArray(0)

    @Volatile var callbacks: NativeSender.Callbacks? = null

    /** What [create] throws (after zero-filling the secret, as native does). */
    @Volatile var createError: RuntimeException? = null

    /** Native zero-fills the secret; false simulates a create that never reached native. */
    @Volatile var zeroFillSecret = true

    /** Calls `onState(0)` before [create] returns, as the real sender may. */
    @Volatile var stateBeforeReturn: Int? = null

    /** Blocks [create] until counted down (slow DNS). */
    @Volatile var createGate: CountDownLatch? = null
    val createEntered = CountDownLatch(1)

    @Volatile var acceptFrames = true
    @Volatile var sendError: IllegalArgumentException? = null
    @Volatile var statsArray: LongArray = LongArray(SenderStats.LEN)

    private var nextHandle = 41L

    override fun create(
        sessionIdHex: String,
        secret: ByteArray,
        host: String,
        port: Int,
        latencyMs: Int,
        startBitrateKbps: Int,
        minBitrateKbps: Int,
        maxBitrateKbps: Int,
        callbacks: NativeSender.Callbacks,
    ): Long = createLinked(
        sessionIdHex, secret, host, port, latencyMs, startBitrateKbps, minBitrateKbps, maxBitrateKbps,
        0, LinkKind.WIFI.wireValue, 0, callbacks,
    )

    override fun createLinked(
        sessionIdHex: String,
        secret: ByteArray,
        host: String,
        port: Int,
        latencyMs: Int,
        startBitrateKbps: Int,
        minBitrateKbps: Int,
        maxBitrateKbps: Int,
        linkId: Int,
        linkKind: Int,
        networkHandle: Long,
        callbacks: NativeSender.Callbacks,
        power: NativeSender.PowerSwitches,
    ): Long {
        created += Created(
            sessionIdHex, secret.copyOf(), host, port, latencyMs, startBitrateKbps, minBitrateKbps, maxBitrateKbps,
            linkId, linkKind, networkHandle, power,
        )
        // nativeCreate's own check (crates/phone-ffi parse_bitrate).
        if (!(minBitrateKbps in 1..startBitrateKbps && startBitrateKbps <= maxBitrateKbps)) {
            if (zeroFillSecret) secret.fill(0)
            throw IllegalStateException("bitrate start $startBitrateKbps, min $minBitrateKbps, max $maxBitrateKbps kbit/s")
        }
        if (zeroFillSecret) secret.fill(0)
        createEntered.countDown()
        createGate?.await()
        createError?.let { throw it }
        this.callbacks = callbacks
        stateBeforeReturn?.let(callbacks::onState)
        return ++nextHandle
    }

    override fun sendFrame(handle: Long, frameType: Int, captureTsUs: Long, data: ByteBuffer, offset: Int, length: Int): Boolean {
        sendError?.let { throw it }
        val bytes = ByteArray(length)
        data.duplicate().apply { position(offset) }.get(bytes)
        sent += Sent(handle, frameType, captureTsUs, bytes, offset, length, data.isDirect)
        return acceptFrames && handle !in destroyed
    }

    override fun stats(handle: Long): LongArray {
        statsCalls += handle
        check(handle !in destroyed) { "unknown or destroyed sender handle" }
        return statsArray.copyOf()
    }

    override fun destroy(handle: Long) {
        destroyed += handle
        callbacks?.onState(3)
    }

    override fun end(handle: Long): Boolean {
        ended += handle
        return handle !in destroyed
    }

    override fun skipEnd(handle: Long) {
        skippedEnd += handle
    }

    override fun resetLatency(handle: Long): Boolean {
        latencyResets += handle
        return handle !in destroyed
    }

    override fun setPrivacy(handle: Long, sceneUuid: String?): Boolean {
        privacyCalls += handle to sceneUuid
        return handle !in destroyed
    }

    override fun setNetTest(handle: Long, value: Int): Boolean {
        netTestCalls += handle to value
        return handle !in destroyed
    }

    override fun addLink(handle: Long, linkId: Int, linkKind: Int, networkHandle: Long, host: String?, port: Int): Int {
        linkCalls += LinkCall("add", handle, linkId, linkKind, networkHandle, host, port)
        return if (handle in destroyed) LinkResult.STOPPED else addLinkResult
    }

    override fun removeLink(handle: Long, linkId: Int): Boolean {
        linkCalls += LinkCall("remove", handle, linkId)
        return handle !in destroyed
    }

    override fun rebindLink(handle: Long, linkId: Int, networkHandle: Long): Boolean {
        linkCalls += LinkCall("rebind", handle, linkId, networkHandle = networkHandle)
        return handle !in destroyed
    }

    override fun linkStats(handle: Long): LongArray = linkStatsArray.copyOf()

    override fun setLinkShares(handle: Long, linkIds: IntArray, shares: IntArray): Boolean {
        shareCalls += Triple(handle, linkIds.toList(), shares.toList())
        return handle !in destroyed && linkIds.size == shares.size
    }

    override fun setLinkLimits(handle: Long, linkIds: IntArray, limits: IntArray, whenAlone: Int): Boolean {
        limitCalls += LimitCall(handle, linkIds.toList(), limits.toList(), whenAlone)
        return handle !in destroyed && linkIds.size == limits.size
    }
}
