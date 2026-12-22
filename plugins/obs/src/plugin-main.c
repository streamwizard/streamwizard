/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * StreamWizard Live OBS plugin: thin C shim over the Rust core
 * (crates/ffi, C API in swirl_core.h). Architecture §11.
 *
 * One plugin connection (swirl_client) per OBS process, started when the
 * first StreamWizard source exists, and stopped at module unload. Its
 * credentials come from one of two sources (new_credentials()):
 *
 * - the dev connection file (<module config dir>/dev-connection.json,
 *   local development only), looked at first and used as before SWIRL-223
 *   whenever it exists: ensure_client_locked() starts the first client from
 *   it in source create/update;
 * - else the plugin session exchange (SWIRL-223, architecture §11.2): the
 *   core trades the token in SWL_PLUGIN_TOKEN_FILE for a session at
 *   SWL_API_URL on its own worker thread (swirl_auth_*, started at module
 *   load). The shim never sees the session secret or the token: it asks
 *   (swirl_auth_request), polls the lock-free status (swirl_auth_get_status)
 *   and has the core start the client from the ready session
 *   (swirl_client_start_from_session). The first client is a restart_task
 *   too (SWIRL_RESTART_START), so no HTTP and no DNS runs on an OBS
 *   source callback. The core holds every wait (errors, 429, 403, 401, the
 *   spacing of sessions that die young), so a look costs nothing. A
 *   requested session is always used: asking for it revoked the instance's
 *   open one.
 *
 * Each source has an output key and a slot (0..63); every create, update
 * and destroy pushes the whole subscription set. Each source owns a decode
 * pipeline (swirl-decode.c, SWIRL-27): frames are decoded with OBS's own
 * FFmpeg and output to OBS.
 *
 * Threads: create/update/destroy/get_properties run on OBS threads and take
 * g_lock; the core's callbacks run on its client thread, touch atomics and
 * copy frames into the slot's pipeline queue under g_pipes_lock (no OBS
 * calls, never g_lock). Each pipeline's decode thread calls OBS's output
 * functions and, for keyframe requests, takes g_lock. g_pipes_lock is
 * never held while calling into the core. State changes, frame counts and
 * link health are logged from video_tick (graphics thread). Output keys
 * are never logged. The exchange's calls: swirl_auth_start in
 * obs_module_load and swirl_auth_stop in obs_module_unload (the module's
 * load/unload thread; stop waits at most about 1.5 s), swirl_auth_request
 * and swirl_client_start_from_session in restart_task (OBS's destroy task
 * thread, never under g_lock), swirl_auth_get_status anywhere (atomics
 * only, also on the graphics thread).
 *
 * A failed client (SWIRL-130, architecture §11.4): the core's on_failure
 * sets g_client_failed and holds every pipeline (flushed, the picture
 * stays, see below); every source then shows "plugin connection failed".
 * video_tick queues restart_task on OBS's destroy task thread (never blocking the
 * graphics thread), with backoff: it stops the failed client and starts a
 * new one only from credentials that no client of this process used (one
 * secret per process run, §4.3; the core refuses used ones anyway), then
 * pushes the subscriptions again.
 *
 * A lost connection (SWIRL-172): the core reports SWIRL_CONN_LOST when the
 * ingest has been silent too long (an ingest restart forgets the session).
 * on_connection holds every pipeline and every source shows "connection
 * lost, waiting for new credentials". restart_task then looks for new
 * credentials through the same new_credentials() and backoff, make before
 * break: the lost client keeps running meanwhile, and if it comes back
 * first nothing is spent or restarted. Only once new credentials exist is
 * it stopped (`lost client stats`) and a new client started with the
 * whole subscription set. A failure outranks a loss. With the exchange
 * (SWIRL-223): right before it asks for a session, restart_task checks
 * once more under g_lock that the client is still lost; if it came back,
 * nothing is asked for and nothing is spent. Once a session was asked for
 * (SWIRL_RESTART_SESSION), the running client is replaced by one on it
 * when it is ready, even if the old one came back in between (its session
 * was revoked by the new one).
 *
 * A stopped feed (offline, unknown key, connection lost, client failed)
 * only holds its pipeline (swirl_pipeline_hold: flushed, the last picture
 * stays; offline holds once the frames already on their way have played
 * out, swirl_pipeline_hold_deferred, SWIRL-306). Only a real change of the
 * output key clears the picture (swirl_pipeline_reset in set_key_locked).
 * Outage handling and BRB belong to the auto switcher (SWIRL-272).
 */

#include <obs-module.h>
#include <util/bmem.h>
#include <util/platform.h>

#include <math.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>

#include "swirl-conn.h"
#include "swirl-decode.h"
#include "swirl-feeds.h"
#include "swirl-media.h"
#include "swirl-stats.h"
#include "swirl-thread.h"
#include "swirl-trace.h"
#include "swirl_core.h"

#ifndef SWIRL_PLUGIN_VERSION
#define SWIRL_PLUGIN_VERSION "0.0.0-dev"
#endif

#define SWIRL_LOG_PREFIX "[streamwizard-live] "
#define SWIRL_MAX_SLOTS 64
#define SWIRL_MAX_KEY_LEN 128
#define SWIRL_DEV_CONNECTION_FILE "dev-connection.json"
/* Frame-count log line period per source, while frames arrive. */
#define SWIRL_STATS_LOG_NS (10ULL * 1000000000ULL)
/* fps / kbit/s measurement period for the properties' health lines. */
#define SWIRL_RATE_NS (2ULL * 1000000000ULL)

/* The core's levels go to blog() unchanged. */
_Static_assert(SWIRL_LOG_ERROR == LOG_ERROR, "SWIRL_LOG_ERROR != LOG_ERROR");
_Static_assert(SWIRL_LOG_WARNING == LOG_WARNING, "SWIRL_LOG_WARNING != LOG_WARNING");
_Static_assert(SWIRL_LOG_INFO == LOG_INFO, "SWIRL_LOG_INFO != LOG_INFO");
_Static_assert(SWIRL_LOG_DEBUG == LOG_DEBUG, "SWIRL_LOG_DEBUG != LOG_DEBUG");

OBS_DECLARE_MODULE()
OBS_MODULE_USE_DEFAULT_LOCALE("streamwizard-live", "en-US")

const char *obs_module_name(void)
{
	return "StreamWizard Live";
}

const char *obs_module_description(void)
{
	return obs_module_text("PluginDescription");
}

/* --- Rust core log routing ------------------------------------------- */

static void swirl_forward_log(int level, const char *msg)
{
	blog(level, SWIRL_LOG_PREFIX "%s", msg ? msg : "");
}

/* --- Locks ------------------------------------------------------------ */

/* Sources, keys and the client. */
static swirl_mutex g_lock = SWIRL_MUTEX_INIT;
static void lock(void)
{
	swirl_mutex_lock(&g_lock);
}
static void unlock(void)
{
	swirl_mutex_unlock(&g_lock);
}

/* Slot -> decode pipeline, for the core's client thread. */
static swirl_mutex g_pipes_lock = SWIRL_MUTEX_INIT;
static struct swirl_pipeline *g_pipes[SWIRL_MAX_SLOTS];

/* --- Connection state (written by the core's client thread) ----------- */

/* Slot state: 0 = none yet, else SWIRL_FEED_*. */
static atomic_int g_slot_state[SWIRL_MAX_SLOTS];
static atomic_ullong g_slot_video[SWIRL_MAX_SLOTS];
static atomic_ullong g_slot_audio[SWIRL_MAX_SLOTS];
static atomic_ullong g_slot_bytes[SWIRL_MAX_SLOTS];
static atomic_int g_connection = SWIRL_CONNECTING;
/* The dev connection file existed at the last look. */
static atomic_bool g_dev_file;
/* The plugin session exchange is on (swirl_auth_start at load, SWIRL-223). */
static atomic_bool g_auth_on;
/* g_client != NULL, for the graphics thread (set under g_lock). */
static atomic_bool g_have_client;
/* The client failed (on_failure) and no new one runs yet (SWIRL-130).
 * Cleared just before a new client starts, so a new client that fails at
 * once is noticed too. */
static atomic_bool g_client_failed;
/* restart_task is queued or running. */
static atomic_bool g_restart_queued;
/* No restart attempt before this (os_gettime_ns; g_backoff.next_ns). */
static atomic_ullong g_restart_next_ns;
/* Counted up on every SWIRL_CONN_LOST: a new loss restarts the backoff. */
static atomic_uint g_lost_epoch;

/* Every feed stopped for a known reason: flush every pipeline, keep the
 * pictures. */
static void hold_all_pipelines(void)
{
	swirl_mutex_lock(&g_pipes_lock);
	for (int i = 0; i < SWIRL_MAX_SLOTS; i++)
		swirl_pipeline_hold(g_pipes[i]);
	swirl_mutex_unlock(&g_pipes_lock);
}

static void on_feed_state(void *user, uint8_t slot, int state)
{
	UNUSED_PARAMETER(user);
	if (slot >= SWIRL_MAX_SLOTS)
		return;
	atomic_store(&g_slot_state[slot], state);
	/* A session carries the key (SWIRL-40 outage states included). */
	bool session = state == SWIRL_FEED_LIVE || state == SWIRL_FEED_DEGRADED || state == SWIRL_FEED_DOWN ||
		       state == SWIRL_FEED_RECOVERING;
	/* Offline or unknown key: flush; the picture stays. Offline first plays
	 * out the frames still on their way (SWIRL-306); a session again
	 * cancels that. */
	swirl_mutex_lock(&g_pipes_lock);
	if (session)
		swirl_pipeline_hold_cancel(g_pipes[slot]);
	else if (state == SWIRL_FEED_OFFLINE)
		swirl_pipeline_hold_deferred(g_pipes[slot]);
	else
		swirl_pipeline_hold(g_pipes[slot]);
	swirl_mutex_unlock(&g_pipes_lock);
}

static void on_frame(void *user, uint8_t slot, int frame_type, uint64_t capture_ts_us, const uint8_t *data,
		     size_t len, const swirl_frame_timing *timing)
{
	UNUSED_PARAMETER(user);
	/* The OBS clock at the callback: the capture age is measured here. */
	uint64_t callback_ns = os_gettime_ns();
	if (slot >= SWIRL_MAX_SLOTS)
		return;
	if (frame_type == SWIRL_FRAME_VIDEO_KEY || frame_type == SWIRL_FRAME_VIDEO_DELTA)
		atomic_fetch_add(&g_slot_video[slot], 1);
	else if (frame_type == SWIRL_FRAME_AUDIO)
		atomic_fetch_add(&g_slot_audio[slot], 1);
	atomic_fetch_add(&g_slot_bytes[slot], (unsigned long long)len);
	/* Copy into the slot's queue; the decode thread does the rest. */
	swirl_mutex_lock(&g_pipes_lock);
	swirl_pipeline_push_timed(g_pipes[slot], frame_type, capture_ts_us, data, len, timing, callback_ns);
	swirl_mutex_unlock(&g_pipes_lock);
}

static void on_connection(void *user, int connection)
{
	UNUSED_PARAMETER(user);
	atomic_store(&g_connection, connection);
	if (connection != SWIRL_CONN_LOST)
		return;
	/* The ingest is silent: hold every pipeline (the pictures stay), and look for new credentials at once
	 * (video_tick queues restart_task). */
	atomic_fetch_add(&g_lost_epoch, 1);
	atomic_store(&g_restart_next_ns, 0);
	hold_all_pipelines();
}

/* The client's last callback: it sends and receives nothing more. Its feed
 * states are stale now; flush the decoders and hold every picture, as on
 * a lost connection. The decoders start again at the next client's first keyframe. */
static void on_failure(void *user)
{
	UNUSED_PARAMETER(user);
	atomic_store(&g_client_failed, true);
	for (int i = 0; i < SWIRL_MAX_SLOTS; i++)
		atomic_store(&g_slot_state[i], 0);
	hold_all_pipelines();
}

/* --- Sources and the client (under g_lock) ---------------------------- */

struct swirl_source {
	obs_source_t *source;
	int slot;
	char key[SWIRL_MAX_KEY_LEN + 1]; /* "" = none */
	bool key_valid;
	struct swirl_pipeline *pipe; /* set at create, freed at destroy */
	atomic_int mode;             /* enum swirl_decoder_mode */
	/* Rates from video_tick, read by get_properties. */
	atomic_int fps_x10;
	atomic_int kbps;
	/* Graphics thread only (video_tick). */
	char last_status[64];
	uint64_t next_log_ns;
	unsigned long long mark_video, mark_audio, mark_bytes;
	uint64_t rate_ns;
	unsigned long long rate_decoded, rate_bytes;
	uint64_t mark_decoded, mark_errors;
	/* The feed picker's refresh (SWIRL-229). */
	struct swirl_feeds_watch feeds;
};

static struct swirl_source *g_sources[SWIRL_MAX_SLOTS];
static swirl_client *g_client;
/* capture_ts -> OBS time, one offset per plugin connection, shared by all
 * sources (swirl-decode.h). Created at load, reset per new client. */
static struct swirl_clock *g_clock;
static bool g_no_config_logged;
/* Restart after a failure (SWIRL-130) or a loss (SWIRL-172). */
static struct swirl_backoff g_backoff;
static bool g_restart_busy; /* restart_task works on the client */
static bool g_unloading;    /* obs_module_unload has begun */
/* Signalled when g_restart_busy clears. Never destroyed: a late
 * restart_task can still take g_lock after unload (it then returns). */
static swirl_cond g_restart_done;

/* The protocol's output key rules: 1..128 bytes of 0x21..0x7E. */
static bool key_ok(const char *key)
{
	size_t n = strlen(key);
	if (n == 0 || n > SWIRL_MAX_KEY_LEN)
		return false;
	for (size_t i = 0; i < n; i++) {
		unsigned char c = (unsigned char)key[i];
		if (c < 0x21 || c > 0x7e)
			return false;
	}
	return true;
}

/* Sets g_client and its mirror for the graphics thread. Under g_lock. */
static void set_client_locked(swirl_client *client)
{
	g_client = client;
	atomic_store(&g_have_client, client != NULL);
}

/* The exchange is the credential source for a first client: it is on and
 * there is no dev connection file. Atomics only. */
static bool want_first_start(void)
{
	return atomic_load(&g_auth_on) && !atomic_load(&g_dev_file);
}

/* Starts a client with fresh connection state: from the dev connection
 * file at path, or (path NULL) from the session the exchange has ready
 * (SWIRL-223). Clears g_client_failed first: callbacks, on_failure too,
 * may run before the start returns. Takes no lock; blocking DNS, so only
 * where blocking is fine (ensure_client_locked for the dev file as before,
 * restart_task). */
static swirl_client *start_client(const char *path)
{
	swirl_client_config base;
	memset(&base, 0, sizeof base);
	base.on_feed_state = on_feed_state;
	base.on_frame = on_frame;
	base.on_connection = on_connection;
	base.on_failure = on_failure;
	/* SWIRL-174: swirl-decode.c gives the decoder pts_offset_us. */
	base.caps = SWIRL_CAP_PTS_OFFSET;
	for (int i = 0; i < SWIRL_MAX_SLOTS; i++)
		atomic_store(&g_slot_state[i], 0);
	atomic_store(&g_connection, SWIRL_CONNECTING);
	atomic_store(&g_client_failed, false);
	swirl_clock_reset(g_clock);
	/* SWIRL-194: one trace file per plugin connection. */
	swirl_trace_connection();
	swirl_client *client = path ? swirl_client_start_from_file(path, &base) : swirl_client_start_from_session(&base);
	if (!client)
		blog(LOG_WARNING, SWIRL_LOG_PREFIX "plugin connection not started (see the line above)");
	return client;
}

/* Starts the client if there is none and the dev connection file exists
 * (OBS source threads, under g_lock; as before SWIRL-223). Without the
 * file and with the exchange on, the first client comes from restart_task
 * (video_tick queues it), so no HTTP or DNS runs here. After a failure
 * only restart_task starts clients. */
static void ensure_client_locked(void)
{
	if (g_client || g_restart_busy || atomic_load(&g_client_failed))
		return;
	char *path = obs_module_config_path(SWIRL_DEV_CONNECTION_FILE);
	if (!path)
		return;
	if (!os_file_exists(path)) {
		atomic_store(&g_dev_file, false);
		if (!g_no_config_logged) {
			if (atomic_load(&g_auth_on))
				blog(LOG_INFO,
				     SWIRL_LOG_PREFIX "no dev connection file (%s): the plugin session comes from the rest-api",
				     path);
			else
				blog(LOG_INFO,
				     SWIRL_LOG_PREFIX "no plugin connection configured: no dev connection file (%s), and the "
						      "session exchange is off (see the line above)",
				     path);
			g_no_config_logged = true;
		}
		bfree(path);
		return;
	}
	atomic_store(&g_dev_file, true);
	set_client_locked(start_client(path));
	bfree(path);
}

static void push_subscriptions_locked(void)
{
	if (!g_client)
		return;
	swirl_subscription entries[SWIRL_MAX_SLOTS];
	size_t n = 0;
	for (int i = 0; i < SWIRL_MAX_SLOTS; i++) {
		struct swirl_source *s = g_sources[i];
		if (s && s->key_valid) {
			entries[n].slot = (uint8_t)i;
			entries[n].key = s->key;
			n++;
		}
	}
	int rc = swirl_client_set_subscriptions(g_client, entries, n);
	if (rc != SWIRL_OK)
		blog(LOG_WARNING, SWIRL_LOG_PREFIX "subscriptions not set (error %d)", rc);
}

/* reset_picture: the source had a key before (not at create, where the
 * pipeline is new). Lock order: g_lock is held here, and
 * swirl_pipeline_reset takes only the pipeline's queue lock; the client
 * thread takes g_pipes_lock and then the queue lock (never g_lock), and
 * the decode thread takes g_lock (request_keyframe) without holding its
 * queue lock. So g_lock -> queue lock never meets queue lock -> g_lock. */
static void set_key_locked(struct swirl_source *s, const char *key, bool reset_picture)
{
	if (!key)
		key = "";
	if (strcmp(s->key, key) == 0)
		return;
	/* Only the marker of an invalid key is kept: one invalid key after
	 * another is no change (neither has a feed), or every update would
	 * count as one. */
	if (key[0] != '\0' && !key_ok(key) && !s->key_valid && strcmp(s->key, "!") == 0)
		return;
	/* Another feed: the old feed's picture is cleared now. */
	if (reset_picture)
		swirl_pipeline_reset(s->pipe);
	s->key_valid = key_ok(key);
	snprintf(s->key, sizeof s->key, "%s", s->key_valid ? key : "");
	if (!s->key_valid && key[0] != '\0') {
		/* Has a key, but an invalid one: keep only a marker. */
		s->key[0] = '!';
		s->key[1] = '\0';
	}
	/* A new key: its state comes with the next FEED_STATE. */
	atomic_store(&g_slot_state[s->slot], 0);
}

/* --- Restart after a failure (SWIRL-130) or a loss (SWIRL-172) -------- */

static void log_client_stats(const char *what, const swirl_client *client)
{
	swirl_client_stats st;
	memset(&st, 0, sizeof st);
	swirl_client_get_stats(client, &st);
	blog(LOG_INFO,
	     SWIRL_LOG_PREFIX "%s: connection %u, datagrams in %llu out %llu, bytes in %llu out %llu, "
			      "heartbeats %llu, feed states %llu, subscribe parts %llu, frames %llu, frame bytes %llu, "
			      "lost %llu, gated %llu, nacks %llu, open errors %llu, srtt %.1f ms, run %u, clock synced %llu, "
			      "clock uncertainty %.1f ms, clock maps %llu",
	     what, (unsigned)st.connection, (unsigned long long)st.datagrams_in, (unsigned long long)st.datagrams_out,
	     (unsigned long long)st.bytes_in, (unsigned long long)st.bytes_out, (unsigned long long)st.heartbeats,
	     (unsigned long long)st.feed_states, (unsigned long long)st.subscribe_parts_sent,
	     (unsigned long long)st.frames, (unsigned long long)st.frame_bytes, (unsigned long long)st.frames_lost,
	     (unsigned long long)st.frames_gated, (unsigned long long)st.nacks_sent,
	     (unsigned long long)st.open_errors, (double)st.srtt_us / 1000.0, (unsigned)st.run,
	     (unsigned long long)st.clock_synced, (double)st.clock_uncertainty_us / 1000.0,
	     (unsigned long long)st.clock_maps);
}

/* What new_credentials() found. */
struct swirl_new_creds {
	enum swirl_creds kind; /* NONE, DEV_FILE (path) or SESSION (ready in the core) */
	char *path;            /* DEV_FILE: the file to start from (bfree) */
	uint64_t wait_ns;      /* NONE: the next look in this long; 0 = the regular backoff */
	bool came_back;        /* LOST: it came back before a session was asked for */
};

/* The credential source for every client restart_task starts: the one
 * place it gets credentials from. Blocking file I/O and core calls: OBS's
 * destroy task thread only (restart_task), never under g_lock (it takes
 * g_lock itself, briefly).
 *
 * 1. The dev connection file, when it exists: taken only while no client
 *    of this process used its session id or secret (one secret per process
 *    run, §4.3; swirl_client_start_from_file refuses used ones by itself,
 *    so this only keeps the log quiet while waiting).
 * 2. Else the plugin session exchange (SWIRL-223): a ready session is
 *    started from; otherwise a session is asked for once the core allows
 *    it (retry_in_ms 0), and the next look comes when the core says.
 *    Before asking for a lost client (make before break), the client must
 *    still be lost; if it came back nothing is asked for. A session that
 *    was asked for is always used, so while one is on its way or ready the
 *    exchange wins over a dev file that appeared meanwhile. */
static struct swirl_new_creds new_credentials(enum swirl_restart why)
{
	struct swirl_new_creds c = {SWIRL_CREDS_NONE, NULL, 0, false};
	swirl_auth_status as;
	swirl_auth_get_status(&as);
	if (!swirl_auth_session_pending(as.state)) {
		char *path = obs_module_config_path(SWIRL_DEV_CONNECTION_FILE);
		bool exists = path && os_file_exists(path);
		atomic_store(&g_dev_file, exists);
		if (exists) {
			if (swirl_dev_connection_check(path) == SWIRL_OK) {
				c.kind = SWIRL_CREDS_DEV_FILE;
				c.path = path;
			} else {
				bfree(path);
			}
			return c;
		}
		bfree(path);
	}
	struct swirl_exchange_step step = swirl_exchange_next(as.state, as.retry_in_ms);
	switch (step.action) {
	case SWIRL_EXCHANGE_START:
		c.kind = SWIRL_CREDS_SESSION;
		break;
	case SWIRL_EXCHANGE_REQUEST:
		if (why == SWIRL_RESTART_LOST) {
			/* A new session revokes the lost client's: ask only if it
			 * is still lost. */
			lock();
			bool unloading = g_unloading;
			bool still_lost = swirl_replace_lost_client(atomic_load(&g_client_failed),
								    atomic_load(&g_connection), SWIRL_CREDS_NONE);
			unlock();
			if (unloading)
				break;
			if (!still_lost) {
				c.came_back = true;
				break;
			}
		}
		swirl_auth_request();
		c.wait_ns = step.wait_ns;
		break;
	case SWIRL_EXCHANGE_WAIT:
		c.wait_ns = step.wait_ns;
		break;
	case SWIRL_EXCHANGE_NONE:
		break;
	}
	return c;
}

/* OBS's destroy task thread (obs_queue_task(OBS_TASK_DESTROY)): blocking
 * is fine there, the sources' destroy callbacks run there too.
 *
 * After a failure: tears the failed client down, then starts a new one if
 * there are new credentials, else schedules the next look with backoff.
 * After a loss (SWIRL-172), make before break: the lost client keeps
 * running while it looks; only when there are new credentials and the
 * client is still lost is it stopped and replaced. A client that came back
 * cancels the search. With the exchange (SWIRL-223): the first client
 * (SWIRL_RESTART_START) starts here too, and once a session was asked for
 * the running client is replaced by one on it (SWIRL_RESTART_SESSION).
 * obs_module_unload waits for a running task; one that runs after unload
 * (OBS keeps the module mapped) only sees g_unloading and returns. */
static void restart_task(void *param)
{
	UNUSED_PARAMETER(param);
	swirl_auth_status as;
	swirl_auth_get_status(&as);
	lock();
	enum swirl_restart why = swirl_restart_reason(atomic_load(&g_client_failed), g_client != NULL,
						      atomic_load(&g_connection), want_first_start(), as.state);
	if (g_unloading || why == SWIRL_RESTART_NOTHING) {
		atomic_store(&g_restart_queued, false);
		unlock();
		return;
	}
	unsigned epoch = atomic_load(&g_lost_epoch);
	if (why == SWIRL_RESTART_LOST && swirl_backoff_for_loss(&g_backoff, epoch))
		blog(LOG_WARNING, SWIRL_LOG_PREFIX "plugin connection lost: the ingest is silent; looking for new "
						   "credentials (a new plugin session; with the dev file a new "
						   "plugin-test-stack.sh session), the client keeps running meanwhile");
	g_restart_busy = true;
	swirl_client *failed = NULL;
	if (why == SWIRL_RESTART_FAILED) {
		failed = g_client;
		set_client_locked(NULL);
	}
	unlock();

	if (failed) {
		log_client_stats("failed client stats", failed);
		/* Quick: its threads have ended or are about to. */
		swirl_client_stop(failed);
		blog(LOG_WARNING, SWIRL_LOG_PREFIX "plugin connection failed: client stopped; every StreamWizard source "
						   "shows the failure until a client with new credentials runs (a new "
						   "plugin session; with the dev file a new plugin-test-stack.sh session)");
	}
	struct swirl_new_creds cr = new_credentials(why);
	bool came_back = cr.came_back;
	if (cr.kind != SWIRL_CREDS_NONE && (why == SWIRL_RESTART_LOST || why == SWIRL_RESTART_SESSION)) {
		/* Only now break the running client: a lost one unless it came
		 * back meanwhile; for a session from the exchange always. */
		lock();
		swirl_client *old = NULL;
		bool drop = false;
		bool was_lost = atomic_load(&g_client_failed) || atomic_load(&g_connection) == SWIRL_CONN_LOST;
		if (g_unloading) {
			/* Unload stops g_client itself, and swirl_auth_stop ends
			 * a ready session. */
			drop = true;
		} else if (!g_client) {
			/* Nothing to break (only this task clears g_client). */
		} else if (swirl_replace_lost_client(atomic_load(&g_client_failed), atomic_load(&g_connection),
						     cr.kind)) {
			old = g_client;
			set_client_locked(NULL);
		} else {
			came_back = true;
			drop = true;
		}
		unlock();
		if (old) {
			log_client_stats(was_lost ? "lost client stats" : "replaced client stats", old);
			swirl_client_stop(old);
			/* No callback after the stop: flush whatever came in late
			 * (the pictures stay). */
			hold_all_pipelines();
			if (was_lost)
				blog(LOG_INFO, SWIRL_LOG_PREFIX "plugin connection lost: client stopped, starting one "
								"with new credentials");
			else
				blog(LOG_INFO, SWIRL_LOG_PREFIX "plugin connection came back after a new session was asked "
								"for; replaced anyway (the new session revoked its session)");
		}
		if (drop) {
			bfree(cr.path);
			cr.path = NULL;
			cr.kind = SWIRL_CREDS_NONE;
		}
	}
	swirl_client *fresh = NULL;
	if (cr.kind == SWIRL_CREDS_DEV_FILE) {
		fresh = start_client(cr.path);
		bfree(cr.path);
	} else if (cr.kind == SWIRL_CREDS_SESSION) {
		/* NULL path: from the ready session. Spent either way. */
		fresh = start_client(NULL);
	}
	if (cr.kind != SWIRL_CREDS_NONE && !fresh)
		atomic_store(&g_client_failed, true);

	lock();
	swirl_client *discard = NULL;
	if (g_unloading) {
		discard = fresh;
	} else if (came_back) {
		swirl_backoff_reset(&g_backoff);
		blog(LOG_INFO, SWIRL_LOG_PREFIX "plugin connection back before new credentials were used; "
						"nothing restarted");
	} else if (fresh) {
		set_client_locked(fresh);
		swirl_backoff_reset(&g_backoff);
		/* The new client knows nothing yet: the whole set again. */
		push_subscriptions_locked();
		if (why == SWIRL_RESTART_START)
			blog(LOG_INFO, SWIRL_LOG_PREFIX "plugin connection started with new credentials");
		else
			blog(LOG_INFO, SWIRL_LOG_PREFIX "plugin connection restarted with new credentials");
	} else if (cr.wait_ns) {
		/* The exchange's waits (the core holds them). */
		swirl_backoff_wait(&g_backoff, os_gettime_ns(), cr.wait_ns);
		blog(LOG_DEBUG, SWIRL_LOG_PREFIX "waiting for the plugin session exchange; next look in %.2f s",
		     (double)cr.wait_ns / 1e9);
	} else {
		uint64_t delay = swirl_backoff_retry_later(&g_backoff, os_gettime_ns());
		blog(LOG_DEBUG, SWIRL_LOG_PREFIX "no new plugin credentials yet; next look in %llu s",
		     (unsigned long long)(delay / 1000000000ULL));
	}
	/* A new loss during this task looks at once (on_connection set 0). */
	if (atomic_load(&g_lost_epoch) == epoch)
		atomic_store(&g_restart_next_ns, g_backoff.next_ns);
	unlock();
	swirl_client_stop(discard);

	lock();
	g_restart_busy = false;
	atomic_store(&g_restart_queued, false);
	swirl_cond_signal(&g_restart_done);
	unlock();
}

/* Graphics thread: queues restart_task when the client failed or lost the
 * ingest, when the exchange should start the first client, or when a
 * session was asked for and waits to be used, and the backoff allows.
 * Atomics only (swirl_auth_get_status too), never blocks. */
static void maybe_queue_restart(void)
{
	swirl_auth_status as;
	swirl_auth_get_status(&as);
	enum swirl_restart why = swirl_restart_reason(atomic_load(&g_client_failed), atomic_load(&g_have_client),
						      atomic_load(&g_connection), want_first_start(), as.state);
	if (why == SWIRL_RESTART_NOTHING || os_gettime_ns() < atomic_load(&g_restart_next_ns))
		return;
	if (atomic_exchange(&g_restart_queued, true))
		return;
	obs_queue_task(OBS_TASK_DESTROY, restart_task, NULL, false);
}

/* --- Status ------------------------------------------------------------ */

static enum swirl_status status_of(struct swirl_source *s)
{
	struct swirl_status_in in;
	lock();
	in.has_key = s->key[0] != '\0';
	in.key_valid = s->key_valid;
	unlock();
	in.failed = atomic_load(&g_client_failed);
	in.have_config = atomic_load(&g_dev_file) || atomic_load(&g_auth_on);
	in.connection = atomic_load(&g_connection);
	in.slot_state = atomic_load(&g_slot_state[s->slot]);
	/* Lock-free (also on the graphics thread, from video_tick). */
	swirl_auth_status as;
	swirl_auth_get_status(&as);
	in.auth_state = as.state;
	return swirl_feed_status(&in);
}

/* --- Decode pipeline glue --------------------------------------------- */

/* Decode thread: the pipeline wants a keyframe for this source's slot. The
 * core sends at most one request per second per slot. */
static void request_keyframe(void *user)
{
	struct swirl_source *s = user;
	lock();
	if (g_client) {
		int rc = swirl_client_request_keyframe(g_client, (uint8_t)s->slot);
		if (rc != SWIRL_OK)
			blog(LOG_DEBUG, SWIRL_LOG_PREFIX "keyframe request for slot %d not sent (error %d)", s->slot, rc);
	}
	unlock();
}

static enum swirl_decoder_mode decoder_mode_of(obs_data_t *settings)
{
	long long v = obs_data_get_int(settings, "decoder");
	if (v == SWIRL_DECODER_HARDWARE || v == SWIRL_DECODER_SOFTWARE)
		return (enum swirl_decoder_mode)v;
	return SWIRL_DECODER_AUTO;
}

static bool get_client_stats(swirl_client_stats *st)
{
	memset(st, 0, sizeof *st);
	lock();
	bool ok = g_client != NULL;
	if (ok)
		swirl_client_get_stats(g_client, st);
	unlock();
	return ok;
}

/* "hardware (D3D11VA or CUDA)", "software" or "none". */
static void decoder_text(char *buf, size_t n, int decoder)
{
	if (decoder == SWIRL_DEC_HARDWARE)
		snprintf(buf, n, "hardware (%s)", swirl_hw_decoder_name() ? swirl_hw_decoder_name() : "?");
	else if (decoder == SWIRL_DEC_SOFTWARE)
		snprintf(buf, n, "software");
	else
		snprintf(buf, n, "none");
}

/* Locale key of the decoder status line, NULL if there is nothing to say. */
static const char *decoder_status_key(enum swirl_decoder_mode mode, const struct swirl_decode_stats *ds)
{
	if (mode != SWIRL_DECODER_HARDWARE)
		return NULL;
	if (!swirl_hw_decoder_name() || ds->hw_error == SWIRL_HW_NOT_AVAILABLE)
		return "DecoderHwNotAvailable";
	if (ds->hw_error == SWIRL_HW_INIT_FAILED)
		return "DecoderHwInitFailed";
	if (ds->hw_error == SWIRL_HW_DECODE_FAILED)
		return "DecoderHwDecodeFailed";
	return NULL;
}

/* The properties' status line; when live with the end-to-end latency
 * (SWIRL-101): "Feed: live · latency 1.41 s" or "... · latency: measuring…". */
static void status_text(char *buf, size_t n, struct swirl_source *s, enum swirl_status st)
{
	const char *text = obs_module_text(swirl_status_text_key(st));
	if (!s) {
		snprintf(buf, n, "%s", text);
		return;
	}
	if (st != SWIRL_STATUS_LIVE) {
		snprintf(buf, n, "%s", text);
		return;
	}
	int64_t lat;
	if (swirl_pipeline_current_latency(s->pipe, &lat)) {
		char human[32];
		swirl_latency_human(human, sizeof human, lat);
		snprintf(buf, n, "%s · %s %s", text, obs_module_text("Latency"), human);
	} else {
		snprintf(buf, n, "%s · %s", text, obs_module_text("LatencyMeasuring"));
	}
}

/* "clock synced (uncertainty 0.4 ms)" / "clock not synced": the
 * connection's sync with the ingest clock (SWIRL-101). */
static void clock_sync_text(char *buf, size_t n, const swirl_client_stats *cs)
{
	if (cs->clock_synced)
		snprintf(buf, n, "clock synced (uncertainty %.1f ms)", (double)cs->clock_uncertainty_us / 1000.0);
	else
		snprintf(buf, n, "clock not synced");
}

/* --- StreamWizard source --------------------------------------------- */

static const char *swirl_source_get_name(void *type_data)
{
	UNUSED_PARAMETER(type_data);
	return obs_module_text("StreamWizardSource");
}

static void *swirl_source_create(obs_data_t *settings, obs_source_t *source)
{
	lock();
	int slot = -1;
	for (int i = 0; i < SWIRL_MAX_SLOTS; i++) {
		if (!g_sources[i]) {
			slot = i;
			break;
		}
	}
	if (slot < 0) {
		unlock();
		blog(LOG_WARNING, SWIRL_LOG_PREFIX "source '%s': all %d slots in use", obs_source_get_name(source),
		     SWIRL_MAX_SLOTS);
		return NULL;
	}
	struct swirl_source *s = bzalloc(sizeof(*s));
	s->source = source;
	s->feeds.source = source;
	s->slot = slot;
	s->mark_video = atomic_load(&g_slot_video[slot]);
	s->mark_audio = atomic_load(&g_slot_audio[slot]);
	s->mark_bytes = atomic_load(&g_slot_bytes[slot]);
	s->rate_bytes = s->mark_bytes;
	enum swirl_decoder_mode mode = decoder_mode_of(settings);
	atomic_store(&s->mode, mode);
	s->pipe = swirl_pipeline_create(source, obs_source_get_name(source), mode, g_clock, request_keyframe, s);
	if (!s->pipe) {
		unlock();
		bfree(s);
		return NULL;
	}
	swirl_pipeline_set_slot(s->pipe, slot); /* SWIRL-194: before the first push */
	g_sources[slot] = s;
	set_key_locked(s, swirl_feeds_subscribe_key(settings), false);
	swirl_feeds_start_auto_pick(&s->feeds, settings); /* SWIRL-408 */
	atomic_store(&g_slot_state[slot], 0);
	/* Publish the pipeline before the slot is subscribed. */
	swirl_mutex_lock(&g_pipes_lock);
	g_pipes[slot] = s->pipe;
	swirl_mutex_unlock(&g_pipes_lock);
	ensure_client_locked();
	push_subscriptions_locked();
	unlock();
	return s;
}

static void swirl_source_destroy(void *data)
{
	struct swirl_source *s = data;
	if (!s)
		return;
	lock();
	/* Unpublish before the slot is free: after this the client thread no
	 * longer reaches the pipeline, and a source created right after us
	 * (other thread) cannot have its own pipeline wiped here (SWIRL-445).
	 * Same lock order as create: g_lock, then g_pipes_lock. */
	swirl_mutex_lock(&g_pipes_lock);
	g_pipes[s->slot] = NULL;
	swirl_mutex_unlock(&g_pipes_lock);
	g_sources[s->slot] = NULL;
	atomic_store(&g_slot_state[s->slot], 0);
	push_subscriptions_locked();
	unlock();
	/* Then stop and join its decode thread, then free. */
	swirl_pipeline_destroy(s->pipe);
	bfree(s);
}

#ifdef SWIRL_FAULT_INJECTION
/* Fault injection (tests only, SWIRL-103): setting "fault_decode_stall_ms"
 * (not in the properties; e.g. obs-websocket SetInputSettings with
 * {"fault_decode_stall_ms": 200}) stalls the source's decode thread once
 * for that long. The setting goes back to 0, so the next set fires again.
 * "fault_decode_delay_ms" (SWIRL-190) decodes every video frame of the
 * source that long after its arrival (audio passes it), as behind a slow
 * decoder, until it is set to 0 again (it stays in the settings; at most
 * SWIRL_FAULT_DELAY_MAX_MS; logged when it changes). "fault_present_delay_ms"
 * (SWIRL-177) presents the source's audio and video that much later than
 * the presentation clock would (picture slack + that much; 0..
 * SWIRL_FAULT_PRESENT_MAX_MS, stays until changed; change it in steps of
 * a few ms per second, so the audio follows by resampling). */
static void fault_injection_update(struct swirl_source *s, obs_data_t *settings)
{
	long long delay = obs_data_get_int(settings, "fault_decode_delay_ms");
	if (delay < 0)
		delay = 0;
	swirl_pipeline_fault_delay(s->pipe,
				   (uint32_t)(delay > SWIRL_FAULT_DELAY_MAX_MS ? SWIRL_FAULT_DELAY_MAX_MS : delay));
	long long present = obs_data_get_int(settings, "fault_present_delay_ms");
	if (present < 0)
		present = 0;
	swirl_pipeline_fault_present_delay(
		s->pipe, (uint32_t)(present > SWIRL_FAULT_PRESENT_MAX_MS ? SWIRL_FAULT_PRESENT_MAX_MS : present));
	long long ms = obs_data_get_int(settings, "fault_decode_stall_ms");
	if (ms <= 0)
		return;
	obs_data_set_int(settings, "fault_decode_stall_ms", 0);
	swirl_pipeline_fault_stall(s->pipe, (uint32_t)(ms > 10000 ? 10000 : ms));
}
#endif

static void swirl_source_update(void *data, obs_data_t *settings)
{
	struct swirl_source *s = data;
#ifdef SWIRL_FAULT_INJECTION
	fault_injection_update(s, settings);
#endif
	enum swirl_decoder_mode mode = decoder_mode_of(settings);
	atomic_store(&s->mode, mode);
	swirl_pipeline_set_mode(s->pipe, mode);
	lock();
	set_key_locked(s, swirl_feeds_subscribe_key(settings), true);
	ensure_client_locked();
	push_subscriptions_locked();
	unlock();
}

static void swirl_source_get_defaults(obs_data_t *settings)
{
	obs_data_set_default_string(settings, "feed_id", "");
	obs_data_set_default_string(settings, "output_key", "");
	obs_data_set_default_int(settings, "decoder", SWIRL_DECODER_AUTO);
}

/* OBS rebuilds the properties when they are opened: the status lines show
 * the state at that moment. */
static obs_properties_t *swirl_source_get_properties(void *data)
{
	struct swirl_source *s = data;
	obs_properties_t *props = obs_properties_create();
	enum swirl_status st = s ? status_of(s) : SWIRL_STATUS_NO_CONFIG;
	char status_line[160];
	status_text(status_line, sizeof status_line, s, st);
	obs_properties_add_text(props, "feed_status", status_line, OBS_TEXT_INFO);
	/* SWIRL-229: the feed picker; the output key only for dev sessions. */
	obs_data_t *settings = s ? obs_source_get_settings(s->source) : NULL;
	swirl_feeds_add_properties(props, settings, s ? &s->feeds : NULL);
	obs_data_release(settings);
	obs_properties_add_text(props, "output_key", obs_module_text("OutputKey"), OBS_TEXT_PASSWORD);
	obs_property_t *dec = obs_properties_add_list(props, "decoder", obs_module_text("Decoder"), OBS_COMBO_TYPE_LIST,
						      OBS_COMBO_FORMAT_INT);
	obs_property_list_add_int(dec, obs_module_text("DecoderAuto"), SWIRL_DECODER_AUTO);
	obs_property_list_add_int(dec, obs_module_text("DecoderHardware"), SWIRL_DECODER_HARDWARE);
	obs_property_list_add_int(dec, obs_module_text("DecoderSoftware"), SWIRL_DECODER_SOFTWARE);
	if (!s)
		return props;

	struct swirl_decode_stats ds;
	memset(&ds, 0, sizeof ds);
	swirl_pipeline_get_stats(s->pipe, &ds);
	const char *dec_key = decoder_status_key((enum swirl_decoder_mode)atomic_load(&s->mode), &ds);
	if (dec_key)
		obs_properties_add_text(props, "decoder_status", obs_module_text(dec_key), OBS_TEXT_INFO);

	char line[384], decoder[48];
	int fps_x10 = atomic_load(&s->fps_x10);
	decoder_text(decoder, sizeof decoder, ds.decoder);
	if (ds.video_decoded > 0 || ds.audio_decoded > 0) {
		snprintf(line, sizeof line, "%s: %s %dx%d, %d.%d fps, %s; %llu pictures, %llu audio frames, %llu errors, "
					    "%llu keyframe requests",
			 obs_module_text("VideoHealth"), swirl_vcodec_name((enum swirl_vcodec)ds.codec), ds.width,
			 ds.height, fps_x10 / 10, fps_x10 % 10, decoder, (unsigned long long)ds.video_decoded,
			 (unsigned long long)ds.audio_decoded, (unsigned long long)ds.decode_errors,
			 (unsigned long long)ds.keyframe_requests);
		obs_properties_add_text(props, "video_health", line, OBS_TEXT_INFO);
	}
	swirl_client_stats cs;
	/* A failed client's stats keep its last connection state. */
	if (get_client_stats(&cs) && cs.run == SWIRL_RUNNING && cs.connection == SWIRL_CONNECTED) {
		snprintf(line, sizeof line,
			 "%s: RTT %.1f ms, %llu frames lost, %llu gated, %llu NACKs sent, %d kbit/s (this source)",
			 obs_module_text("LinkHealth"), (double)cs.srtt_us / 1000.0,
			 (unsigned long long)cs.frames_lost, (unsigned long long)cs.frames_gated,
			 (unsigned long long)cs.nacks_sent, atomic_load(&s->kbps));
		obs_properties_add_text(props, "link_health", line, OBS_TEXT_INFO);
	}
	return props;
}

/* Graphics thread: queues a restart after a failure; logs state changes
 * and, every 10 s while frames arrive, the frame counts and link health;
 * measures fps and kbit/s. Reads
 * atomics, the pipeline's stats and this source's own fields only. */
static void swirl_source_video_tick(void *data, float seconds)
{
	UNUSED_PARAMETER(seconds);
	struct swirl_source *s = data;
	maybe_queue_restart();
	swirl_feeds_tick(&s->feeds);
	enum swirl_status status = status_of(s);
	const char *word = swirl_status_word(status);
	const char *name = obs_source_get_name(s->source);
	if (strcmp(word, s->last_status) != 0) {
		snprintf(s->last_status, sizeof s->last_status, "%s", word);
		blog(LOG_INFO, SWIRL_LOG_PREFIX "source '%s': %s", name ? name : "", word);
	}
	uint64_t now = os_gettime_ns();
	struct swirl_decode_stats ds;
	memset(&ds, 0, sizeof ds);
	swirl_pipeline_get_stats(s->pipe, &ds);
	if (s->rate_ns == 0 || now - s->rate_ns >= SWIRL_RATE_NS) {
		unsigned long long bytes = atomic_load(&g_slot_bytes[s->slot]);
		if (s->rate_ns != 0) {
			double secs = (double)(now - s->rate_ns) / 1e9;
			atomic_store(&s->fps_x10, (int)((double)(ds.video_decoded - s->rate_decoded) * 10.0 / secs + 0.5));
			atomic_store(&s->kbps, (int)((double)(bytes - s->rate_bytes) * 8.0 / 1000.0 / secs + 0.5));
		}
		s->rate_ns = now;
		s->rate_decoded = ds.video_decoded;
		s->rate_bytes = bytes;
	}
	if (s->next_log_ns == 0)
		s->next_log_ns = now + SWIRL_STATS_LOG_NS;
	if (now < s->next_log_ns)
		return;
	unsigned long long video = atomic_load(&g_slot_video[s->slot]);
	unsigned long long audio = atomic_load(&g_slot_audio[s->slot]);
	unsigned long long bytes = atomic_load(&g_slot_bytes[s->slot]);
	unsigned long long dv = video - s->mark_video, da = audio - s->mark_audio, db = bytes - s->mark_bytes;
	double secs = (double)(now - (s->next_log_ns - SWIRL_STATS_LOG_NS)) / 1e9;
	/* This interval's end-to-end latency (SWIRL-101). */
	struct swirl_latency_window lat;
	swirl_pipeline_take_latency(s->pipe, &lat);
	if (dv + da > 0) {
		swirl_client_stats cs;
		get_client_stats(&cs);
		char decoder[48], peak[16], latency[96], clock[48], resample[128], slew[64];
		decoder_text(decoder, sizeof decoder, ds.decoder);
		/* SWIRL-102: the presentation clock's correction for drift: its
		 * rate and how far it moved the offset since the (re-)anchor. */
		if (ds.clock_slew_on)
			snprintf(slew, sizeof slew, "clock slew %+.1f ppm (%+.2f ms)", ds.clock_slew_ppm,
				 (double)ds.clock_slew_us / 1000.0);
		else
			snprintf(slew, sizeof slew, "clock slew off");
		/* SWIRL-175: the audio resampler's ratio and timestamp error. */
		struct swirl_resample_window rw;
		swirl_pipeline_take_resample(s->pipe, &rw);
		if (!rw.on)
			snprintf(resample, sizeof resample, "resample off");
		else if (rw.frames == 0)
			snprintf(resample, sizeof resample, "resample - (ts jumps %llu)",
				 (unsigned long long)ds.audio_ts_jumps);
		else
			snprintf(resample, sizeof resample,
				 "resample %+.1f ppm (mean %+.1f%s), audio ts error %+.2f ms (max %.2f), ts jumps %llu",
				 ds.resample_ppm, rw.mean_ppm, ds.resample_engaged ? "" : ", pass-through",
				 (double)ds.audio_ts_err_us / 1000.0, (double)rw.err_max_ns / 1e6,
				 (unsigned long long)ds.audio_ts_jumps);
		swirl_latency_log_text(latency, sizeof latency, &lat);
		clock_sync_text(clock, sizeof clock, &cs);
		float audio_peak = swirl_pipeline_take_audio_peak(s->pipe);
		if (audio_peak > 0.0f)
			snprintf(peak, sizeof peak, "%.1f dBFS", 20.0 * log10((double)audio_peak));
		else
			snprintf(peak, sizeof peak, "silent");
		unsigned long long kbps = secs > 0 ? (unsigned long long)((double)db * 8.0 / 1000.0 / secs) : 0;
		double fps = secs > 0 ? (double)(ds.video_decoded - s->mark_decoded) / secs : 0.0;
		blog(LOG_INFO,
		     SWIRL_LOG_PREFIX "source '%s': %s, %s, %llu video / %llu audio frames, %llu kbit/s; %s %dx%d %.1f fps, "
				      "decoder %s, decoded %llu pictures / %llu audio (peak %s), errors %llu (+%llu), keyframe "
				      "requests %llu, dropped %llu, overflows %llu; sync: slack min %.1f ms, late pictures %llu, "
				      "early pictures %llu, held pictures %llu, audio tick phase %+.1f ms, clock anchors %llu, "
				      "%s, audio re-placed %llu, audio late %llu, %s; "
				      "link srtt %.1f ms, lost %llu, gated %llu, nacks %llu, %s",
		     name ? name : "", word, latency, dv, da, kbps, swirl_vcodec_name((enum swirl_vcodec)ds.codec),
		     ds.width, ds.height, fps, decoder, (unsigned long long)ds.video_decoded, (unsigned long long)ds.audio_decoded,
		     peak, (unsigned long long)ds.decode_errors, (unsigned long long)(ds.decode_errors - s->mark_errors),
		     (unsigned long long)ds.keyframe_requests, (unsigned long long)ds.dropped,
		     (unsigned long long)ds.overflows, (double)swirl_pipeline_take_slack_min(s->pipe) / 1000.0,
		     (unsigned long long)ds.late_pictures, (unsigned long long)ds.early_pictures,
		     (unsigned long long)ds.held_pictures, (double)ds.phase_us / 1000.0,
		     (unsigned long long)ds.clock_anchors, slew, (unsigned long long)ds.audio_replaced,
		     (unsigned long long)ds.audio_late, resample,
		     (double)cs.srtt_us / 1000.0, (unsigned long long)cs.frames_lost,
		     (unsigned long long)cs.frames_gated, (unsigned long long)cs.nacks_sent, clock);
		s->mark_decoded = ds.video_decoded;
		s->mark_errors = ds.decode_errors;
	}
	s->mark_video = video;
	s->mark_audio = audio;
	s->mark_bytes = bytes;
	s->next_log_ns = now + SWIRL_STATS_LOG_NS;
}

/*
 * SWIRL-211: the StreamWizard logo as the source's icon. libobs has custom
 * source icons from 32.2.0 (get_dark_icon / get_light_icon; the OBS frontend
 * loads the returned path into a QIcon and bfree()s it, so the path is
 * obs_module_file()'s own allocation). A build against older headers keeps
 * the media icon: there OBS_ICON_TYPE_CUSTOM shows the generic default.
 * SWIRL-260: the switch compares major and minor, so the Linux build
 * (libobs 32.2 from the PPA) has the icon too.
 */
#if LIBOBS_API_VER >= MAKE_SEMANTIC_VERSION(32, 2, 0)
#define SWIRL_CUSTOM_ICON 1

/* The icon for dark themes: the white logo. */
static const char *swirl_source_get_dark_icon(void *type_data)
{
	UNUSED_PARAMETER(type_data);
	return obs_module_file("icons/streamwizard-dark.png");
}

/* The icon for light themes: the black logo. */
static const char *swirl_source_get_light_icon(void *type_data)
{
	UNUSED_PARAMETER(type_data);
	return obs_module_file("icons/streamwizard-light.png");
}
#endif

static struct obs_source_info swirl_source_info = {
	.id = "streamwizard_source",
	.type = OBS_SOURCE_TYPE_INPUT,
	.output_flags = OBS_SOURCE_ASYNC_VIDEO | OBS_SOURCE_AUDIO,
#ifdef SWIRL_CUSTOM_ICON
	.icon_type = OBS_ICON_TYPE_CUSTOM,
	.get_dark_icon = swirl_source_get_dark_icon,
	.get_light_icon = swirl_source_get_light_icon,
#else
	.icon_type = OBS_ICON_TYPE_MEDIA,
#endif
	.get_name = swirl_source_get_name,
	.create = swirl_source_create,
	.destroy = swirl_source_destroy,
	.update = swirl_source_update,
	.get_defaults = swirl_source_get_defaults,
	.get_properties = swirl_source_get_properties,
	.video_tick = swirl_source_video_tick,
};

/* --- Module lifecycle ------------------------------------------------- */

bool obs_module_load(void)
{
	swirl_set_log_callback(swirl_forward_log);
	/* SWIRL-223: the session exchange, after the log callback (it logs
	 * once whether it is on). Reads the environment, starts the core's
	 * worker thread; no HTTP before the first request. */
	atomic_store(&g_auth_on, swirl_auth_start() != SWIRL_AUTH_NOT_CONFIGURED);
	/* SWIRL-194: the frame timing trace, if SWL_PLUGIN_TRACE_DIR is set. */
	swirl_trace_init_from_env();
	g_clock = swirl_clock_create();
	swirl_cond_init(&g_restart_done);
	swirl_backoff_reset(&g_backoff);
	obs_register_source(&swirl_source_info);

	char ffmpeg[160];
	swirl_decode_versions(ffmpeg, sizeof ffmpeg);
	blog(LOG_INFO, SWIRL_LOG_PREFIX "loaded: plugin %s, core %s, protocol %u, %s, hardware decoder %s",
	     SWIRL_PLUGIN_VERSION, swirl_core_version(), (unsigned)swirl_protocol_version(), ffmpeg,
	     swirl_hw_decoder_name() ? swirl_hw_decoder_name() : "none");
#ifdef SWIRL_FAULT_INJECTION
	blog(LOG_WARNING, SWIRL_LOG_PREFIX "built with fault injection (tests only): source setting "
					   "fault_decode_stall_ms stalls a decode thread, fault_decode_delay_ms "
					   "delays a source's video decoding, fault_present_delay_ms presents a "
					   "source's audio and video later");
#endif
	return true;
}

/* After every module loaded, so obs-websocket is there (SWIRL-236). */
void obs_module_post_load(void)
{
	swirl_stats_start();
}

void obs_module_unload(void)
{
	swirl_stats_stop();
	lock();
	/* No restart from now on; wait for one that is running. */
	g_unloading = true;
	while (g_restart_busy)
		swirl_cond_wait(&g_restart_done, &g_lock);
	swirl_client *client = g_client;
	set_client_locked(NULL);
	unlock();
	if (client) {
		log_client_stats("client stats", client);
		/* Joins the core's threads: no callback after this. */
		swirl_client_stop(client);
	}
	/* SWIRL-223, after the client was stopped: ends the newest plugin
	 * session at the rest-api (best effort, at most 1 s) and stops the
	 * core's worker thread; returns within about 1.5 s. */
	swirl_auth_stop();
	atomic_store(&g_auth_on, false);
	/* Flushes the trace and writes its stats line (sources' decode threads
	 * that still run trace nothing more). */
	swirl_trace_stop();
	swirl_set_log_callback(NULL);
	swirl_clock_destroy(g_clock);
	g_clock = NULL;
}
