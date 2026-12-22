package com.streamwizard.irl.ui.screens.settings

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.settings.PrivacySceneChoice
import com.streamwizard.irl.settings.PrivacyScenePrefs
import com.streamwizard.irl.ui.screens.live.CloudObsControl
import com.streamwizard.irl.ui.screens.live.CloudObsLink
import com.streamwizard.irl.ui.screens.live.CloudObsSceneEvents
import com.streamwizard.irl.ui.screens.live.CloudObsScenes

/** What the privacy scene row needs (SWIRL-51): the Cloud OBS scene list and its socket, whether OBS runs, the saved choice. */
class PrivacySceneSettings(
    val scenes: CloudObsScenes,
    val link: CloudObsLink,
    val cloudObs: CloudObsControl,
    val prefs: PrivacyScenePrefs,
)

/** None, then the scenes; a saved scene missing from [scenes] stays on offer, so it still shows. Selected by uuid: a rename shows. */
internal fun privacySceneOptions(scenes: List<PrivacySceneChoice>, saved: PrivacySceneChoice?): Pair<List<PrivacySceneChoice?>, PrivacySceneChoice?> {
    val options = listOf(null) + scenes + listOfNotNull(saved?.takeIf { s -> scenes.none { it.uuid == s.uuid } })
    return options to options.find { it?.uuid == saved?.uuid }
}

/** The Video tab's privacy button group: the Cloud OBS scene the privacy cover holds (§7.2 layer 2). */
@Composable
internal fun PrivacySceneGroup(s: PrivacySceneSettings) {
    // Asks the Cloud OBS state and opens the socket while shown, like the live view, so the list is current.
    LaunchedEffect(s.cloudObs) { s.cloudObs.poll() }
    CloudObsSceneEvents(s.link)
    val view by s.scenes.view.collectAsState()
    val running = s.cloudObs.view.collectAsState().value.state == CloudObsState.RUNNING
    val saved by s.prefs.state.collectAsState()
    val (options, selected) = privacySceneOptions(view.scenes.map { PrivacySceneChoice(it.uuid, it.name) }, saved)
    SettingsGroup("Privacy button", footer = "With the privacy screen on, Cloud OBS switches to this scene and stays there until you turn it off.") {
        SettingsChoiceRow(
            "Privacy scene",
            if (running) options else listOf(selected),
            selected,
            { it?.name ?: "None" },
            s.prefs::set,
            supporting = when {
                !running -> "Cloud OBS isn't running"
                view.scenes.isEmpty() -> if (view.loading) "Loading scenes…" else "No scenes"
                else -> null
            },
        )
    }
}
