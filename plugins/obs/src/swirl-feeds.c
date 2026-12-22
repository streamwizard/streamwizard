/* SPDX-License-Identifier: GPL-2.0-or-later */
/* The source properties' feed picker (SWIRL-229); see swirl-feeds.h. */

#include "swirl-feeds.h"

#include "swirl_core.h"

#include <stdio.h>
#include <string.h>

const char *swirl_feeds_subscribe_key(obs_data_t *settings)
{
	const char *feed = obs_data_get_string(settings, "feed_id");
	return feed && feed[0] ? feed : obs_data_get_string(settings, "output_key");
}

const char *swirl_feeds_info_key(int state, uint32_t count, bool saved_missing)
{
	switch (state) {
	case SWIRL_FEEDS_NOT_CONFIGURED:
	case SWIRL_FEEDS_NOT_LOGGED_IN:
		return "FeedsNotLoggedIn";
	case SWIRL_FEEDS_FORBIDDEN:
		return "FeedsNoAccess";
	case SWIRL_FEEDS_ERROR:
		return "FeedsLoadFailed";
	case SWIRL_FEEDS_READY:
		if (count == 0)
			return "FeedsEmpty";
		return saved_missing ? "FeedsSavedNotFound" : NULL;
	default: /* none yet, fetching */
		return "FeedsLoading";
	}
}

struct add_ctx {
	obs_property_t *list;
	const char *saved;
	bool found;
};

static void add_feed(void *user, const char *id, const char *name)
{
	struct add_ctx *c = user;
	obs_property_list_add_string(c->list, name[0] ? name : id, id);
	if (strcmp(id, c->saved) == 0)
		c->found = true;
}

/* Starts waiting for a fetch the properties asked for. */
static void watch_fetch(struct swirl_feeds_watch *w, int state, uint32_t shown_generation)
{
	if (!w || state != SWIRL_FEEDS_FETCHING)
		return;
	atomic_store(&w->generation, shown_generation);
	atomic_store(&w->waiting, true);
}

static bool refresh_clicked(obs_properties_t *props, obs_property_t *p, void *data)
{
	UNUSED_PARAMETER(props);
	UNUSED_PARAMETER(p);
	struct swirl_feeds_watch *w = data;
	swirl_feeds_status st;
	swirl_feeds_get_status(&st);
	watch_fetch(w, swirl_feeds_request(0), st.generation);
	/* Rebuilt now (shows "loading"), and again when the list is in. */
	return true;
}

static bool settings_allow_pick(obs_data_t *settings);

void swirl_feeds_add_properties(obs_properties_t *props, obs_data_t *settings, struct swirl_feeds_watch *watch)
{
	const char *saved = settings ? obs_data_get_string(settings, "feed_id") : "";
	if (!saved)
		saved = "";
	obs_property_t *list = obs_properties_add_list(props, "feed_id", obs_module_text("Feed"), OBS_COMBO_TYPE_LIST,
						       OBS_COMBO_FORMAT_STRING);
	obs_property_list_add_string(list, obs_module_text("FeedNone"), "");
	struct add_ctx c = {.list = list, .saved = saved, .found = saved[0] == '\0'};
	swirl_feeds_status st;
	swirl_feeds_list(&st, add_feed, &c);
	if (!c.found) {
		/* Keep the saved id an item, or OBS would drop the value. */
		const char *label = st.state == SWIRL_FEEDS_READY ? "FeedSavedNotFound" : "FeedSavedNotLoaded";
		obs_property_list_add_string(list, obs_module_text(label), saved);
	}
	const char *info = swirl_feeds_info_key(st.state, st.count, !c.found);
	if (info)
		obs_properties_add_text(props, "feed_info", obs_module_text(info), OBS_TEXT_INFO);
	obs_properties_add_button2(props, "feed_refresh", obs_module_text("FeedsRefresh"), refresh_clicked, watch);
	watch_fetch(watch, swirl_feeds_request(SWIRL_FEEDS_MAX_AGE_MS), st.generation);
	if (watch && settings_allow_pick(settings))
		atomic_store(&watch->pick_pending, true); /* SWIRL-408: also with a fresh list */
}

/* Rule parts 2 and 3 of the auto-pick: no user value for feed_id, no output_key. */
static bool settings_allow_pick(obs_data_t *settings)
{
	if (!settings || obs_data_has_user_value(settings, "feed_id"))
		return false;
	const char *key = obs_data_get_string(settings, "output_key");
	return !key || !key[0];
}

bool swirl_feeds_should_auto_pick(obs_data_t *settings, int state, uint32_t count)
{
	return state == SWIRL_FEEDS_READY && count == 1 && settings_allow_pick(settings);
}

void swirl_feeds_start_auto_pick(struct swirl_feeds_watch *watch, obs_data_t *settings)
{
	if (!settings_allow_pick(settings))
		return;
	/* Max age 0: a cached error or empty list from before must not decide. */
	swirl_feeds_request(0);
	atomic_store(&watch->pick_pending, true);
}

struct one_ctx {
	char id[SWIRL_FEEDS_ID_MAX];
};

static void take_id(void *user, const char *id, const char *name)
{
	UNUSED_PARAMETER(name);
	struct one_ctx *c = user;
	/* A truncated id would subscribe to the wrong feed: no pick then. */
	if ((size_t)snprintf(c->id, sizeof c->id, "%s", id) >= sizeof c->id)
		c->id[0] = '\0';
}

bool swirl_feeds_pick_id(obs_data_t *settings, char out[SWIRL_FEEDS_ID_MAX])
{
	struct one_ctx c = {.id = ""};
	swirl_feeds_status st;
	swirl_feeds_list(&st, take_id, &c); /* status and list in one call: count matches */
	if (!swirl_feeds_should_auto_pick(settings, st.state, st.count) || !c.id[0])
		return false;
	memcpy(out, c.id, sizeof c.id);
	return true;
}

/* Writes the only feed's id to the source when the rule holds. */
static bool auto_pick(obs_source_t *source)
{
	char id[SWIRL_FEEDS_ID_MAX];
	obs_data_t *settings = obs_source_get_settings(source);
	bool pick = swirl_feeds_pick_id(settings, id);
	obs_data_release(settings);
	if (!pick)
		return false;
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "feed_id", id);
	obs_source_update(source, d); /* swirl_source_update resubscribes */
	obs_data_release(d);
	return true;
}

void swirl_feeds_tick(struct swirl_feeds_watch *watch)
{
	if (!atomic_load(&watch->waiting) && !atomic_load(&watch->pick_pending))
		return;
	swirl_feeds_status st;
	swirl_feeds_get_status(&st);
	if (st.state == SWIRL_FEEDS_FETCHING)
		return;
	/* Compare-exchange: never clear a wait the UI set after the load above. */
	bool waited = true;
	waited = atomic_compare_exchange_strong(&watch->waiting, &waited, false);
	bool picked = false;
	if (st.state == SWIRL_FEEDS_ERROR) {
		/* Keep pick_pending; at most one fetch per max age, no busy loop. */
		if (atomic_load(&watch->pick_pending))
			swirl_feeds_request(SWIRL_FEEDS_MAX_AGE_MS);
	} else if (atomic_exchange(&watch->pick_pending, false) || waited) {
		picked = auto_pick(watch->source);
	}
	if (picked || (waited && st.generation != atomic_load(&watch->generation)))
		obs_source_update_properties(watch->source);
}
