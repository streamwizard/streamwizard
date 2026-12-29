package com.streamwizard.irl.ui.screens.live

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.isFinite
import com.streamwizard.irl.R
import com.streamwizard.irl.media.gl.StreamCover
import com.streamwizard.irl.ui.theme.OverlayButton
import com.streamwizard.irl.ui.theme.Radius
import com.streamwizard.irl.ui.theme.SwTheme

// Stream covers on the live screen (SWIRL-379): the rail's Privacy button and the pill that
// says what viewers see. The preview keeps the camera.

/** The cover pill's widest without a status plate above it (SWIRL-495), as a share of the top row: room for the phone plate and the zoom pill. */
internal const val COVER_PILL_SHARE = 0.2f

@Composable
internal fun coverTitle(cover: StreamCover): String = stringResource(
    when (cover) {
        StreamCover.StartingSoon -> R.string.cover_starting_soon
        else -> R.string.cover_privacy
    },
)

/** What TalkBack says for the button of cover [c]. */
@Composable
internal fun coverDescription(c: StreamCover, on: Boolean): String =
    stringResource(if (on) R.string.cover_turn_off else R.string.cover_turn_on, coverTitle(c))

/** The rail's Privacy screen: a tap turns it on (also from Starting soon, which sits in the drawer), the next one off. */
@Composable
internal fun PrivacyButton(cover: StreamCover, onCover: (StreamCover) -> Unit, modifier: Modifier = Modifier) {
    val on = cover == StreamCover.Privacy
    OverlayButton(
        icon = ImageVector.vectorResource(R.drawable.ic_live_privacy),
        contentDescription = coverDescription(StreamCover.Privacy, on),
        checked = on,
        onClick = { onCover(StreamCover.Privacy) },
        modifier = modifier,
    )
}

/** The privacy hold's state for the cover pill (SWIRL-51); null: nothing to say (privacy off). */
private fun privacyObsText(privacy: PrivacyObs): Int? = when (privacy) {
    PrivacyObs.OFF -> null
    PrivacyObs.NO_SCENE -> R.string.privacy_obs_no_scene
    PrivacyObs.SWITCHING -> R.string.privacy_obs_switching
    PrivacyObs.ON_SCENE -> R.string.privacy_obs_on_scene
    PrivacyObs.UNCONFIRMED -> R.string.privacy_obs_unconfirmed
    PrivacyObs.GONE -> R.string.privacy_obs_gone
}

/**
 * Under MIC MUTED while a cover is on: "Viewers see: Privacy screen", with the OBS side of the
 * privacy cover from [scenes] (SWIRL-51): "· OBS on privacy scene". Same height as that pill on one line.
 */
@Composable
internal fun CoverPill(cover: StreamCover, scenes: CloudObsScenes?, modifier: Modifier = Modifier, maxWidth: Dp = Dp.Infinity) {
    val privacy = scenes?.view?.collectAsState()?.value?.privacy?.takeIf { cover == StreamCover.Privacy }
    val obs = privacy?.let(::privacyObsText)?.let { stringResource(it) }
    val text = stringResource(R.string.cover_viewers_see, coverTitle(cover)) + obs?.let { " · $it" }.orEmpty()
    Row(
        // No intrinsic width (SWIRL-495): the status column sizes to the plates above, the pill wraps in that.
        // At most [maxWidth], but never narrower than its longest word.
        modifier = modifier.layout { m, c ->
            val cap = if (maxWidth.isFinite) maxOf(maxWidth.roundToPx(), m.minIntrinsicWidth(c.maxHeight)) else c.maxWidth
            val p = m.measure(c.copy(maxWidth = c.constrainWidth(cap)))
            layout(if (c.hasBoundedWidth) p.width else 0, p.height) { p.place(0, 0) }
        }
            .heightIn(min = MIC_MUTED_PILL_HEIGHT)
            .background(SwTheme.colors.statusWarn, RoundedCornerShape(Radius.lg))
            .clearAndSetSemantics {
                contentDescription = text
                liveRegion = LiveRegionMode.Polite
            }
            .padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            ImageVector.vectorResource(if (cover == StreamCover.StartingSoon) R.drawable.ic_live_starting_soon else R.drawable.ic_live_privacy),
            null, tint = OnLight, modifier = Modifier.size(16.dp),
        )
        // Wraps between words in the status column's width (SWIRL-495); never cut.
        Text(text, color = OnLight, style = liveText(13, 800))
    }
}
