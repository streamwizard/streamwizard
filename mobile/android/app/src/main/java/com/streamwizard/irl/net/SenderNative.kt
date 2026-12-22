package com.streamwizard.irl.net

import android.util.Log
import com.streamwizard.irl.media.EncodedFrame
import com.streamwizard.irl.media.VideoEncoderControl
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext

/**
 * The [NativeSender] calls behind an interface, so [ProtocolUplink] and [ProtocolSink] run on the
 * JVM with a fake. [JniSenderNative] is the real one.
 */
interface SenderNative {
    fun create(
        sessionIdHex: String,
        secret: ByteArray,
        host: String,
        port: Int,
        latencyMs: Int,
        startBitrateKbps: Int,
        minBitrateKbps: Int,
        maxBitrateKbps: Int,
        callbacks: NativeSender.Callbacks,
    ): Long

    /**
     * [create] with the first link named (SWIRL-35, `nativeCreateLinked`); [power] are the power
     * test switches (SWIRL-476), default the normal behaviour.
     */
    fun createLinked(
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
        power: NativeSender.PowerSwitches = NativeSender.PowerSwitches(),
    ): Long

    fun sendFrame(handle: Long, frameType: Int, captureTsUs: Long, data: ByteBuffer, offset: Int, length: Int): Boolean

    fun stats(handle: Long): LongArray

    fun destroy(handle: Long)

    /** Session end to the ingest (SWIRL-137, `nativeEnd`); never blocks. */
    fun end(handle: Long): Boolean

    /** No session end on destroy (SWIRL-137, `nativeSkipEnd`): a session switch. */
    fun skipEnd(handle: Long)

    /** "Back to normal delay" to the ingest (SWIRL-391, `nativeResetLatency`); never blocks. */
    fun resetLatency(handle: Long): Boolean

    /** The privacy scene to the ingest, null: off (SWIRL-441, `nativeSetPrivacy`); never blocks. */
    fun setPrivacy(handle: Long, sceneUuid: String?): Boolean

    /** Debug (SWIRL-493): the bad-connection test, [NetTest.wire]; never blocks. Release: does nothing. */
    fun setNetTest(handle: Long, value: Int): Boolean = false

    /** A [LinkResult] code (SWIRL-35). */
    fun addLink(handle: Long, linkId: Int, linkKind: Int, networkHandle: Long, host: String?, port: Int): Int

    fun removeLink(handle: Long, linkId: Int): Boolean

    fun rebindLink(handle: Long, linkId: Int, networkHandle: Long): Boolean

    fun linkStats(handle: Long): LongArray

    /** Manual link shares (SWIRL-212, `nativeSetLinkShares`); empty arrays = the automatic split. */
    fun setLinkShares(handle: Long, linkIds: IntArray, shares: IntArray): Boolean

    /** Per-link limits (SWIRL-37, `nativeSetLinkLimits`); empty arrays = none. */
    fun setLinkLimits(handle: Long, linkIds: IntArray, limits: IntArray, whenAlone: Int): Boolean
}

/** [SenderNative] over JNI; the first call loads `libphone_ffi.so`. */
object JniSenderNative : SenderNative {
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
    ): Long = NativeSender.nativeCreate(
        sessionIdHex, secret, host, port, latencyMs, startBitrateKbps, minBitrateKbps, maxBitrateKbps, callbacks,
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
    ): Long = NativeSender.nativeCreateLinked(
        sessionIdHex, secret, host, port, latencyMs, startBitrateKbps, minBitrateKbps, maxBitrateKbps,
        linkId, linkKind, networkHandle, power.linkProbeIntervalMs, power.audioCopies, power.wakeQuantumUs,
        power.standbySilent, callbacks,
    )

    override fun addLink(handle: Long, linkId: Int, linkKind: Int, networkHandle: Long, host: String?, port: Int): Int =
        NativeSender.nativeAddLink(handle, linkId, linkKind, networkHandle, host, port)

    override fun removeLink(handle: Long, linkId: Int): Boolean = NativeSender.nativeRemoveLink(handle, linkId)

    override fun rebindLink(handle: Long, linkId: Int, networkHandle: Long): Boolean =
        NativeSender.nativeRebindLink(handle, linkId, networkHandle)

    override fun linkStats(handle: Long): LongArray = NativeSender.nativeLinkStats(handle)

    override fun setLinkShares(handle: Long, linkIds: IntArray, shares: IntArray): Boolean =
        NativeSender.nativeSetLinkShares(handle, linkIds, shares)

    override fun setLinkLimits(handle: Long, linkIds: IntArray, limits: IntArray, whenAlone: Int): Boolean =
        NativeSender.nativeSetLinkLimits(handle, linkIds, limits, whenAlone)

    override fun sendFrame(handle: Long, frameType: Int, captureTsUs: Long, data: ByteBuffer, offset: Int, length: Int): Boolean =
        NativeSender.nativeSendFrame(handle, frameType, captureTsUs, data, offset, length)

    override fun stats(handle: Long): LongArray = NativeSender.nativeStats(handle)

    override fun destroy(handle: Long) = NativeSender.nativeDestroy(handle)

    override fun end(handle: Long): Boolean = NativeSender.nativeEnd(handle)

    override fun skipEnd(handle: Long) = NativeSender.nativeSkipEnd(handle)

    override fun resetLatency(handle: Long): Boolean = NativeSender.nativeResetLatency(handle)

    override fun setPrivacy(handle: Long, sceneUuid: String?): Boolean = NativeSender.nativeSetPrivacy(handle, sceneUuid)

    override fun setNetTest(handle: Long, value: Int): Boolean = NetTestNative.set(handle, value)
}
