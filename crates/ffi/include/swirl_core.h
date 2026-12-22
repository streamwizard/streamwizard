/* SPDX-License-Identifier: MIT */
/*
 * swirl_core.h: C API of the StreamWizard Live Rust core (crates/ffi).
 *
 * Hand-written; keep in sync with crates/ffi/src/c_api.rs.
 *
 * Linking: the static library is named libffi.a (after the crate). That
 * clashes with the system libffi, so link it by full path, never -lffi.
 *
 * No function here unwinds. Nothing returned must be freed by the caller,
 * except a swirl_client, which only swirl_client_stop frees. The core
 * never logs secrets or the plugin token. Callbacks must not unwind either
 * (no C++ exceptions out of them).
 */

#ifndef SWIRL_CORE_H
#define SWIRL_CORE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Log levels passed to swirl_log_callback. Equal to OBS's LOG_ERROR,
 * LOG_WARNING, LOG_INFO and LOG_DEBUG (util/base.h), so an OBS plugin can
 * pass them straight to blog(). */
#define SWIRL_LOG_ERROR 100
#define SWIRL_LOG_WARNING 200
#define SWIRL_LOG_INFO 300
#define SWIRL_LOG_DEBUG 400

/* Receives one log line: a SWIRL_LOG_* level and a NUL-terminated UTF-8
 * message that is valid only during the call. Called from any core
 * thread, possibly concurrently; must not block for long or call back
 * into the core. */
typedef void (*swirl_log_callback)(int level, const char *msg);

/* Wire protocol version spoken by this core. */
uint8_t swirl_protocol_version(void);

/* Version of the core (Cargo package version, e.g. "0.1.0"). Static
 * storage: valid for the lifetime of the process, do not free. */
const char *swirl_core_version(void);

/* Routes the core's log lines to cb. NULL restores the default (logcat on
 * Android, stderr elsewhere). Thread-safe. A line already being logged can
 * still reach the previous callback, so before unloading the callback's
 * code, clear it and stop every core thread. */
void swirl_set_log_callback(swirl_log_callback cb);

/* --- Plugin client (crates/feed-client) ----------------------------------
 *
 * The OBS plugin's end of a plugin connection to the ingest (UDP,
 * SWL_PLUGIN_LISTEN): heartbeat PROBE every 5 s (every 1 s while a probe
 * has no answer, SWIRL-172), the subscription set resent until the ingest
 * echoes it, feed state and media per slot.
 *
 * Threads: swirl_client_start starts a client thread ("swl-feed") and a
 * receive thread ("swl-feed-rx"). Every callback runs on the client thread,
 * one at a time; they must not block for long and must not call
 * swirl_client_stop. The other functions may be called from any thread
 * while the client is live. */

/* Return values of swirl_client_set_subscriptions and friends. */
#define SWIRL_OK 0
#define SWIRL_ERR_ARGUMENT (-1) /* NULL pointer or key, more than 64 entries */
#define SWIRL_ERR_INVALID (-2)  /* a slot twice, or an invalid key */
#define SWIRL_ERR_STOPPED (-3)  /* the client has stopped or failed */
#define SWIRL_ERR_USED (-4)     /* credentials already used in this process */

/* Slot states (on_feed_state). */
#define SWIRL_FEED_LIVE 1
#define SWIRL_FEED_OFFLINE 2
#define SWIRL_FEED_UNKNOWN_KEY 3 /* no such key, or not this account's */
/* SWIRL-40: the session's outage state on the ingest (media may still
 * come; the plugin's own outage machine decides the picture). */
#define SWIRL_FEED_DEGRADED 4   /* video stopped for a moment */
#define SWIRL_FEED_DOWN 5       /* the phone sends no video */
#define SWIRL_FEED_RECOVERING 6 /* video back after DOWN, not steady yet */

/* Connection states (on_connection, swirl_client_stats.connection). */
#define SWIRL_CONNECTING 0   /* no authentic datagram from the ingest yet */
#define SWIRL_CONNECTED 1
#define SWIRL_DISCONNECTED 2 /* not reported since SWIRL-172 (see SWIRL_CONN_LOST) */
/* The ingest is silent (SWIRL-172): 5 s without an authentic datagram
 * while media was flowing, else 5 s after the first probe without an
 * answer (at most about 10 s after the last answer on an idle
 * connection; from the start when the ingest never answered). Reported
 * once per silent period. Look for a new session; the client keeps
 * running and probing every second, and an authentic datagram brings
 * SWIRL_CONNECTED back. */
#define SWIRL_CONN_LOST 3

/* Run states (swirl_client_stats.run). */
#define SWIRL_RUNNING 0
#define SWIRL_STOPPED 1
#define SWIRL_FAILED 2

/* swirl_client_config.caps (SWIRL-174): what the caller's on_frame
 * handles, announced to the ingest. Without SWIRL_CAP_PTS_OFFSET it never
 * sends a timing->pts_offset_us other than 0. */
#define SWIRL_CAP_PTS_OFFSET 0x01

/* Frame types (on_frame), the wire values of the protocol. */
#define SWIRL_FRAME_VIDEO_KEY 1
#define SWIRL_FRAME_VIDEO_DELTA 2
#define SWIRL_FRAME_VIDEO_CONFIG 3 /* Annex B parameter sets */
#define SWIRL_FRAME_AUDIO 4        /* one raw AAC-LC access unit */
#define SWIRL_FRAME_AUDIO_CONFIG 5 /* AudioSpecificConfig */

typedef struct swirl_client swirl_client;

/* A subscribed slot's state changed (also its first state). */
typedef void (*swirl_feed_state_callback)(void *user, uint8_t slot, int state);

/* A released frame's timing (SWIRL-101), passed to swirl_frame_callback.
 * Layout: three 8-byte fields, then the two flags, 2 reserved bytes
 * (always 0) and pts_offset_us, 32 bytes in all with no implicit padding.
 * Fields may be appended in later versions; this prefix stays.
 *
 * original_capture_ts_us: the phone's own capture_ts of the frame (phone
 *   clock, microseconds), from the ingest's per-slot CLOCK_MAP. Valid when
 *   has_original_capture_ts is 1; 0 means not yet: the slot's mapping has
 *   not arrived (it comes before the slot's first frame and is repeated
 *   about once per second and with every heartbeat, so a lost one is
 *   repaired within a second).
 *
 * capture_age_us: time since the phone captured the frame, at the moment
 *   of this callback, in microseconds of real time measured on this host's
 *   monotonic clock (phone -> ingest -> plugin: both latency budgets plus
 *   the transport). Signed and not clamped: a negative value means the
 *   clock error is larger than the age. Valid when has_capture_age is 1,
 *   which needs the ingest to have the phone's clock in sync (about 1 s
 *   after the phone connects) and this client to have the ingest's clock
 *   in sync (about 1 s of media, or four heartbeats).
 *
 * sync_uncertainty_us: error bound of this client's estimate of the
 *   ingest clock (half the round trip of the probes it trusts), when
 *   has_capture_age is 1, else 0. The ingest's bound for the phone clock is
 *   not included (not on the wire), so the age's total error can be
 *   larger. */
typedef struct swirl_frame_timing {
	uint64_t original_capture_ts_us;
	int64_t capture_age_us;
	uint64_t sync_uncertainty_us;
	uint8_t has_original_capture_ts; /* 0 or 1 */
	uint8_t has_capture_age;         /* 0 or 1 */
	uint8_t reserved[2];
	/* The frame's presentation time - capture_ts_us (SWIRL-174): video of
	 * an SRT sender with B-frames comes in decode order, capture_ts_us its
	 * decode time; give the decoder dts = capture_ts_us and pts =
	 * capture_ts_us + pts_offset_us. 0 for everything else. The timing
	 * fields above are of the presentation time. */
	uint32_t pts_offset_us;
} swirl_frame_timing;

/* A released frame of a slot, in order per slot. A slot starts at a
 * keyframe with its configs before it. capture_ts_us is the ingest's
 * release clock in microseconds, the same clock for every slot (relative
 * timing within a slot is the phone's). The presentation time is
 * capture_ts_us + timing->pts_offset_us; for video with B-frames
 * (SWIRL-174) capture_ts_us is the decode time.
 * data and timing (never NULL) are valid only during the call. */
typedef void (*swirl_frame_callback)(void *user, uint8_t slot, int frame_type, uint64_t capture_ts_us,
				     const uint8_t *data, size_t len, const swirl_frame_timing *timing);

/* The connection state changed (SWIRL_CONNECTED, SWIRL_CONN_LOST). */
typedef void (*swirl_connection_callback)(void *user, int connection);

/* The client failed (run state SWIRL_FAILED: transmit counter exhausted or
 * an internal error), SWIRL-130. Called once, on the client thread, after
 * every other callback; the client sends and receives nothing more and
 * the stats keep their last values (connection included: run decides).
 * Not called on swirl_client_stop. The client must still be stopped (not
 * from this callback; it is quick then). A new client needs new
 * credentials: its secret is used up (swirl_dev_connection_check). */
typedef void (*swirl_failure_callback)(void *user);

typedef struct swirl_client_config {
	const char *host;    /* ingest host name or address, resolved once */
	uint16_t port;       /* SWL_PLUGIN_LISTEN port, e.g. 7001 */
	uint64_t session_id; /* plugin session id, not 0 */
	uint8_t secret[32];  /* copied; one-shot: never start two clients with it */
	uint32_t latency_ms; /* 0 = default 300; else 100..2000, as the ingest
	                      * (from a dev file: the file's value wins) */
	swirl_feed_state_callback on_feed_state; /* each may be NULL */
	swirl_frame_callback on_frame;
	swirl_connection_callback on_connection;
	void *user; /* passed to every callback */
	swirl_failure_callback on_failure; /* may be NULL (SWIRL-130) */
	/* SWIRL_CAP_* bits (other bits ignored); 0, as a zeroed config has it:
	 * none, so a caller that does not know pts_offset_us never gets one.
	 * Last (SWIRL-174). */
	uint8_t caps;
} swirl_client_config;

typedef struct swirl_subscription {
	uint8_t slot;    /* unique per set, 0..255 */
	const char *key; /* output key: 1..128 printable ASCII, no spaces */
} swirl_subscription;

typedef struct swirl_client_stats {
	uint32_t run;        /* SWIRL_RUNNING / _STOPPED / _FAILED */
	uint32_t connection; /* SWIRL_CONNECTING / _CONNECTED / SWIRL_CONN_LOST */
	uint64_t datagrams_in;
	uint64_t bytes_in;
	uint64_t datagrams_out;
	uint64_t bytes_out;
	uint64_t open_errors; /* datagrams that failed to authenticate */
	uint64_t heartbeats;
	uint64_t feed_states;
	uint64_t subscribe_parts_sent;
	uint64_t frames;
	uint64_t frame_bytes;
	uint64_t frames_lost; /* lost or late in the jitter buffer */
	uint64_t frames_gated; /* deltas dropped until the next keyframe */
	uint64_t nacks_sent;   /* retransmit requests */
	uint64_t send_errors;
	uint64_t srtt_us;
	uint64_t keyframe_requests; /* KEYFRAME_REQUESTs sent (SWIRL-27) */
	/* SWIRL-101 */
	uint64_t clock_synced;         /* 1 once the ingest clock is in sync, else 0 */
	uint64_t clock_uncertainty_us; /* that estimate's error bound; 0 while not synced */
	uint64_t clock_maps;           /* CLOCK_MAPs received */
} swirl_client_stats;

/* Starts a client (blocking DNS for host: call off the UI thread). Returns
 * NULL on any error, with the reason through the log callback (never the
 * secret). Callbacks may run before this returns. cfg and host only need
 * to live for the call; callbacks and user until swirl_client_stop.
 *
 * One secret per process run (SWIRL-130): NULL also when a client of this
 * process already used this session_id or this secret, even if that
 * client has stopped or failed (its transmit counter is gone, so the same
 * secret would reuse nonces). The core keeps only a fingerprint. */
swirl_client *swirl_client_start(const swirl_client_config *cfg);

/* Like swirl_client_start, with ingest, session_id and secret read from a
 * dev connection file (local development only, written by
 * scripts/obs-plugin/plugin-test-stack.sh session):
 *
 *   {"ingest": "HOST:PORT", "session_id": "<16 lowercase hex>",
 *    "secret": "<32 bytes, base64url without padding>",
 *    "latency_ms": 300}
 *
 * latency_ms is optional (100..2000, SWIRL-133): the connection's latency
 * budget, the same value the harness gives the ingest. Without it,
 * base->latency_ms applies (0 = 300); with it, base->latency_ms must be 0
 * or the same value. The callbacks and user come from base; its host,
 * port, session_id and secret are ignored. NULL on any error (logged,
 * never with any part of the file), also for used credentials as above.
 *
 * Tests only: a core built with the cargo feature fault-injection honours
 * "fault_fail_after_ms": "<n>" in the file: the client's thread fails n ms
 * after start (SWIRL-130). Other builds ignore the field. */
swirl_client *swirl_client_start_from_file(const char *path, const swirl_client_config *base);

/* Checks a dev connection file without starting a client and without
 * logging, so it can be polled (SWIRL-130): SWIRL_OK when it is readable
 * and valid and its session_id and secret are unused in this process,
 * SWIRL_ERR_USED when a client of this process used either,
 * SWIRL_ERR_INVALID when it is missing, unreadable or invalid,
 * SWIRL_ERR_ARGUMENT for NULL. swirl_client_start_from_file enforces the
 * same rule by itself; this only avoids a refused start (and its log
 * line) while waiting for new credentials. */
int swirl_dev_connection_check(const char *path);

/* Replaces the subscriptions with entries[0..n] (any slot order, n <= 64;
 * entries may be NULL when n is 0). Keys are copied. The set is resent
 * until the ingest echoes it. Returns SWIRL_OK or SWIRL_ERR_*. */
int swirl_client_set_subscriptions(swirl_client *client, const swirl_subscription *entries, size_t n);

/* Asks the ingest for a keyframe on slot (SWIRL-27), e.g. after a decoder
 * error. Non-blocking, from any thread; the request is sent from the client
 * thread, and again at most once per second while the slot waits, until a
 * keyframe for it arrives. Slots that are not subscribed or not live are
 * ignored (still SWIRL_OK). The client also asks by itself after a lost
 * video frame. Returns SWIRL_OK, SWIRL_ERR_ARGUMENT (NULL client) or
 * SWIRL_ERR_STOPPED. */
int swirl_client_request_keyframe(swirl_client *client, uint8_t slot);

/* Writes the current stats to out. NULL client or out: does nothing. */
void swirl_client_get_stats(const swirl_client *client, swirl_client_stats *out);

/* Stops the client, joins its threads and frees it: after it returns no
 * callback runs. NULL is a no-op. Not from a callback. A client from
 * swirl_client_start_from_session tells the exchange worker it stopped. */
void swirl_client_stop(swirl_client *client);

/* --- Plugin session exchange (crates/plugin-auth, SWIRL-223) ------------
 *
 * The cloud plugin's credentials: the core trades the plugin token (the
 * file named by SWL_PLUGIN_TOKEN_FILE) for a plugin session at the
 * rest-api (SWL_API_URL) and starts the client from it. The session
 * secret and the token never cross into C and are never logged.
 *
 * Threads: swirl_auth_start starts one worker thread ("swl-auth") that
 * makes every HTTP call. No other function here waits for the network:
 * swirl_auth_get_status reads atomics only, swirl_auth_request returns at
 * once, swirl_client_start_from_session blocks only on DNS, swirl_auth_stop
 * waits at most about 1.5 s.
 *
 * The worker decides when a request may go out (retry_in_ms): after a
 * transport error, a 5xx or a bad answer 2 s, doubling to 30 s; after a
 * 429 its Retry-After (else 10 s); after a 403 60 s; after a 401 10 s,
 * and the refused token is never sent again (a different one is tried).
 * Sessions whose client never stayed connected for 30 s are spaced 5, 10,
 * 20, 40, then 60 s apart (each new session revokes the last). It renews
 * the current session 1 h before its end while its client is connected,
 * and stops renewing on a 404. */

#define SWIRL_AUTH_NOT_CONFIGURED 0 /* SWL_API_URL or SWL_PLUGIN_TOKEN_FILE unset or unusable */
#define SWIRL_AUTH_IDLE 1           /* configured; nothing asked for, or the last session was taken */
#define SWIRL_AUTH_FETCHING 2       /* a request is on its way */
#define SWIRL_AUTH_READY 3          /* a session waits for swirl_client_start_from_session */
#define SWIRL_AUTH_ERROR 4          /* the last request failed; a new one can go out after retry_in_ms */
#define SWIRL_AUTH_UNAUTHORIZED 5   /* 401: the token is dead; nothing is sent until the token changes */
#define SWIRL_AUTH_FORBIDDEN 6      /* 403: the account has no access; the token is kept */

typedef struct swirl_auth_status {
	int state;            /* SWIRL_AUTH_* */
	uint32_t http_status; /* of the last failure; 0 = none or no HTTP answer */
	uint32_t retry_in_ms; /* no request goes out before this has passed; 0 = now */
} swirl_auth_status;

/* Reads SWL_API_URL, SWL_PLUGIN_ALLOW_HTTP and SWL_PLUGIN_TOKEN_FILE once and starts the worker thread.
 * Idempotent. Returns the state (SWIRL_AUTH_NOT_CONFIGURED or SWIRL_AUTH_IDLE). Logs once why it is not configured. */
int swirl_auth_start(void);
/* Lock-free, never logs: callable from the graphics thread every frame. out may not be NULL. */
void swirl_auth_get_status(swirl_auth_status *out);
/* Asks the worker for a new session; returns at once with the state. A no-op while one is being fetched,
 * one is ready, or retry_in_ms has not passed. A new session revokes this OBS instance's open one. */
int swirl_auth_request(void);
/* Takes the ready session and starts a client from it inside the core (callbacks and user from base,
 * as swirl_client_start_from_file; blocking DNS). NULL when no session is ready or on any error (logged).
 * The session is spent either way. */
swirl_client *swirl_client_start_from_session(const swirl_client_config *base);
/* At module unload, after the client was stopped: ends the current session (best effort, at most 1 s)
 * and stops the worker. Returns within about 1.5 s. swirl_auth_start may be called again afterwards. */
void swirl_auth_stop(void);

/* --- Feed list (SWIRL-229) ----------------------------------------------
 *
 * The account's feeds (GET /api/obs-plugin/feeds with the plugin token),
 * for the source properties' feed picker. The exchange worker fetches it
 * on its own thread between its session calls; none of these calls waits
 * for the network. A feed id is not a secret: the source stores it and
 * subscribes with it in place of an output key. */

#define SWIRL_FEEDS_NOT_CONFIGURED 0 /* the exchange is off (swirl_auth_start gave SWIRL_AUTH_NOT_CONFIGURED) */
#define SWIRL_FEEDS_NONE 1           /* never asked for */
#define SWIRL_FEEDS_FETCHING 2       /* a fetch is on its way */
#define SWIRL_FEEDS_READY 3          /* the list was loaded (count may be 0) */
#define SWIRL_FEEDS_ERROR 4          /* it could not be loaded (network, 429, 5xx, bad answer) */
#define SWIRL_FEEDS_NOT_LOGGED_IN 5  /* no usable plugin token (unreadable, or refused: 401) */
#define SWIRL_FEEDS_FORBIDDEN 6      /* 403: the account has no access */

typedef struct swirl_feeds_status {
	int state;            /* SWIRL_FEEDS_* */
	uint32_t http_status; /* of the last failure; 0 = none or no HTTP answer */
	uint32_t generation;  /* finished fetches so far (success or not); changes when a result is in */
	uint32_t count;       /* feeds in the list (0 unless the last fetch succeeded) */
} swirl_feeds_status;

/* One feed: NUL-terminated UTF-8, valid during the call only. */
typedef void (*swirl_feed_fn)(void *user, const char *id, const char *name);

/* Asks for the feed list; returns at once with the state. A no-op while a fetch is on its way, while
 * the last one finished less than max_age_ms ago (0 = fetch now) or during a 429's Retry-After. */
int swirl_feeds_request(uint32_t max_age_ms);
/* The feed list's status (short locks, no copy of the list). NULL out does nothing. */
void swirl_feeds_get_status(swirl_feeds_status *out);
/* Copies the latest list, writes its status to out (if not NULL), then calls cb (if not NULL) once per
 * feed with no lock held (cb may call any swirl_* function). Returns the number of feeds. */
uint32_t swirl_feeds_list(swirl_feeds_status *out, swirl_feed_fn cb, void *user);

#ifdef __cplusplus
}
#endif

#endif /* SWIRL_CORE_H */
