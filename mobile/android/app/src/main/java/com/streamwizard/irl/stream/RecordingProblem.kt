package com.streamwizard.irl.stream

import com.streamwizard.irl.media.recording.StreamRecordingPolicy
import com.streamwizard.irl.media.recording.StreamRecordingPolicy.EndReason
import com.streamwizard.irl.media.recording.StreamRecordingPolicy.StartDecision

/**
 * A phone recording that is missing or incomplete, in plain words for the live view and
 * Settings > Video. The technical line is the note ([PhoneRecording.note]).
 */
data class RecordingProblem(val title: String, val body: String)

private const val NOT_STARTED = "No phone recording"

internal val RECORDING_NO_FOLDER = RecordingProblem(NOT_STARTED, "The app couldn't create the recording folder.")

internal val RECORDING_NO_CAMERA = RecordingProblem(NOT_STARTED, "The camera wasn't running when the stream started.")

internal fun recordingNoSpace(decision: StartDecision.NotEnoughSpace): RecordingProblem {
    val free = StreamRecordingPolicy.formatBytes(decision.freeBytes)
    val needed = StreamRecordingPolicy.formatBytes(decision.neededBytes)
    return RecordingProblem(NOT_STARTED, "Only $free free, it needs $needed. Free up space before the next stream.")
}

internal fun recordingEnded(reason: EndReason): RecordingProblem {
    val why = when (reason) {
        EndReason.LOW_SPACE -> "Your phone is running out of storage."
        EndReason.QUEUE_FULL -> "Your phone's storage was too slow."
        EndReason.WRITE_FAILED -> "The app couldn't write to your phone's storage."
        EndReason.CANNOT_CREATE -> "The app couldn't create the file."
    }
    return RecordingProblem("Phone recording stopped", "$why The stream goes on.")
}

/** The app publishes a complete part it could not save at its next start ([PartPublisher]). */
internal fun recordingPartFailed(name: String) =
    RecordingProblem("Part of the recording is missing", "$name couldn't be saved. If the file is complete, it shows up after you restart the app.")
