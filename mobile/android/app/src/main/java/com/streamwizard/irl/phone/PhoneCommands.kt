package com.streamwizard.irl.phone

import android.util.Log
import com.streamwizard.irl.chat.WsSubscriber
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch

/**
 * What the streamer's workflows ask this phone: listens while [listen] (the live view shows or the
 * stream runs, and someone is signed in) and does each command once. [scope] is main-thread confined.
 */
class PhoneCommands(
    private val subscriber: () -> WsSubscriber?,
    listen: Flow<Boolean>,
    private val photo: StreamPhoto,
    /** Everything but the photo ([PhoneActions]). */
    private val act: (PhoneCommand.Action) -> Unit,
    private val scope: CoroutineScope,
) {
    private val done = ArrayDeque<String>()
    private var commands: Job? = null

    init {
        scope.launch {
            listen.collect { on ->
                val s = subscriber()
                if (on && s != null && commands == null) commands = scope.launch { s.feed.phone.collect(::onCommand) }
                s?.setPhone(on)
            }
        }
    }

    private fun onCommand(command: PhoneCommand) {
        // The engine sends a step again after a restart.
        if (command.id in done) return
        done.addLast(command.id)
        if (done.size > REMEMBERED) done.removeFirst()
        when (command) {
            is PhoneCommand.Photo -> scope.launch { photo.take(command) }
            // One that goes wrong must not end the listening.
            is PhoneCommand.Action -> runCatching { act(command) }.onFailure { Log.w("SwirlPhone", "${command.javaClass.simpleName} failed", it) }
        }
    }

    private companion object {
        const val REMEMBERED = 100
    }
}
