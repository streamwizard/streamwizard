/* SPDX-License-Identifier: GPL-2.0-or-later */
/* Pure helpers for the plugin connection (SWIRL-130, SWIRL-172,
 * SWIRL-223); see swirl-conn.h. */

#include "swirl-conn.h"

#include "swirl_core.h"

enum swirl_status swirl_feed_status(const struct swirl_status_in *in)
{
	bool no_client = in->failed || in->connection == SWIRL_CONNECTING || in->connection == SWIRL_CONN_LOST;
	if (no_client && in->auth_state == SWIRL_AUTH_UNAUTHORIZED)
		return SWIRL_STATUS_TOKEN_REFUSED;
	if (no_client && in->auth_state == SWIRL_AUTH_FORBIDDEN)
		return SWIRL_STATUS_NO_ACCESS;
	if (in->failed)
		return SWIRL_STATUS_FAILED;
	if (in->connection == SWIRL_CONN_LOST)
		return SWIRL_STATUS_LOST;
	if (!in->have_config)
		return SWIRL_STATUS_NO_CONFIG;
	if (!in->has_key)
		return SWIRL_STATUS_NO_KEY;
	if (!in->key_valid)
		return SWIRL_STATUS_INVALID_KEY;
	if (in->connection == SWIRL_CONNECTING)
		return SWIRL_STATUS_CONNECTING;
	switch (in->slot_state) {
	case SWIRL_FEED_LIVE:
	case SWIRL_FEED_DEGRADED:
	case SWIRL_FEED_RECOVERING:
		return SWIRL_STATUS_LIVE;
	case SWIRL_FEED_DOWN:
		return SWIRL_STATUS_NO_MEDIA;
	case SWIRL_FEED_OFFLINE:
		return SWIRL_STATUS_OFFLINE;
	case SWIRL_FEED_UNKNOWN_KEY:
		return SWIRL_STATUS_UNKNOWN_KEY;
	default:
		return SWIRL_STATUS_WAITING;
	}
}

static const char *const text_keys[] = {
	[SWIRL_STATUS_NO_CONFIG] = "NoDevConnection",
	[SWIRL_STATUS_FAILED] = "FeedFailed",
	[SWIRL_STATUS_LOST] = "FeedLost",
	[SWIRL_STATUS_NO_KEY] = "FeedNoKey",
	[SWIRL_STATUS_INVALID_KEY] = "FeedInvalidKey",
	[SWIRL_STATUS_CONNECTING] = "FeedConnecting",
	[SWIRL_STATUS_WAITING] = "FeedWaiting",
	[SWIRL_STATUS_LIVE] = "FeedLive",
	[SWIRL_STATUS_OFFLINE] = "FeedOffline",
	[SWIRL_STATUS_UNKNOWN_KEY] = "FeedUnknownKey",
	[SWIRL_STATUS_TOKEN_REFUSED] = "FeedTokenRefused",
	[SWIRL_STATUS_NO_ACCESS] = "FeedNoAccess",
	[SWIRL_STATUS_NO_MEDIA] = "FeedNoMedia",
};

static const char *const words[] = {
	[SWIRL_STATUS_NO_CONFIG] = "no plugin connection configured",
	[SWIRL_STATUS_FAILED] = "plugin connection failed",
	[SWIRL_STATUS_LOST] = "connection lost, waiting for new credentials",
	[SWIRL_STATUS_NO_KEY] = "no output key",
	[SWIRL_STATUS_INVALID_KEY] = "invalid output key",
	[SWIRL_STATUS_CONNECTING] = "connecting",
	[SWIRL_STATUS_WAITING] = "waiting",
	[SWIRL_STATUS_LIVE] = "live",
	[SWIRL_STATUS_OFFLINE] = "offline",
	[SWIRL_STATUS_UNKNOWN_KEY] = "unknown key",
	[SWIRL_STATUS_TOKEN_REFUSED] = "plugin token refused (401)",
	[SWIRL_STATUS_NO_ACCESS] = "account has no access (403)",
	[SWIRL_STATUS_NO_MEDIA] = "phone has no media",
};

#define N_STATUS (sizeof words / sizeof words[0])
_Static_assert(sizeof text_keys / sizeof text_keys[0] == N_STATUS, "a locale key per status");
_Static_assert(N_STATUS == SWIRL_STATUS_LAST + 1, "SWIRL_STATUS_LAST is the last status");

const char *swirl_status_text_key(enum swirl_status st)
{
	return (unsigned)st < N_STATUS ? text_keys[st] : "FeedWaiting";
}

const char *swirl_status_word(enum swirl_status st)
{
	return (unsigned)st < N_STATUS ? words[st] : "?";
}

void swirl_backoff_reset(struct swirl_backoff *b)
{
	b->next_ns = 0;
	b->delay_ns = SWIRL_RESTART_FIRST_DELAY_NS;
}

bool swirl_backoff_for_loss(struct swirl_backoff *b, unsigned epoch)
{
	if (b->loss_epoch == epoch)
		return false;
	b->loss_epoch = epoch;
	swirl_backoff_reset(b);
	return true;
}

uint64_t swirl_backoff_retry_later(struct swirl_backoff *b, uint64_t now_ns)
{
	uint64_t delay = b->delay_ns ? b->delay_ns : SWIRL_RESTART_FIRST_DELAY_NS;
	b->next_ns = now_ns + delay;
	b->delay_ns = delay >= SWIRL_RESTART_MAX_DELAY_NS / 2 ? SWIRL_RESTART_MAX_DELAY_NS : delay * 2;
	return delay;
}

void swirl_backoff_wait(struct swirl_backoff *b, uint64_t now_ns, uint64_t wait_ns)
{
	b->next_ns = now_ns + wait_ns;
}

bool swirl_auth_session_pending(int auth_state)
{
	return auth_state == SWIRL_AUTH_FETCHING || auth_state == SWIRL_AUTH_READY;
}

enum swirl_restart swirl_restart_reason(bool failed, bool have_client, int connection, bool want_start,
					int auth_state)
{
	bool pending = swirl_auth_session_pending(auth_state);
	if (failed)
		return SWIRL_RESTART_FAILED;
	if (have_client && pending)
		return SWIRL_RESTART_SESSION;
	if (have_client && connection == SWIRL_CONN_LOST)
		return SWIRL_RESTART_LOST;
	if (!have_client && (want_start || pending))
		return SWIRL_RESTART_START;
	return SWIRL_RESTART_NOTHING;
}

bool swirl_replace_lost_client(bool failed, int connection, enum swirl_creds kind)
{
	return kind == SWIRL_CREDS_SESSION || failed || connection == SWIRL_CONN_LOST;
}

struct swirl_exchange_step swirl_exchange_next(int auth_state, uint32_t retry_in_ms)
{
	struct swirl_exchange_step s = {SWIRL_EXCHANGE_NONE, 0};
	switch (auth_state) {
	case SWIRL_AUTH_READY:
		s.action = SWIRL_EXCHANGE_START;
		return s;
	case SWIRL_AUTH_FETCHING:
		s.action = SWIRL_EXCHANGE_WAIT;
		s.wait_ns = SWIRL_EXCHANGE_POLL_NS;
		return s;
	case SWIRL_AUTH_IDLE:
	case SWIRL_AUTH_ERROR:
	case SWIRL_AUTH_UNAUTHORIZED:
	case SWIRL_AUTH_FORBIDDEN:
		break;
	default:
		return s;
	}
	if (retry_in_ms == 0) {
		s.action = SWIRL_EXCHANGE_REQUEST;
		s.wait_ns = SWIRL_EXCHANGE_POLL_NS;
		return s;
	}
	uint64_t wait = (uint64_t)retry_in_ms * 1000000ULL;
	if (wait < SWIRL_EXCHANGE_POLL_NS)
		wait = SWIRL_EXCHANGE_POLL_NS;
	if (wait > SWIRL_EXCHANGE_MAX_WAIT_NS)
		wait = SWIRL_EXCHANGE_MAX_WAIT_NS;
	s.action = SWIRL_EXCHANGE_WAIT;
	s.wait_ns = wait;
	return s;
}
