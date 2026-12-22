/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * The audio's output timeline and resampler (SWIRL-175, architecture §11.3
 * "Audio resampled onto its stamps"): between the AAC decoder and
 * obs_source_output_audio. OBS gets sample-continuous timestamps (the first
 * frame after a placement at its own stamp, then + samples handed / rate),
 * so it never has anything to smooth; the samples are resampled by a small
 * ratio (swirl_rs_loop, swirl-media.h) so that this timeline follows the
 * input stamps (mapped capture time + audio tick phase).
 *
 * Engine: libswresample, the one OBS ships (same format, layout and rate in
 * and out, SWR_FLAG_RESAMPLE, the ratio set with swr_set_compensation). It
 * is only switched in once the loop leaves ratio 0: until then the frames
 * pass unchanged (bit-exact, 1024 samples in, 1024 out), so
 * sample-continuous stamps (SRT input feeds, the ingest's `continuous`
 * mode) are not touched at all. Switched in, libswresample's filter (32
 * taps, cutoff 0.97 of Nyquist) holds 17 samples (0.35 ms at 48 kHz) and
 * changes a 1 kHz + 15 kHz test signal by at most 1.5e-5 (about -96 dBFS)
 * at ratio 0; it is primed with the last 64 samples that went out
 * unchanged, so the switch has no transient. It stays in until the next
 * reset.
 *
 * No libobs calls and no clock reads: times come in as parameters, so
 * tests can run it in simulated time. One resampler per source, used by
 * the decode thread only.
 */

#pragma once

#include "swirl-media.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

struct swirl_resampler;

/* What goes to OBS. */
struct swirl_rs_out {
	const uint8_t *data[MAX_AV_PLANES];
	uint32_t frames; /* samples per channel; 0: nothing this time */
	int64_t ts_ns;
	int64_t dur_ns;  /* frames / rate, truncated to ns (as OBS counts it) */
};

enum swirl_rs_result {
	SWIRL_RS_OUT = 0, /* out holds the frame for OBS */
	SWIRL_RS_JUMP,    /* the stamps jumped (swirl_rs_loop): re-place the audio; reset done */
	SWIRL_RS_ERROR,   /* libswresample failed; reset done (the caller hands the frame directly) */
};

/* NULL on allocation failure. */
struct swirl_resampler *swirl_resampler_create(void);
void swirl_resampler_destroy(struct swirl_resampler *r);

/* Forgets the timeline, the loop and the engine (a (re-)placement, a
 * format change, a feed reset). */
void swirl_resampler_reset(struct swirl_resampler *r);

/* A timeline runs, for this sample format (AVSampleFormat), channel count
 * and rate. */
bool swirl_resampler_running(const struct swirl_resampler *r, int fmt, int channels, int rate);

/* The frame went to OBS unchanged at its stamp ts_ns (a placement, or the
 * first frame): a new timeline starts there. data: the frame's planes
 * (AVFrame.extended_data). drift_ppm seeds the loop's drift estimate (the
 * previous timeline's, when the same feed is re-placed; else 0). */
void swirl_resampler_start(struct swirl_resampler *r, const uint8_t *const *data, int frames, int fmt,
			   int channels, int rate, int64_t ts_ns, double drift_ppm);

/* The next frame of a running timeline (swirl_resampler_running), stamped
 * ts_ns. Updates the loop with the error (ts_ns minus what the engine
 * still holds, minus the timeline) and produces the output at the loop's
 * ratio; out->data points into the input or into the resampler's buffer,
 * valid until the next call. */
enum swirl_rs_result swirl_resampler_process(struct swirl_resampler *r, const uint8_t *const *data, int frames,
					     int64_t ts_ns, struct swirl_rs_out *out);

/* SWIRL-102: the input stamps' rate changed by delta_ppm (the presentation
 * clock slewed): the running loop's drift estimate moves with it
 * (swirl_rs_loop_add_drift). Nothing when no timeline runs. */
void swirl_resampler_add_drift(struct swirl_resampler *r, double delta_ppm);

/* The loop's state (ppm, err_ns) for stats. */
const struct swirl_rs_loop *swirl_resampler_loop(const struct swirl_resampler *r);

/* libswresample is switched in. */
bool swirl_resampler_engaged(const struct swirl_resampler *r);

/* What the engine holds (ns of input not yet output; 0 passing through). */
int64_t swirl_resampler_held_ns(const struct swirl_resampler *r);

/* "libswresample 4.12.100" (the library loaded at run time). */
void swirl_resample_version(char *buf, size_t n);
