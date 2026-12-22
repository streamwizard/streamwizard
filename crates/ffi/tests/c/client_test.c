/* SPDX-License-Identifier: MIT */
/*
 * The plugin client through swirl_core.h, linked against the host libffi.a:
 * starts a client against a closed local UDP port (no ingest needed),
 * checks swirl_client_set_subscriptions validation and the stats, and
 * stops it. Then (SWIRL-130, needs the core's fault-injection feature) a
 * client from a dev connection file whose thread fails: on_failure once,
 * SWIRL_FAILED, and its file refused afterwards (one secret per process).
 * SWIRL-172: a client that never hears the ingest reports SWIRL_CONN_LOST
 * once, about 5 s after its first probe, and keeps probing every second.
 * Built and run by crates/ffi/tests/c/run.sh.
 */

#include "swirl_core.h"

#include <stdatomic.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

/* The Rust mirror has the same layout: 2 x uint32_t, then 19 x uint64_t
 * with the SWIRL-101 clock fields last. */
_Static_assert(sizeof(swirl_client_stats) == 8 + 19 * 8, "swirl_client_stats size");
_Static_assert(offsetof(swirl_client_stats, keyframe_requests) == 8 + 15 * 8,
	       "keyframe_requests stays where it was");
_Static_assert(offsetof(swirl_client_stats, clock_synced) == 8 + 16 * 8, "clock_synced");
_Static_assert(offsetof(swirl_client_stats, clock_maps) == 8 + 18 * 8, "clock_maps is the last field");
/* swirl_frame_timing: 3 x 8 bytes, two flags, 2 reserved, pts_offset_us
 * (SWIRL-174); no padding. */
_Static_assert(sizeof(swirl_frame_timing) == 32, "swirl_frame_timing size");
_Static_assert(offsetof(swirl_frame_timing, capture_age_us) == 8, "capture_age_us");
_Static_assert(offsetof(swirl_frame_timing, sync_uncertainty_us) == 16, "sync_uncertainty_us");
_Static_assert(offsetof(swirl_frame_timing, has_original_capture_ts) == 24, "has_original_capture_ts");
_Static_assert(offsetof(swirl_frame_timing, has_capture_age) == 25, "has_capture_age");
_Static_assert(offsetof(swirl_frame_timing, pts_offset_us) == 28, "pts_offset_us");
/* SWIRL_CONN_LOST was appended: the older values keep their numbers. */
_Static_assert(SWIRL_CONNECTING == 0 && SWIRL_CONNECTED == 1 && SWIRL_DISCONNECTED == 2 && SWIRL_CONN_LOST == 3,
	       "connection values");
/* on_failure, then caps were appended: the fields before keep their offsets. */
_Static_assert(offsetof(swirl_client_config, on_failure) == offsetof(swirl_client_config, user) + sizeof(void *),
	       "on_failure after user");
_Static_assert(offsetof(swirl_client_config, caps) == offsetof(swirl_client_config, on_failure) + sizeof(void *),
	       "caps is the last field");
_Static_assert(SWIRL_CAP_PTS_OFFSET == 0x01, "SWIRL_CAP_PTS_OFFSET");

static int failed_checks;

#define CHECK(cond)                                                          \
	do {                                                                     \
		if (!(cond)) {                                                       \
			fprintf(stderr, "%s:%d: check failed: %s\n", __FILE__, __LINE__, #cond); \
			failed_checks++;                                                 \
		}                                                                    \
	} while (0)

static int callbacks;

static void on_state(void *user, uint8_t slot, int state)
{
	(void)user;
	(void)slot;
	(void)state;
	callbacks++;
}

/* The callback type with the SWIRL-101 timing argument (assigned to
 * cfg.on_frame below, so a signature mismatch fails to compile). Nothing
 * answers here, so it never runs; the Rust side checks what it gets
 * (c_api.rs frame_callback_gets_the_timing) and the ingest tests the
 * values end to end. */
static void on_frame(void *user, uint8_t slot, int frame_type, uint64_t capture_ts_us, const uint8_t *data,
		     size_t len, const swirl_frame_timing *timing)
{
	(void)user;
	(void)slot;
	(void)frame_type;
	(void)capture_ts_us;
	(void)data;
	(void)len;
	if (timing->has_capture_age && timing->capture_age_us < 0)
		fprintf(stderr, "negative age\n");
	callbacks++;
}

static void on_log(int level, const char *msg)
{
	(void)level;
	(void)msg;
}

static void sleep_ms(long ms)
{
	struct timespec ts = {ms / 1000, (ms % 1000) * 1000000L};
	nanosleep(&ts, NULL);
}

static atomic_int failures;

static void on_failure(void *user)
{
	(void)user;
	atomic_fetch_add(&failures, 1);
}

static atomic_int lost_events;
static atomic_int other_connection_events;

static void on_connection(void *user, int connection)
{
	(void)user;
	if (connection == SWIRL_CONN_LOST)
		atomic_fetch_add(&lost_events, 1);
	else
		atomic_fetch_add(&other_connection_events, 1);
}

static long now_ms(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

/* SWIRL-172: nothing answers, so the client is lost about 5 s after its
 * first probe (at start), once, and it keeps probing every second. */
static void lost_without_an_ingest(void)
{
	swirl_client_config cfg;
	memset(&cfg, 0, sizeof cfg);
	cfg.host = "127.0.0.1";
	cfg.port = 9;
	cfg.session_id = 0x5726000000000c10ULL;
	memset(cfg.secret, 0x5a, sizeof cfg.secret);
	cfg.on_connection = on_connection;
	long start = now_ms();
	swirl_client *c = swirl_client_start(&cfg);
	CHECK(c != NULL);
	if (!c)
		return;
	while (atomic_load(&lost_events) == 0 && now_ms() - start < 8000)
		sleep_ms(20);
	long lost_ms = now_ms() - start;
	CHECK(atomic_load(&lost_events) == 1);
	CHECK(lost_ms >= 4900 && lost_ms < 6500);
	swirl_client_stats st;
	memset(&st, 0, sizeof st);
	swirl_client_get_stats(c, &st);
	CHECK(st.run == SWIRL_RUNNING);
	CHECK(st.connection == SWIRL_CONN_LOST);
	/* At 0, 1, 2, 3, 4 and 5 s. */
	CHECK(st.heartbeats >= 5 && st.heartbeats <= 7);
	sleep_ms(2100);
	swirl_client_stats later;
	memset(&later, 0, sizeof later);
	swirl_client_get_stats(c, &later);
	CHECK(later.heartbeats >= st.heartbeats + 2); /* still probing */
	CHECK(atomic_load(&lost_events) == 1);       /* once per silent period */
	CHECK(atomic_load(&other_connection_events) == 0);
	swirl_client_stop(c);
	printf("lost after %ld ms, %llu probes\n", lost_ms, (unsigned long long)later.heartbeats);
}

static int write_file(const char *path, const char *text)
{
	FILE *f = fopen(path, "w");
	if (!f)
		return -1;
	int ok = fputs(text, f) >= 0;
	/* SWIRL-504: the core refuses a file group or others can open. */
	return fclose(f) == 0 && ok && chmod(path, 0600) == 0 ? 0 : -1;
}

/* SWIRL-130: a failing client and the one-secret rule. */
static void failure_and_reuse(void)
{
	char dir[] = "/tmp/swl-ffi-c-XXXXXX";
	if (!mkdtemp(dir)) {
		CHECK(!"mkdtemp");
		return;
	}
	char path[64];
	snprintf(path, sizeof path, "%s/dev-connection.json", dir);
	CHECK(swirl_dev_connection_check(path) == SWIRL_ERR_INVALID); /* missing */
	CHECK(swirl_dev_connection_check(NULL) == SWIRL_ERR_ARGUMENT);
	/* Secret: bytes 0..31. Port 9: nothing answers. */
	CHECK(write_file(path, "{\"ingest\":\"127.0.0.1:9\",\"session_id\":\"5726000000000c02\","
			       "\"secret\":\"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8\","
			       "\"fault_fail_after_ms\":\"100\"}") == 0);
	CHECK(swirl_dev_connection_check(path) == SWIRL_OK);

	swirl_client_config base;
	memset(&base, 0, sizeof base);
	base.on_failure = on_failure;
	swirl_client *c = swirl_client_start_from_file(path, &base);
	CHECK(c != NULL);
	if (c) {
		for (int i = 0; i < 200 && atomic_load(&failures) == 0; i++)
			sleep_ms(10);
		CHECK(atomic_load(&failures) == 1); /* within 2 s */
		swirl_client_stats st;
		memset(&st, 0, sizeof st);
		swirl_client_get_stats(c, &st);
		CHECK(st.run == SWIRL_FAILED);
		swirl_subscription sub[1] = {{0, "out-1"}};
		CHECK(swirl_client_set_subscriptions(c, sub, 1) == SWIRL_ERR_STOPPED);
		swirl_client_stop(c);
		CHECK(atomic_load(&failures) == 1);
	}
	/* Used now: refused, by the check and by a start. */
	CHECK(swirl_dev_connection_check(path) == SWIRL_ERR_USED);
	CHECK(swirl_client_start_from_file(path, &base) == NULL);
	/* A new session: starts. */
	CHECK(write_file(path, "{\"ingest\":\"127.0.0.1:9\",\"session_id\":\"5726000000000c03\","
			       "\"secret\":\"EBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8\"}") == 0);
	CHECK(swirl_dev_connection_check(path) == SWIRL_OK);
	c = swirl_client_start_from_file(path, &base);
	CHECK(c != NULL);
	swirl_client_stop(c);
	CHECK(atomic_load(&failures) == 1);

	/* SWIRL-133: the file's latency_ms is the connection's budget. Out of
	 * range, or contradicted by base, is refused (and uses nothing up). */
	CHECK(write_file(path, "{\"ingest\":\"127.0.0.1:9\",\"session_id\":\"5726000000000c04\","
			       "\"secret\":\"ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8\","
			       "\"latency_ms\":50}") == 0);
	CHECK(swirl_dev_connection_check(path) == SWIRL_ERR_INVALID);
	CHECK(swirl_client_start_from_file(path, &base) == NULL);
	CHECK(write_file(path, "{\"ingest\":\"127.0.0.1:9\",\"session_id\":\"5726000000000c04\","
			       "\"secret\":\"ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8\","
			       "\"latency_ms\":150}") == 0);
	CHECK(swirl_dev_connection_check(path) == SWIRL_OK);
	base.latency_ms = 300;
	CHECK(swirl_client_start_from_file(path, &base) == NULL);
	CHECK(swirl_dev_connection_check(path) == SWIRL_OK);
	base.latency_ms = 150;
	c = swirl_client_start_from_file(path, &base);
	CHECK(c != NULL);
	swirl_client_stop(c);
	base.latency_ms = 0;
	unlink(path);
	rmdir(dir);
}

int main(void)
{
	swirl_set_log_callback(on_log);

	swirl_client_config cfg;
	memset(&cfg, 0, sizeof cfg);
	cfg.host = "127.0.0.1";
	cfg.port = 9; /* discard: nothing answers UDP there */
	cfg.session_id = 0x5726000000000c01ULL;
	memset(cfg.secret, 0x33, sizeof cfg.secret);
	cfg.on_feed_state = on_state;
	cfg.on_frame = on_frame;
	cfg.user = &callbacks;

	/* Invalid configs give NULL. */
	CHECK(swirl_client_start(NULL) == NULL);
	cfg.latency_ms = 50;
	CHECK(swirl_client_start(&cfg) == NULL);
	cfg.latency_ms = 0;

	swirl_client *client = swirl_client_start(&cfg);
	memset(cfg.secret, 0, sizeof cfg.secret); /* the core has its own copy */
	CHECK(client != NULL);
	if (client == NULL)
		return 1;

	swirl_subscription ok[2] = {{4, "out-1"}, {1, "out-2"}};
	CHECK(swirl_client_set_subscriptions(client, ok, 2) == SWIRL_OK);
	swirl_subscription dup[2] = {{1, "a"}, {1, "b"}};
	CHECK(swirl_client_set_subscriptions(client, dup, 2) == SWIRL_ERR_INVALID);
	swirl_subscription bad[1] = {{0, "has space"}};
	CHECK(swirl_client_set_subscriptions(client, bad, 1) == SWIRL_ERR_INVALID);
	swirl_subscription null_key[1] = {{0, NULL}};
	CHECK(swirl_client_set_subscriptions(client, null_key, 1) == SWIRL_ERR_ARGUMENT);
	CHECK(swirl_client_set_subscriptions(client, NULL, 1) == SWIRL_ERR_ARGUMENT);
	CHECK(swirl_client_set_subscriptions(client, ok, 65) == SWIRL_ERR_ARGUMENT);
	CHECK(swirl_client_set_subscriptions(NULL, ok, 2) == SWIRL_ERR_ARGUMENT);

	/* Keyframe requests: accepted from any thread; a slot that is not live
	 * (nothing answers here) sends nothing. */
	CHECK(swirl_client_request_keyframe(client, 4) == SWIRL_OK);
	CHECK(swirl_client_request_keyframe(client, 200) == SWIRL_OK);
	CHECK(swirl_client_request_keyframe(NULL, 4) == SWIRL_ERR_ARGUMENT);

	sleep_ms(100);
	swirl_client_stats st;
	memset(&st, 0xff, sizeof st);
	swirl_client_get_stats(client, &st);
	CHECK(st.run == SWIRL_RUNNING);
	CHECK(st.connection == SWIRL_CONNECTING);
	CHECK(st.heartbeats == 1);
	CHECK(st.subscribe_parts_sent >= 1);
	CHECK(st.datagrams_out == st.heartbeats + st.subscribe_parts_sent);
	CHECK(st.keyframe_requests == 0);
	/* No ingest: no clock sync, no CLOCK_MAP. */
	CHECK(st.clock_synced == 0);
	CHECK(st.clock_uncertainty_us == 0);
	CHECK(st.clock_maps == 0);
	swirl_client_get_stats(NULL, &st);
	swirl_client_get_stats(client, NULL);

	swirl_client_stop(client);
	swirl_client_stop(NULL);
	CHECK(callbacks == 0);

	/* The first client's secret is used up too. */
	memset(cfg.secret, 0x33, sizeof cfg.secret);
	CHECK(swirl_client_start(&cfg) == NULL);
	memset(cfg.secret, 0, sizeof cfg.secret);

	failure_and_reuse();
	lost_without_an_ingest();
	swirl_set_log_callback(NULL);

	if (failed_checks) {
		fprintf(stderr, "%d checks failed\n", failed_checks);
		return 1;
	}
	printf("ok: plugin client start, subscriptions, keyframe requests, stats, stop, failure, used secrets, lost\n");
	return 0;
}
