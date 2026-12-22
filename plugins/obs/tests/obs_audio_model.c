/* SPDX-License-Identifier: GPL-2.0-or-later
 * Derived from OBS Studio's libobs, Copyright (C) Lain Bailey and
 * contributors. */
/* Model of OBS 32.1's audio path, one per source: see obs_audio_model.h.
 * Comments name the libobs function (and 32.1.1 line numbers) each part
 * mirrors. */

#include "obs_audio_model.h"

#include "swirl-thread.h"

#include <string.h>

#define MAX_TS_VAR 2000000000ULL              /* obs-internal.h */
#define TS_SMOOTHING_THRESHOLD 70000000ULL    /* obs-source.c 1452 */
#define MAX_BUF_FRAMES (1000 * OAM_TICK_FRAMES) /* obs-source.c 1448, per channel */
#define MAX_BUFFERING_TICKS 45                /* obs.c 1617 (default ~960 ms) */

#define RING (1u << 21) /* > MAX_BUF_FRAMES */
#define MAX_FRAMES (1u << 16)
#define TAG_SILENCE (-1)

static swirl_mutex g_lock = SWIRL_MUTEX_INIT;

/* One modelled OBS source (and its mixer: no other sources in it). */
struct oam_src {
	/* --- the source (struct obs_source, audio part) --- */
	bool timing_set;
	uint64_t timing_adjust;
	uint64_t next_audio_ts_min;
	uint64_t next_audio_sys_ts_min;
	uint64_t audio_ts;
	size_t last_audio_input_buf_size;
	bool pending_stop;
	bool audio_pending;
	/* audio_input_buf: one tag per sample (frame id << 11 | offset). */
	int32_t g_ring[RING];
	size_t g_head, g_size;

	/* --- the mixer (struct obs_core_audio) --- */
	uint64_t g_grid0; /* the audio thread's start_time */
	int64_t g_cb;     /* next callback: real-time window index */
	int64_t g_lag;    /* total_buffering_ticks */
	int64_t g_wait;   /* buffering_wait_ticks */

	struct oam_frame g_frames[MAX_FRAMES];
	size_t g_nframes;
	struct oam_stats g_st;
};

/* SWIRL-190: one model per OBS source (oam_*_at); the plain oam_* calls
 * are source 0. */
static struct oam_src g_srcs[OAM_SOURCES];

static struct oam_src *src_at(int i)
{
	return &g_srcs[i >= 0 && i < OAM_SOURCES ? i : 0];
}

static uint64_t frames_to_ns(uint64_t frames)
{
	return frames * 1000000000ULL / OAM_RATE; /* util_mul_div64 */
}

static size_t ns_to_frames(uint64_t ns)
{
	return (size_t)(ns * OAM_RATE / 1000000000ULL);
}

static uint64_t diff64(uint64_t a, uint64_t b)
{
	return a < b ? b - a : a - b;
}

static int32_t *at(struct oam_src *m, size_t i)
{
	return &m->g_ring[(m->g_head + i) & (RING - 1)];
}

static void lose(struct oam_src *m, int32_t tag)
{
	if (tag != TAG_SILENCE)
		m->g_frames[(uint32_t)tag >> 11].lost++;
}

static void pop_front(struct oam_src *m, size_t n, bool lost)
{
	if (n > m->g_size)
		n = m->g_size;
	if (lost) {
		for (size_t i = 0; i < n; i++)
			lose(m, *at(m, i));
	}
	m->g_head = (m->g_head + n) & (RING - 1);
	m->g_size -= n;
}

static void pop_back_to(struct oam_src *m, size_t size)
{
	for (size_t i = size; i < m->g_size; i++)
		lose(m, *at(m, i));
	if (size < m->g_size)
		m->g_size = size;
}

/* obs-source.c reset_audio_data (1460-1470). */
static void reset_audio_data(struct oam_src *m, uint64_t os_time)
{
	pop_front(m, m->g_size, true);
	m->last_audio_input_buf_size = 0;
	m->audio_ts = os_time;
	m->next_audio_sys_ts_min = os_time;
}

/* obs-source.c reset_audio_timing (1454-1458). */
static void reset_audio_timing(struct oam_src *m, uint64_t timestamp, uint64_t os_time)
{
	m->timing_set = true;
	m->timing_adjust = os_time - timestamp;
}

/* deque_place + deque_pop_back (obs-source.c 1530-1534); the gap is zeros
 * (util/deque.h deque_upsize). */
static void place_tags(struct oam_src *m, size_t pos, uint32_t id, uint32_t n)
{
	while (m->g_size < pos + n) {
		*at(m, m->g_size) = TAG_SILENCE;
		m->g_size++;
	}
	for (uint32_t i = 0; i < n; i++) {
		lose(m, *at(m, pos + i));
		*at(m, pos + i) = (int32_t)(id << 11 | i);
	}
	pop_back_to(m, pos + n);
}

/* obs-source.c source_output_audio_place (1508-1537). */
static void output_audio_place(struct oam_src *m, uint64_t ts, uint32_t id, uint32_t n)
{
	if (!m->audio_ts || ts < m->audio_ts)
		reset_audio_data(m, ts);
	size_t pos = ns_to_frames(ts - m->audio_ts);
	if (pos + n > MAX_BUF_FRAMES) {
		m->g_frames[id].lost += n;
		return;
	}
	place_tags(m, pos, id, n);
	m->last_audio_input_buf_size = 0;
	m->g_st.placed++;
}

/* obs-source.c source_output_audio_push_back (1539-1555). */
static void output_audio_push_back(struct oam_src *m, uint32_t id, uint32_t n)
{
	if (m->g_size + n > MAX_BUF_FRAMES) {
		m->g_frames[id].lost += n;
		return;
	}
	for (uint32_t i = 0; i < n; i++)
		*at(m, m->g_size + i) = (int32_t)(id << 11 | i);
	m->g_size += n;
	m->last_audio_input_buf_size = 0;
	m->g_st.pushed_back++;
}

/* obs-audio.c discard_if_stopped (182-219). */
static bool discard_if_stopped(struct oam_src *m)
{
	size_t size = m->g_size;
	if (!size)
		return false;
	if (m->last_audio_input_buf_size == size) {
		if (!m->pending_stop) {
			m->pending_stop = true;
			return false;
		}
		pop_front(m, m->g_size, true);
		m->pending_stop = false;
		m->audio_ts = 0;
		m->last_audio_input_buf_size = 0;
		m->g_st.stopped_clears++;
		return true;
	}
	m->last_audio_input_buf_size = size;
	return false;
}

/* obs-audio.c discard_audio (223-313). mixed: the samples it pops were
 * mixed this tick (else they are lost). */
static void discard_audio(struct oam_src *m, uint64_t start, uint64_t end, bool mixed)
{
	size_t total = OAM_TICK_FRAMES;
	if (end <= m->audio_ts)
		return;
	if (m->audio_ts < start - 1) {
		if (m->audio_pending && m->g_size < OAM_TICK_FRAMES && discard_if_stopped(m))
			return;
		return;
	}
	if (m->audio_ts != start && m->audio_ts != start - 1) {
		size_t start_point = ns_to_frames(m->audio_ts - start);
		if (start_point == OAM_TICK_FRAMES)
			return;
		total -= start_point;
	}
	if (m->g_size < total) {
		if (discard_if_stopped(m))
			return;
		/* The underrun: what is buffered now plays from the next tick. */
		m->audio_ts = end;
		m->g_st.underruns++;
		return;
	}
	pop_front(m, total, !mixed);
	m->last_audio_input_buf_size = 0;
	m->pending_stop = false;
	m->audio_ts = end;
}

/* obs-audio.c ignore_audio (122-180): the source is behind at maximum
 * buffering. true: back in sync (render again). */
static bool ignore_audio(struct oam_src *m, uint64_t start)
{
	m->g_st.ignored++;
	if (!m->audio_ts && m->g_size) {
		pop_front(m, m->g_size, true);
		m->last_audio_input_buf_size = 0;
		return false;
	}
	if (m->g_size) {
		size_t drop = ns_to_frames(start - m->audio_ts - 1) + 1;
		if (drop > m->g_size)
			drop = m->g_size;
		pop_front(m, drop, true);
		m->last_audio_input_buf_size = 0;
		m->audio_ts += frames_to_ns(drop);
		if (m->audio_ts == start - 1)
			m->audio_ts = start;
		if (m->audio_ts >= start)
			return true;
	}
	m->audio_pending = true;
	m->audio_ts = 0;
	m->timing_set = false;
	return false;
}

/* obs-source.c obs_source_audio_render / process_audio_source_tick
 * (5405-5481): the first tick of samples, or pending. */
static void render(struct oam_src *m, int32_t *out)
{
	if (!m->audio_ts || m->g_size < OAM_TICK_FRAMES) {
		m->audio_pending = true;
		return;
	}
	for (size_t i = 0; i < OAM_TICK_FRAMES; i++)
		out[i] = *at(m, i);
	m->audio_pending = false;
}

/* Window w of the audio thread's grid (w < 0: buffering added right at the
 * start reaches before it). */
static uint64_t window_start(struct oam_src *m, int64_t w)
{
	if (w >= 0)
		return m->g_grid0 + frames_to_ns((uint64_t)w * OAM_TICK_FRAMES);
	return m->g_grid0 - frames_to_ns((uint64_t)(-w) * OAM_TICK_FRAMES);
}

/* obs-audio.c audio_callback (555-728), one source. */
static void audio_callback(struct oam_src *m)
{
	int64_t w = m->g_cb - m->g_lag;
	uint64_t start = window_start(m, w), end = window_start(m, w + 1);
	int32_t out[OAM_TICK_FRAMES];
	render(m, out);
	/* 637-659: a source gone backward in time at maximum buffering. */
	if (m->g_lag == MAX_BUFFERING_TICKS && m->audio_ts != 0 && m->audio_ts < start && ignore_audio(m, start))
		render(m, out);
	/* calc_min_ts (451-485) and add_audio_buffering (361-422): a source
	 * behind the window makes OBS buffer more; this callback then
	 * processes the earliest added window, and nothing is output until the
	 * added ticks are waited out (719-722). */
	if (!m->audio_pending && m->audio_ts && m->audio_ts < start && m->g_lag < MAX_BUFFERING_TICKS) {
		int64_t ticks = (int64_t)((ns_to_frames(start - m->audio_ts) + OAM_TICK_FRAMES - 1) / OAM_TICK_FRAMES);
		if (m->g_lag + ticks > MAX_BUFFERING_TICKS)
			ticks = MAX_BUFFERING_TICKS - m->g_lag;
		m->g_lag += ticks;
		m->g_wait += ticks;
		m->g_st.buffering_ticks += (uint64_t)ticks;
		w = m->g_cb - m->g_lag;
		start = window_start(m, w);
		end = window_start(m, w + 1);
	}
	/* mix_audio (90-120), only when not waiting (680-694). */
	bool mixed = false;
	if (!m->g_wait && !m->audio_pending && m->audio_ts >= start && m->audio_ts < end) {
		size_t start_point = m->audio_ts != start ? ns_to_frames(m->audio_ts - start) : 0;
		if (start_point != OAM_TICK_FRAMES) {
			mixed = true;
			for (size_t i = 0; i + start_point < OAM_TICK_FRAMES; i++) {
				int32_t tag = out[i];
				if (tag == TAG_SILENCE)
					continue;
				struct oam_frame *f = &m->g_frames[(uint32_t)tag >> 11];
				uint64_t pos = start + frames_to_ns(start_point + i);
				uint64_t own = f->ts + frames_to_ns((uint32_t)tag & 2047u);
				int64_t err = (int64_t)(pos - own);
				if (f->mixed == 0 || err < f->err_min_ns)
					f->err_min_ns = err;
				if (f->mixed == 0 || err > f->err_max_ns)
					f->err_max_ns = err;
				f->mixed++;
			}
		}
	}
	discard_audio(m, start, end, mixed);
	if (m->g_wait)
		m->g_wait--;
	m->g_cb++;
}

static void advance_locked(struct oam_src *m, uint64_t now)
{
	/* media-io/audio-io.c audio_thread: the window ending at audio_time is
	 * processed when the thread wakes at audio_time. */
	while (window_start(m, m->g_cb + 1) <= now)
		audio_callback(m);
}

void oam_reset_at(int src, uint64_t now_ns, int64_t phase_ns)
{
	struct oam_src *m = src_at(src);
	swirl_mutex_lock(&g_lock);
	m->timing_set = false;
	m->timing_adjust = 0;
	m->next_audio_ts_min = m->next_audio_sys_ts_min = m->audio_ts = 0;
	m->last_audio_input_buf_size = 0;
	m->pending_stop = false;
	m->audio_pending = false;
	m->g_head = m->g_size = 0;
	m->g_grid0 = now_ns + (uint64_t)phase_ns;
	m->g_cb = 0;
	m->g_lag = m->g_wait = 0;
	memset(m->g_frames, 0, sizeof m->g_frames);
	m->g_nframes = 0;
	memset(&m->g_st, 0, sizeof m->g_st);
	swirl_mutex_unlock(&g_lock);
}

/* obs-source.c source_output_audio_data (1572-1660). */
void oam_output_at(int src, uint64_t ts_ns, uint32_t frames, uint64_t now_ns)
{
	struct oam_src *m = src_at(src);
	swirl_mutex_lock(&g_lock);
	advance_locked(m, now_ns);
	if (m->g_nframes == MAX_FRAMES || frames == 0 || frames > 2047) {
		swirl_mutex_unlock(&g_lock);
		return;
	}
	uint32_t id = (uint32_t)m->g_nframes++;
	m->g_frames[id].ts = ts_ns;
	m->g_frames[id].frames = frames;
	uint64_t os_time = now_ns;
	uint64_t in = ts_ns;
	bool using_direct_ts = false, push_back = false;
	/* 1584-1588 */
	if (diff64(in, os_time) < MAX_TS_VAR) {
		m->timing_adjust = 0;
		m->timing_set = true;
		using_direct_ts = true;
	}
	/* 1590-1609 */
	if (!m->timing_set) {
		reset_audio_timing(m, in, os_time);
	} else if (m->next_audio_ts_min != 0) {
		uint64_t diff = diff64(m->next_audio_ts_min, in);
		if (diff > MAX_TS_VAR && !using_direct_ts) {
			reset_audio_timing(m, in, os_time); /* handle_ts_jump */
			reset_audio_data(m, os_time);
		} else if (diff < TS_SMOOTHING_THRESHOLD) {
			in = m->next_audio_ts_min;
			m->g_st.smoothed++;
			if (diff >= 1000000ULL)
				m->g_st.moved++;
		}
	}
	/* 1611-1613 */
	m->next_audio_ts_min = in + frames_to_ns(frames);
	in += m->timing_adjust;
	/* 1617-1636 */
	if (m->next_audio_sys_ts_min == in) {
		push_back = true;
	} else if (m->next_audio_sys_ts_min) {
		uint64_t diff = diff64(m->next_audio_sys_ts_min, in);
		if (diff < TS_SMOOTHING_THRESHOLD) {
			push_back = true;
		} else if (diff > MAX_TS_VAR) {
			reset_audio_timing(m, ts_ns, os_time);
			in = ts_ns + m->timing_adjust;
		}
	}
	/* 1638-1655 (sync offset and resample offset 0) */
	m->next_audio_sys_ts_min = m->next_audio_ts_min + m->timing_adjust;
	if (push_back && m->audio_ts)
		output_audio_push_back(m, id, frames);
	else
		output_audio_place(m, in, id, frames);
	swirl_mutex_unlock(&g_lock);
}

/* obs-source.c obs_source_set_async_decoupled(true) (5620-5632). */
void oam_decouple_at(int src, uint64_t now_ns)
{
	struct oam_src *m = src_at(src);
	swirl_mutex_lock(&g_lock);
	advance_locked(m, now_ns);
	m->timing_set = false;
	reset_audio_data(m, 0);
	m->g_st.decouple_resets++;
	swirl_mutex_unlock(&g_lock);
}

uint64_t oam_audio_ts_at(int src, uint64_t now_ns)
{
	struct oam_src *m = src_at(src);
	swirl_mutex_lock(&g_lock);
	advance_locked(m, now_ns);
	uint64_t v = m->audio_ts;
	swirl_mutex_unlock(&g_lock);
	return v;
}

void oam_advance_at(int src, uint64_t now_ns)
{
	struct oam_src *m = src_at(src);
	swirl_mutex_lock(&g_lock);
	advance_locked(m, now_ns);
	swirl_mutex_unlock(&g_lock);
}

size_t oam_frame_count_at(int src)
{
	struct oam_src *m = src_at(src);
	swirl_mutex_lock(&g_lock);
	size_t n = m->g_nframes;
	swirl_mutex_unlock(&g_lock);
	return n;
}

bool oam_frame_at(int src, size_t id, struct oam_frame *out)
{
	struct oam_src *m = src_at(src);
	swirl_mutex_lock(&g_lock);
	bool ok = id < m->g_nframes;
	if (ok)
		*out = m->g_frames[id];
	swirl_mutex_unlock(&g_lock);
	return ok;
}

void oam_get_stats_at(int src, struct oam_stats *out)
{
	struct oam_src *m = src_at(src);
	swirl_mutex_lock(&g_lock);
	*out = m->g_st;
	swirl_mutex_unlock(&g_lock);
}

/* Source 0. */
void oam_reset(uint64_t now_ns, int64_t phase_ns)
{
	oam_reset_at(0, now_ns, phase_ns);
}

void oam_output(uint64_t ts_ns, uint32_t frames, uint64_t now_ns)
{
	oam_output_at(0, ts_ns, frames, now_ns);
}

void oam_decouple(uint64_t now_ns)
{
	oam_decouple_at(0, now_ns);
}

uint64_t oam_audio_ts(uint64_t now_ns)
{
	return oam_audio_ts_at(0, now_ns);
}

void oam_advance(uint64_t now_ns)
{
	oam_advance_at(0, now_ns);
}

size_t oam_frame_count(void)
{
	return oam_frame_count_at(0);
}

bool oam_frame(size_t id, struct oam_frame *out)
{
	return oam_frame_at(0, id, out);
}

void oam_get_stats(struct oam_stats *out)
{
	oam_get_stats_at(0, out);
}
