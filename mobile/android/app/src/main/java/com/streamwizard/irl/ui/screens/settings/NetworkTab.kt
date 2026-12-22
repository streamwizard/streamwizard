package com.streamwizard.irl.ui.screens.settings

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.text.font.FontWeight
import com.streamwizard.irl.net.IngestRegion
import com.streamwizard.irl.net.KeysResult
import com.streamwizard.irl.settings.IngestKeyText
import com.streamwizard.irl.settings.pickedKey
import com.streamwizard.irl.net.LinkLimits
import com.streamwizard.irl.net.LinkTransport
import com.streamwizard.irl.net.WhenAlone
import com.streamwizard.irl.ui.screens.displayName
import com.streamwizard.irl.ui.theme.SwTheme
import kotlin.math.roundToInt

/** "No limit", "Off", "Max 60%" for a per-link limit (SWIRL-37). */
internal fun linkLimitValue(limit: Int): String = when {
    limit >= LinkLimits.MAX -> "No limit"
    limit <= 0 -> "Off"
    else -> "Max $limit%"
}

/** The slider moves in 10 % steps (SWIRL-368). */
internal const val LINK_LIMIT_STEP = 10

/** A slider position as a limit on the 10 % grid. */
internal fun snapLinkLimit(value: Float): Int = ((value / LINK_LIMIT_STEP).roundToInt() * LINK_LIMIT_STEP).coerceIn(0, LinkLimits.MAX)

/**
 * The links with a slider: Ethernet only when the phone has it now, the relay phone (SWIRL-72) not
 * yet; either when a saved limit would otherwise be hidden.
 */
internal fun shownLinks(limits: LinkLimits, ethernetAvailable: Boolean): List<LinkTransport> = LinkTransport.entries.filter {
    when (it) {
        LinkTransport.ETHERNET -> ethernetAvailable || limits.limit(it) != LinkLimits.MAX
        LinkTransport.RELAY -> limits.limit(it) != LinkLimits.MAX
        else -> true
    }
}

/** The Ingest server row's note (SWIRL-370): loading, offline (cached list or Auto only) or the usual line. */
internal fun regionSupporting(status: RegionStatus, noList: Boolean): String = when (status) {
    RegionStatus.LOADING -> "Loading servers…"
    RegionStatus.OFFLINE -> if (noList) "Offline: only Auto is available." else "Offline: showing saved servers."
    RegionStatus.LOADED -> "Auto uses the default server."
}

/** Every shown link at 0: nothing can carry the stream. */
internal fun allLinksOff(limits: LinkLimits, shown: List<LinkTransport>): Boolean = shown.all { limits.limit(it) <= 0 }

@Composable
internal fun NetworkTab(
    state: SettingsState,
    onLinkLimit: (LinkTransport, Int) -> Unit,
    onLinkLimitsDone: () -> Unit,
    onKeepLinkLimit: (Boolean) -> Unit,
    onRegion: (String?) -> Unit,
    onStreamDelay: (Int) -> Unit,
    /** A picked ingest key's id (SWIRL-400). */
    onPickKey: (String) -> Unit,
) {
    val limits = state.linkLimits
    IngestKeyGroup(state.keys, state.keyId, onPickKey)
    SettingsGroup("Server") {
        // null is Auto.
        SettingsChoiceRow(
            "Ingest server",
            listOf<IngestRegion?>(null) + state.regionOptions,
            state.regionOptions.firstOrNull { it.id == state.regionId },
            { it?.label ?: "Auto" },
            { onRegion(it?.id) },
            supporting = regionSupporting(state.regionStatus, state.regionOptions.isEmpty()),
        )
    }
    StreamDelayGroup(state, onStreamDelay)
    SettingsGroup("Links", footer = "The video is split over your links automatically.") {
        val shown = shownLinks(limits, state.ethernetAvailable)
        if (allLinksOff(limits, shown)) {
            Text(
                // The sender does not stop: UseFully lifts the limits, KeepLimit keeps only the bitrate floor.
                if (limits.whenAlone == WhenAlone.KEEP_LIMIT) "All links are at 0 %: the stream runs at the lowest quality."
                else "All links are at 0 %, so the limits are ignored and the links are used fully.",
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.error,
                modifier = RowPadding,
            )
            SettingsDivider()
        }
        shown.forEachIndexed { i, t ->
            if (i > 0) SettingsDivider()
            SettingsSliderRow(
                title = "${t.displayName()} max share",
                valueText = linkLimitValue(limits.limit(t)),
                value = limits.limit(t),
                max = LinkLimits.MAX,
                onChange = { onLinkLimit(t, snapLinkLimit(it)) },
                onDone = onLinkLimitsDone,
                // A limit saved before the 10 % steps stays free until moved, so thumb and text agree.
                steps = if (limits.limit(t) % LINK_LIMIT_STEP == 0) LinkLimits.MAX / LINK_LIMIT_STEP - 1 else 0,
            )
        }
        SettingsDivider()
        SettingsSwitchRow(
            "Keep the limit with one link left",
            limits.whenAlone == WhenAlone.KEEP_LIMIT,
            onKeepLinkLimit,
            supporting = "Off: the last link is used fully. On: lower quality, but less data on that link.",
        )
    }
    HotspotHelperGroup()
}

/**
 * The ingest key Go live uses (SWIRL-400): the server picks the account's only key; with several
 * the streamer picks one here by label (only its id is saved). No key: where to make one.
 */
@Composable
private fun IngestKeyGroup(keys: KeysResult?, keyId: String?, onPick: (String) -> Unit) {
    val list = (keys as? KeysResult.Success)?.keys
    SettingsGroup("Ingest key") {
        when {
            list == null -> SettingsBox {
                Text(
                    if (keys == null) "Loading ingest keys…" else "Could not load your ingest keys right now.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = SwTheme.colors.mutedForeground,
                )
            }
            list.isEmpty() -> SettingsBox {
                Text(IngestKeyText.NO_KEY, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.error)
            }
            else -> {
                // One key: a plain row (nothing to pick, the server uses it). Several: chips or a dropdown by label.
                val picked = if (list.size == 1) list[0] else pickedKey(list, keyId)
                SettingsChoiceRow(
                    "Key",
                    list,
                    picked,
                    { it?.label ?: "Pick one" },
                    { it?.let { k -> onPick(k.id) } },
                    supporting = if (picked == null) IngestKeyText.PICK_KEY else null,
                )
            }
        }
    }
}
