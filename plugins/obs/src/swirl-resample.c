/* SPDX-License-Identifier: GPL-2.0-or-later */
/* The audio's output timeline and resampler (swirl-resample.h, SWIRL-175). */

#include "swirl-resample.h"

#include <libavutil/channel_layout.h>
#include <libavutil/mem.h>
#include <libavutil/opt.h>
#include <libavutil/samplefmt.h>
#include <libswresample/swresample.h>

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Samples kept from the unchanged frames to prime libswresample with when
 * it is switched in: more than its filter (32 taps) and its delay. */
#define PRIME_SAMPLES 64
/* swr_set_compensation(delta, distance): the ratio is delta / distance;
 * set again every frame, long before the distance runs out (208 s at
 * 48 kHz). 0.1 ppm steps. */
#define COMP_DISTANCE 10000000
#define COMP_PER_PPM 10.0

struct swirl_resampler {
	bool running;
	int fmt, channels, rate;
	int planes;        /* data pointers per frame */
	size_t unit;       /* bytes of one sample in one plane (planar: one channel; packed: all) */
	int64_t t0_ns;     /* the timeline's start */
	uint64_t out_samples; /* handed since t0_ns */
	struct swirl_rs_loop loop;
	/* The last PRIME_SAMPLES samples that went out unchanged (silence
	 * before the first). */
	uint8_t *hist[MAX_AV_PLANES];
	/* libswresample, once switched in. */
	struct SwrContext *swr;
	int discard; /* outputs still to drop (the priming) */
	uint8_t *buf[MAX_AV_PLANES];
	int buf_cap;
};

void swirl_resample_version(char *buf, size_t n)
{
	unsigned v = swresample_version();
	snprintf(buf, n, "libswresample %u.%u.%u", v >> 16, (v >> 8) & 0xff, v & 0xff);
}

struct swirl_resampler *swirl_resampler_create(void)
{
	return calloc(1, sizeof(struct swirl_resampler));
}

void swirl_resampler_reset(struct swirl_resampler *r)
{
	if (!r)
		return;
	swr_free(&r->swr);
	av_freep(&r->hist[0]);
	av_freep(&r->buf[0]);
	memset(r, 0, sizeof *r);
}

void swirl_resampler_destroy(struct swirl_resampler *r)
{
	swirl_resampler_reset(r);
	free(r);
}

bool swirl_resampler_running(const struct swirl_resampler *r, int fmt, int channels, int rate)
{
	return r && r->running && r->fmt == fmt && r->channels == channels && r->rate == rate;
}

const struct swirl_rs_loop *swirl_resampler_loop(const struct swirl_resampler *r)
{
	return &r->loop;
}

void swirl_resampler_add_drift(struct swirl_resampler *r, double delta_ppm)
{
	if (r && r->running)
		swirl_rs_loop_add_drift(&r->loop, delta_ppm);
}

bool swirl_resampler_engaged(const struct swirl_resampler *r)
{
	return r && r->swr != NULL;
}

int64_t swirl_resampler_held_ns(const struct swirl_resampler *r)
{
	return r && r->swr ? swr_get_delay(r->swr, 1000000000LL) : 0;
}

static int64_t samples_ns(uint64_t samples, int rate)
{
	uint64_t s = samples / (uint64_t)rate, rest = samples % (uint64_t)rate;
	return (int64_t)(s * 1000000000ULL + rest * 1000000000ULL / (uint64_t)rate);
}

static int64_t timeline_ns(const struct swirl_resampler *r)
{
	return r->t0_ns + samples_ns(r->out_samples, r->rate);
}

static void push_history(struct swirl_resampler *r, const uint8_t *const *data, int frames)
{
	int take = frames < PRIME_SAMPLES ? frames : PRIME_SAMPLES;
	int keep = PRIME_SAMPLES - take;
	for (int i = 0; i < r->planes; i++) {
		if (keep)
			memmove(r->hist[i], r->hist[i] + (size_t)take * r->unit, (size_t)keep * r->unit);
		memcpy(r->hist[i] + (size_t)keep * r->unit, data[i] + (size_t)(frames - take) * r->unit,
		       (size_t)take * r->unit);
	}
}

void swirl_resampler_start(struct swirl_resampler *r, const uint8_t *const *data, int frames, int fmt,
			   int channels, int rate, int64_t ts_ns, double drift_ppm)
{
	if (!r)
		return;
	swirl_resampler_reset(r);
	int bps = av_get_bytes_per_sample((enum AVSampleFormat)fmt);
	bool planar = av_sample_fmt_is_planar((enum AVSampleFormat)fmt);
	if (bps <= 0 || channels <= 0 || rate <= 0 || frames <= 0 || channels > MAX_AV_PLANES)
		return; /* stays direct */
	r->fmt = fmt;
	r->channels = channels;
	r->rate = rate;
	r->planes = planar ? channels : 1;
	r->unit = (size_t)bps * (planar ? 1u : (size_t)channels);
	if (av_samples_alloc(r->hist, NULL, channels, PRIME_SAMPLES, (enum AVSampleFormat)fmt, 0) < 0) {
		swirl_resampler_reset(r);
		return;
	}
	av_samples_set_silence(r->hist, 0, PRIME_SAMPLES, channels, (enum AVSampleFormat)fmt);
	r->t0_ns = ts_ns;
	r->out_samples = (uint64_t)frames;
	push_history(r, data, frames);
	r->loop.integ_ppm = drift_ppm > SWIRL_RS_MAX_PPM ? SWIRL_RS_MAX_PPM
			    : (drift_ppm < -SWIRL_RS_MAX_PPM ? -SWIRL_RS_MAX_PPM : drift_ppm);
	r->running = true;
}

static bool ensure_buf(struct swirl_resampler *r, int samples)
{
	if (samples <= r->buf_cap)
		return true;
	av_freep(&r->buf[0]);
	memset(r->buf, 0, sizeof r->buf);
	r->buf_cap = 0;
	int cap = samples + samples / 2;
	if (av_samples_alloc(r->buf, NULL, r->channels, cap, (enum AVSampleFormat)r->fmt, 0) < 0)
		return false;
	r->buf_cap = cap;
	return true;
}

/* Switches libswresample in, primed with what went out last: its outputs
 * line up with its inputs (it drops its own filter delay at the start), so
 * the first PRIME_SAMPLES outputs are the history again and are dropped;
 * the next is the first sample of the new frame. */
static bool engage(struct swirl_resampler *r)
{
	AVChannelLayout cl;
	av_channel_layout_default(&cl, r->channels);
	int ret = swr_alloc_set_opts2(&r->swr, &cl, (enum AVSampleFormat)r->fmt, r->rate, &cl,
				      (enum AVSampleFormat)r->fmt, r->rate, 0, NULL);
	av_channel_layout_uninit(&cl);
	if (ret < 0 || !r->swr)
		return false;
	if (av_opt_set_int(r->swr, "flags", SWR_FLAG_RESAMPLE, 0) < 0 || swr_init(r->swr) < 0)
		return false;
	int cap = swr_get_out_samples(r->swr, PRIME_SAMPLES);
	if (cap < PRIME_SAMPLES)
		cap = PRIME_SAMPLES;
	if (!ensure_buf(r, cap))
		return false;
	const uint8_t **in = (const uint8_t **)r->hist;
	int n = swr_convert(r->swr, r->buf, r->buf_cap, in, PRIME_SAMPLES);
	if (n < 0 || n > PRIME_SAMPLES)
		return false;
	r->discard = PRIME_SAMPLES - n;
	return true;
}

enum swirl_rs_result swirl_resampler_process(struct swirl_resampler *r, const uint8_t *const *data, int frames,
					     int64_t ts_ns, struct swirl_rs_out *out)
{
	memset(out, 0, sizeof *out);
	if (!r || !r->running || frames <= 0) {
		swirl_resampler_reset(r);
		return SWIRL_RS_ERROR;
	}
	/* The next sample to be output: the first one the engine still holds
	 * (its stamp: this frame's minus what is held), else this frame's
	 * first. */
	int64_t held_ns = swirl_resampler_held_ns(r);
	int64_t err = ts_ns - held_ns - timeline_ns(r);
	int64_t dur = samples_ns((uint64_t)frames, r->rate);
	if (swirl_rs_loop_update(&r->loop, err, dur)) {
		struct swirl_rs_loop keep = r->loop;
		swirl_resampler_reset(r);
		r->loop = keep; /* the caller logs the error */
		return SWIRL_RS_JUMP;
	}
	out->ts_ns = timeline_ns(r);
	if (!r->swr && r->loop.ppm == 0.0) {
		/* Unchanged. */
		for (int i = 0; i < r->planes; i++)
			out->data[i] = data[i];
		out->frames = (uint32_t)frames;
		out->dur_ns = dur;
		push_history(r, data, frames);
		r->out_samples += (uint64_t)frames;
		return SWIRL_RS_OUT;
	}
	if (!r->swr && !engage(r)) {
		swirl_resampler_reset(r);
		return SWIRL_RS_ERROR;
	}
	int delta = (int)lround(r->loop.ppm * COMP_PER_PPM);
	if (swr_set_compensation(r->swr, delta, COMP_DISTANCE) < 0) {
		swirl_resampler_reset(r);
		return SWIRL_RS_ERROR;
	}
	int cap = swr_get_out_samples(r->swr, frames);
	if (cap < frames)
		cap = frames;
	if (!ensure_buf(r, cap + 16)) {
		swirl_resampler_reset(r);
		return SWIRL_RS_ERROR;
	}
	int n = swr_convert(r->swr, r->buf, r->buf_cap, (const uint8_t **)data, frames);
	if (n < 0) {
		swirl_resampler_reset(r);
		return SWIRL_RS_ERROR;
	}
	int skip = n < r->discard ? n : r->discard;
	r->discard -= skip;
	for (int i = 0; i < r->planes; i++)
		out->data[i] = r->buf[i] + (size_t)skip * r->unit;
	out->frames = (uint32_t)(n - skip);
	out->dur_ns = samples_ns(out->frames, r->rate);
	r->out_samples += out->frames;
	return SWIRL_RS_OUT;
}
