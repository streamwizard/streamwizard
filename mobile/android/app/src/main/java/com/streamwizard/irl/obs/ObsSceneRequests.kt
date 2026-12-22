package com.streamwizard.irl.obs

import com.streamwizard.irl.chat.str
import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.net.ObsScenes
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

/** Cloud OBS's program scene changed, by anyone. */
data class ObsSceneChange(val sceneUuid: String, val sceneName: String)

/** The OBS events the scene list follows. */
sealed interface ObsSceneEvent {
    data class Changed(val change: ObsSceneChange) : ObsSceneEvent

    /** A scene was added, removed, renamed or moved: the list is stale. */
    data object ListChanged : ObsSceneEvent

    /** A source in [sceneUuid] was shown or hidden (SWIRL-50). */
    data class ItemEnabled(val sceneUuid: String, val itemId: Int, val enabled: Boolean) : ObsSceneEvent

    /** A source was added to, removed from or moved in [sceneUuid]: its source list is stale. */
    data class ItemsChanged(val sceneUuid: String) : ObsSceneEvent
}

/** One top-level source of a scene (a group is one item; its children are not listed). */
data class ObsSceneItem(val id: Int, val name: String, val enabled: Boolean)

private val LIST_EVENTS = setOf("SceneListChanged", "SceneCreated", "SceneRemoved", "SceneNameChanged")
private val ITEM_LIST_EVENTS = setOf("SceneItemCreated", "SceneItemRemoved", "SceneItemListReindexed")

/** `GetSceneList`, in the OBS UI's order (OBS answers bottom-up). */
suspend fun ObsSocket.listScenes(): ObsCommandResult<ObsScenes> = when (val r = request("GetSceneList")) {
    is ObsCommandResult.Ok -> parseSceneList(r.value)?.let { ObsCommandResult.Ok(it) } ?: ObsCommandResult.Failed(ObsCommandError.FAILED)
    is ObsCommandResult.Failed -> r
}

/** `SetCurrentProgramScene`; the asked uuid on success. */
suspend fun ObsSocket.switchScene(sceneUuid: String): ObsCommandResult<String> =
    when (val r = request("SetCurrentProgramScene", buildJsonObject { put("sceneUuid", sceneUuid) })) {
        is ObsCommandResult.Ok -> ObsCommandResult.Ok(sceneUuid)
        is ObsCommandResult.Failed -> r
    }

/** `GetSceneItemList` of [sceneUuid], top first like the OBS UI (SWIRL-50). */
suspend fun ObsSocket.listSceneItems(sceneUuid: String): ObsCommandResult<List<ObsSceneItem>> =
    when (val r = request("GetSceneItemList", buildJsonObject { put("sceneUuid", sceneUuid) })) {
        is ObsCommandResult.Ok -> parseSceneItems(r.value)?.let { ObsCommandResult.Ok(it) } ?: ObsCommandResult.Failed(ObsCommandError.FAILED)
        is ObsCommandResult.Failed -> r
    }

/** `SetSceneItemEnabled`: shows or hides one source of [sceneUuid]. */
suspend fun ObsSocket.setSceneItemEnabled(sceneUuid: String, itemId: Int, enabled: Boolean): ObsCommandResult<Unit> =
    when (val r = request("SetSceneItemEnabled", buildJsonObject {
        put("sceneUuid", sceneUuid)
        put("sceneItemId", itemId)
        put("sceneItemEnabled", enabled)
    })) {
        is ObsCommandResult.Ok -> ObsCommandResult.Ok(Unit)
        is ObsCommandResult.Failed -> r
    }

private fun JsonObject.int(key: String) = (this[key] as? JsonPrimitive)?.intOrNull
private fun JsonObject.bool(key: String) = (this[key] as? JsonPrimitive)?.booleanOrNull

/**
 * A GetSceneItemList `responseData`, top first (OBS lists bottom-up by `sceneItemIndex`), or null
 * when malformed; an entry without an id or enabled state is dropped, one without a name shows its id.
 */
internal fun parseSceneItems(data: JsonObject): List<ObsSceneItem>? {
    val items = data["sceneItems"] as? JsonArray ?: return null
    return items.mapNotNull { e ->
        val o = e as? JsonObject ?: return@mapNotNull null
        val id = o.int("sceneItemId") ?: return@mapNotNull null
        val enabled = o.bool("sceneItemEnabled") ?: return@mapNotNull null
        (o.int("sceneItemIndex") ?: 0) to ObsSceneItem(id, o.str("sourceName")?.takeIf { it.isNotBlank() } ?: "#$id", enabled)
    }.sortedByDescending { it.first }.map { it.second }
}

/** A GetSceneList `responseData`, or null when malformed; an entry without a uuid is dropped, one without a name shows its uuid. */
internal fun parseSceneList(data: JsonObject): ObsScenes? {
    val scenes = data["scenes"] as? JsonArray ?: return null
    val list = scenes.mapNotNull { e ->
        val s = e as? JsonObject
        s?.str("sceneUuid")?.takeIf { it.isNotBlank() }?.let { ObsScene(it, s.str("sceneName")?.takeIf { n -> n.isNotBlank() } ?: it) }
    }
    return ObsScenes(data.str("currentProgramSceneUuid")?.takeIf { it.isNotBlank() }, list.reversed())
}

/** An event's `d` as a scene event; null for any other or a malformed one. */
internal fun obsSceneEvent(d: JsonObject): ObsSceneEvent? = when (d.str("eventType")) {
    "CurrentProgramSceneChanged" -> (d["eventData"] as? JsonObject)?.let { data ->
        data.str("sceneUuid")?.takeIf { it.isNotBlank() }?.let { ObsSceneEvent.Changed(ObsSceneChange(it, data.str("sceneName").orEmpty())) }
    }
    in LIST_EVENTS -> ObsSceneEvent.ListChanged
    "SceneItemEnableStateChanged" -> (d["eventData"] as? JsonObject)?.let { data ->
        val scene = data.str("sceneUuid")?.takeIf { it.isNotBlank() }
        val id = data.int("sceneItemId")
        val enabled = data.bool("sceneItemEnabled")
        if (scene != null && id != null && enabled != null) ObsSceneEvent.ItemEnabled(scene, id, enabled) else null
    }
    in ITEM_LIST_EVENTS -> (d["eventData"] as? JsonObject)?.str("sceneUuid")?.takeIf { it.isNotBlank() }?.let { ObsSceneEvent.ItemsChanged(it) }
    else -> null
}
