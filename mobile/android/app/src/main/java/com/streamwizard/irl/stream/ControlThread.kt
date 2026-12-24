package com.streamwizard.irl.stream

import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future

/** [StreamController]'s control thread: [tasks] runs one task at a time, and [owner] is whatever runs in one. */
internal class ControlThread(private val tasks: ExecutorService) : Executor {
    @Volatile private var running: Thread? = null

    val owner = OwnerThread("control thread") { running === Thread.currentThread() }

    override fun execute(task: Runnable) = tasks.execute { runAsOwner(task) }

    fun submit(task: () -> Unit): Future<*> = tasks.submit(Runnable { runAsOwner(task) })

    private fun runAsOwner(task: Runnable) {
        val before = running
        running = Thread.currentThread()
        try {
            task.run()
        } finally {
            running = before
        }
    }
}
