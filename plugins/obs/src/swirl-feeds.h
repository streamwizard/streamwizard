/* SPDX-License-Identifier: GPL-2.0-or-later */
/* The source properties' feed picker (SWIRL-229): a list of the account's
 * feeds by name (setting "feed_id"), a Refresh button and an info line.
 * The list comes from the core's exchange worker (swirl_feeds_*, its own
 * thread); nothing here waits for the network. A feed id is not a secret:
 * scene files hold the id, never a key or the token.
 *
 * The source subscribes with "feed_id" when set, else with "output_key"
 * (dev sessions and test rigs). A saved feed_id stays an item of the list
 * when the list is not loaded or no longer has it, so OBS keeps the value. */

#ifndef SWIRL_FEEDS_H
#define SWIRL_FEEDS_H

#include <obs-module.h>

#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>

/* Open properties refresh themselves once the fetch they started is in.
 * Embedded in the source; zeroed at create. */
struct swirl_feeds_watch {
	atomic_bool waiting;
	atomic_uint generation; /* the list's generation when it was shown */
	atomic_bool pick_pending; /* SWIRL-408: auto-pick once the list is in */
	obs_source_t *source;
};

/* The key the source subscribes with: feed_id when set, else output_key. */
const char *swirl_feeds_subscribe_key(obs_data_t *settings);

/* Adds the feed picker (info line, "feed_id" list, Refresh) to props, with
 * the saved feed_id of settings (NULL: none). Asks for the list when the
 * last one is older than SWIRL_FEEDS_MAX_AGE_MS. watch may be NULL (the
 * defaults' properties): then nothing refreshes by itself. */
void swirl_feeds_add_properties(obs_properties_t *props, obs_data_t *settings, struct swirl_feeds_watch *watch);

/* Graphics thread (video_tick): once the fetch the open properties wait
 * for is in, has OBS rebuild them. A short lock while waiting only.
 * When that fetch or the one swirl_feeds_start_auto_pick asked for is in,
 * also auto-picks (SWIRL-408) via obs_source_update. */
void swirl_feeds_tick(struct swirl_feeds_watch *watch);

/* SWIRL-408: pick the only feed when the list is READY with exactly one
 * feed, feed_id has no user value (an explicit "None" stays None) and
 * output_key is empty (dev sessions keep their key). NULL settings: no. */
bool swirl_feeds_should_auto_pick(obs_data_t *settings, int state, uint32_t count);

/* At source create: when settings allow an auto-pick, asks for a fresh
 * list (max age 0) and marks the watch; swirl_feeds_tick picks once the
 * list is in. An error keeps the mark and asks again at most once per
 * SWIRL_FEEDS_MAX_AGE_MS. Sources made through obs-websocket never open
 * their properties. Open properties mark the watch too. */
void swirl_feeds_start_auto_pick(struct swirl_feeds_watch *watch, obs_data_t *settings);

/* The longest feed id an auto-pick takes (with its NUL); longer: no pick. */
#define SWIRL_FEEDS_ID_MAX 128

/* The only feed's id into out when the rule holds for settings and the
 * current list; false: no pick. */
bool swirl_feeds_pick_id(obs_data_t *settings, char out[SWIRL_FEEDS_ID_MAX]);

/* The locale key of the info line for a list state (SWIRL_FEEDS_*), its
 * feed count and whether the saved feed_id is missing from a loaded list;
 * NULL: no line. */
const char *swirl_feeds_info_key(int state, uint32_t count, bool saved_missing);

#define SWIRL_FEEDS_MAX_AGE_MS 30000u

#endif /* SWIRL_FEEDS_H */
