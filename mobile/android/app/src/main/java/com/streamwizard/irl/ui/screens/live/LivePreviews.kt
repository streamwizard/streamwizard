package com.streamwizard.irl.ui.screens.live

import android.os.PowerManager
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.tooling.preview.Preview
import com.streamwizard.irl.media.camera.VideoSize
import com.streamwizard.irl.net.FAKE_CHANNEL
import com.streamwizard.irl.net.LimitState
import com.streamwizard.irl.net.LinkKind
import com.streamwizard.irl.net.SenderLinkStats
import com.streamwizard.irl.net.SenderStats
import com.streamwizard.irl.net.UplinkState
import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.stream.StreamPhase
import com.streamwizard.irl.stream.StreamState
import com.streamwizard.irl.ui.theme.StreamWizardTheme

// The live view's previews and their fake states (moved from LiveScreen.kt); the tests use [previewState] too.

internal fun previewState(trouble: Boolean): LiveState {
    val link = SenderLinkStats.listFrom(LongArray(SenderLinkStats.LEN)).single()
    val links = if (trouble) {
        listOf(
            link.copy(kind = LinkKind.WIFI, alive = true, deliveredKbps = 1_900, limitState = LimitState.CAPPED),
            link.copy(kind = LinkKind.CELLULAR, alive = false, lastRxAgeUs = 14_000_000),
        )
    } else {
        listOf(
            link.copy(kind = LinkKind.WIFI, alive = true, deliveredKbps = 2_100),
            link.copy(kind = LinkKind.CELLULAR, alive = true, deliveredKbps = 2_700),
        )
    }
    val stats = SenderStats.from(LongArray(SenderStats.LEN))!!
        .copy(state = UplinkState.CONNECTED, bitrateKbps = if (trouble) 1_900 else 4_820, srttUs = if (trouble) 180_000 else 42_000)
    return LiveState(
        stream = StreamState(
            phase = StreamPhase.STREAMING,
            streamingSinceUs = 0,
            nowUs = if (trouble) 5_512_000_000 else 5_047_000_000,
            senderStats = stats,
            links = links,
        ),
        cameraGranted = true,
        keyStatus = KeyStatus.READY,
        channel = FAKE_CHANNEL,
    )
}

/** Before live: the camera runs, Go live on the rail; without an ingest key it is off and the note says why. */
private fun preLivePreviewState(hasKey: Boolean, networks: Set<LinkKind>? = setOf(LinkKind.WIFI, LinkKind.CELLULAR)) =
    LiveState(
        stream = StreamState(previewSize = VideoSize(1920, 1080)), cameraGranted = true, micGranted = true, keyStatus = if (hasKey) KeyStatus.READY else KeyStatus.NONE,
        networks = networks,
    )

@Composable
private fun LayoutPreview(trouble: Boolean, touchLock: Boolean = false, state: LiveState = previewState(trouble), clean: Boolean = false) = StreamWizardTheme {
    LiveLayout(
        overlay = { LiveAudioOverlay(state.stream, LiveAudioActions(level = { null }, setGainDb = {}, setNoiseReduction = {})) },
        startClean = clean,
        state = state,
        health = if (trouble) PhoneHealth(41, 44.0, PowerManager.THERMAL_STATUS_CRITICAL) else PhoneHealth(64, 38.0),
        zoom = "1.0x",
        canFlip = true,
        onFlip = {},
        torchSupported = true,
        torchOn = trouble,
        onToggleTorch = {},
        onGoLive = {},
        onStop = {},
        onToggleMute = {},
        onOpenSettings = {},
        touchLock = touchLock,
    ) { Box(Modifier.fillMaxSize().background(Color(0xFF8A9AA6))) }
}

@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun LiveNormalPreview() = LayoutPreview(trouble = false)

@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun LiveTroublePreview() = LayoutPreview(trouble = true)

@Preview(widthDp = 891, heightDp = 411, fontScale = 1.3f)
@Composable
private fun LiveLockedPreview() = LayoutPreview(trouble = true, touchLock = true)

@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun LivePreLivePreview() = LayoutPreview(trouble = false, state = preLivePreviewState(hasKey = true))

@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun LivePreLiveNoKeyPreview() = LayoutPreview(trouble = false, state = preLivePreviewState(hasKey = false, networks = setOf(LinkKind.WIFI)))

@Preview(widthDp = 891, heightDp = 411, fontScale = 1.3f)
@Composable
private fun LivePreLiveNoNetworkPreview() = LayoutPreview(trouble = false, state = preLivePreviewState(hasKey = false, networks = emptySet()))

/** Trouble with the mic muted: the banner and the MIC MUTED pill. */
private fun mutedTroubleState() = previewState(trouble = true).let { it.copy(stream = it.stream.copy(micMuted = true)) }

// A small phone (SWIRL-366): the mic meter sits in the gap between the links plate and the rail.
@Preview(widthDp = 640, heightDp = 360)
@Composable
private fun LiveSmallPreview() = LayoutPreview(trouble = false)

@Preview(widthDp = 640, heightDp = 360, fontScale = 1.3f)
@Composable
private fun LiveSmallLargeFontPreview() = LayoutPreview(trouble = false)

@Preview(widthDp = 640, heightDp = 360)
@Composable
private fun LiveSmallTroubleMutedPreview() = LayoutPreview(trouble = true, state = mutedTroubleState())

@Preview(widthDp = 640, heightDp = 360, fontScale = 1.3f)
@Composable
private fun LiveSmallTroubleMutedLargeFontPreview() = LayoutPreview(trouble = true, state = mutedTroubleState())

/** Clean mode: LIVE and time, MIC MUTED, the banner and the heat warning stay. */
@Preview(widthDp = 915, heightDp = 412)
@Composable
private fun LiveCleanPreview() = LayoutPreview(trouble = true, state = mutedTroubleState(), clean = true)
