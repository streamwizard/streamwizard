/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Per-frame timing trace of the plugin (SWIRL-194 part B, architecture
 * §5.3 "Frame timing trace"). Off unless SWL_PLUGIN_TRACE_DIR names a
 * directory (read once, at module load: swirl_trace_init_from_env).
 *
 * One JSON object per line in <dir>/frames-plugin-<pid>-c<n>-<unix ms>.jsonl,
 * one file per plugin connection (n counts the connections of this OBS
 * process from 1; a suffix -1, -2 ... if the name is taken). The first line
 * is the header, the last one the stats; the line format is specified in
 * scripts/trace/join-frames.py's docstring ("Plugin trace format"), which
 * is the spec. Every event line has the source's slot.
 *
 * Never media bytes, keys, secrets, output keys or URLs: frame types,
 * timestamps, sizes, counts and the plugin's own reasons only. The file
 * name has the process id and a connection counter (the plugin session id
 * stays inside the core).
 *
 * Off the hot path: the core's client thread, the decode threads and OBS's
 * threads only copy a fixed-size record into a bounded ring (a mutex held
 * for the copy: no allocation, no I/O, no formatting); a full ring drops
 * the record and counts it (lost_records). A writer thread ("swl-trace")
 * formats and writes the lines (64 KiB buffer, flushed every second) and
 * stops writing at the size limit (256 MiB: one {"truncated":true} line,
 * then only the stats line). When the trace is off an event costs one
 * relaxed atomic load and a branch (swirl_trace_on).
 */

#pragma once

#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Default size limit of one file. */
#define SWIRL_TRACE_MAX_BYTES (256ULL << 20)
/* Records between the producers and the writer thread. */
#define SWIRL_TRACE_RING 8192

enum swirl_trace_ev {
	SWIRL_TEV_NONE = 0,
	SWIRL_TEV_ARRIVE,         /* a frame from the core (push) */
	SWIRL_TEV_PRESENT,        /* a picture handed to OBS */
	SWIRL_TEV_AUDIO,          /* an audio chunk handed to OBS */
	SWIRL_TEV_DROP,           /* a frame the plugin left out */
	SWIRL_TEV_ANCHOR,         /* the presentation clock anchored */
	SWIRL_TEV_REANCHOR,       /* ...re-anchored */
	SWIRL_TEV_RESTART,        /* a source's presentation restarted */
	SWIRL_TEV_AUDIO_PLACED,   /* a source's audio found its tick phase */
	SWIRL_TEV_AUDIO_REPLACED, /* audio placed at its own timestamp again */
	SWIRL_TEV_CONNECTION,     /* internal: a new plugin connection (new file) */
};

/* Flags. */
#define SWIRL_TF_HAS_ORIG 0x01u /* orig_capture_ts is valid */
#define SWIRL_TF_HAS_V0 0x02u   /* v[0] is valid (else null) */
#define SWIRL_TF_HAS_V1 0x04u   /* v[1] is valid (else null) */
#define SWIRL_TF_LATE 0x08u     /* present: a late picture */
#define SWIRL_TF_OWN 0x08u      /* reanchor: this source's own offset only (SWIRL-190) */
#define SWIRL_TF_EARLY 0x10u    /* present: handed over early (SWIRL-177 burst) */
#define SWIRL_TF_PLACED 0x20u   /* audio: OBS places it at its own timestamp */
#define SWIRL_TF_RESAMPLED 0x40u /* audio: on the resampler's output timeline */
#define SWIRL_TF_PROVISIONAL 0x80u /* audio_placed: without a picture's phase */

/* One event. The meaning of v[] depends on ev (swirl-trace.c, format_rec):
 *   ARRIVE   v0 capture_age_us (HAS_V0), n size
 *   PRESENT  v0 obs_ts_ns, v1 tick_ns, v2 handed over this long after its
 *            planned delivery (ns)
 *   AUDIO    v0 obs_ts_ns, v1 obs_ts_diff_ns (HAS_V1), v2 dur_ns,
 *            v3 ts_err_ns, v4 held_ns, ppm ratio_ppm, n frames, rate
 *   DROP     n size (0: not known)
 *   ANCHOR   v0 offset_ns (OBS time - capture_ts * 1000)
 *   REANCHOR v0 shift_ns, v1 the source's own offset after it (OWN: only
 *            that moved; else the shared clock did)
 *   AUDIO_PLACED   v0 phase_ns, v1 lead_ns
 *   AUDIO_REPLACED v0 shift_ns, v1 late_max_ns, v2 dropped frames,
 *                  v3 dropped_ns
 * reason: a static string (snake_case), or NULL. */
struct swirl_trace_rec {
	uint64_t t_ns; /* os_gettime_ns at the event (swirl_trace_put sets it when 0) */
	uint64_t capture_ts;
	uint64_t orig_capture_ts;
	int64_t v[5];
	double ppm;
	const char *reason;
	uint32_t n;
	uint32_t rate;
	uint8_t ev;
	uint8_t slot;
	int8_t frame_type; /* SWIRL_FRAME_*, -1: none */
	uint8_t flags;
};

/* The trace is on: the one check on every event path. */
extern atomic_bool swirl_trace_enabled;

static inline bool swirl_trace_on(void)
{
	return atomic_load_explicit(&swirl_trace_enabled, memory_order_relaxed);
}

/* Module load: starts the trace if SWL_PLUGIN_TRACE_DIR is set and not
 * empty (logged once, with the directory). true when it runs. */
bool swirl_trace_init_from_env(void);

/* Starts the writer thread for dir (created if missing), files up to
 * max_bytes (0: SWIRL_TRACE_MAX_BYTES). false if it already runs or the
 * thread does not start. Tests call it directly. */
bool swirl_trace_start(const char *dir, uint64_t max_bytes);

/* Stops: the writer drains the ring, writes the stats line, closes the
 * file and ends. Nothing is traced afterwards. NULL-safe, idempotent. */
void swirl_trace_stop(void);

/* A new plugin connection: the next records go to a new file (the current
 * one gets its stats line). In order with the records around it. */
void swirl_trace_connection(void);

/* Copies r into the ring (any thread; no allocation, no I/O). */
void swirl_trace_put(const struct swirl_trace_rec *r);

/* The path of the current file into buf ("" if none yet); for tests. */
void swirl_trace_current_path(char *buf, size_t n);

/* Records written / lost so far (all files); for tests. */
void swirl_trace_counts(uint64_t *written, uint64_t *lost);
