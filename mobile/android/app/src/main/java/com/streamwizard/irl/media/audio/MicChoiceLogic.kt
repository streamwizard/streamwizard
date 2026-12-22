package com.streamwizard.irl.media.audio

import android.annotation.SuppressLint
import android.media.AudioDeviceInfo
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** The input types [choice] asks for, in order of preference; null for [MicChoice.AUTO]. */
@SuppressLint("InlinedApi")
fun inputTypesOf(choice: MicChoice): IntArray? = when (choice) {
    MicChoice.AUTO -> null
    MicChoice.PHONE_CAMCORDER, MicChoice.PHONE_UNPROCESSED -> intArrayOf(AudioDeviceInfo.TYPE_BUILTIN_MIC)
    MicChoice.WIRED_USB -> intArrayOf(
        AudioDeviceInfo.TYPE_USB_HEADSET,
        AudioDeviceInfo.TYPE_USB_DEVICE,
        AudioDeviceInfo.TYPE_USB_ACCESSORY,
        AudioDeviceInfo.TYPE_WIRED_HEADSET,
    )
    MicChoice.BLUETOOTH -> intArrayOf(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET)
}

/**
 * The input to prefer for [choice] among the attached [devices], or null (Android's default
 * routing): always for [MicChoice.AUTO]; for a phone choice while no external mic is attached (so
 * `CAMCORDER` keeps the back mic or the stereo pair the platform picks); for an external choice
 * while that kind is absent. A phone choice next to an external mic pins a built-in mic, for
 * [MicChoice.PHONE_CAMCORDER] the one with address "back" if there is one ([addressOf] is only
 * compared, never logged). Wired/USB by [guessInputRoute]'s priority; Bluetooth SCO before LE.
 */
@SuppressLint("InlinedApi")
fun <T> chooseInput(choice: MicChoice, devices: List<T>, typeOf: (T) -> Int, addressOf: (T) -> String = { "" }): T? {
    val types = inputTypesOf(choice) ?: return null
    if (choice == MicChoice.PHONE_CAMCORDER || choice == MicChoice.PHONE_UNPROCESSED) {
        if (devices.none { isExternalMicType(typeOf(it)) }) return null
        val builtIn = devices.filter { typeOf(it) == AudioDeviceInfo.TYPE_BUILTIN_MIC }
        if (choice == MicChoice.PHONE_CAMCORDER) builtIn.firstOrNull { addressOf(it).equals("back", ignoreCase = true) }?.let { return it }
        return builtIn.firstOrNull()
    }
    for (t in types) devices.firstOrNull { typeOf(it) == t }?.let { return it }
    return null
}

/**
 * Follows the attached inputs for one capture (SWIRL-115): [onInputs] at start and at every
 * plug/unplug returns an [Update] when the input to prefer changed (null: nothing to do). The
 * notice comes from the routed input instead ([MicNoticeTracker]).
 */
class PreferredInputTracker<T>(
    private val choice: MicChoice,
    private val typeOf: (T) -> Int,
    private val idOf: (T) -> Int,
    /** For the start line: "CAMCORDER". */
    private val sourceName: String = "",
    private val addressOf: (T) -> String = { "" },
) {
    data class Update<T>(val device: T?, val log: String)

    private var started = false
    private var preferredId: Int? = null

    @Synchronized
    fun onInputs(devices: List<T>): Update<T>? {
        val pick = chooseInput(choice, devices, typeOf, addressOf)
        val id = pick?.let(idOf)
        if (started && id == preferredId) return null
        val first = !started
        val hadPick = preferredId != null
        started = true
        preferredId = id
        val type = pick?.let { audioDeviceTypeName(typeOf(it)) }
        val log = when {
            first -> "mic choice ${choice.name}, source $sourceName: preferred ${type ?: "none (Android default)"}"
            pick == null -> "mic choice ${choice.name}: preferred none (Android default)"
            choice.external && !hadPick -> "mic choice ${choice.name}: $type back, preferred again"
            else -> "mic choice ${choice.name}: preferred $type"
        }
        return Update(pick, log)
    }
}

/**
 * The notice for the routed input (SWIRL-115): null unless [choice] is external and [routedType]
 * (`AudioRecord.getRoutedDevice` type; null: none) is not one it asks for. "Bluetooth mic not
 * connected, using phone mic" until the chosen kind was routed once ([chosenSeen]), then
 * "disconnected". Covers an absent mic, a link that did not come up and a refused preference.
 */
@SuppressLint("InlinedApi")
fun micChoiceNotice(choice: MicChoice, routedType: Int?, chosenSeen: Boolean): String? {
    val types = inputTypesOf(choice)
    if (!choice.external || types == null) return null
    if (routedType != null && routedType in types) return null
    val using = when (routedType) {
        null -> "no mic"
        AudioDeviceInfo.TYPE_BUILTIN_MIC -> "phone mic"
        else -> "${audioDeviceTypeName(routedType)} mic"
    }
    return "${choice.noticeName} mic ${if (chosenSeen) "disconnected" else "not connected"}, using $using"
}

/** [micChoiceNotice] over one capture's route changes. */
class MicNoticeTracker(private val choice: MicChoice) {
    private var chosenSeen = false

    @Synchronized
    fun onRoute(routedType: Int?): String? {
        val notice = micChoiceNotice(choice, routedType, chosenSeen)
        if (choice.external && notice == null) chosenSeen = true
        return notice
    }
}

/**
 * Which `MicChoiceRouting` may touch the process-wide [MicNotice] and communication device: only
 * the newest ([claim]). An old capture thread still in its `finally` after a watchdog restart
 * (`stop` joins for 2 s only) must not clear what the new run set.
 */
class CaptureOwnership {
    private var newest = 0L

    /** A routing set the communication device and it was not cleared since (any owner may clear it). */
    @Volatile var communicationSet = false

    @Synchronized fun claim(): Long = ++newest

    @Synchronized fun isCurrent(token: Long): Boolean = token == newest
}

/**
 * The communication device to set for the Bluetooth input [inputType] / [inputAddress], or null
 * when nothing needs doing (it is set: [ourSet] and [currentType] is the wanted type) or no
 * candidate of that type is among [candidates] (`getAvailableCommunicationDevices`, outputs).
 * Same type and address first, else the first of that type. Called at every refresh, so a
 * refused or too early attempt is retried.
 */
fun <T> communicationTarget(
    inputType: Int,
    inputAddress: String,
    candidates: List<T>,
    typeOf: (T) -> Int,
    addressOf: (T) -> String,
    currentType: Int?,
    ourSet: Boolean,
): T? {
    if (ourSet && currentType == inputType) return null
    val sameType = candidates.filter { typeOf(it) == inputType }
    return sameType.firstOrNull { addressOf(it) == inputAddress } ?: sameType.firstOrNull()
}

/**
 * The mic choice notice (SWIRL-115), process-wide like [ActiveMic]: "Bluetooth mic disconnected,
 * using phone mic" while the routed input is not the chosen external mic, null otherwise. Only
 * the routing that holds the newest [owner] token writes it.
 */
object MicNotice {
    private val current = MutableStateFlow<String?>(null)

    val text: StateFlow<String?> = current.asStateFlow()

    val owner = CaptureOwnership()

    fun set(token: Long, text: String?) {
        synchronized(owner) { if (owner.isCurrent(token)) current.value = text }
    }
}
