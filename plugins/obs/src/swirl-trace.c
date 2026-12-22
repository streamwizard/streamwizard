/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Per-frame timing trace of the plugin (swirl-trace.h, SWIRL-194 part B).
 */

#include "swirl-trace.h"

#include "swirl-thread.h"
#include "swirl_core.h"

#include <util/base.h>
#include <util/bmem.h>
#include <util/platform.h>
#include <util/threading.h>

#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef _WIN32
#include <wchar.h>
#endif

#ifndef _WIN32
#include <unistd.h>
#endif

#define LOG_PREFIX "[streamwizard-live] "

/* The writer looks into the ring this often and flushes about once a
 * second while records come in. */
#define POLL_NS 100000000ULL
#define FLUSH_NS 1000000000ULL
/* Records the writer takes out of the ring at once. */
#define BATCH 512
/* Longest line (the audio event is about 330 bytes). */
#define TRACE_LINE_MAX 768
/* Room kept at the end of a file for the truncated note and the stats. */
#define TAIL_RESERVE 256

atomic_bool swirl_trace_enabled;

/* --- state ------------------------------------------------------------- */

static swirl_mutex g_lock = SWIRL_MUTEX_INIT;
static swirl_cond g_cond;
static bool g_cond_init;
/* Under g_lock. */
static struct swirl_trace_rec *g_ring;
static size_t g_head, g_count;
static bool g_running, g_stop;
static uint64_t g_lost, g_lost_total;
static char g_path[1024];
static uint64_t g_written_total;
static swirl_thread g_thread;

/* Writer thread only (set before it starts). */
static char g_dir[900];
static uint64_t g_max_bytes;
static unsigned g_connections;
static FILE *g_file;
static uint64_t g_bytes, g_records;
static bool g_truncated, g_failed;

/* The file is opened with the same C runtime that writes it. On Windows the
 * plugin (MinGW) uses msvcrt while obs.dll uses the UCRT: a FILE* from
 * os_fopen() is obs.dll's, and msvcrt's fwrite() on it fails (seen in the
 * first run in OBS: "write failed", an empty file). So: msvcrt's own
 * _wfopen, with the UTF-8 path converted by libobs. */
static FILE *trace_fopen(const char *path)
{
#ifdef _WIN32
	wchar_t *w = NULL;
	FILE *f = NULL;
	if (os_utf8_to_wcs_ptr(path, 0, &w) > 0 && w)
		f = _wfopen(w, L"wb");
	bfree(w);
	return f;
#else
	/* SWIRL-504: "x" = O_EXCL, which also refuses a symlink. */
	return fopen(path, "wbx");
#endif
}

/* --- helpers ----------------------------------------------------------- */

static uint64_t wall_us(void)
{
#ifdef _WIN32
	FILETIME ft;
#if defined(_WIN32_WINNT) && _WIN32_WINNT >= 0x0602
	GetSystemTimePreciseAsFileTime(&ft);
#else
	GetSystemTimeAsFileTime(&ft);
#endif
	uint64_t t = ((uint64_t)ft.dwHighDateTime << 32) | ft.dwLowDateTime; /* 100 ns since 1601 */
	return (t - 116444736000000000ULL) / 10;
#else
	struct timespec ts;
	clock_gettime(CLOCK_REALTIME, &ts);
	return (uint64_t)ts.tv_sec * 1000000ULL + (uint64_t)ts.tv_nsec / 1000;
#endif
}

static unsigned long process_id(void)
{
#ifdef _WIN32
	return (unsigned long)GetCurrentProcessId();
#else
	return (unsigned long)getpid();
#endif
}

static const char *frame_type_name(int t)
{
	switch (t) {
	case SWIRL_FRAME_VIDEO_KEY:
		return "\"video_key\"";
	case SWIRL_FRAME_VIDEO_DELTA:
		return "\"video_delta\"";
	case SWIRL_FRAME_VIDEO_CONFIG:
		return "\"video_config\"";
	case SWIRL_FRAME_AUDIO:
		return "\"audio\"";
	case SWIRL_FRAME_AUDIO_CONFIG:
		return "\"audio_config\"";
	default:
		return "null";
	}
}

static const char *ev_name(int ev)
{
	switch (ev) {
	case SWIRL_TEV_ARRIVE:
		return "arrive";
	case SWIRL_TEV_PRESENT:
		return "present";
	case SWIRL_TEV_AUDIO:
		return "audio";
	case SWIRL_TEV_DROP:
		return "drop";
	case SWIRL_TEV_ANCHOR:
		return "anchor";
	case SWIRL_TEV_REANCHOR:
		return "reanchor";
	case SWIRL_TEV_RESTART:
		return "restart";
	case SWIRL_TEV_AUDIO_PLACED:
		return "audio_placed";
	case SWIRL_TEV_AUDIO_REPLACED:
		return "audio_replaced";
	default:
		return "unknown";
	}
}

static const char *tf(bool v)
{
	return v ? "true" : "false";
}

/* "123" or "null" into buf. */
static const char *opt_u64(char *buf, size_t n, bool has, uint64_t v)
{
	if (!has)
		return "null";
	snprintf(buf, n, "%" PRIu64, v);
	return buf;
}

static const char *opt_i64(char *buf, size_t n, bool has, int64_t v)
{
	if (!has)
		return "null";
	snprintf(buf, n, "%" PRId64, v);
	return buf;
}

/* Reasons are static snake_case strings from the plugin's own code: no
 * escaping needed, but never write anything else. */
static const char *safe_reason(const char *r)
{
	if (!r)
		return "unknown";
	for (const char *c = r; *c; c++) {
		if (!((*c >= 'a' && *c <= 'z') || (*c >= '0' && *c <= '9') || *c == '_'))
			return "unknown";
	}
	return r;
}

/* One record as a JSON line (with '\n') into line; its length. */
static int format_rec(char *line, size_t n, const struct swirl_trace_rec *r)
{
	char ob[24], v0[24], v1[24];
	const char *orig = opt_u64(ob, sizeof ob, r->flags & SWIRL_TF_HAS_ORIG, r->orig_capture_ts);
	int k = snprintf(line, n, "{\"t_us\":%" PRIu64 ",\"ev\":\"%s\",\"slot\":%u,\"frame_type\":%s,\"capture_ts\":%" PRIu64
				  ",\"orig_capture_ts\":%s",
			 r->t_ns / 1000, ev_name(r->ev), (unsigned)r->slot, frame_type_name(r->frame_type),
			 r->capture_ts, orig);
	if (k < 0 || (size_t)k >= n)
		return -1;
	char *p = line + k;
	size_t room = n - (size_t)k;
	int m = 0;
	switch (r->ev) {
	case SWIRL_TEV_ARRIVE:
		m = snprintf(p, room, ",\"size\":%u,\"capture_age_us\":%s}\n", r->n,
			     opt_i64(v0, sizeof v0, r->flags & SWIRL_TF_HAS_V0, r->v[0]));
		break;
	case SWIRL_TEV_PRESENT:
		m = snprintf(p, room,
			     ",\"obs_ts_ns\":%" PRId64 ",\"tick_ns\":%" PRId64
			     ",\"late\":%s,\"early\":%s,\"deliver_late_us\":%" PRId64 "}\n",
			     r->v[0], r->v[1], tf(r->flags & SWIRL_TF_LATE), tf(r->flags & SWIRL_TF_EARLY),
			     r->v[2] / 1000);
		break;
	case SWIRL_TEV_AUDIO:
		m = snprintf(p, room,
			     ",\"obs_ts_ns\":%" PRId64 ",\"obs_ts_diff_ns\":%s,\"frames\":%u,\"rate\":%u,\"dur_ns\":%" PRId64
			     ",\"fill\":false,\"placed\":%s,\"resampled\":%s,\"ratio_ppm\":%.3f,\"ts_err_us\":%.1f"
			     ",\"held_us\":%.1f}\n",
			     r->v[0], opt_i64(v1, sizeof v1, r->flags & SWIRL_TF_HAS_V1, r->v[1]), r->n, r->rate, r->v[2],
			     tf(r->flags & SWIRL_TF_PLACED), tf(r->flags & SWIRL_TF_RESAMPLED), r->ppm,
			     (double)r->v[3] / 1000.0, (double)r->v[4] / 1000.0);
		break;
	case SWIRL_TEV_DROP:
		m = snprintf(p, room, ",\"size\":%u,\"reason\":\"%s\"}\n", r->n, safe_reason(r->reason));
		break;
	case SWIRL_TEV_ANCHOR:
		m = snprintf(p, room, ",\"offset_ns\":%" PRId64 "}\n", r->v[0]);
		break;
	case SWIRL_TEV_REANCHOR:
		m = snprintf(p, room, ",\"shift_us\":%.1f,\"reason\":\"%s\",\"own\":%s,\"own_offset_us\":%.1f}\n",
			     (double)r->v[0] / 1000.0, safe_reason(r->reason), tf(r->flags & SWIRL_TF_OWN),
			     (double)r->v[1] / 1000.0);
		break;
	case SWIRL_TEV_RESTART:
		m = snprintf(p, room, ",\"reason\":\"%s\"}\n", safe_reason(r->reason));
		break;
	case SWIRL_TEV_AUDIO_PLACED:
		m = snprintf(p, room, ",\"phase_us\":%.1f,\"lead_us\":%.1f,\"provisional\":%s}\n",
			     (double)r->v[0] / 1000.0, (double)r->v[1] / 1000.0, tf(r->flags & SWIRL_TF_PROVISIONAL));
		break;
	case SWIRL_TEV_AUDIO_REPLACED:
		m = snprintf(p, room,
			     ",\"reason\":\"%s\",\"shift_us\":%.1f,\"late_max_us\":%.1f,\"dropped_frames\":%" PRId64
			     ",\"dropped_us\":%.1f}\n",
			     safe_reason(r->reason), (double)r->v[0] / 1000.0, (double)r->v[1] / 1000.0, r->v[2],
			     (double)r->v[3] / 1000.0);
		break;
	default:
		m = snprintf(p, room, "}\n");
		break;
	}
	if (m < 0 || (size_t)m >= room)
		return -1;
	return k + m;
}

/* --- file (writer thread) -------------------------------------------- */

static void write_raw(const char *s, size_t len)
{
	if (!g_file || g_failed)
		return;
	if (fwrite(s, 1, len, g_file) != len) {
		g_failed = true;
		blog(LOG_WARNING, LOG_PREFIX "frame trace: write failed; trace stopped for this file");
		return;
	}
	g_bytes += len;
}

static void close_file(void)
{
	if (!g_file)
		return;
	uint64_t lost;
	swirl_mutex_lock(&g_lock);
	lost = g_lost;
	g_lost = 0;
	swirl_mutex_unlock(&g_lock);
	char line[160];
	int k = snprintf(line, sizeof line,
			 "{\"t_us\":%" PRIu64 ",\"stats\":{\"records\":%" PRIu64 ",\"lost_records\":%" PRIu64
			 ",\"truncated\":%s,\"connection\":%u}}\n",
			 os_gettime_ns() / 1000, g_records, lost, tf(g_truncated), g_connections);
	if (k > 0)
		write_raw(line, (size_t)k);
	fclose(g_file);
	g_file = NULL;
}

/* t_ns: when the connection began (the header's t_us; wall_us is the Unix
 * time at that t_us). */
static void open_file(uint64_t t_ns)
{
	close_file();
	g_connections++;
	g_bytes = g_records = 0;
	g_truncated = g_failed = false;
	uint64_t now = os_gettime_ns();
	uint64_t t = t_ns && t_ns <= now ? t_ns : now;
	uint64_t wall = wall_us() - (now - t) / 1000;
	char path[1024];
	snprintf(path, sizeof path, "%s/frames-plugin-%lu-c%u-%" PRIu64 ".jsonl", g_dir, process_id(), g_connections,
		 wall / 1000);
	for (int i = 1; os_file_exists(path) && i < 100; i++)
		snprintf(path, sizeof path, "%s/frames-plugin-%lu-c%u-%" PRIu64 "-%d.jsonl", g_dir, process_id(),
			 g_connections, wall / 1000, i);
	g_file = trace_fopen(path);
	swirl_mutex_lock(&g_lock);
	snprintf(g_path, sizeof g_path, "%s", g_file ? path : "");
	swirl_mutex_unlock(&g_lock);
	if (!g_file) {
		blog(LOG_WARNING, LOG_PREFIX "frame trace: cannot create %s", path);
		return;
	}
	setvbuf(g_file, NULL, _IOFBF, 64 * 1024);
	blog(LOG_INFO, LOG_PREFIX "frame trace on: %s", path);
	char line[256];
	int k = snprintf(line, sizeof line,
			 "{\"t_us\":%" PRIu64 ",\"trace\":\"swl-plugin-frames\",\"version\":1,\"wall_us\":%" PRIu64
			 ",\"pid\":%lu,\"connection\":%u}\n",
			 t / 1000, wall, process_id(), g_connections);
	if (k > 0)
		write_raw(line, (size_t)k);
}

static void write_rec(const struct swirl_trace_rec *r)
{
	if (r->ev == SWIRL_TEV_CONNECTION) {
		open_file(r->t_ns);
		return;
	}
	if (!g_file && !g_failed && g_connections == 0)
		open_file(r->t_ns); /* records before any connection (tests) */
	if (!g_file || g_failed || g_truncated)
		return;
	char line[TRACE_LINE_MAX];
	int k = format_rec(line, sizeof line, r);
	if (k <= 0)
		return;
	if (g_bytes + (uint64_t)k + TAIL_RESERVE > g_max_bytes) {
		g_truncated = true;
		static const char note[] = "{\"truncated\":true}\n";
		write_raw(note, sizeof note - 1);
		blog(LOG_WARNING, LOG_PREFIX "frame trace: size limit (%llu bytes) reached; the rest is not written",
		     (unsigned long long)g_max_bytes);
		return;
	}
	write_raw(line, (size_t)k);
	g_records++;
	swirl_mutex_lock(&g_lock);
	g_written_total++;
	swirl_mutex_unlock(&g_lock);
}

static void *writer_thread(void *arg)
{
	(void)arg;
	os_set_thread_name("swl-trace");
	struct swirl_trace_rec *batch = bmalloc(sizeof(*batch) * BATCH);
	uint64_t last_flush = os_gettime_ns();
	for (;;) {
		size_t n = 0;
		bool stop;
		swirl_mutex_lock(&g_lock);
		if (g_count == 0 && !g_stop)
			swirl_cond_timedwait(&g_cond, &g_lock, POLL_NS);
		while (n < BATCH && g_count > 0) {
			batch[n++] = g_ring[g_head];
			g_head = (g_head + 1) % SWIRL_TRACE_RING;
			g_count--;
		}
		stop = g_stop && g_count == 0;
		swirl_mutex_unlock(&g_lock);
		for (size_t i = 0; i < n; i++)
			write_rec(&batch[i]);
		uint64_t now = os_gettime_ns();
		if (g_file && now - last_flush >= FLUSH_NS) {
			fflush(g_file);
			last_flush = now;
		}
		if (stop && n == 0)
			break;
	}
	close_file();
	bfree(batch);
	return NULL;
}

/* --- public ------------------------------------------------------------ */

bool swirl_trace_start(const char *dir, uint64_t max_bytes)
{
	if (!dir || !*dir || strlen(dir) >= sizeof g_dir)
		return false;
	swirl_mutex_lock(&g_lock);
	if (!g_cond_init) {
		swirl_cond_init(&g_cond);
		g_cond_init = true;
	}
	bool running = g_running;
	swirl_mutex_unlock(&g_lock);
	if (running)
		return false;
	snprintf(g_dir, sizeof g_dir, "%s", dir);
	size_t len = strlen(g_dir);
	while (len > 1 && (g_dir[len - 1] == '/' || g_dir[len - 1] == '\\'))
		g_dir[--len] = '\0';
	if (os_mkdirs(g_dir) == MKDIR_ERROR) {
		blog(LOG_WARNING, LOG_PREFIX "frame trace: cannot create the directory %s; trace off", g_dir);
		return false;
	}
	g_max_bytes = max_bytes ? max_bytes : SWIRL_TRACE_MAX_BYTES;
	g_connections = 0;
	g_file = NULL;
	struct swirl_trace_rec *ring = bzalloc(sizeof(*ring) * SWIRL_TRACE_RING);
	swirl_mutex_lock(&g_lock);
	g_ring = ring;
	g_head = g_count = 0;
	g_lost = 0;
	g_stop = false;
	g_path[0] = '\0';
	g_running = true;
	swirl_mutex_unlock(&g_lock);
	if (!swirl_thread_create(&g_thread, writer_thread, NULL)) {
		swirl_mutex_lock(&g_lock);
		g_running = false;
		g_ring = NULL;
		swirl_mutex_unlock(&g_lock);
		bfree(ring);
		blog(LOG_WARNING, LOG_PREFIX "frame trace: writer thread not started; trace off");
		return false;
	}
	atomic_store(&swirl_trace_enabled, true);
	return true;
}

bool swirl_trace_init_from_env(void)
{
	const char *dir = getenv("SWL_PLUGIN_TRACE_DIR");
	if (!dir || !*dir)
		return false;
	bool ok = swirl_trace_start(dir, 0);
	if (ok)
		blog(LOG_INFO, LOG_PREFIX "frame trace on (SWL_PLUGIN_TRACE_DIR): one file per plugin connection in %s",
		     g_dir);
	return ok;
}

void swirl_trace_stop(void)
{
	atomic_store(&swirl_trace_enabled, false);
	swirl_mutex_lock(&g_lock);
	bool running = g_running;
	if (running) {
		g_stop = true;
		swirl_cond_signal(&g_cond);
	}
	swirl_mutex_unlock(&g_lock);
	if (!running)
		return;
	swirl_thread_join(g_thread);
	swirl_mutex_lock(&g_lock);
	struct swirl_trace_rec *ring = g_ring;
	g_ring = NULL;
	g_running = false;
	g_count = g_head = 0;
	swirl_mutex_unlock(&g_lock);
	bfree(ring);
}

void swirl_trace_put(const struct swirl_trace_rec *r)
{
	uint64_t t = r->t_ns ? r->t_ns : os_gettime_ns();
	swirl_mutex_lock(&g_lock);
	if (!g_running || g_stop) {
		swirl_mutex_unlock(&g_lock);
		return;
	}
	if (g_count == SWIRL_TRACE_RING) {
		g_lost++;
		g_lost_total++;
		swirl_mutex_unlock(&g_lock);
		return;
	}
	struct swirl_trace_rec *slot = &g_ring[(g_head + g_count) % SWIRL_TRACE_RING];
	*slot = *r;
	slot->t_ns = t;
	g_count++;
	swirl_mutex_unlock(&g_lock);
}

void swirl_trace_connection(void)
{
	if (!swirl_trace_on())
		return;
	struct swirl_trace_rec r;
	memset(&r, 0, sizeof r);
	r.ev = SWIRL_TEV_CONNECTION;
	r.frame_type = -1;
	swirl_trace_put(&r);
}

void swirl_trace_current_path(char *buf, size_t n)
{
	swirl_mutex_lock(&g_lock);
	snprintf(buf, n, "%s", g_path);
	swirl_mutex_unlock(&g_lock);
}

void swirl_trace_counts(uint64_t *written, uint64_t *lost)
{
	swirl_mutex_lock(&g_lock);
	if (written)
		*written = g_written_total;
	if (lost)
		*lost = g_lost_total;
	swirl_mutex_unlock(&g_lock);
}
