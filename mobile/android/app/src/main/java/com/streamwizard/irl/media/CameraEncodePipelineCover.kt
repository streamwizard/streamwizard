package com.streamwizard.irl.media

import android.util.Log
import com.streamwizard.irl.media.gl.StreamCover

/**
 * Any thread (SWIRL-379): [cover] instead of the camera in the stream, or none. A running stage
 * reads it at its next frame ([PipelineVideo.cover], no copy). Without a stage (GL bypass, or a
 * stage that did not start) the camera still feeds the encoder: its frames are cut at once, in
 * the same step as the cover is set ([CoverFrameGate.setCover]); on the switch thread a bypassed
 * run then restarts with the stage, as for the web overlay ([settleCover]).
 */
internal fun CameraEncodePipeline.setStreamCover(cover: StreamCover) {
    video.coverGate.setCover(cover, CaptureClock.nowUs()) { video.glStage != null }
    // A closed pipeline's thread rejects it: nothing left to apply then.
    runCatching { switchThread.execute { synchronized(lock) { settleCover() } } }
}

/**
 * Under the lock: no cover, or a stage that draws it: the gate opens. Else a bypassed run
 * restarts with the stage, whose start opens the gate; a run whose stage did not start keeps
 * the video cut (no camera picture while a cover is on: the watchdog sees no video and retries).
 */
internal fun CameraEncodePipeline.settleCover() {
    if (!video.coverGate.settle(stageDraws = video.glStage != null)) return
    if (!restartIfStageNeeded() && running) Log.w("SwirlPipeline", "cover on without a video stage: video held back")
}
