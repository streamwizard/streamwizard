package com.streamwizard.irl.media.audio

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.ShortBuffer

/**
 * One preallocated PCM buffer: up to [capacityFrames] frames of 16-bit PCM in [data] (direct,
 * native order), with the frame count and capture timestamp of its first sample once filled.
 * Owned by one thread at a time; [PcmHandoff] passes it between them.
 */
class PcmChunk(val capacityFrames: Int, val channels: Int) {
    val bytesPerFrame: Int = channels * 2
    val capacityBytes: Int = capacityFrames * bytesPerFrame
    val data: ByteBuffer = ByteBuffer.allocateDirect(capacityBytes).order(ByteOrder.nativeOrder())

    /** A 16-bit view of [data], made once (for the level meter). */
    val shorts: ShortBuffer = data.duplicate().order(ByteOrder.nativeOrder()).asShortBuffer()

    var frames: Int = 0
    var captureTsUs: Long = 0
}

/**
 * Hands PCM from the capture thread to the encoder thread without blocking the capture thread and
 * without allocating (architecture §3.4, audio).
 *
 * A fixed pool of [chunks] [PcmChunk]s moves between three places: free, queued (filled and
 * stamped, oldest first) and held by one of the threads.
 *
 * - The capture thread [acquire]s a chunk to read into. If none is free (the encoder has fallen
 *   behind by the whole pool), the **oldest queued** chunk is dropped and reused: counted in
 *   [droppedChunks] / [droppedFrames]. Its samples are lost, but every chunk keeps its own capture
 *   timestamp, so the encoded stream simply has a hole there.
 * - It [publish]es a filled chunk ([onPublish] wakes the encoder); the encoder thread [take]s it
 *   and [recycle]s it when it is done.
 *
 * Thread-safe: one capture thread, one encoder thread. The capture thread only ever takes the
 * lock briefly; it never waits for the encoder.
 */
class PcmHandoff(val chunks: Int, chunkFrames: Int, channels: Int) {
    init {
        require(chunks >= 3) { "need at least 3 chunks" }
    }

    private val lock = Any()
    private val free = arrayOfNulls<PcmChunk>(chunks)
    private var freeCount = 0
    private val queue = arrayOfNulls<PcmChunk>(chunks)
    private var head = 0
    private var size = 0

    var droppedChunks = 0L
        private set
    var droppedFrames = 0L
        private set

    /** Most chunks queued at once. */
    var maxQueued = 0
        private set

    init {
        repeat(chunks) { free[freeCount++] = PcmChunk(chunkFrames, channels) }
    }

    val queued: Int get() = synchronized(lock) { size }

    /**
     * A chunk to fill (capture thread): a free one, else the oldest queued one (dropped), else
     * null when every chunk is held by the threads themselves.
     */
    fun acquire(): PcmChunk? = synchronized(lock) {
        if (freeCount > 0) {
            val c = free[--freeCount]!!
            free[freeCount] = null
            return c
        }
        if (size == 0) return null
        val c = queue[head]!!
        queue[head] = null
        head = (head + 1) % chunks
        size--
        droppedChunks++
        droppedFrames += c.frames
        c
    }

    /** Called after every [publish], outside the lock (SWIRL-480: wakes the encoder looper; must not block). */
    @Volatile var onPublish: Runnable? = null

    /** Queues a filled, stamped chunk for the encoder (capture thread). */
    fun publish(chunk: PcmChunk) {
        synchronized(lock) {
            check(size < chunks) { "queue overflow" }
            queue[(head + size) % chunks] = chunk
            size++
            if (size > maxQueued) maxQueued = size
        }
        onPublish?.run()
    }

    /** The oldest queued chunk, or null (encoder thread; never waits: [onPublish] says when to look). */
    fun take(): PcmChunk? = synchronized(lock) {
        if (size == 0) return null
        val c = queue[head]!!
        queue[head] = null
        head = (head + 1) % chunks
        size--
        c
    }

    /** Returns a chunk to the pool (either thread). */
    fun recycle(chunk: PcmChunk) {
        synchronized(lock) {
            check(freeCount < chunks) { "pool overflow" }
            free[freeCount++] = chunk
        }
    }
}
