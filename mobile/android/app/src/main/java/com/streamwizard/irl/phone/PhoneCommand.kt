package com.streamwizard.irl.phone

import com.streamwizard.irl.chat.bool
import com.streamwizard.irl.chat.long
import com.streamwizard.irl.chat.str
import com.streamwizard.irl.media.camera.Facing
import com.streamwizard.irl.media.gl.StreamCover
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.floatOrNull

/** ws-server channel of what a workflow asks this phone (`@repo/schemas/workflow-phone.ts`). */
const val PHONE_CHANNEL = "workflow.phone"

/** The longest countdown the website offers. */
private const val COUNTDOWN_MAX_S = 10L

/** The schema's own limits (`PHONE_MESSAGE_MAX_SECONDS`, `PHONE_BACK_AFTER_MAX_SECONDS`). */
private const val MESSAGE_MAX_S = 60L
private const val BACK_AFTER_MAX_S = 600L

/** [on]: null for a switch or a blink. */
enum class FlashlightChange(val wire: String, val on: Boolean? = null) { ON("on", true), OFF("off", false), TOGGLE("toggle"), BLINK("blink") }

enum class SecondCameraChange(val wire: String) { ON("on"), OFF("off"), SWAP("swap") }

/** One thing a workflow asks the phone. [id] is the same when it is sent again. */
sealed interface PhoneCommand {
    val id: String

    /** A photo of the stream, after [countdownS] seconds (0: at once); [sound] and [buzz] at every number and for the photo; [keep]: one in the gallery too. */
    data class Photo(
        override val id: String,
        val countdownS: Int,
        val viewersSee: Boolean,
        val keep: Boolean,
        val sound: Boolean = false,
        val buzz: Boolean = false,
    ) : PhoneCommand

    /** What [PhoneActions] does. `backAfterS`: the phone puts it back after that many seconds; 0: it stays. */
    sealed interface Action : PhoneCommand

    data class Message(override val id: String, val text: String, val seconds: Int, val buzz: Boolean) : Action
    data class Say(override val id: String, val text: String) : Action
    data class Alert(override val id: String, val sound: Boolean, val buzz: Boolean) : Action
    data class Flashlight(override val id: String, val change: FlashlightChange, val backAfterS: Int) : Action
    /** [to] null: the other one. */
    data class Camera(override val id: String, val to: Facing?, val backAfterS: Int) : Action
    /** [zoom] 1: the camera's normal view. */
    data class Zoom(override val id: String, val zoom: Float, val backAfterS: Int) : Action
    /** [muted] null: the other way around. */
    data class Microphone(override val id: String, val muted: Boolean?, val backAfterS: Int) : Action
    /** [StreamCover.None]: the camera again. */
    data class Cover(override val id: String, val cover: StreamCover) : Action
    data class SecondCamera(override val id: String, val change: SecondCameraChange) : Action
}

/** A frame's payload; null for a command, or a choice in one, that this build does not know. */
fun parsePhoneCommand(p: JsonObject): PhoneCommand? {
    val id = p.str("id") ?: return null
    return when (p.str("command")) {
        "snapshot" -> PhoneCommand.Photo(
            id,
            countdownS = (p.long("countdown") ?: 0L).coerceIn(0L, COUNTDOWN_MAX_S).toInt(),
            viewersSee = p.str("show") == "viewers",
            keep = p.bool("keep") == true,
            sound = p.bool("sound") == true,
            buzz = p.bool("buzz") == true,
        )
        "message" -> p.text()?.let { PhoneCommand.Message(id, it, (p.long("seconds") ?: 10L).coerceIn(1L, MESSAGE_MAX_S).toInt(), p.bool("buzz") == true) }
        "say" -> p.text()?.let { PhoneCommand.Say(id, it) }
        "alert" -> when (p.str("how")) {
            "both" -> PhoneCommand.Alert(id, sound = true, buzz = true)
            "sound" -> PhoneCommand.Alert(id, sound = true, buzz = false)
            "buzz" -> PhoneCommand.Alert(id, sound = false, buzz = true)
            else -> null
        }
        "flashlight" -> FlashlightChange.entries.find { it.wire == p.str("action") }?.let { PhoneCommand.Flashlight(id, it, p.backAfterS()) }
        "camera" -> when (p.str("to")) {
            "front" -> PhoneCommand.Camera(id, Facing.FRONT, p.backAfterS())
            "back" -> PhoneCommand.Camera(id, Facing.BACK, p.backAfterS())
            "other" -> PhoneCommand.Camera(id, null, p.backAfterS())
            else -> null
        }
        "zoom" -> (p["zoom"] as? JsonPrimitive)?.floatOrNull?.takeIf { it.isFinite() && it > 0f }?.let { PhoneCommand.Zoom(id, it, p.backAfterS()) }
        "microphone" -> when (p.str("action")) {
            "mute" -> PhoneCommand.Microphone(id, muted = true, p.backAfterS())
            "unmute" -> PhoneCommand.Microphone(id, muted = false, p.backAfterS())
            "toggle" -> PhoneCommand.Microphone(id, muted = null, p.backAfterS())
            else -> null
        }
        "cover" -> when (p.str("show")) {
            "privacy" -> PhoneCommand.Cover(id, StreamCover.Privacy)
            "starting_soon" -> PhoneCommand.Cover(id, StreamCover.StartingSoon)
            "camera" -> PhoneCommand.Cover(id, StreamCover.None)
            else -> null
        }
        "second_camera" -> SecondCameraChange.entries.find { it.wire == p.str("action") }?.let { PhoneCommand.SecondCamera(id, it) }
        else -> null
    }
}

private fun JsonObject.text(): String? = str("text")?.takeIf { it.isNotBlank() }

private fun JsonObject.backAfterS(): Int = (long("backAfter") ?: 0L).coerceIn(0L, BACK_AFTER_MAX_S).toInt()
