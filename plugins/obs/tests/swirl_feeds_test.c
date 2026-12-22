/* SPDX-License-Identifier: GPL-2.0-or-later */
/* Unit test for the feed picker (src/swirl-feeds.c, SWIRL-229): which key
 * the source subscribes with, the info lines, the list with a saved
 * feed_id that is not loaded or not found (kept as an item), the refresh
 * watch, the auto-pick rule and its create/tick flag (SWIRL-408), and the
 * locale keys. Real libobs properties and data; the core's
 * swirl_feeds_* and obs_module_text are stubs here. Run by ctest:
 *
 *   swirl-feeds-test plugins/obs/data/locale/en-US.ini
 */

#include "swirl-feeds.h"

#include "swirl_core.h"

#include <stdio.h>
#include <string.h>

static int failures;

#define CHECK(cond)                                                                      \
	do {                                                                             \
		if (!(cond)) {                                                           \
			fprintf(stderr, "%s:%d: FAIL: %s\n", __FILE__, __LINE__, #cond); \
			failures++;                                                      \
		}                                                                        \
	} while (0)

/* --- Stubs ------------------------------------------------------------- */

/* Labels come back as their locale key. */
const char *obs_module_text(const char *key)
{
	return key;
}

struct stub_feed {
	const char *id, *name;
};
static swirl_feeds_status g_st;
static const struct stub_feed *g_feeds;
static int g_request_answer;
static uint32_t g_last_max_age = 12345;

int swirl_feeds_request(uint32_t max_age_ms)
{
	g_last_max_age = max_age_ms;
	return g_request_answer;
}

void swirl_feeds_get_status(swirl_feeds_status *out)
{
	if (out)
		*out = g_st;
}

uint32_t swirl_feeds_list(swirl_feeds_status *out, swirl_feed_fn cb, void *user)
{
	if (out)
		*out = g_st;
	for (uint32_t i = 0; cb && i < g_st.count; i++)
		cb(user, g_feeds[i].id, g_feeds[i].name);
	return g_st.count;
}

/* --- Helpers ----------------------------------------------------------- */

static void set_list(int state, const struct stub_feed *feeds, uint32_t count, uint32_t generation)
{
	g_st.state = state;
	g_st.count = count;
	g_st.generation = generation;
	g_st.http_status = 0;
	g_feeds = feeds;
}

/* Builds the picker; returns its props (caller destroys). */
static obs_properties_t *build(const char *saved, struct swirl_feeds_watch *w)
{
	obs_properties_t *props = obs_properties_create();
	obs_data_t *settings = obs_data_create();
	obs_data_set_string(settings, "feed_id", saved);
	swirl_feeds_add_properties(props, settings, w);
	obs_data_release(settings);
	return props;
}

/* Builds the picker from given settings. */
static obs_properties_t *build_with(obs_data_t *settings, struct swirl_feeds_watch *w)
{
	obs_properties_t *props = obs_properties_create();
	swirl_feeds_add_properties(props, settings, w);
	return props;
}

static const char *info_of(obs_properties_t *props)
{
	obs_property_t *p = obs_properties_get(props, "feed_info");
	return p ? obs_property_description(p) : NULL;
}

/* The list's items as "label=value;" pairs. */
static void items_of(obs_properties_t *props, char *buf, size_t n)
{
	obs_property_t *list = obs_properties_get(props, "feed_id");
	buf[0] = '\0';
	size_t count = obs_property_list_item_count(list);
	for (size_t i = 0; i < count; i++) {
		size_t used = strlen(buf);
		snprintf(buf + used, n - used, "%s=%s;", obs_property_list_item_name(list, i),
			 obs_property_list_item_string(list, i));
	}
}

static bool streq(const char *a, const char *b)
{
	return a && b ? strcmp(a, b) == 0 : a == b;
}

/* --- Tests ------------------------------------------------------------- */

static void test_subscribe_key(void)
{
	obs_data_t *s = obs_data_create();
	CHECK(streq(swirl_feeds_subscribe_key(s), ""));
	obs_data_set_string(s, "output_key", "dev-key");
	CHECK(streq(swirl_feeds_subscribe_key(s), "dev-key"));
	obs_data_set_string(s, "feed_id", "0b6c1a8e-2f4d-4c1e-9a7b-3d5e6f708192");
	CHECK(streq(swirl_feeds_subscribe_key(s), "0b6c1a8e-2f4d-4c1e-9a7b-3d5e6f708192"));
	obs_data_set_string(s, "feed_id", "");
	CHECK(streq(swirl_feeds_subscribe_key(s), "dev-key"));
	obs_data_release(s);
}

static void test_info_keys(void)
{
	CHECK(streq(swirl_feeds_info_key(SWIRL_FEEDS_NOT_CONFIGURED, 0, false), "FeedsNotLoggedIn"));
	CHECK(streq(swirl_feeds_info_key(SWIRL_FEEDS_NOT_LOGGED_IN, 0, true), "FeedsNotLoggedIn"));
	CHECK(streq(swirl_feeds_info_key(SWIRL_FEEDS_FORBIDDEN, 0, false), "FeedsNoAccess"));
	CHECK(streq(swirl_feeds_info_key(SWIRL_FEEDS_ERROR, 0, false), "FeedsLoadFailed"));
	CHECK(streq(swirl_feeds_info_key(SWIRL_FEEDS_READY, 0, false), "FeedsEmpty"));
	CHECK(streq(swirl_feeds_info_key(SWIRL_FEEDS_READY, 2, false), NULL));
	CHECK(streq(swirl_feeds_info_key(SWIRL_FEEDS_READY, 2, true), "FeedsSavedNotFound"));
	CHECK(streq(swirl_feeds_info_key(SWIRL_FEEDS_NONE, 0, false), "FeedsLoading"));
	CHECK(streq(swirl_feeds_info_key(SWIRL_FEEDS_FETCHING, 0, false), "FeedsLoading"));
}

static const struct stub_feed two[] = {{"f-1", "Cam"}, {"f-2", ""}};

static void test_lists(void)
{
	char items[512];
	g_request_answer = SWIRL_FEEDS_READY;

	/* Loaded, the saved one on it: no extra item, no info line. */
	set_list(SWIRL_FEEDS_READY, two, 2, 1);
	obs_properties_t *p = build("f-2", NULL);
	items_of(p, items, sizeof items);
	CHECK(streq(items, "FeedNone=;Cam=f-1;f-2=f-2;"));
	CHECK(info_of(p) == NULL);
	CHECK(obs_properties_get(p, "feed_refresh") != NULL);
	CHECK(g_last_max_age == SWIRL_FEEDS_MAX_AGE_MS);
	obs_properties_destroy(p);

	/* Not loaded (after an OBS restart, the rest-api down): the saved id
	 * stays an item, so OBS keeps it selected. */
	set_list(SWIRL_FEEDS_ERROR, NULL, 0, 1);
	p = build("f-9", NULL);
	items_of(p, items, sizeof items);
	CHECK(streq(items, "FeedNone=;FeedSavedNotLoaded=f-9;"));
	CHECK(streq(info_of(p), "FeedsLoadFailed"));
	obs_properties_destroy(p);

	set_list(SWIRL_FEEDS_NONE, NULL, 0, 0);
	p = build("f-9", NULL);
	items_of(p, items, sizeof items);
	CHECK(streq(items, "FeedNone=;FeedSavedNotLoaded=f-9;"));
	CHECK(streq(info_of(p), "FeedsLoading"));
	obs_properties_destroy(p);

	/* Loaded, the saved one gone: kept, marked not found. */
	set_list(SWIRL_FEEDS_READY, two, 1, 2);
	p = build("f-2", NULL);
	items_of(p, items, sizeof items);
	CHECK(streq(items, "FeedNone=;Cam=f-1;FeedSavedNotFound=f-2;"));
	CHECK(streq(info_of(p), "FeedsSavedNotFound"));
	obs_properties_destroy(p);

	/* No saved feed, empty account; not logged in. */
	set_list(SWIRL_FEEDS_READY, NULL, 0, 3);
	p = build("", NULL);
	items_of(p, items, sizeof items);
	CHECK(streq(items, "FeedNone=;"));
	CHECK(streq(info_of(p), "FeedsEmpty"));
	obs_properties_destroy(p);
	set_list(SWIRL_FEEDS_NOT_LOGGED_IN, NULL, 0, 4);
	p = build("", NULL);
	CHECK(streq(info_of(p), "FeedsNotLoggedIn"));
	obs_properties_destroy(p);
}

static void test_watch(void)
{
	struct swirl_feeds_watch w;
	memset(&w, 0, sizeof w);
	/* Fresh list: no fetch, nothing to wait for. */
	set_list(SWIRL_FEEDS_READY, two, 2, 5);
	g_request_answer = SWIRL_FEEDS_READY;
	obs_properties_t *p = build("", &w);
	CHECK(!atomic_load(&w.waiting));
	obs_properties_destroy(p);

	/* Opening started a fetch: wait while it runs, stop once it is in. */
	g_request_answer = SWIRL_FEEDS_FETCHING;
	p = build("", &w);
	CHECK(atomic_load(&w.waiting));
	CHECK(atomic_load(&w.generation) == 5);
	g_st.state = SWIRL_FEEDS_FETCHING;
	swirl_feeds_tick(&w);
	CHECK(atomic_load(&w.waiting));
	set_list(SWIRL_FEEDS_READY, two, 2, 6);
	swirl_feeds_tick(&w); /* obs_source_update_properties(NULL): a no-op */
	CHECK(!atomic_load(&w.waiting));
	obs_properties_destroy(p);

	/* Refresh asks with max age 0. */
	p = build("", &w);
	atomic_store(&w.waiting, false);
	obs_property_t *button = obs_properties_get(p, "feed_refresh");
	CHECK(obs_property_button_clicked(button, NULL));
	CHECK(g_last_max_age == 0);
	CHECK(atomic_load(&w.waiting));
	obs_properties_destroy(p);
}

/* Settings as OBS hands them over: the source's defaults, then user values. */
static obs_data_t *source_settings(void)
{
	obs_data_t *s = obs_data_create();
	obs_data_set_default_string(s, "feed_id", "");
	obs_data_set_default_string(s, "output_key", "");
	return s;
}

static void test_auto_pick_rule(void)
{
	obs_data_t *s = source_settings();
	CHECK(swirl_feeds_should_auto_pick(s, SWIRL_FEEDS_READY, 1));
	CHECK(!swirl_feeds_should_auto_pick(s, SWIRL_FEEDS_READY, 2));
	CHECK(!swirl_feeds_should_auto_pick(s, SWIRL_FEEDS_READY, 0));
	CHECK(!swirl_feeds_should_auto_pick(s, SWIRL_FEEDS_FETCHING, 1));
	CHECK(!swirl_feeds_should_auto_pick(s, SWIRL_FEEDS_NOT_LOGGED_IN, 1));
	CHECK(!swirl_feeds_should_auto_pick(NULL, SWIRL_FEEDS_READY, 1));
	/* The user chose "None": a user value equal to the default is kept. */
	obs_data_set_string(s, "feed_id", "");
	CHECK(obs_data_has_user_value(s, "feed_id"));
	CHECK(!swirl_feeds_should_auto_pick(s, SWIRL_FEEDS_READY, 1));
	obs_data_set_string(s, "feed_id", "x");
	CHECK(!swirl_feeds_should_auto_pick(s, SWIRL_FEEDS_READY, 1));
	obs_data_release(s);
	/* A dev session's output key stays. */
	s = source_settings();
	obs_data_set_string(s, "output_key", "dev-key");
	CHECK(!swirl_feeds_should_auto_pick(s, SWIRL_FEEDS_READY, 1));
	obs_data_release(s);
}

static const struct stub_feed one[] = {{"f-1", "Cam"}};

/* The create/tick flag. No real source here (no obs_startup):
 * obs_source_get_settings(NULL) is NULL, so the write itself is not run. */
static void test_auto_pick_flag(void)
{
	struct swirl_feeds_watch w;
	memset(&w, 0, sizeof w);
	obs_data_t *s = source_settings();
	obs_data_set_string(s, "feed_id", "f-1");
	g_last_max_age = 12345;
	swirl_feeds_start_auto_pick(&w, s);
	CHECK(!atomic_load(&w.pick_pending));
	CHECK(g_last_max_age == 12345); /* a saved feed: no fetch */
	obs_data_release(s);

	s = source_settings();
	g_request_answer = SWIRL_FEEDS_FETCHING;
	set_list(SWIRL_FEEDS_FETCHING, NULL, 0, 7);
	swirl_feeds_start_auto_pick(&w, s);
	CHECK(atomic_load(&w.pick_pending));
	CHECK(g_last_max_age == 0); /* a cached error or empty list must not decide */
	swirl_feeds_tick(&w);
	CHECK(atomic_load(&w.pick_pending));
	set_list(SWIRL_FEEDS_READY, one, 1, 8);
	swirl_feeds_tick(&w);
	CHECK(!atomic_load(&w.pick_pending));

	/* An error keeps the flag and asks again with the max age. */
	set_list(SWIRL_FEEDS_ERROR, NULL, 0, 9);
	swirl_feeds_start_auto_pick(&w, s);
	g_last_max_age = 12345;
	swirl_feeds_tick(&w);
	CHECK(atomic_load(&w.pick_pending));
	CHECK(g_last_max_age == SWIRL_FEEDS_MAX_AGE_MS);

	/* Not logged in: the flag clears, no retry. */
	set_list(SWIRL_FEEDS_NOT_LOGGED_IN, NULL, 0, 10);
	swirl_feeds_tick(&w);
	CHECK(!atomic_load(&w.pick_pending));

	/* Open properties mark it too, also with a fresh list. */
	set_list(SWIRL_FEEDS_READY, one, 1, 11);
	g_request_answer = SWIRL_FEEDS_READY;
	obs_properties_t *p = build_with(s, &w);
	CHECK(atomic_load(&w.pick_pending));
	obs_properties_destroy(p);
	obs_data_release(s);
}

/* The id taken from the list, the rule at pick time and the long-id guard. */
static void test_pick_id(void)
{
	char id[SWIRL_FEEDS_ID_MAX];
	obs_data_t *s = source_settings();
	set_list(SWIRL_FEEDS_READY, one, 1, 12);
	CHECK(swirl_feeds_pick_id(s, id) && streq(id, "f-1"));
	set_list(SWIRL_FEEDS_READY, two, 2, 13);
	CHECK(!swirl_feeds_pick_id(s, id));
	set_list(SWIRL_FEEDS_ERROR, NULL, 0, 14);
	CHECK(!swirl_feeds_pick_id(s, id));
	char longid[SWIRL_FEEDS_ID_MAX + 1];
	memset(longid, 'a', SWIRL_FEEDS_ID_MAX);
	longid[SWIRL_FEEDS_ID_MAX] = '\0';
	const struct stub_feed lng[] = {{longid, "Long"}};
	set_list(SWIRL_FEEDS_READY, lng, 1, 15);
	CHECK(!swirl_feeds_pick_id(s, id));
	/* The user picked a feed meanwhile: no pick. */
	set_list(SWIRL_FEEDS_READY, one, 1, 16);
	obs_data_set_string(s, "feed_id", "other");
	CHECK(!swirl_feeds_pick_id(s, id));
	obs_data_release(s);
}

static void test_locale(const char *path)
{
	char text[8192];
	size_t n = 0;
	FILE *f = path ? fopen(path, "r") : NULL;
	CHECK(f != NULL);
	if (f) {
		n = fread(text, 1, sizeof text - 1, f);
		fclose(f);
	}
	text[n] = '\0';
	const char *keys[] = {"Feed",
			      "FeedNone",
			      "FeedSavedNotLoaded",
			      "FeedSavedNotFound",
			      "FeedsRefresh",
			      "FeedsLoading",
			      "FeedsNotLoggedIn",
			      "FeedsNoAccess",
			      "FeedsEmpty",
			      "FeedsLoadFailed",
			      "FeedsSavedNotFound"};
	for (size_t i = 0; i < sizeof keys / sizeof keys[0]; i++) {
		char line[64];
		snprintf(line, sizeof line, "\n%s=\"", keys[i]);
		if (!strstr(text, line)) {
			fprintf(stderr, "locale lacks %s\n", keys[i]);
			failures++;
		}
	}
}

int main(int argc, char **argv)
{
	test_subscribe_key();
	test_info_keys();
	test_lists();
	test_watch();
	test_auto_pick_rule();
	test_auto_pick_flag();
	test_pick_id();
	test_locale(argc > 1 ? argv[1] : NULL);
	if (failures) {
		fprintf(stderr, "%d failure(s)\n", failures);
		return 1;
	}
	printf("ok: subscribe key, info lines, saved feed kept (not loaded / not found), refresh watch, auto-pick rule and flag, locale\n");
	return 0;
}
