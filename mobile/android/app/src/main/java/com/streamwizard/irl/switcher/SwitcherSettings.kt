package com.streamwizard.irl.switcher

import java.time.Instant
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/*
 * The auto switcher as the rest-api works it out for the app (SWIRL-491, `GET /api/auto-switcher`):
 * the app holds no copy of the place numbers or the rules, it draws what the server says. Every
 * field has a default and unknown words stay strings, so a newer or older server never breaks it.
 */

/** NONE: no setup yet; OFF: turned off on the website; ON: it runs. */
enum class SwitcherSetup { NONE, OFF, ON }

/** A place card: its id ("city"), words and frozen time. */
data class SwitcherPlace(val id: String, val title: String, val blurb: String, val frozenS: Int)

data class SwitcherScene(val uuid: String, val name: String?)

/** A hold; [expiresAtMs] wall clock, null: until released. */
data class SwitcherHold(val sceneUuid: String, val sceneName: String?, val expiresAtMs: Long?) {
    fun activeAt(nowMs: Long): Boolean = expiresAtMs == null || expiresAtMs > nowMs
}

data class SwitcherSettings(
    val setup: SwitcherSetup,
    /** A place id, or [OWN_PLACE]. */
    val place: String,
    /** The own values' card shows. */
    val ownValues: Boolean,
    val ownFrozenS: Int?,
    val frozenS: Int,
    /** The place's own number when [frozenS] differs from it ("Changed by you. City uses 3 s."). */
    val placeFrozenS: Int?,
    val frozenMinS: Int,
    val frozenMaxS: Int,
    /** Below this the sentence says a short dip also switches. */
    val shortDipBelowS: Int,
    val places: List<SwitcherPlace>,
    val live: List<SwitcherScene>,
    val low: SwitcherScene?,
    val offline: SwitcherScene?,
    val hold: SwitcherHold?,
) {
    /** The place the values belong to, or null on own values. */
    val placeCard: SwitcherPlace? get() = places.find { it.id == place }

    /** The saved scenes the switcher drives: a scene outside them pauses it. */
    val managedUuids: Set<String> get() = (live + listOfNotNull(low, offline)).mapTo(HashSet()) { it.uuid }

    /** How it looks right after a tap on [id], until the server answers. */
    fun withPlace(id: String): SwitcherSettings {
        val frozen = if (id == OWN_PLACE) ownFrozenS ?: frozenS else places.find { it.id == id }?.frozenS ?: frozenS
        return copy(place = id, frozenS = frozen, placeFrozenS = null)
    }

    /** How it looks with the frozen time at [seconds] (kept in range), until the server answers. */
    fun withFrozen(seconds: Int): SwitcherSettings {
        val s = seconds.coerceIn(frozenMinS, frozenMaxS)
        return copy(frozenS = s, placeFrozenS = placeCard?.frozenS?.takeIf { it != s })
    }

    companion object {
        const val OWN_PLACE = "own"
    }
}

@Serializable
private data class PlaceDto(val id: String = "", val title: String = "", val blurb: String = "", @SerialName("frozen_s") val frozenS: Int = 0)

@Serializable
private data class SceneDto(val uuid: String = "", val name: String? = null)

@Serializable
private data class ScenesDto(val live: List<SceneDto> = emptyList(), val low: SceneDto? = null, val offline: SceneDto? = null)

@Serializable
private data class HoldDto(
    @SerialName("scene_uuid") val sceneUuid: String = "",
    @SerialName("scene_name") val sceneName: String? = null,
    @SerialName("expires_at") val expiresAt: String? = null,
)

@Serializable
private data class SettingsDto(
    val setup: String = "",
    val place: String = "",
    @SerialName("own_values") val ownValues: Boolean = false,
    @SerialName("own_frozen_s") val ownFrozenS: Int? = null,
    @SerialName("frozen_s") val frozenS: Int = 0,
    @SerialName("place_frozen_s") val placeFrozenS: Int? = null,
    @SerialName("frozen_min_s") val frozenMinS: Int = 1,
    @SerialName("frozen_max_s") val frozenMaxS: Int = 60,
    @SerialName("short_dip_switches_below_s") val shortDipBelowS: Int = 0,
    val places: List<PlaceDto> = emptyList(),
    val scenes: ScenesDto = ScenesDto(),
    val hold: HoldDto? = null,
)

private val json = Json { ignoreUnknownKeys = true }

private fun SceneDto.scene() = uuid.takeIf { it.isNotEmpty() }?.let { SwitcherScene(it, name) }

/** The read model, or null when it is not one (malformed, or no frozen time to show). */
internal fun parseSwitcherSettings(body: String): SwitcherSettings? {
    val d = runCatching { json.decodeFromString(SettingsDto.serializer(), body) }.getOrNull() ?: return null
    val setup = when (d.setup) {
        "on" -> SwitcherSetup.ON
        "none" -> SwitcherSetup.NONE
        // An unknown word: the website is where it gets sorted out.
        else -> SwitcherSetup.OFF
    }
    if (setup == SwitcherSetup.ON && d.frozenS <= 0) return null
    return SwitcherSettings(
        setup = setup,
        place = d.place,
        ownValues = d.ownValues,
        ownFrozenS = d.ownFrozenS,
        frozenS = d.frozenS,
        placeFrozenS = d.placeFrozenS,
        frozenMinS = d.frozenMinS,
        frozenMaxS = maxOf(d.frozenMinS, d.frozenMaxS),
        shortDipBelowS = d.shortDipBelowS,
        places = d.places.filter { it.id.isNotEmpty() && it.frozenS > 0 }.map { SwitcherPlace(it.id, it.title, it.blurb, it.frozenS) },
        live = d.scenes.live.mapNotNull { it.scene() },
        low = d.scenes.low?.scene(),
        offline = d.scenes.offline?.scene(),
        hold = d.hold?.takeIf { it.sceneUuid.isNotEmpty() }?.let { SwitcherHold(it.sceneUuid, it.sceneName, parseInstantMs(it.expiresAt)) },
    )
}

/** An ISO time as epoch ms; null for none or a malformed one. */
internal fun parseInstantMs(iso: String?): Long? = iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
