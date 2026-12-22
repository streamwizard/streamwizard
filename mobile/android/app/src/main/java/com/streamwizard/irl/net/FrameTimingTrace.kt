package com.streamwizard.irl.net

import android.content.Context
import android.util.Log
import java.io.File

/**
 * Debug switch for the native sender's per-frame timing trace (SWIRL-194, `crates/sender`
 * `frame_trace`): senders created while it is on write one `frames-<session>-<ms>.jsonl` each into
 * the app-private `files/frame-traces` (never external storage). Frame types, timestamps and
 * sizes only: no media bytes, no secret. Off by default and not saved: a new process starts with
 * it off. The native side logs each file's path once (logcat tag `swl-native`); pull them with
 * `adb exec-out run-as com.streamwizard.irl cat files/frame-traces/<name> > <name>`.
 */
object FrameTimingTrace {
    const val DIR_NAME = "frame-traces"
    private const val TAG = "FrameTimingTrace"

    /** The directory while it is on (for a screen opened again), else null. */
    @Volatile
    var currentDir: String? = null
        private set

    fun dir(context: Context): File = File(context.filesDir, DIR_NAME)

    /** Turns it on or off for the senders created from now on; returns the directory when on. */
    fun set(context: Context, on: Boolean): String? {
        val path = if (on) dir(context).absolutePath else null
        NativeSender.nativeSetFrameTraceDir(path)
        currentDir = path
        Log.i(TAG, if (path != null) "frame timing trace on for the next stream: $path" else "frame timing trace off")
        return path
    }
}
