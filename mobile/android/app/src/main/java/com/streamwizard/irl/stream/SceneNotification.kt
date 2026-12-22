package com.streamwizard.irl.stream

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat
import com.streamwizard.irl.R
import com.streamwizard.irl.ui.screens.live.ScenesView

/** One scene button of the streaming notification (SWIRL-50); [label] marks the on-air one ("● BRB"). */
data class NotificationSceneButton(val uuid: String, val label: String, val onAir: Boolean)

/** What the streaming notification shows of Cloud OBS: the program scene's name, the buttons, a failed switch. */
data class NotificationScenes(val current: String?, val buttons: List<NotificationSceneButton>, val failure: String? = null)

/** How many scene buttons the notification has (the layout's three). */
internal const val NOTIFICATION_SCENE_BUTTONS = 3

/**
 * The notification's scenes: the first three in OBS order (a fixed order, for muscle memory), the
 * on-air one marked; null while Cloud OBS does not run or no scene list is known.
 */
fun notificationScenes(view: ScenesView, obsRunning: Boolean): NotificationScenes? {
    if (!obsRunning || view.scenes.isEmpty()) return null
    val buttons = view.scenes.take(NOTIFICATION_SCENE_BUTTONS).map {
        val onAir = it.uuid == view.currentUuid
        NotificationSceneButton(it.uuid, if (onAir) "● ${it.name}" else it.name, onAir)
    }
    return NotificationScenes(view.scenes.find { it.uuid == view.currentUuid }?.name, buttons, view.switchError)
}

/** "Scene: BRB", or why the last switch failed; null when the program scene is not in the list. */
internal fun NotificationScenes.currentLine(): String? = failure ?: current?.let { "Scene: $it" }

private val BUTTON_IDS = intArrayOf(R.id.scene_button_0, R.id.scene_button_1, R.id.scene_button_2)

/**
 * The expanded view with [scenes]' buttons above Mute and Stop (a standard notification shows only
 * three actions). A tap starts [StreamingService] with [StreamingService.ACTION_SWITCH_SCENE]: from
 * the lock screen too, no unlock. The on-air button does nothing.
 */
internal fun Context.applySceneControls(builder: NotificationCompat.Builder, scenes: NotificationScenes, streamText: String) {
    val big = RemoteViews(packageName, R.layout.notification_scenes)
    big.setTextViewText(R.id.scene_current, scenes.currentLine() ?: "Scene: …")
    big.setTextViewText(R.id.stream_text, streamText)
    BUTTON_IDS.forEachIndexed { i, id ->
        val button = scenes.buttons.getOrNull(i)
        big.setViewVisibility(id, if (button == null) View.GONE else View.VISIBLE)
        if (button == null) return@forEachIndexed
        big.setTextViewText(id, button.label)
        big.setBoolean(id, "setEnabled", !button.onAir)
        if (!button.onAir) {
            val intent = Intent(this, StreamingService::class.java)
                .setAction(StreamingService.ACTION_SWITCH_SCENE)
                .putExtra(StreamingService.EXTRA_SCENE_UUID, button.uuid)
            // One request code per slot: FLAG_UPDATE_CURRENT then swaps the slot's uuid in place.
            big.setOnClickPendingIntent(id, PendingIntent.getService(this, StreamingService.REQUEST_SCENE_BASE + i, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        }
    }
    builder.setStyle(NotificationCompat.DecoratedCustomViewStyle()).setCustomBigContentView(big)
}
