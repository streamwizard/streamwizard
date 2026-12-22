/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Pure helpers for the plugin connection (SWIRL-130, SWIRL-172, SWIRL-223):
 * a source's status from the connection state, the backoff for looking
 * for new credentials after the client failed or lost the ingest, the
 * restart decisions, and what to do with the session exchange's state. No
 * state of their own, no OBS or core calls (only swirl_core.h's
 * constants), so tests/swirl_conn_test.c can test them without OBS.
 */

#pragma once

#include <stdbool.h>
#include <stdint.h>

enum swirl_status {
	SWIRL_STATUS_NO_CONFIG,
	SWIRL_STATUS_FAILED,
	SWIRL_STATUS_LOST, /* SWIRL-172 */
	SWIRL_STATUS_NO_KEY,
	SWIRL_STATUS_INVALID_KEY,
	SWIRL_STATUS_CONNECTING,
	SWIRL_STATUS_WAITING,
	SWIRL_STATUS_LIVE,
	SWIRL_STATUS_OFFLINE,
	SWIRL_STATUS_UNKNOWN_KEY,
	SWIRL_STATUS_TOKEN_REFUSED, /* SWIRL-223: the exchange got a 401 */
	SWIRL_STATUS_NO_ACCESS,     /* SWIRL-223: the exchange got a 403 */
	SWIRL_STATUS_NO_MEDIA,      /* SWIRL-40: the ingest says the phone sends no video */
};
#define SWIRL_STATUS_LAST SWIRL_STATUS_NO_MEDIA

struct swirl_status_in {
	bool failed;      /* the plugin client failed and no new one runs yet */
	bool have_config; /* the dev connection file exists, or the session exchange is on */
	bool has_key;     /* the source has an output key */
	bool key_valid;   /* ... that follows the protocol's rules */
	int connection;   /* SWIRL_CONNECTING / _CONNECTED / SWIRL_CONN_LOST */
	int slot_state;   /* 0 = none yet, else SWIRL_FEED_* */
	int auth_state;   /* SWIRL_AUTH_* (swirl_auth_get_status) */
};

/* A source's status. While no client works (failed, lost or still
 * connecting), a refused token (401) or account (403) comes first: it is
 * why nothing recovers. Then a failed client: every source shows it,
 * whatever the connection and slot states said before the failure. A lost
 * connection (the client runs, the ingest is silent, new credentials are
 * being looked for) comes next, before every other status. */
enum swirl_status swirl_feed_status(const struct swirl_status_in *in);

/* Locale key of the properties' status line. */
const char *swirl_status_text_key(enum swirl_status st);

/* Short form for the log ("live", "plugin connection failed", ...). */
const char *swirl_status_word(enum swirl_status st);

/* When to look for new credentials after a failure or a loss: at once,
 * then after 1 s, 2 s, 4 s, 8 s and every 10 s from then on. Times are
 * os_gettime_ns(). The session exchange has its own waits (the core holds
 * them, swirl_exchange_next below). */
#define SWIRL_RESTART_FIRST_DELAY_NS (1000000000ULL)
#define SWIRL_RESTART_MAX_DELAY_NS (10ULL * 1000000000ULL)

struct swirl_backoff {
	uint64_t next_ns;      /* no attempt before this */
	uint64_t delay_ns;     /* the wait after the next unsuccessful attempt */
	unsigned loss_epoch;   /* the loss this backoff belongs to (SWIRL-172) */
};

/* Next attempt at once, then the first delay. Also the initial state (the
 * loss epoch stays). */
void swirl_backoff_reset(struct swirl_backoff *b);

/* A loss with this epoch (counted up on every SWIRL_CONN_LOST event): a
 * new loss starts the backoff again at once, the same loss keeps it.
 * Returns true when it reset. */
bool swirl_backoff_for_loss(struct swirl_backoff *b, unsigned epoch);

/* After an attempt that started no client: the next one after the current
 * delay, which then doubles up to the maximum. Returns that delay. */
uint64_t swirl_backoff_retry_later(struct swirl_backoff *b, uint64_t now_ns);

/* After a look at the session exchange: the next one in wait_ns, without
 * touching the doubling delay (the exchange's own waits apply). */
void swirl_backoff_wait(struct swirl_backoff *b, uint64_t now_ns, uint64_t wait_ns);

/* Why the restart task should act (SWIRL-130, SWIRL-172, SWIRL-223). */
enum swirl_restart {
	SWIRL_RESTART_NOTHING,
	SWIRL_RESTART_FAILED,  /* the client failed: replace it */
	SWIRL_RESTART_LOST,    /* it runs but lost the ingest: look for new
	                        * credentials, keep it running meanwhile */
	SWIRL_RESTART_START,   /* no client yet and the session exchange is the
	                        * credential source (no dev file), or a session
	                        * was asked for: start the first client */
	SWIRL_RESTART_SESSION, /* a session was asked for while a client runs:
	                        * use it, even if the client came back (the new
	                        * session revoked the client's session) */
};

/* A session was asked for and is not used yet: SWIRL_AUTH_FETCHING or
 * SWIRL_AUTH_READY. Such a session is always used. */
bool swirl_auth_session_pending(int auth_state);

/* want_start: the exchange is on and there is no dev file. auth_state:
 * SWIRL_AUTH_* (swirl_auth_get_status). */
enum swirl_restart swirl_restart_reason(bool failed, bool have_client, int connection, bool want_start,
					int auth_state);

/* Where new credentials come from (new_credentials() in plugin-main.c). */
enum swirl_creds {
	SWIRL_CREDS_NONE,
	SWIRL_CREDS_DEV_FILE, /* an unused dev connection file */
	SWIRL_CREDS_SESSION,  /* a ready session in the core (the exchange) */
};

/* Make before break (SWIRL-172): new credentials of this kind exist for a
 * lost client. Replace it only if it is still lost (or failed meanwhile);
 * one that came back keeps running and the credentials stay unused. A
 * session from the exchange replaces it always: asking for it revoked the
 * client's session. With SWIRL_CREDS_NONE: whether it is still lost (the
 * check right before a session is asked for). */
bool swirl_replace_lost_client(bool failed, int connection, enum swirl_creds kind);

/* What restart_task does with the session exchange (SWIRL-223), from
 * swirl_auth_get_status. */
enum swirl_exchange_action {
	SWIRL_EXCHANGE_NONE,    /* not configured: nothing (the regular backoff) */
	SWIRL_EXCHANGE_START,   /* a session is ready: start the client from it */
	SWIRL_EXCHANGE_REQUEST, /* ask for one (swirl_auth_request), look again after wait_ns */
	SWIRL_EXCHANGE_WAIT,    /* look again after wait_ns */
};

/* While a request is on its way: look again this often. */
#define SWIRL_EXCHANGE_POLL_NS (250ULL * 1000000ULL)
/* The longest wait between two looks (a long Retry-After is polled). */
#define SWIRL_EXCHANGE_MAX_WAIT_NS (60ULL * 1000000000ULL)

struct swirl_exchange_step {
	enum swirl_exchange_action action;
	uint64_t wait_ns; /* REQUEST and WAIT: the next look; 0 = the regular backoff */
};

/* Ready: start. Fetching: wait. Idle, error, unauthorized or forbidden:
 * ask once retry_in_ms is 0 (the core never sends the refused token again
 * and holds every not-before time, so asking costs nothing), else wait
 * that long (at least SWIRL_EXCHANGE_POLL_NS, at most
 * SWIRL_EXCHANGE_MAX_WAIT_NS). Not configured: nothing. */
struct swirl_exchange_step swirl_exchange_next(int auth_state, uint32_t retry_in_ms);
