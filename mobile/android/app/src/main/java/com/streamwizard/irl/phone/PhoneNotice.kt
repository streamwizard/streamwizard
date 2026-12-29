package com.streamwizard.irl.phone

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.streamwizard.irl.MainActivity
import com.streamwizard.irl.R

private const val CHANNEL_ID = "workflow_messages"
private const val NOTIFICATION_ID = 7301

/** Long enough to find the phone: a notification is noticed later than text on the live view. */
private const val MIN_NOTICE_S = 30

/** [message] as a notification that pops up, for while the live view isn't on the screen. Silent: the step has its own buzz. Nothing without the permission. */
@SuppressLint("MissingPermission") // Checked right here.
internal fun Context.showPhoneNotice(message: PhoneMessage) {
    if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
    val manager = NotificationManagerCompat.from(this)
    manager.createNotificationChannel(
        NotificationChannelCompat.Builder(CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_HIGH)
            .setName(getString(R.string.workflow_messages_channel_name))
            .setSound(null, null)
            .setVibrationEnabled(false)
            .setShowBadge(false)
            .build(),
    )
    val open = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    manager.notify(
        NOTIFICATION_ID,
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_streaming)
            .setContentTitle(getString(R.string.workflow_message_title))
            .setContentText(message.text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message.text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setTimeoutAfter(maxOf(message.seconds, MIN_NOTICE_S) * 1_000L)
            .setContentIntent(PendingIntent.getActivity(this, NOTIFICATION_ID, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .build(),
    )
}
