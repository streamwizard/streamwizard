package com.streamwizard.irl.net

import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.isSuccess
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

@Serializable
data class ApiUser(
    val id: String,
    val email: String? = null,
    @SerialName("user_metadata") val userMetadata: JsonObject? = null,
)

/** Non-2xx API response. [message] comes from the server's error body, never from request data. */
class ApiException(val status: Int, message: String) : Exception(message)

/** `GET {supabaseUrl}/auth/v1/user` through the authenticated client ("Check API" on Home). */
class SupabaseUserApi(private val client: HttpClient, supabaseUrl: String) {

    private val userUrl = "${supabaseUrl.trimEnd('/')}/auth/v1/user"

    suspend fun currentUser(): ApiUser {
        val response = client.get(userUrl)
        val body = response.bodyAsText()
        if (!response.status.isSuccess()) {
            throw ApiException(response.status.value, errorMessageOf(body) ?: response.status.description)
        }
        return json.decodeFromString(ApiUser.serializer(), body)
    }

    private companion object {
        val json = Json { ignoreUnknownKeys = true }
        val ERROR_KEYS = listOf("msg", "message", "error_description", "error")

        fun errorMessageOf(body: String): String? = runCatching {
            val obj = json.parseToJsonElement(body).jsonObject
            ERROR_KEYS.firstNotNullOfOrNull { (obj[it] as? JsonPrimitive)?.content }?.take(200)
        }.getOrNull()
    }
}
