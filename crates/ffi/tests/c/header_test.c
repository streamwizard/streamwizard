/* SPDX-License-Identifier: MIT */
/*
 * Calls the C API through swirl_core.h, linked against the host libffi.a.
 * Built and run by crates/ffi/tests/c/run.sh; the header alone is also
 * compiled by crates/ffi/tests/c_header.rs (cargo test).
 *
 * SWIRL_EXPECTED_CORE_VERSION is passed with -D by run.sh.
 */

#include "swirl_core.h"

#include <stdio.h>
#include <string.h>

#ifndef SWIRL_EXPECTED_CORE_VERSION
#error "pass -DSWIRL_EXPECTED_CORE_VERSION=\"x.y.z\""
#endif

static void on_log(int level, const char *msg)
{
	(void)level;
	(void)msg;
}

static void on_feed(void *user, const char *id, const char *name)
{
	(void)user;
	(void)id;
	(void)name;
}

int main(void)
{
	const char *version = swirl_core_version();
	if (version == NULL || strcmp(version, SWIRL_EXPECTED_CORE_VERSION) != 0) {
		fprintf(stderr, "swirl_core_version: got \"%s\", want \"%s\"\n", version ? version : "(null)",
			SWIRL_EXPECTED_CORE_VERSION);
		return 1;
	}
	if (swirl_core_version() != version) {
		fprintf(stderr, "swirl_core_version: pointer changed between calls\n");
		return 1;
	}

	uint8_t protocol = swirl_protocol_version();
	if (protocol == 0) {
		fprintf(stderr, "swirl_protocol_version: got 0\n");
		return 1;
	}

	swirl_log_callback cb = on_log;
	swirl_set_log_callback(cb);

	/* The exchange (SWIRL-223) links with the plugin's library list. Not
	 * started here (that reads the environment): nothing is configured, no
	 * session is ready, stop is a no-op. */
	swirl_auth_status st;
	memset(&st, 0xff, sizeof st);
	swirl_auth_get_status(&st);
	if (st.state != SWIRL_AUTH_NOT_CONFIGURED || st.http_status != 0 || st.retry_in_ms != 0) {
		fprintf(stderr, "swirl_auth_get_status: got state %d, http %u, retry %u\n", st.state,
			(unsigned)st.http_status, (unsigned)st.retry_in_ms);
		return 1;
	}
	if (swirl_auth_request() != SWIRL_AUTH_NOT_CONFIGURED) {
		fprintf(stderr, "swirl_auth_request: not SWIRL_AUTH_NOT_CONFIGURED before a start\n");
		return 1;
	}
	swirl_client_config base;
	memset(&base, 0, sizeof base);
	if (swirl_client_start_from_session(&base) != NULL || swirl_client_start_from_session(NULL) != NULL) {
		fprintf(stderr, "swirl_client_start_from_session: a client without a session\n");
		return 1;
	}
	/* The feed list (SWIRL-229): not configured before a start. */
	if (swirl_feeds_request(0) != SWIRL_FEEDS_NOT_CONFIGURED) {
		fprintf(stderr, "swirl_feeds_request: not SWIRL_FEEDS_NOT_CONFIGURED before a start\n");
		return 1;
	}
	swirl_feeds_status fs;
	memset(&fs, 0xff, sizeof fs);
	swirl_feeds_get_status(&fs);
	swirl_feeds_get_status(NULL);
	if (fs.state != SWIRL_FEEDS_NOT_CONFIGURED || fs.count != 0 || fs.generation != 0) {
		fprintf(stderr, "swirl_feeds_get_status: got state %d, count %u\n", fs.state, (unsigned)fs.count);
		return 1;
	}
	swirl_feed_fn feed_cb = on_feed;
	if (swirl_feeds_list(&fs, feed_cb, NULL) != 0 || swirl_feeds_list(NULL, NULL, NULL) != 0) {
		fprintf(stderr, "swirl_feeds_list: feeds without an exchange\n");
		return 1;
	}
	swirl_auth_stop();
	swirl_set_log_callback(NULL);

	printf("ok: core %s, protocol %u\n", version, (unsigned)protocol);
	return 0;
}
