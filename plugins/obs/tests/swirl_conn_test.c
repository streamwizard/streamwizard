/* SPDX-License-Identifier: GPL-2.0-or-later */
/* Unit test for the plugin connection helpers (src/swirl-conn.c,
 * SWIRL-130, SWIRL-172, SWIRL-223): a refused token or account shows while
 * no client works, then a failed client on every source, whatever came
 * before, then a lost connection, then the rest; the restart backoff
 * (after a failure or a loss) is no tight loop; the restart decisions and
 * the session exchange's steps. No OBS needed: run by
 * ctest, or
 * by hand:
 *
 *   cc -std=c11 -Wall -Wextra -I plugins/obs/src -I crates/ffi/include \
 *     plugins/obs/tests/swirl_conn_test.c plugins/obs/src/swirl-conn.c -o /tmp/swirl-conn-test
 *   /tmp/swirl-conn-test plugins/obs/data/locale/en-US.ini
 */

#include "swirl-conn.h"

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

#define S (1000000000ULL)

static struct swirl_status_in live_source(void)
{
	struct swirl_status_in in = {
		.failed = false,
		.have_config = true,
		.has_key = true,
		.key_valid = true,
		.connection = SWIRL_CONNECTED,
		.slot_state = SWIRL_FEED_LIVE,
	};
	return in;
}

static void test_status(void)
{
	struct swirl_status_in in = live_source();
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LIVE);

	/* The bug: after a failure the last states stay (connected, live).
	 * The failure wins over every one of them. */
	in.failed = true;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_FAILED);
	in.slot_state = SWIRL_FEED_OFFLINE;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_FAILED);
	in.connection = SWIRL_CONN_LOST;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_FAILED);
	in.has_key = false;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_FAILED);
	in.have_config = false;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_FAILED);
	CHECK(strcmp(swirl_status_word(SWIRL_STATUS_FAILED), "plugin connection failed") == 0);

	/* Without a failure: as before SWIRL-130. */
	in = live_source();
	in.have_config = false;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_NO_CONFIG);
	in = live_source();
	in.has_key = false;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_NO_KEY);
	in = live_source();
	in.key_valid = false;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_INVALID_KEY);
	in = live_source();
	in.connection = SWIRL_CONNECTING;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_CONNECTING);
	in = live_source();
	in.slot_state = SWIRL_FEED_OFFLINE;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_OFFLINE);
	in.slot_state = SWIRL_FEED_UNKNOWN_KEY;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_UNKNOWN_KEY);
	in.slot_state = 0;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_WAITING);
	/* SWIRL-40: the ingest's outage states. */
	in.slot_state = SWIRL_FEED_DEGRADED;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LIVE);
	in.slot_state = SWIRL_FEED_RECOVERING;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LIVE);
	in.slot_state = SWIRL_FEED_DOWN;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_NO_MEDIA);
	CHECK(strcmp(swirl_status_word(SWIRL_STATUS_NO_MEDIA), "phone has no media") == 0);
	CHECK(strcmp(swirl_status_text_key(SWIRL_STATUS_NO_MEDIA), "FeedNoMedia") == 0);

	/* SWIRL-172: lost comes right after a failure, before everything
	 * else (the slot states it had are stale). */
	in = live_source();
	in.connection = SWIRL_CONN_LOST;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LOST);
	in.slot_state = SWIRL_FEED_OFFLINE;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LOST);
	in.slot_state = 0;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LOST);
	in.has_key = false;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LOST);
	in.have_config = false;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LOST);
	in.failed = true;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_FAILED);
	CHECK(strcmp(swirl_status_word(SWIRL_STATUS_LOST), "connection lost, waiting for new credentials") == 0);
	CHECK(strcmp(swirl_status_text_key(SWIRL_STATUS_LOST), "FeedLost") == 0);
	/* The value the core no longer reports (2) is no status of its own. */
	in = live_source();
	in.connection = SWIRL_DISCONNECTED;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LIVE);

	/* SWIRL-223: a refused token (401) or account (403) is why nothing
	 * recovers: it replaces every status while no client works (still
	 * connecting, lost, failed), whatever the key says. */
	in = live_source();
	in.connection = SWIRL_CONNECTING;
	in.auth_state = SWIRL_AUTH_UNAUTHORIZED;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_TOKEN_REFUSED);
	in.has_key = false;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_TOKEN_REFUSED);
	in.connection = SWIRL_CONN_LOST;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_TOKEN_REFUSED);
	in.failed = true;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_TOKEN_REFUSED);
	in.auth_state = SWIRL_AUTH_FORBIDDEN;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_NO_ACCESS);
	in.failed = false;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_NO_ACCESS);
	in.connection = SWIRL_CONNECTING;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_NO_ACCESS);
	/* A connected client (e.g. a renewal got the 401) shows its feed. */
	in = live_source();
	in.auth_state = SWIRL_AUTH_UNAUTHORIZED;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LIVE);
	in.auth_state = SWIRL_AUTH_FORBIDDEN;
	in.slot_state = SWIRL_FEED_OFFLINE;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_OFFLINE);
	/* While a session is fetched or after other errors: the usual ones. */
	in = live_source();
	in.connection = SWIRL_CONNECTING;
	in.auth_state = SWIRL_AUTH_FETCHING;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_CONNECTING);
	in.auth_state = SWIRL_AUTH_ERROR;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_CONNECTING);
	in.connection = SWIRL_CONN_LOST;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_LOST);
	in.failed = true;
	CHECK(swirl_feed_status(&in) == SWIRL_STATUS_FAILED);
	CHECK(strcmp(swirl_status_word(SWIRL_STATUS_TOKEN_REFUSED), "plugin token refused (401)") == 0);
	CHECK(strcmp(swirl_status_text_key(SWIRL_STATUS_TOKEN_REFUSED), "FeedTokenRefused") == 0);
	CHECK(strcmp(swirl_status_text_key(SWIRL_STATUS_NO_ACCESS), "FeedNoAccess") == 0);
}

/* Every status has a log word and a locale key the locale file defines. */
static void test_texts(const char *locale_path)
{
	char text[8192];
	size_t n = 0;
	FILE *f = locale_path ? fopen(locale_path, "r") : NULL;
	CHECK(f != NULL);
	if (f) {
		n = fread(text, 1, sizeof text - 1, f);
		fclose(f);
	}
	text[n] = '\0';
	for (int st = SWIRL_STATUS_NO_CONFIG; st <= SWIRL_STATUS_LAST; st++) {
		const char *key = swirl_status_text_key((enum swirl_status)st);
		const char *word = swirl_status_word((enum swirl_status)st);
		CHECK(key != NULL && word != NULL && word[0] != '?');
		/* plugin-main.c keeps the last word in a 64-byte buffer. */
		CHECK(strlen(word) < 64);
		char line[64];
		snprintf(line, sizeof line, "\n%s=\"", key);
		if (!strstr(text, line)) {
			fprintf(stderr, "locale lacks %s\n", key);
			failures++;
		}
	}
}

static void test_backoff(void)
{
	struct swirl_backoff b;
	swirl_backoff_reset(&b);
	CHECK(b.next_ns == 0); /* the first look right after the failure */

	/* No new credentials: 1, 2, 4, 8, then every 10 s. */
	const unsigned long long want[] = {1, 2, 4, 8, 10, 10, 10};
	uint64_t now = 100 * S;
	for (size_t i = 0; i < sizeof want / sizeof want[0]; i++) {
		uint64_t d = swirl_backoff_retry_later(&b, now);
		CHECK(d == want[i] * S);
		CHECK(b.next_ns == now + d);
		now = b.next_ns;
	}
	/* A restart, or a lost connection that came back, resets it: the
	 * next loss looks at once again (SWIRL-172). */
	swirl_backoff_reset(&b);
	CHECK(b.next_ns == 0);
	CHECK(swirl_backoff_retry_later(&b, now) == 1 * S);

	/* The plugin's loop, ticked at 60 Hz for 10 minutes without new
	 * credentials: a look at once, then at 1, 3, 7, 15, 25, ... s. */
	swirl_backoff_reset(&b);
	unsigned attempts = 0;
	for (uint64_t t = 0; t < 600 * S; t += S / 60) {
		if (t >= b.next_ns) {
			attempts++;
			swirl_backoff_retry_later(&b, t);
		}
	}
	CHECK(attempts >= 60 && attempts <= 64);

	/* SWIRL-172: a loss uses the same backoff. A new loss looks at once,
	 * the same loss keeps backing off. */
	struct swirl_backoff l = {0};
	swirl_backoff_reset(&l);
	CHECK(swirl_backoff_for_loss(&l, 1)); /* the first loss */
	CHECK(l.next_ns == 0);
	now = 50 * S;
	CHECK(swirl_backoff_retry_later(&l, now) == 1 * S);
	CHECK(swirl_backoff_retry_later(&l, now + 1 * S) == 2 * S);
	CHECK(!swirl_backoff_for_loss(&l, 1)); /* still the same loss */
	CHECK(l.next_ns == now + 3 * S);
	CHECK(swirl_backoff_retry_later(&l, now + 3 * S) == 4 * S);
	/* It came back, then got lost again: at once, then 1 s. */
	CHECK(swirl_backoff_for_loss(&l, 2));
	CHECK(l.next_ns == 0);
	CHECK(swirl_backoff_retry_later(&l, now + 20 * S) == 1 * S);
}

static void test_restart_decisions(void)
{
	const int idle = SWIRL_AUTH_IDLE, off = SWIRL_AUTH_NOT_CONFIGURED;
	/* As before SWIRL-223 (no exchange, or nothing asked for). */
	CHECK(swirl_restart_reason(false, true, SWIRL_CONNECTED, false, off) == SWIRL_RESTART_NOTHING);
	CHECK(swirl_restart_reason(false, true, SWIRL_CONNECTING, false, off) == SWIRL_RESTART_NOTHING);
	CHECK(swirl_restart_reason(false, true, SWIRL_CONN_LOST, false, off) == SWIRL_RESTART_LOST);
	CHECK(swirl_restart_reason(false, false, SWIRL_CONN_LOST, false, off) == SWIRL_RESTART_NOTHING);
	CHECK(swirl_restart_reason(false, true, SWIRL_CONN_LOST, true, idle) == SWIRL_RESTART_LOST);
	/* A failure outranks a loss (SWIRL-130 path unchanged), and a pending
	 * session (the failed client is stopped first, then it is used). */
	CHECK(swirl_restart_reason(true, true, SWIRL_CONN_LOST, false, off) == SWIRL_RESTART_FAILED);
	CHECK(swirl_restart_reason(true, false, SWIRL_CONNECTED, false, off) == SWIRL_RESTART_FAILED);
	CHECK(swirl_restart_reason(true, true, SWIRL_CONNECTED, true, SWIRL_AUTH_READY) == SWIRL_RESTART_FAILED);

	/* SWIRL-223: the first client from the exchange. Only without a
	 * client, with the exchange as the source (no dev file). */
	CHECK(swirl_restart_reason(false, false, SWIRL_CONNECTING, true, idle) == SWIRL_RESTART_START);
	CHECK(swirl_restart_reason(false, false, SWIRL_CONNECTING, true, SWIRL_AUTH_ERROR) == SWIRL_RESTART_START);
	CHECK(swirl_restart_reason(false, false, SWIRL_CONNECTING, true, SWIRL_AUTH_UNAUTHORIZED) ==
	      SWIRL_RESTART_START);
	CHECK(swirl_restart_reason(false, false, SWIRL_CONNECTING, false, idle) == SWIRL_RESTART_NOTHING);
	CHECK(swirl_restart_reason(false, true, SWIRL_CONNECTED, true, idle) == SWIRL_RESTART_NOTHING);
	CHECK(swirl_restart_reason(false, true, SWIRL_CONNECTING, true, idle) == SWIRL_RESTART_NOTHING);
	/* A session that was asked for is always used: without a client it
	 * starts one (also when a dev file appeared meanwhile) ... */
	CHECK(swirl_restart_reason(false, false, SWIRL_CONNECTING, false, SWIRL_AUTH_FETCHING) == SWIRL_RESTART_START);
	CHECK(swirl_restart_reason(false, false, SWIRL_CONNECTING, false, SWIRL_AUTH_READY) == SWIRL_RESTART_START);
	/* ... and with one it replaces it, lost or back. */
	CHECK(swirl_restart_reason(false, true, SWIRL_CONN_LOST, true, SWIRL_AUTH_FETCHING) == SWIRL_RESTART_SESSION);
	CHECK(swirl_restart_reason(false, true, SWIRL_CONN_LOST, true, SWIRL_AUTH_READY) == SWIRL_RESTART_SESSION);
	CHECK(swirl_restart_reason(false, true, SWIRL_CONNECTED, true, SWIRL_AUTH_READY) == SWIRL_RESTART_SESSION);
	CHECK(swirl_auth_session_pending(SWIRL_AUTH_FETCHING) && swirl_auth_session_pending(SWIRL_AUTH_READY));
	for (int st = SWIRL_AUTH_NOT_CONFIGURED; st <= SWIRL_AUTH_FORBIDDEN; st++)
		if (st != SWIRL_AUTH_FETCHING && st != SWIRL_AUTH_READY)
			CHECK(!swirl_auth_session_pending(st));

	/* Make before break: a client that came back is kept for a dev file,
	 * and nothing is asked for (the check before a request, NONE). */
	CHECK(swirl_replace_lost_client(false, SWIRL_CONN_LOST, SWIRL_CREDS_DEV_FILE));
	CHECK(!swirl_replace_lost_client(false, SWIRL_CONNECTED, SWIRL_CREDS_DEV_FILE));
	CHECK(swirl_replace_lost_client(true, SWIRL_CONNECTED, SWIRL_CREDS_DEV_FILE));
	CHECK(swirl_replace_lost_client(false, SWIRL_CONN_LOST, SWIRL_CREDS_NONE));
	CHECK(!swirl_replace_lost_client(false, SWIRL_CONNECTED, SWIRL_CREDS_NONE));
	CHECK(swirl_replace_lost_client(true, SWIRL_CONNECTED, SWIRL_CREDS_NONE));
	/* A session from the exchange: always (it revoked the client's). */
	CHECK(swirl_replace_lost_client(false, SWIRL_CONNECTED, SWIRL_CREDS_SESSION));
	CHECK(swirl_replace_lost_client(false, SWIRL_CONN_LOST, SWIRL_CREDS_SESSION));
}

#define MSNS (1000000ULL)

/* SWIRL-223: what restart_task does with the exchange's status. */
static void test_exchange_steps(void)
{
	struct swirl_exchange_step s;
	s = swirl_exchange_next(SWIRL_AUTH_NOT_CONFIGURED, 0);
	CHECK(s.action == SWIRL_EXCHANGE_NONE && s.wait_ns == 0);
	s = swirl_exchange_next(SWIRL_AUTH_READY, 0);
	CHECK(s.action == SWIRL_EXCHANGE_START);
	s = swirl_exchange_next(SWIRL_AUTH_READY, 5000); /* ready wins over a wait */
	CHECK(s.action == SWIRL_EXCHANGE_START);
	s = swirl_exchange_next(SWIRL_AUTH_FETCHING, 0);
	CHECK(s.action == SWIRL_EXCHANGE_WAIT && s.wait_ns == SWIRL_EXCHANGE_POLL_NS);
	/* Every waiting state asks once the core allows it, then looks again
	 * soon; before that it waits what the core says. */
	const int asking[] = {SWIRL_AUTH_IDLE, SWIRL_AUTH_ERROR, SWIRL_AUTH_UNAUTHORIZED, SWIRL_AUTH_FORBIDDEN};
	for (size_t i = 0; i < sizeof asking / sizeof asking[0]; i++) {
		s = swirl_exchange_next(asking[i], 0);
		CHECK(s.action == SWIRL_EXCHANGE_REQUEST && s.wait_ns == SWIRL_EXCHANGE_POLL_NS);
		s = swirl_exchange_next(asking[i], 2000);
		CHECK(s.action == SWIRL_EXCHANGE_WAIT && s.wait_ns == 2000 * MSNS);
		/* At least the poll, at most a minute (a long Retry-After). */
		s = swirl_exchange_next(asking[i], 1);
		CHECK(s.action == SWIRL_EXCHANGE_WAIT && s.wait_ns == SWIRL_EXCHANGE_POLL_NS);
		s = swirl_exchange_next(asking[i], 3600 * 1000);
		CHECK(s.action == SWIRL_EXCHANGE_WAIT && s.wait_ns == SWIRL_EXCHANGE_MAX_WAIT_NS);
		s = swirl_exchange_next(asking[i], UINT32_MAX);
		CHECK(s.action == SWIRL_EXCHANGE_WAIT && s.wait_ns == SWIRL_EXCHANGE_MAX_WAIT_NS);
	}
	s = swirl_exchange_next(99, 0); /* an unknown state: nothing */
	CHECK(s.action == SWIRL_EXCHANGE_NONE);

	/* The exchange's waits do not touch the doubling delay of the dev
	 * file path. */
	struct swirl_backoff b;
	swirl_backoff_reset(&b);
	swirl_backoff_retry_later(&b, 0);
	uint64_t delay = b.delay_ns;
	swirl_backoff_wait(&b, 10 * S, SWIRL_EXCHANGE_POLL_NS);
	CHECK(b.next_ns == 10 * S + SWIRL_EXCHANGE_POLL_NS && b.delay_ns == delay);

	/* The first start, a ready session at the 2nd look: at once (a
	 * request), 250 ms later (ready). The plugin's loop at 60 Hz. */
	swirl_backoff_reset(&b);
	int state = SWIRL_AUTH_IDLE;
	unsigned looks = 0, requests = 0;
	uint64_t started = 0;
	for (uint64_t t = 0; t < 5 * S && !started; t += S / 60) {
		if (t < b.next_ns)
			continue;
		looks++;
		s = swirl_exchange_next(state, 0);
		if (s.action == SWIRL_EXCHANGE_START) {
			started = t;
			break;
		}
		if (s.action == SWIRL_EXCHANGE_REQUEST) {
			requests++;
			state = SWIRL_AUTH_READY; /* the answer comes within the poll */
		}
		swirl_backoff_wait(&b, t, s.wait_ns);
	}
	CHECK(requests == 1 && looks == 2);
	CHECK(started >= SWIRL_EXCHANGE_POLL_NS && started < SWIRL_EXCHANGE_POLL_NS + S / 30);
}

int main(int argc, char **argv)
{
	test_status();
	test_texts(argc > 1 ? argv[1] : NULL);
	test_backoff();
	test_restart_decisions();
	test_exchange_steps();
	if (failures) {
		fprintf(stderr, "%d checks failed\n", failures);
		return 1;
	}
	printf("ok: status (token refused / no access, then failure, then lost, first), locale keys, restart "
	       "backoff, restart decisions, exchange steps\n");
	return 0;
}
