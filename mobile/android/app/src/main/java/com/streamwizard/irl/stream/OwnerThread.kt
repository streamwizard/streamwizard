package com.streamwizard.irl.stream

import android.os.Looper
import com.streamwizard.irl.BuildConfig
import kotlin.properties.ReadWriteProperty
import kotlin.reflect.KProperty

/**
 * The one thread that may change a piece of stream state. A change from another thread stops a
 * debug build on the spot, where the mistake is; a release build doesn't look.
 */
class OwnerThread(
    private val name: String,
    private val enabled: Boolean = BuildConfig.DEBUG,
    private val isCurrent: () -> Boolean,
) {
    fun check() {
        if (enabled) check(isCurrent()) { "Only the $name may change this, not ${Thread.currentThread().name}" }
    }

    /** A field only this thread may change: `var x by owner.field(0)`. Reading it is not checked. */
    fun <T> field(initial: T): ReadWriteProperty<Any?, T> = object : ReadWriteProperty<Any?, T> {
        @Volatile private var value = initial

        override fun getValue(thisRef: Any?, property: KProperty<*>): T = value

        override fun setValue(thisRef: Any?, property: KProperty<*>, value: T) {
            check()
            this.value = value
        }
    }

    companion object {
        fun main() = OwnerThread("main thread") { Looper.getMainLooper().isCurrentThread }

        /** The thread that calls this. */
        fun current(): OwnerThread {
            val owner = Thread.currentThread()
            return OwnerThread(owner.name) { Thread.currentThread() === owner }
        }
    }
}
