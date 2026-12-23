package com.streamwizard.irl.ui.screens.live

import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.net.ObsScenes
import com.streamwizard.irl.settings.PrivacySceneChoice
import com.streamwizard.irl.stream.InMemoryPrivacyStore
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher

/** A Cloud OBS that answers what the test says, with a [PrivacyScene] on the test's clock. */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class PrivacySceneTestFixture {
    protected val live = ObsScene("a", "Live")
    protected val brb = ObsScene("b", "BRB")
    protected val privacy = ObsScene("p", "Privacy")

    /** What OBS answers to a scene list: its program scene and scenes. */
    protected var current = "a"
    protected var list = listOf(live, brb, privacy)

    /** This many scene lists fail (socket just up, OBS not answering yet). */
    protected var listFails = 0

    /** Every switch sent to OBS, in order. */
    protected val sent = mutableListOf<String>()
    protected var answer: suspend (String) -> ObsCommandResult<String> = { ObsCommandResult.Ok(it) }

    protected inner class Rig(
        test: TestScope,
        choice: PrivacySceneChoice? = PrivacySceneChoice("p", "Privacy"),
        feedDelayMs: Long = 0,
        /** The cover at process start, and what the process before saved (SWIRL-441). */
        cover: StreamCover = StreamCover.None,
        val store: InMemoryPrivacyStore = InMemoryPrivacyStore(),
        up: Boolean = true,
    ) {
        /** Unconfined on the test's clock: each step runs to its next real wait at once; delays are virtual. */
        val scope = test.backgroundScope + UnconfinedTestDispatcher(test.testScheduler)
        val scenes = CloudObsScenes(
            { if (listFails-- > 0) ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) else ObsCommandResult.Ok(ObsScenes(current, list)) },
            { sent += it; answer(it) },
            { ObsCommandResult.Failed(ObsCommandError.UNREACHABLE) },
            { _, _, _ -> ObsCommandResult.Ok(Unit) },
            scope,
            nowMs = { test.testScheduler.currentTime },
        )
        val cover = MutableStateFlow(cover)
        val up = MutableStateFlow(up)
        val choice = MutableStateFlow(choice)
        val errors = mutableListOf<String>()

        init {
            PrivacyScene(scenes, this.cover, this.choice, this.up, scope, { feedDelayMs }, store)
            scope.launch { scenes.errors.collect { errors += it } }
        }

        val privacyObs get() = scenes.view.value.privacy
        val program get() = scenes.view.value.currentUuid
    }
}
