package com.streamwizard.irl.overlay

import com.streamwizard.irl.net.ApiException
import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.isSuccess
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/** One of the user's StreamWizard overlay scenes. [slug] is a credential: [toString] leaves it out. */
@Serializable
data class OverlayScene(
    val id: String,
    val name: String,
    val slug: String,
    val width: Int,
    val height: Int,
    @SerialName("is_active") val isActive: Boolean = false,
) {
    override fun toString() = "OverlayScene(id=$id, name=$name, ${width}x$height, isActive=$isActive)"
}

/** `GET {supabaseUrl}/rest/v1/overlay_scenes` through the authenticated client; row-level security returns the owner's rows only. */
class OverlayScenes(private val client: HttpClient, supabaseUrl: String) {

    private val scenesUrl = "${supabaseUrl.trimEnd('/')}/rest/v1/overlay_scenes?select=id,name,slug,width,height,is_active&order=name"

    suspend fun list(): List<OverlayScene> {
        val response = client.get(scenesUrl)
        val body = response.bodyAsText()
        // The status text only: a PostgREST error body can quote the request.
        if (!response.status.isSuccess()) throw ApiException(response.status.value, response.status.description)
        return parse(body)
    }

    internal companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /** A bad body throws without its text: a serialization message quotes the body, slugs included. */
        fun parse(body: String): List<OverlayScene> = try {
            json.decodeFromString(ListSerializer(OverlayScene.serializer()), body)
        } catch (_: IllegalArgumentException) { // SerializationException is one
            throw IllegalStateException("unreadable overlay_scenes response")
        }
    }
}
