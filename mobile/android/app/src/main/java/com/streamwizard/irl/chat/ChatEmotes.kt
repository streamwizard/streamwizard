package com.streamwizard.irl.chat

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.net.URI

/*
 * Emotes of a chat message (SWIRL-364). Twitch's own come as `type:"emote"` fragments; 7TV/BTTV/FFZ
 * come from ws-server as `third_party_emotes` (name -> {url_2x, ...}), for whole words of the text
 * fragments only. Frame data is untrusted: only https image URLs, anything else stays text.
 * SWIRL-432: animated Twitch emotes, GIF fragments, and the URL checks for badges and avatars.
 */

private val TWITCH_EMOTE_ID = Regex("[A-Za-z0-9_]+")
// Not whitespace as JS `\s` defines it (the bot splits words for `third_party_emotes` that way).
// Spelled out: Android's ICU regex rejects the `(?U)` flag (crash on load), the JVM in tests accepts it.
private val WORD = Regex("[^\\s\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+")
private val THIRD_PARTY_HOSTS = setOf("cdn.7tv.app", "cdn.betterttv.net", "cdn.frankerfacez.com")
private const val TWITCH_CDN = "static-cdn.jtvnw.net"

/** [text] as parts; with no usable fragments the text is one text fragment. A malformed emote stays its text. */
internal fun messageParts(text: String, fragments: JsonArray?, thirdParty: JsonObject?): List<ChatPart> {
    val urls = thirdParty?.let(::thirdPartyUrls).orEmpty()
    val parts = mutableListOf<ChatPart>()
    for (f in fragments.orEmpty()) {
        if (f !is JsonObject) continue
        val fragText = f.str("text") ?: continue
        when (f.str("type")) {
            "emote" -> {
                val emote = f["emote"] as? JsonObject
                val id = emote?.str("id")?.takeIf { TWITCH_EMOTE_ID.matches(it) }
                val animated = (emote?.get("format") as? JsonArray)?.any { (it as? JsonPrimitive)?.content == "animated" } == true
                // An emote needs a name: it is what TalkBack reads (and Compose refuses an empty one).
                if (id == null || fragText.isBlank()) parts.addText(fragText) else parts += ChatPart.Emote(fragText, twitchEmoteUrl(id, animated))
            }
            // Twitch says to use the GIF URL as it is: it is checked, never changed.
            "gif" -> {
                val url = (f["gif"] as? JsonObject)?.str("url")?.takeIf(::isGifUrl)
                if (url == null) parts.addText(fragText) else parts += ChatPart.Gif(fragText.ifBlank { "GIF" }, url)
            }
            "text" -> parts.addWords(fragText, urls)
            else -> parts.addText(fragText)
        }
    }
    if (parts.isEmpty()) parts.addWords(text, urls)
    return parts
}

internal fun twitchEmoteUrl(id: String, animated: Boolean = false) =
    "https://static-cdn.jtvnw.net/emoticons/v2/$id/${if (animated) "animated" else "static"}/dark/2.0"

/** A Twitch emote [url] as its still image ([twitchEmoteUrl] static); any other URL unchanged. */
internal fun stillTwitchEmoteUrl(url: String) = if (twitchImageUrl(url) == null) url else url.replace("/animated/dark/", "/static/dark/")

/** [url] when it is an https image on Twitch's CDN (badges, avatars), else null. */
internal fun twitchImageUrl(url: String?): String? = url?.takeIf { u -> httpsOn(u) { it == TWITCH_CDN } }

/** A Twitch profile picture as [twitchImageUrl], the 300x300 swapped for Twitch's 70x70: it shows at about 20 dp. */
internal fun twitchAvatarUrl(url: String?): String? = twitchImageUrl(url)?.replace("-300x300.", "-70x70.")

/** GIPHY serves Twitch's chat GIFs (the web overlay's CSP allows `*.giphy.com` for them). */
internal fun isGifUrl(url: String) = httpsOn(url) { it == "giphy.com" || it.endsWith(".giphy.com") }

/** Name -> url_2x of the entries that are well formed, https and on a known emote CDN; the rest are left out. */
private fun thirdPartyUrls(emotes: JsonObject): Map<String, String> = emotes.mapNotNull { (name, value) ->
    val url = (value as? JsonObject)?.str("url_2x")?.takeIf(::isEmoteCdnUrl)
    url?.let { name to it }
}.toMap()

/** A 7TV, BTTV or FFZ emote image (SWIRL-433: the chat settings can show those as words). */
internal fun isEmoteCdnUrl(url: String) = httpsOn(url) { it in THIRD_PARTY_HOSTS }

/** https, no user info or port, and a host [host] accepts. */
private fun httpsOn(url: String, host: (String) -> Boolean): Boolean {
    val uri = runCatching { URI(url) }.getOrNull() ?: return false
    return uri.scheme == "https" && uri.rawUserInfo == null && uri.port == -1 && uri.host?.let(host) == true
}

/**
 * The fragments without the first [head] and last [tail] characters of their text (a reply's
 * "@name " and /me's ACTION markers). A fragment cut in part becomes a text fragment.
 */
internal fun JsonArray.trimText(head: Int, tail: Int): JsonArray {
    val out = mapNotNull { it as? JsonObject }.toMutableList()
    var cut = head
    while (cut > 0 && out.isNotEmpty()) {
        val t = out.first().str("text").orEmpty()
        if (t.length <= cut) out.removeAt(0) else out[0] = out[0].withText(t.substring(cut))
        cut -= t.length
    }
    cut = tail
    while (cut > 0 && out.isNotEmpty()) {
        val t = out.last().str("text").orEmpty()
        if (t.length <= cut) out.removeAt(out.lastIndex) else out[out.lastIndex] = out.last().withText(t.dropLast(cut))
        cut -= t.length
    }
    return JsonArray(out)
}

private fun JsonObject.withText(text: String) = JsonObject(this + mapOf("type" to JsonPrimitive("text"), "text" to JsonPrimitive(text)))

/** Whole words that are third-party emote names become emotes; the spaces between stay text. */
private fun MutableList<ChatPart>.addWords(text: String, urls: Map<String, String>) {
    if (urls.isEmpty()) return addText(text)
    var at = 0
    for (word in WORD.findAll(text)) {
        val url = urls[word.value] ?: continue
        addText(text.substring(at, word.range.first))
        add(ChatPart.Emote(word.value, url))
        at = word.range.last + 1
    }
    addText(text.substring(at))
}

/** Appends [text], merged into a text part just before it. */
private fun MutableList<ChatPart>.addText(text: String) {
    if (text.isEmpty()) return
    val last = lastOrNull()
    if (last is ChatPart.Text) set(lastIndex, ChatPart.Text(last.text + text)) else add(ChatPart.Text(text))
}
