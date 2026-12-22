package com.streamwizard.irl.net

/** Release builds: no bad-connection test (SWIRL-493), no JNI call for it. Debug: `src/debug`. */
internal object NetTestNative {
    fun set(handle: Long, value: Int): Boolean = false
}
