package com.streamwizard.irl.stream

import android.content.ContentResolver
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.provider.MediaStore.MediaColumns
import androidx.annotation.RequiresApi
import androidx.core.content.edit
import com.streamwizard.irl.media.recording.Mp4Output
import com.streamwizard.irl.media.recording.StreamRecordingPolicy
import java.io.IOException

/**
 * The streamer's MP4 parts as MediaStore videos in Movies/StreamWizard (SWIRL-122, Android 10+,
 * no permission). A part is inserted pending ([MediaColumns.IS_PENDING]: the gallery does not
 * show it) and written through its file descriptor; when it closes it is published if complete
 * ([PartPublisher]), else deleted. A part a killed app left pending can never play (MediaMuxer
 * writes the index last): [settleUnfinished] removes those at the next start.
 */
@RequiresApi(Build.VERSION_CODES.Q)
class RecordingStore(context: Context) {
    private val resolver = context.applicationContext.contentResolver
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    private val videos = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)

    private val publisher = PartPublisher(
        load = { prefs.getStringSet(KEY_COMPLETE, null).orEmpty().mapNotNull(String::toLongOrNull).toSet() },
        save = { ids -> prefs.edit(commit = true) { putStringSet(KEY_COMPLETE, ids.map(Long::toString).toSet()) } },
        publishRow = { id -> resolver.update(uriOf(id), ContentValues().apply { put(MediaColumns.IS_PENDING, 0) }, null, null) > 0 },
        deleteRow = { id -> runCatching { resolver.delete(uriOf(id), null, null) > 0 }.getOrDefault(false) },
    )

    private fun uriOf(id: Long): Uri = ContentUris.withAppendedId(videos, id)

    /** Part [name]; nothing is created before the muxer opens (the recorder thread). */
    fun output(name: String): Mp4Output {
        var uri: Uri? = null
        var fd: ParcelFileDescriptor? = null
        fun drop() {
            runCatching { fd?.close() }
            uri?.let { u -> runCatching { resolver.delete(u, null, null) } }
        }
        return Mp4Output(
            name,
            open = {
                try {
                    val values = ContentValues().apply {
                        put(MediaColumns.DISPLAY_NAME, name)
                        put(MediaColumns.MIME_TYPE, "video/mp4")
                        put(MediaColumns.RELATIVE_PATH, RELATIVE_PATH)
                        put(MediaColumns.IS_PENDING, 1)
                    }
                    val u = resolver.insert(videos, values)?.also { uri = it } ?: throw IOException("MediaStore did not take $name")
                    val f = resolver.openFileDescriptor(u, "rw")?.also { fd = it } ?: throw IOException("no file for $name")
                    MediaMuxer(f.fileDescriptor, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
                } catch (e: Exception) {
                    drop()
                    throw e
                }
            },
            finish = { complete ->
                if (complete) {
                    runCatching { fd?.close() }
                    uri?.let { u -> publisher.publish(ContentUris.parseId(u)) }
                } else {
                    drop()
                }
            },
        )
    }

    /** This app's pending parts added before [addedBeforeSec] (a closed app's): publishes the complete ones, deletes the rest. */
    internal fun settleUnfinished(addedBeforeSec: Long): PartPublisher.Settled {
        val args = Bundle().apply {
            putString(ContentResolver.QUERY_ARG_SQL_SELECTION, "${MediaColumns.IS_PENDING}=1 AND ${MediaColumns.RELATIVE_PATH}=? AND ${MediaColumns.DATE_ADDED}<?")
            putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, arrayOf(RELATIVE_PATH, addedBeforeSec.toString()))
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_INCLUDE)
        }
        @Suppress("DEPRECATION") // setIncludePending is Android 10's way; 11+ uses the query argument.
        val from = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) videos else MediaStore.setIncludePending(videos)
        val ids = ArrayList<Long>()
        resolver.query(from, arrayOf(MediaColumns._ID), args, null)?.use { c -> while (c.moveToNext()) ids += c.getLong(0) }
        return publisher.settle(ids)
    }

    companion object {
        private const val FILE = "phone_recordings"
        private const val KEY_COMPLETE = "complete_parts"

        /** MediaStore's form (trailing slash) of Movies/StreamWizard. */
        val RELATIVE_PATH = "${Environment.DIRECTORY_MOVIES}/${StreamRecordingPolicy.USER_DIR_NAME}/"
    }
}
