/* SPDX-License-Identifier: GPL-2.0-or-later
 * Derived from OBS Studio's libobs, Copyright (C) Lain Bailey and
 * contributors. */
/*
 * A small model of OBS 32.1's audio path for one async source (SWIRL-184,
 * SWIRL-103), for tests/swirl_decode_test.c's obs_source_output_audio /
 * obs_source_set_async_decoupled / obs_source_get_audio_timestamp stubs.
 * It mirrors, line for line where it matters (line numbers of obs-studio
 * 32.1.1 libobs):
 *
 * - obs-source.c source_output_audio_data (1572-1660): the direct-timestamp
 *   rule (within MAX_TS_VAR = 2 s of os_gettime_ns: timing_adjust = 0,
 *   timing_set = true), the smoothing against next_audio_ts_min (a
 *   timestamp within TS_SMOOTHING_THRESHOLD = 70 ms is replaced by it),
 *   the push-back / place decision against next_audio_sys_ts_min, and
 *   source_output_audio_place / _push_back (1508-1555);
 * - reset_audio_data (1460-1470): clears the buffer, audio_ts and
 *   next_audio_sys_ts_min, NOT next_audio_ts_min;
 * - obs_source_set_async_decoupled(true) (5620-5632): timing_set = false,
 *   reset_audio_data(0);
 * - obs-audio.c audio_callback (555-728) per mix tick of 1024 samples on
 *   the audio thread's grid (media-io/audio-io.c: window [prev, audio_time)
 *   processed at audio_time): the source render (obs-source.c
 *   obs_source_audio_render / process_audio_source_tick 5405-5481: pending
 *   without audio_ts or with less than 1024 samples), ignore_audio at
 *   maximum buffering (122-180), calc_min_ts and add_audio_buffering
 *   (361-485: a source behind the window adds buffering ticks; while they
 *   are waited out nothing is output), mix_audio (90-120) and discard_audio
 *   (223-313) with its underrun rule (less than a tick buffered: audio_ts =
 *   ts->end, the data kept) and discard_if_stopped (182-219).
 *
 * Not modelled: filters, resampling (48 kHz in and out), sync offset 0,
 * other sources in the same mix (each source has a model of its own,
 * oam_*_at), monitoring. Samples carry a tag (frame, offset) instead of
 * data, so each handed frame's mixed position can be compared with its
 * timestamp. Time is passed in (os_gettime_ns in the stubs): mix ticks due
 * by `now` run before each call.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define OAM_RATE 48000
#define OAM_TICK_FRAMES 1024

/* One frame handed to OBS, since the last oam_reset. */
struct oam_frame {
	uint64_t ts;     /* the timestamp the plugin gave */
	uint32_t frames; /* samples */
	uint32_t mixed;  /* samples mixed into an output window */
	uint32_t lost;   /* samples removed unmixed (reset, overwritten, cleared) */
	int64_t err_min_ns, err_max_ns; /* mixed position - the sample's own timestamp */
};

struct oam_stats {
	uint64_t smoothed;        /* timestamps replaced by next_audio_ts_min... */
	uint64_t moved;           /* ...of those, by 1 ms or more */
	uint64_t placed;          /* frames placed at their timestamp */
	uint64_t pushed_back;     /* frames appended to the buffer */
	uint64_t underruns;       /* ticks that moved audio_ts on with too little data */
	uint64_t stopped_clears;  /* discard_if_stopped cleared the buffer */
	uint64_t buffering_ticks; /* ticks of audio buffering OBS added */
	uint64_t ignored;         /* ignore_audio calls (at maximum buffering) */
	uint64_t decouple_resets;
};

/* A fresh source; the mixer's first window starts at now_ns + phase_ns. */
void oam_reset(uint64_t now_ns, int64_t phase_ns);
/* obs_source_output_audio (48 kHz). */
void oam_output(uint64_t ts_ns, uint32_t frames, uint64_t now_ns);
/* obs_source_set_async_decoupled(source, true). */
void oam_decouple(uint64_t now_ns);
/* obs_source_get_audio_timestamp. */
uint64_t oam_audio_ts(uint64_t now_ns);
/* Runs the mix ticks due by now_ns. */
void oam_advance(uint64_t now_ns);

size_t oam_frame_count(void);
bool oam_frame(size_t id, struct oam_frame *out);
void oam_get_stats(struct oam_stats *out);

/* SWIRL-190: OAM_SOURCES independent models, one per OBS source (each
 * with its own mixer grid). The calls above are source 0; these take the
 * source (0 .. OAM_SOURCES - 1). */
#define OAM_SOURCES 2
void oam_reset_at(int src, uint64_t now_ns, int64_t phase_ns);
void oam_output_at(int src, uint64_t ts_ns, uint32_t frames, uint64_t now_ns);
void oam_decouple_at(int src, uint64_t now_ns);
uint64_t oam_audio_ts_at(int src, uint64_t now_ns);
void oam_advance_at(int src, uint64_t now_ns);
size_t oam_frame_count_at(int src);
bool oam_frame_at(int src, size_t id, struct oam_frame *out);
void oam_get_stats_at(int src, struct oam_stats *out);
