package com.streamwizard.irl.chat

import com.streamwizard.irl.phone.PHONE_CHANNEL
import com.streamwizard.irl.switcher.SWITCHER_STATUS_CHANNEL
import kotlinx.coroutines.flow.Flow

/**
 * The app's ws-server subscriber socket for the chat (SWIRL-64) and the auto switcher's status
 * (SWIRL-491) and what workflows ask the phone: open while one of them wants it, else no socket at all. With the chat switch off no chat
 * channel is ever asked for ("no chat socket, no data"), also while the switcher's is. Cloud OBS
 * scene events have their own socket (SWIRL-431, `obs.ObsSocket`).
 * One [feed] across reconnects. Main thread only, like [ChatSocket]. [later] runs a change of
 * channels after the current main-thread work, so the chat and the switcher switched on in one
 * frame (the live view opening) start one socket, not a socket and a restart.
 */
class WsSubscriber(
    private val later: (() -> Unit) -> Unit = { it() },
    private val socketFor: (channels: List<String>, feed: ChatFeed) -> ChatSocket?,
) {
    val feed = ChatFeed()
    private var chatOn = false
    private var switcherOn = false
    private var phoneOn = false
    private var channels = emptyList<String>()
    private var socket: ChatSocket? = null
    private var updateDue = false

    /** The live view shows with the chat switch on. */
    fun setChat(on: Boolean) {
        chatOn = on
        updateLater()
    }

    /** The live view shows with the auto switcher on (SWIRL-491). */
    fun setSwitcher(on: Boolean) {
        switcherOn = on
        updateLater()
    }

    /** The live view shows or the stream runs: workflows can ask this phone something. */
    fun setPhone(on: Boolean) {
        phoneOn = on
        updateLater()
    }

    /** Sign-out: closed, and the lines gone. */
    fun stopAndClear() {
        chatOn = false
        switcherOn = false
        phoneOn = false
        update()
        feed.clear()
    }

    /** The chat switched off: the chat channels go, and the lines, so they never come back later. */
    suspend fun clearWhenOff(on: Flow<Boolean>) = on.collect {
        if (!it) {
            setChat(false)
            // After the socket stopped ([later] runs after the update it queued): no line on its way lands after the clear.
            later { if (!chatOn) feed.clear() }
        }
    }

    private fun updateLater() {
        if (updateDue) return
        updateDue = true
        later {
            updateDue = false
            update()
        }
    }

    private fun update() {
        val want = (if (chatOn) CHAT_CHANNELS else emptyList()) + listOfNotNull(SWITCHER_STATUS_CHANNEL.takeIf { switcherOn }, PHONE_CHANNEL.takeIf { phoneOn })
        if (want == channels) return
        socket?.stop()
        channels = want
        socket = if (want.isEmpty()) null else socketFor(want, feed)?.also { it.start() }
    }
}
