package com.streamwizard.irl.media.recording

import java.io.File

/** How a stream recording is written: [Debug] (SWIRL-199, field tests) or the streamer's [Mp4] parts (SWIRL-122). */
sealed interface StreamRecordingLayout {
    /** Where part [n] (1-based) of a recording into [dir] goes. */
    fun partDir(dir: File, n: Int): File

    /** Everything in `<dir>/`: raw files, `frames.csv`, `video.mp4`; a video restart goes on in `<dir>/part-N/`. */
    data object Debug : StreamRecordingLayout {
        override fun partDir(dir: File, n: Int) = StreamRecordingPolicy.partDirName(n)?.let { File(dir, it) } ?: dir
    }

    /**
     * MP4 only: `<stem>-01.mp4`, `-02`, …, the next part every [partUs] and at a video restart.
     * [store] makes each part's output by name (pending MediaStore videos); null: files in the
     * recording's directory. [onPartFailed] hears the name of a part that could not be finalized
     * or saved (recorder thread).
     */
    data class Mp4(
        val stem: String,
        val partUs: Long = StreamRecordingPolicy.PART_US,
        val store: ((name: String) -> Mp4Output)? = null,
        val onPartFailed: (name: String) -> Unit = {},
    ) : StreamRecordingLayout {
        override fun partDir(dir: File, n: Int) = dir

        fun output(dir: File, n: Int): Mp4Output {
            val name = StreamRecordingPolicy.mp4PartName(stem, n)
            return store?.invoke(name) ?: Mp4Output.file(File(dir, name))
        }
    }
}
