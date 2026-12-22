package com.streamwizard.irl.net

/**
 * Debug builds only (SWIRL-493): the bad-connection test's JNI call. Release has a stub without
 * it (`src/release`). The library is loaded by [NativeSender] before any sender handle exists.
 */
internal object NetTestNative {
    fun set(handle: Long, value: Int): Boolean = nativeSetNetTest(handle, value)

    /** [NetTest.wire] to the sender `handle`; false for an unknown handle or a stopped sender. */
    @JvmStatic private external fun nativeSetNetTest(handle: Long, value: Int): Boolean
}
