package com.streamwizard.irl.media

/** The last [capacity] timestamps, for checking that encoder output carries sensor timestamps. */
class TimestampRing(private val capacity: Int) {
    private val values = LongArray(capacity)
    private var count = 0
    private var next = 0

    @Synchronized
    fun add(value: Long) {
        values[next] = value
        next = (next + 1) % capacity
        if (count < capacity) count++
    }

    @Synchronized
    operator fun contains(value: Long): Boolean {
        for (i in 0 until count) if (values[i] == value) return true
        return false
    }

    /** Distance to the closest stored timestamp; null while empty. */
    @Synchronized
    fun nearestDistance(value: Long): Long? =
        (0 until count).minOfOrNull { kotlin.math.abs(values[it] - value) }
}

/**
 * Counts how many encoded frames carry exactly a camera sensor timestamp (after undoing the
 * clock mapping). On a correct pipeline every frame matches: the encoder's presentation time is
 * the sensor timestamp of the surface frame.
 */
class SensorTimestampCheck(
    private val sensor: TimestampRing,
    /** Added to a sensor timestamp to get the capture clock: 0 when the sensor is on BOOTTIME. */
    private val sensorToCaptureUs: () -> Long,
) : EncodedFrameSink {
    @Volatile var checked = 0L
        private set

    @Volatile var matched = 0L
        private set

    override fun onFrame(frame: EncodedFrame) {
        if (!frame.type.isPicture) return
        checked++
        if (frame.captureTsUs - sensorToCaptureUs() in sensor) matched++
    }
}
