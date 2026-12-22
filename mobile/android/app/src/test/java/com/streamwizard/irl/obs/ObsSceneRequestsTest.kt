package com.streamwizard.irl.obs

import com.streamwizard.irl.net.ObsCommandError
import com.streamwizard.irl.net.ObsCommandResult
import com.streamwizard.irl.net.ObsScene
import com.streamwizard.irl.net.ObsScenes
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SWIRL-431: the scene requests and events on top of [ObsSocket]. */
@OptIn(ExperimentalCoroutinesApi::class)
class ObsSceneRequestsTest {

    /** Runs [call] on a connected socket and answers its one request; returns the result and the request's `d`. */
    private fun <T> TestScope.answered(call: suspend ObsSocket.() -> T, result: Boolean, code: Int = 100, data: String? = null): Pair<T, JsonObject> {
        val rig = ObsRig(this)
        rig.connect()
        val r = async { rig.socket.call() }
        runCurrent()
        val request = rig.requests().single()
        rig.respond(request["requestId"]!!.jsonPrimitive.content, result, code, data)
        runCurrent()
        rig.socket.stop()
        return r.getCompleted() to request
    }

    @Test
    fun `GetSceneList comes in the OBS UI's order with the program scene`() = runTest {
        val (result, request) = answered(
            { listScenes() },
            true,
            data = """{"currentProgramSceneUuid":"b","currentProgramSceneName":"Live","scenes":[
                {"sceneIndex":0,"sceneName":"BRB","sceneUuid":"c"},
                {"sceneIndex":1,"sceneName":"Live","sceneUuid":"b"},
                {"sceneIndex":2,"sceneName":"no uuid"},
                {"sceneIndex":3,"sceneName":"","sceneUuid":"d"},
                {"sceneIndex":4,"sceneName":"Intro","sceneUuid":"a"}]}""",
        )
        assertEquals("GetSceneList", request["requestType"]!!.jsonPrimitive.content)
        assertEquals(
            ObsCommandResult.Ok(ObsScenes("b", listOf(ObsScene("a", "Intro"), ObsScene("d", "d"), ObsScene("b", "Live"), ObsScene("c", "BRB")))),
            result,
        )
    }

    @Test
    fun `a malformed answer is FAILED`() = runTest {
        assertEquals(ObsCommandResult.Failed(ObsCommandError.FAILED), answered({ listScenes() }, true, data = """{"scenes":"x"}""").first)
        assertEquals(ObsCommandResult.Failed(ObsCommandError.FAILED), answered({ listScenes() }, true).first)
        assertEquals(ObsCommandResult.Ok(ObsScenes(null, emptyList())), answered({ listScenes() }, true, data = """{"scenes":[]}""").first)
    }

    @Test
    fun `SetCurrentProgramScene sends the uuid, a gone scene and a refusal map to their codes`() = runTest {
        val (ok, request) = answered({ switchScene("b") }, true)
        assertEquals(ObsCommandResult.Ok("b"), ok)
        assertEquals("SetCurrentProgramScene", request["requestType"]!!.jsonPrimitive.content)
        assertEquals(buildJsonObject { put("sceneUuid", "b") }, request["requestData"])
        assertEquals(ObsCommandResult.Failed(ObsCommandError.UNKNOWN_SCENE), answered({ switchScene("gone") }, false, 600).first)
        assertEquals(ObsCommandResult.Failed(ObsCommandError.OBS_REFUSED), answered({ switchScene("b") }, false, 204).first)
    }

    private fun event(json: String) = obsSceneEvent(Json.parseToJsonElement(json).jsonObject)

    @Test
    fun `scene events map, others are dropped`() {
        assertEquals(
            ObsSceneEvent.Changed(ObsSceneChange("u1", "Live")),
            event("""{"eventType":"CurrentProgramSceneChanged","eventIntent":4,"eventData":{"sceneName":"Live","sceneUuid":"u1"}}"""),
        )
        for (type in listOf("SceneListChanged", "SceneCreated", "SceneRemoved", "SceneNameChanged")) {
            assertEquals(type, ObsSceneEvent.ListChanged, event("""{"eventType":"$type","eventIntent":4,"eventData":{}}"""))
        }
        assertNull(event("""{"eventType":"CurrentProgramSceneChanged","eventData":{"sceneName":"Live"}}"""))
        assertNull(event("""{"eventType":"InputCreated","eventData":{}}"""))
    }

    @Test
    fun `GetSceneItemList comes top first, a group is one item, broken entries drop`() = runTest {
        val (result, request) = answered(
            { listSceneItems("s1") },
            true,
            data = """{"sceneItems":[
                {"sceneItemId":1,"sceneItemIndex":0,"sourceName":"Camera","sceneItemEnabled":true,"isGroup":null},
                {"sceneItemId":7,"sceneItemIndex":2,"sourceName":"Alerts","sceneItemEnabled":false,"isGroup":true},
                {"sceneItemIndex":3,"sourceName":"no id","sceneItemEnabled":true},
                {"sceneItemId":9,"sceneItemIndex":4,"sourceName":"no state"},
                {"sceneItemId":4,"sceneItemIndex":1,"sourceName":"","sceneItemEnabled":true}]}""",
        )
        assertEquals("GetSceneItemList", request["requestType"]!!.jsonPrimitive.content)
        assertEquals(buildJsonObject { put("sceneUuid", "s1") }, request["requestData"])
        assertEquals(
            ObsCommandResult.Ok(listOf(ObsSceneItem(7, "Alerts", false), ObsSceneItem(4, "#4", true), ObsSceneItem(1, "Camera", true))),
            result,
        )
        assertEquals(ObsCommandResult.Failed(ObsCommandError.FAILED), answered({ listSceneItems("s1") }, true, data = """{"sceneItems":{}}""").first)
        assertEquals(ObsCommandResult.Failed(ObsCommandError.FAILED), answered({ listSceneItems("s1") }, true).first)
    }

    @Test
    fun `SetSceneItemEnabled sends scene, item and state`() = runTest {
        val (ok, request) = answered({ setSceneItemEnabled("s1", 7, false) }, true)
        assertEquals(ObsCommandResult.Ok(Unit), ok)
        assertEquals("SetSceneItemEnabled", request["requestType"]!!.jsonPrimitive.content)
        assertEquals(
            buildJsonObject {
                put("sceneUuid", "s1")
                put("sceneItemId", 7)
                put("sceneItemEnabled", false)
            },
            request["requestData"],
        )
        assertEquals(ObsCommandResult.Failed(ObsCommandError.UNKNOWN_SCENE), answered({ setSceneItemEnabled("s1", 7, true) }, false, 600).first)
    }

    @Test
    fun `scene item events map, malformed ones drop`() {
        assertEquals(
            ObsSceneEvent.ItemEnabled("s1", 7, false),
            event("""{"eventType":"SceneItemEnableStateChanged","eventData":{"sceneName":"Live","sceneUuid":"s1","sceneItemId":7,"sceneItemEnabled":false}}"""),
        )
        for (type in listOf("SceneItemCreated", "SceneItemRemoved", "SceneItemListReindexed")) {
            assertEquals(type, ObsSceneEvent.ItemsChanged("s1"), event("""{"eventType":"$type","eventData":{"sceneUuid":"s1","sceneItems":[]}}"""))
        }
        assertNull(event("""{"eventType":"SceneItemEnableStateChanged","eventData":{"sceneUuid":"s1","sceneItemId":7}}"""))
        assertNull(event("""{"eventType":"SceneItemEnableStateChanged","eventData":{"sceneUuid":"s1","sceneItemId":"x","sceneItemEnabled":true}}"""))
        assertNull(event("""{"eventType":"SceneItemCreated","eventData":{}}"""))
    }
}
