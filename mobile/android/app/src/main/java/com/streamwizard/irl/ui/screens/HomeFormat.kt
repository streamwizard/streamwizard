package com.streamwizard.irl.ui.screens

import android.os.PowerManager
import com.streamwizard.irl.net.CloudObsState
import com.streamwizard.irl.settings.KeyStatus
import com.streamwizard.irl.ui.screens.live.heatWord
import com.streamwizard.irl.ui.screens.live.celsiusToFahrenheit
import kotlin.math.roundToInt

/** Non-breaking space: keeps "6 Mbit/s" and "82 %" on one line. */
private const val NBSP = ' '

/** A transport the Home screen lists (SWIRL-290). */
enum class HomeTransport(val label: String) { WIFI("Wi-Fi"), CELLULAR("Mobile data") }

/** One network the phone has right now: its transport and whether Android validated it. */
data class NetworkSeen(val transport: HomeTransport, val validated: Boolean)

/** One row of the Connections card: a transport, good when any of its networks is validated. */
data class ConnectionRow(val transport: HomeTransport, val validated: Boolean)

/** One row per transport present, Wi-Fi first. */
fun connectionRows(networks: Collection<NetworkSeen>): List<ConnectionRow> =
    HomeTransport.entries.mapNotNull { t ->
        val ofT = networks.filter { it.transport == t }
        if (ofT.isEmpty()) null else ConnectionRow(t, ofT.any { it.validated })
    }

/** "2 connections ready.", "1 connection ready.", "No connection yet.": counts validated rows. */
fun summaryText(rows: List<ConnectionRow>): String = when (val n = rows.count { it.validated }) {
    0 -> "No connection yet."
    1 -> "1 connection ready."
    else -> "$n connections ready."
}

/** Something Home needs before a stream can start (SWIRL-365), in the order the checklist shows them. */
enum class MissingItem { NETWORK, NO_KEY, PICK_KEY, SIGN_IN, CLOUD_OBS_OFF, CLOUD_OBS_STARTING }

data class HomeReadiness(val headline: String, val missing: List<MissingItem>)

/**
 * "Ready to go live" only when nothing is missing; else "Almost ready" and what is missing.
 * When Cloud OBS is the only thing missing, the headline says so (SWIRL-415).
 * [keyStatus]: the account's ingest keys (SWIRL-400); null (not checked yet) or unknown is not missing.
 * [cloudObs]: off or starting is missing; null (not checked yet) or no Cloud OBS on the account is not.
 */
fun homeReadiness(networkOk: Boolean, keyStatus: KeyStatus?, signedIn: Boolean, cloudObs: CloudObsState? = null): HomeReadiness {
    val missing = listOfNotNull(
        MissingItem.NETWORK.takeIf { !networkOk },
        MissingItem.NO_KEY.takeIf { keyStatus == KeyStatus.NONE },
        MissingItem.PICK_KEY.takeIf { keyStatus == KeyStatus.PICK },
        MissingItem.SIGN_IN.takeIf { !signedIn },
    )
    return when {
        missing.isNotEmpty() -> HomeReadiness("Almost ready", missing + listOfNotNull(cloudObsItem(cloudObs)))
        cloudObs == CloudObsState.OFF -> HomeReadiness("Your Cloud OBS is off", listOf(MissingItem.CLOUD_OBS_OFF))
        // The headline says it; nothing to tap.
        cloudObs == CloudObsState.STARTING -> HomeReadiness("Your Cloud OBS is starting…", emptyList())
        else -> HomeReadiness("Ready to go live", emptyList())
    }
}

private fun cloudObsItem(state: CloudObsState?): MissingItem? = when (state) {
    CloudObsState.OFF -> MissingItem.CLOUD_OBS_OFF
    CloudObsState.STARTING -> MissingItem.CLOUD_OBS_STARTING
    else -> null
}

/** "6 Mbit/s", "2.5 Mbit/s": one decimal only when it is not a whole number. */
fun bitrateText(kbps: Int): String {
    val tenths = (kbps + 50) / 100
    val mbit = if (tenths % 10 == 0) "${tenths / 10}" else "${tenths / 10}.${tenths % 10}"
    return "$mbit${NBSP}Mbit/s"
}

/** "1080p · 30 fps". */
fun videoText(height: Int, fps: Int): String = "${height}p · $fps fps"

private const val LOW_BATTERY_PERCENT = 20

/** The battery tile shows the warn colour and "Low" at [LOW_BATTERY_PERCENT] or less. */
fun batteryLow(percent: Int): Boolean = percent <= LOW_BATTERY_PERCENT

/**
 * The temperature tile's heat word ("too hot") or null: the live chip's rule off-stream (SWIRL-350),
 * Android's thermal status from CRITICAL on, never the battery °C alone.
 */
fun homeHeatWord(thermalStatus: Int): String? = heatWord(thermalStatus)

/** "82 %", "15 % · Low". */
fun batteryText(percent: Int): String = "$percent$NBSP%" + if (batteryLow(percent)) " · Low" else ""

/** Battery temperature from tenths of °C (BatteryManager.EXTRA_TEMPERATURE): "31 °C", "46 °C · too hot" ([thermalStatus]), or [fahrenheit] "88 °F". */
fun temperatureText(tenthsC: Int, fahrenheit: Boolean = false, thermalStatus: Int = PowerManager.THERMAL_STATUS_NONE): String =
    (if (fahrenheit) "${celsiusToFahrenheit(tenthsC / 10.0).roundToInt()}$NBSP°F" else "${(tenthsC / 10.0).roundToInt()}$NBSP°C") +
        (homeHeatWord(thermalStatus)?.let { " · $it" } ?: "")
