package com.streamwizard.irl.ui.screens.settings

import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow

/** A one-shot note for the Settings snackbar (SWIRL-370); [action] runs when [actionLabel] is tapped. */
class SettingsMessage(val text: String, val actionLabel: String? = null, val action: (() -> Unit)? = null)

/** The Settings snackbar's queue: the view model, the overlay editor and the screen post here, the screen shows them. */
class SettingsMessages {
    private val channel = Channel<SettingsMessage>(Channel.BUFFERED)
    val flow: Flow<SettingsMessage> = channel.receiveAsFlow()

    fun show(text: String, actionLabel: String? = null, action: (() -> Unit)? = null) {
        channel.trySend(SettingsMessage(text, actionLabel, action))
    }
}
