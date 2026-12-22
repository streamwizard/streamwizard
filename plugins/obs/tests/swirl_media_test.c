/* SPDX-License-Identifier: GPL-2.0-or-later */
/* Unit test for the decoder's pure helpers (src/swirl-media.c, SWIRL-27;
 * latency statistics SWIRL-101).
 * Run by ctest in the Docker build (plugins/obs/docker/Dockerfile). */

#include "swirl-media.h"

#include <libavutil/pixfmt.h>
#include <libavutil/samplefmt.h>

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures;

#define CHECK(cond)                                                       \
	do {                                                              \
		if (!(cond)) {                                            \
			fprintf(stderr, "%s:%d: FAIL: %s\n", __FILE__, __LINE__, #cond); \
			failures++;                                       \
		}                                                         \
	} while (0)

static void test_codec_detection(void)
{
	/* H.264: SPS (0x67) after a 4-byte and a 3-byte start code; the
	 * nal_ref_idc bits do not matter. */
	const uint8_t h264_sps[] = {0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0, 0, 0, 1, 0x68, 0xce};
	const uint8_t h264_sps3[] = {0, 0, 1, 0x27, 0x64, 0x00};
	/* HEVC: VPS (type 32: 0x40 0x01) and SPS first (type 33: 0x42 0x01). */
	const uint8_t hevc_vps[] = {0, 0, 0, 1, 0x40, 0x01, 0x0c, 0x01};
	const uint8_t hevc_sps[] = {0, 0, 1, 0x42, 0x01, 0x01};
	/* Not a config: H.264 IDR slice (5), HEVC IDR (type 19: 0x26 0x01),
	 * H.264 PPS first (8), no start code, forbidden bit, too short. */
	const uint8_t h264_idr[] = {0, 0, 0, 1, 0x65, 0x88};
	const uint8_t hevc_idr[] = {0, 0, 0, 1, 0x26, 0x01};
	const uint8_t h264_pps[] = {0, 0, 0, 1, 0x68, 0xce};
	const uint8_t no_start[] = {0x67, 0x42, 0xc0, 0x1f};
	const uint8_t forbidden[] = {0, 0, 0, 1, 0xe7, 0x42};
	const uint8_t short_hevc[] = {0, 0, 0, 1, 0x40};
	const uint8_t start_only[] = {0, 0, 0, 1};

	CHECK(swirl_detect_video_codec(h264_sps, sizeof h264_sps) == SWIRL_VCODEC_H264);
	CHECK(swirl_detect_video_codec(h264_sps3, sizeof h264_sps3) == SWIRL_VCODEC_H264);
	CHECK(swirl_detect_video_codec(hevc_vps, sizeof hevc_vps) == SWIRL_VCODEC_HEVC);
	CHECK(swirl_detect_video_codec(hevc_sps, sizeof hevc_sps) == SWIRL_VCODEC_HEVC);
	CHECK(swirl_detect_video_codec(h264_idr, sizeof h264_idr) == SWIRL_VCODEC_NONE);
	CHECK(swirl_detect_video_codec(hevc_idr, sizeof hevc_idr) == SWIRL_VCODEC_NONE);
	CHECK(swirl_detect_video_codec(h264_pps, sizeof h264_pps) == SWIRL_VCODEC_NONE);
	CHECK(swirl_detect_video_codec(no_start, sizeof no_start) == SWIRL_VCODEC_NONE);
	CHECK(swirl_detect_video_codec(forbidden, sizeof forbidden) == SWIRL_VCODEC_NONE);
	CHECK(swirl_detect_video_codec(short_hevc, sizeof short_hevc) == SWIRL_VCODEC_NONE);
	CHECK(swirl_detect_video_codec(start_only, sizeof start_only) == SWIRL_VCODEC_NONE);
	CHECK(swirl_detect_video_codec(NULL, 0) == SWIRL_VCODEC_NONE);
	CHECK(swirl_detect_video_codec(h264_sps, 0) == SWIRL_VCODEC_NONE);
}

static void test_formats(void)
{
	CHECK(swirl_video_format_from_av(AV_PIX_FMT_YUV420P) == VIDEO_FORMAT_I420);
	CHECK(swirl_video_format_from_av(AV_PIX_FMT_YUVJ420P) == VIDEO_FORMAT_I420);
	CHECK(swirl_video_format_from_av(AV_PIX_FMT_NV12) == VIDEO_FORMAT_NV12);
	CHECK(swirl_video_format_from_av(AV_PIX_FMT_YUV420P10LE) == VIDEO_FORMAT_I010);
	CHECK(swirl_video_format_from_av(AV_PIX_FMT_P010LE) == VIDEO_FORMAT_P010);
	CHECK(swirl_video_format_from_av(AV_PIX_FMT_YUV444P) == VIDEO_FORMAT_NONE);
	CHECK(swirl_video_format_from_av(AV_PIX_FMT_D3D11) == VIDEO_FORMAT_NONE);
	CHECK(swirl_video_format_from_av(AV_PIX_FMT_NONE) == VIDEO_FORMAT_NONE);

	CHECK(swirl_audio_format_from_av(AV_SAMPLE_FMT_FLTP) == AUDIO_FORMAT_FLOAT_PLANAR);
	CHECK(swirl_audio_format_from_av(AV_SAMPLE_FMT_FLT) == AUDIO_FORMAT_FLOAT);
	CHECK(swirl_audio_format_from_av(AV_SAMPLE_FMT_S16) == AUDIO_FORMAT_16BIT);
	CHECK(swirl_audio_format_from_av(AV_SAMPLE_FMT_S16P) == AUDIO_FORMAT_16BIT_PLANAR);
	CHECK(swirl_audio_format_from_av(AV_SAMPLE_FMT_S32P) == AUDIO_FORMAT_32BIT_PLANAR);
	CHECK(swirl_audio_format_from_av(AV_SAMPLE_FMT_U8) == AUDIO_FORMAT_U8BIT);
	CHECK(swirl_audio_format_from_av(AV_SAMPLE_FMT_DBL) == AUDIO_FORMAT_UNKNOWN);
	CHECK(swirl_audio_format_from_av(AV_SAMPLE_FMT_NONE) == AUDIO_FORMAT_UNKNOWN);

	CHECK(swirl_speakers_from_channels(1) == SPEAKERS_MONO);
	CHECK(swirl_speakers_from_channels(2) == SPEAKERS_STEREO);
	CHECK(swirl_speakers_from_channels(6) == SPEAKERS_5POINT1);
	CHECK(swirl_speakers_from_channels(8) == SPEAKERS_7POINT1);
	CHECK(swirl_speakers_from_channels(0) == SPEAKERS_UNKNOWN);
	CHECK(swirl_speakers_from_channels(7) == SPEAKERS_UNKNOWN);
}

static void test_color(void)
{
	/* Untagged: BT.709 limited. */
	CHECK(swirl_colorspace_from_av(AVCOL_SPC_UNSPECIFIED, AVCOL_TRC_UNSPECIFIED, AVCOL_PRI_UNSPECIFIED) ==
	      VIDEO_CS_709);
	CHECK(swirl_range_from_av(AVCOL_RANGE_UNSPECIFIED) == VIDEO_RANGE_PARTIAL);
	CHECK(swirl_range_from_av(AVCOL_RANGE_MPEG) == VIDEO_RANGE_PARTIAL);
	CHECK(swirl_range_from_av(AVCOL_RANGE_JPEG) == VIDEO_RANGE_FULL);
	CHECK(swirl_colorspace_from_av(AVCOL_SPC_BT709, AVCOL_TRC_BT709, AVCOL_PRI_BT709) == VIDEO_CS_709);
	CHECK(swirl_colorspace_from_av(AVCOL_SPC_SMPTE170M, AVCOL_TRC_SMPTE170M, AVCOL_PRI_SMPTE170M) == VIDEO_CS_601);
	CHECK(swirl_colorspace_from_av(AVCOL_SPC_BT470BG, AVCOL_TRC_UNSPECIFIED, AVCOL_PRI_BT470BG) == VIDEO_CS_601);
	CHECK(swirl_colorspace_from_av(AVCOL_SPC_BT2020_NCL, AVCOL_TRC_ARIB_STD_B67, AVCOL_PRI_BT2020) ==
	      VIDEO_CS_2100_HLG);
	CHECK(swirl_colorspace_from_av(AVCOL_SPC_BT2020_NCL, AVCOL_TRC_SMPTE2084, AVCOL_PRI_BT2020) ==
	      VIDEO_CS_2100_PQ);
	CHECK(swirl_trc_from_av(AVCOL_TRC_BT709) == VIDEO_TRC_SRGB);
	CHECK(swirl_trc_from_av(AVCOL_TRC_SMPTE2084) == VIDEO_TRC_PQ);
	CHECK(swirl_trc_from_av(AVCOL_TRC_ARIB_STD_B67) == VIDEO_TRC_HLG);
	CHECK(swirl_trc_from_av(AVCOL_TRC_UNSPECIFIED) == VIDEO_TRC_DEFAULT);
}

#define MS 1000000LL
#define S 1000000000ULL

static void test_latency(void)
{
	/* age 1300 ms at the callback, shown 112.5 ms after it. */
	CHECK(swirl_latency_of(1300000, 5 * S, 5 * S + 112500000ULL) == 1412500000LL);
	/* Shown before the callback time cannot happen, but the sum stays exact. */
	CHECK(swirl_latency_of(-2000, 5 * S, 5 * S + 1000000ULL) == -1000000LL);
	/* SWIRL-504: a hostile age is clamped, not overflowed, and out of range. */
	CHECK(!swirl_latency_in_range(swirl_latency_of(INT64_MAX, 5 * S, 5 * S)));
	CHECK(!swirl_latency_in_range(swirl_latency_of(INT64_MIN, 5 * S, 5 * S + 1000000ULL)));
	CHECK(swirl_latency_in_range(0) && swirl_latency_in_range(SWIRL_LATENCY_MAX_NS));
	CHECK(!swirl_latency_in_range(-1) && !swirl_latency_in_range(SWIRL_LATENCY_MAX_NS + 1));

	struct swirl_latency l;
	swirl_latency_reset(&l);
	int64_t cur = -1;
	CHECK(!swirl_latency_current(&l, 10 * S, &cur));
	struct swirl_latency_window w;
	char buf[128];
	swirl_latency_take(&l, &w);
	CHECK(w.n == 0 && w.rejected == 0);
	swirl_latency_log_text(buf, sizeof buf, &w);
	CHECK(strcmp(buf, "latency -") == 0);

	/* 1401.0, 1433.9, 1402.0 ms in the first second; nothing current yet. */
	CHECK(swirl_latency_add(&l, 1401 * MS, 10 * S));
	CHECK(swirl_latency_add(&l, 1433900000LL, 10 * S + 400 * MS));
	CHECK(swirl_latency_add(&l, 1402 * MS, 10 * S + 900 * MS));
	CHECK(!swirl_latency_current(&l, 10 * S + 950 * MS, &cur));
	/* Out of range: counted as rejected only. */
	CHECK(!swirl_latency_add(&l, -5 * MS, 10 * S + 950 * MS));
	CHECK(!swirl_latency_add(&l, SWIRL_LATENCY_MAX_NS + 1, 10 * S + 960 * MS));
	/* 1 s after the window's start: it completes, its mean is current. */
	CHECK(swirl_latency_add(&l, 1500 * MS, 11 * S));
	CHECK(swirl_latency_current(&l, 11 * S + 100 * MS, &cur));
	CHECK(cur == (1401 * MS + 1433900000LL + 1402 * MS) / 3);
	/* Stale after 2 s without a sample. */
	CHECK(swirl_latency_current(&l, 13 * S, &cur));
	CHECK(!swirl_latency_current(&l, 13 * S + 1, &cur));

	swirl_latency_take(&l, &w);
	CHECK(w.n == 4 && w.rejected == 2);
	CHECK(w.min_ns == 1401 * MS && w.max_ns == 1500 * MS);
	CHECK(w.sum_ns == 1401 * MS + 1433900000LL + 1402 * MS + 1500 * MS);
	CHECK(swirl_latency_mean(&w) == w.sum_ns / 4);
	swirl_latency_log_text(buf, sizeof buf, &w);
	printf("latency: %s\n", buf);
	CHECK(strcmp(buf, "latency 1434.2 ms (min 1401.0 max 1500.0, 2 out of range)") == 0);
	/* The take starts a new interval; the current value stays. */
	swirl_latency_take(&l, &w);
	CHECK(w.n == 0 && w.rejected == 0);
	CHECK(swirl_latency_current(&l, 11 * S + 200 * MS, &cur));

	CHECK(swirl_latency_add(&l, 1412300000LL, 12 * S));
	CHECK(swirl_latency_add(&l, 1412300000LL, 12 * S + 10 * MS));
	swirl_latency_take(&l, &w);
	swirl_latency_log_text(buf, sizeof buf, &w);
	CHECK(strcmp(buf, "latency 1412.3 ms (min 1412.3 max 1412.3)") == 0);

	/* Only rejected pictures: no number. */
	CHECK(!swirl_latency_add(&l, 70 * (int64_t)S, 12 * S + 20 * MS));
	swirl_latency_take(&l, &w);
	swirl_latency_log_text(buf, sizeof buf, &w);
	CHECK(strcmp(buf, "latency - (1 out of range)") == 0);

	/* Reset: nothing current, empty interval. */
	CHECK(swirl_latency_add(&l, 1 * MS, 12 * S + 30 * MS));
	swirl_latency_reset(&l);
	CHECK(!swirl_latency_current(&l, 12 * S + 40 * MS, &cur));
	swirl_latency_take(&l, &w);
	CHECK(w.n == 0 && w.rejected == 0);

	swirl_latency_human(buf, sizeof buf, 1412300000LL);
	CHECK(strcmp(buf, "1.41 s") == 0);
	swirl_latency_human(buf, sizeof buf, 850 * MS);
	CHECK(strcmp(buf, "0.85 s") == 0);
}

/* Audio placement (SWIRL-184): the chain mirror and the re-placement rule. */
static void test_audio_place(void)
{
	const int64_t ms = 1000000LL, dur = 21333333LL, tick = 21333333LL;
	const uint64_t now = 1000000000000ULL;
	struct swirl_audio_place s;
	swirl_audio_place_reset(&s);
	/* No chain yet: everything is handed, at its own place. */
	int64_t ts = (int64_t)now + 90 * ms;
	CHECK(swirl_audio_obs_position(&s, ts) == ts);
	CHECK(swirl_audio_place_check(&s, ts, dur, 0, 0, now, tick) == SWIRL_AUDIO_HAND);
	swirl_audio_place_handed(&s, ts, dur);
	CHECK(s.chain_ns == ts + dur);
	/* Within 70 ms of the chain OBS puts it on the chain (both ways), from
	 * 70 ms at its own timestamp. */
	CHECK(swirl_audio_obs_position(&s, ts + dur + 69 * ms) == ts + dur);
	CHECK(swirl_audio_obs_position(&s, ts + dur - 69 * ms) == ts + dur);
	CHECK(swirl_audio_obs_position(&s, ts + dur + 70 * ms) == ts + dur + 70 * ms);
	/* Jittered stamps follow OBS's chain, not their own. */
	swirl_audio_place_handed(&s, ts + dur + 3 * ms, dur);
	CHECK(s.chain_ns == ts + 2 * dur);
	/* A restart 5 ms off the chain: dropped until 75 ms past it, then
	 * placed (the caller resets OBS's audio first). */
	swirl_audio_place_request(&s, SWIRL_AUDIO_WHY_RESTART);
	int64_t chain = s.chain_ns, t = chain + 5 * ms;
	int near = 0;
	enum swirl_audio_verdict v;
	while ((v = swirl_audio_place_check(&s, t, dur, 0, 0, now, tick)) == SWIRL_AUDIO_DROP_NEAR) {
		near++;
		t += dur;
	}
	CHECK(v == SWIRL_AUDIO_HAND_PLACED);
	CHECK(near == 4 && t - chain >= SWIRL_AUDIO_REPLACE_MIN_NS);
	CHECK(s.shift_ns == 5 * ms && s.dropped == 4 && s.dropped_ns == 4 * dur);
	swirl_audio_place_handed(&s, t, dur);
	CHECK(s.why == SWIRL_AUDIO_WHY_NONE && s.chain_ns == t + dur);
	/* Far enough at once: placed at once. */
	swirl_audio_place_request(&s, SWIRL_AUDIO_WHY_FIRST_PICTURE);
	CHECK(swirl_audio_place_check(&s, s.chain_ns - 80 * ms, dur, 0, 0, now, tick) == SWIRL_AUDIO_HAND_PLACED);
	CHECK(strcmp(swirl_audio_why_name(s.why), "first picture") == 0);
	/* A re-placed frame must not land before OBS's position: without one
	 * (after the reset) before now, with one a tick ahead of it. */
	swirl_audio_place_reset(&s);
	swirl_audio_place_handed(&s, (int64_t)now, dur);
	swirl_audio_place_request(&s, SWIRL_AUDIO_WHY_RESTART);
	CHECK(swirl_audio_place_check(&s, (int64_t)now - 200 * ms, dur, 0, 0, now, tick) == SWIRL_AUDIO_DROP_LATE);
	CHECK(s.late_max_ns == 200 * ms);
	CHECK(swirl_audio_place_check(&s, (int64_t)now + 100 * ms, dur, now + 90 * ms, 0, now, tick) ==
	      SWIRL_AUDIO_DROP_LATE);
	CHECK(swirl_audio_place_check(&s, (int64_t)now + 100 * ms, dur, now + 70 * ms, 0, now, tick) ==
	      SWIRL_AUDIO_HAND_PLACED);
	/* OBS's position includes the sync offset. */
	CHECK(swirl_audio_place_check(&s, (int64_t)now + 100 * ms, dur, now + 70 * ms, -20 * ms, now, tick) ==
	      SWIRL_AUDIO_DROP_LATE);

	/* SWIRL-103: late audio. Steady: OBS's position anywhere up to the
	 * frame's place (jitter eating the whole lead) changes nothing. */
	swirl_audio_place_reset(&s);
	int64_t c = (int64_t)now + 90 * ms;
	swirl_audio_place_handed(&s, c - dur, dur);
	CHECK(swirl_audio_place_check(&s, c, dur, (uint64_t)c - 89 * ms, 0, now, tick) == SWIRL_AUDIO_HAND);
	swirl_audio_place_handed(&s, c, dur);
	c += dur;
	CHECK(swirl_audio_place_check(&s, c, dur, (uint64_t)c, 0, now, tick) == SWIRL_AUDIO_HAND);
	swirl_audio_place_handed(&s, c, dur);
	c += dur;
	/* OBS underran: its position is past the frame's place. Dropped, a
	 * re-placement starts; the chain stays where OBS has it. */
	CHECK(swirl_audio_place_check(&s, c, dur, (uint64_t)c + 30 * ms, 0, now, tick) == SWIRL_AUDIO_DROP_LATE);
	CHECK(s.why == SWIRL_AUDIO_WHY_LATE && s.late_max_ns == 30 * ms && s.late_run_ns == dur);
	CHECK(strcmp(swirl_audio_why_name(s.why), "late audio") == 0);
	int64_t old_chain = s.chain_ns;
	/* On time again but within 70 ms of the chain: OBS would put it on
	 * the chain, i.e. late; dropped until 75 ms past it. */
	uint64_t pos = (uint64_t)c + 30 * ms;
	t = c + dur;
	int dropped_late = 1;
	while ((v = swirl_audio_place_check(&s, t, dur, pos, 0, now, tick)) != SWIRL_AUDIO_HAND_PLACED) {
		CHECK(v == SWIRL_AUDIO_DROP_LATE || v == SWIRL_AUDIO_DROP_NEAR);
		dropped_late++;
		t += dur;
	}
	CHECK(t - old_chain >= SWIRL_AUDIO_REPLACE_MIN_NS && t >= (int64_t)pos + tick);
	CHECK(s.dropped == (uint32_t)dropped_late && s.late_run_ns == 0);
	swirl_audio_place_handed(&s, t, dur);
	CHECK(s.why == SWIRL_AUDIO_WHY_NONE && s.chain_ns == t + dur);
	/* A later request does not replace a pending one; a late one never
	 * replaces a restart. */
	swirl_audio_place_request(&s, SWIRL_AUDIO_WHY_RESTART);
	swirl_audio_place_request(&s, SWIRL_AUDIO_WHY_LATE);
	CHECK(s.why == SWIRL_AUDIO_WHY_RESTART);
	/* Without a position (OBS cleared the source): late when before now. */
	swirl_audio_place_reset(&s);
	swirl_audio_place_handed(&s, (int64_t)now - 300 * ms, dur);
	CHECK(swirl_audio_place_check(&s, (int64_t)now - 300 * ms + dur, dur, 0, 0, now, tick) ==
	      SWIRL_AUDIO_DROP_LATE);
	CHECK(s.why == SWIRL_AUDIO_WHY_LATE);
	/* The late run adds up, for the caller's re-anchor. */
	for (int i = 0; i < 30; i++)
		swirl_audio_place_check(&s, (int64_t)now - 200 * ms, dur, 0, 0, now, tick);
	CHECK(s.late_run_ns >= SWIRL_AUDIO_LATE_REANCHOR_NS);
}

/* --- Resampling loop (SWIRL-175), simulated ------------------------------
 *
 * Simulated time, no sleeping: AAC frames of 1024 samples at 48 kHz whose
 * stamps run at (1 + drift) s per 48000 samples, plus jitter, steps or
 * jumps. The resampler is modelled ideally: each output sample advances the
 * input read position by 1 / (1 + ratio); a frame's output is every sample
 * whose read position lies before the end of the input fed so far, so the
 * resampler holds less than one sample (at ratio 0 exactly 1024 out per
 * 1024 in). The output timeline is the first stamp + samples output /
 * 48000, as the plugin hands it to OBS. The error of a frame is what the
 * loop sees: its stamp minus what the resampler still holds, minus the
 * timeline. */

#define SIM_RATE 48000.0
#define SIM_FRAME 1024
#define SIM_DUR_NS (SIM_FRAME * 1e9 / SIM_RATE)

struct sim_case {
	const char *name;
	double seconds;
	double drift_ppm;  /* stamps per sample against 1 / 48000 s */
	double jitter_ms;  /* uniform +- per frame */
	double step_at_s;  /* a step in the stamps at this time (0: none) */
	double step_ms;
	double slew_ppm;   /* ...that then slews back at this rate (0: stays) */
	bool exact_us;     /* stamps: whole µs of the exact sample time (the protocol's) */
	double settle_s;   /* statistics from here on */
	/* An ingest silent-fill burst: frames [hole_at, hole_at + hole_n) are
	 * lost and filled, stamped one frame apart before the next real frame,
	 * whose release time is hole_jitter_ms off (0: none). */
	size_t hole_at, hole_n;
	double hole_jitter_ms;
};

struct sim_result {
	double max_err_ms;    /* after settle_s */
	double mean_err_ms;   /* after settle_s */
	double ppm_min, ppm_max, ppm_mean, ppm_stdev; /* after settle_s */
	double ppm_abs_max;   /* whole run */
	double back_within_2ms_s; /* after the step: last time |err| > 2 ms, - step time */
	double tail_ppm_min, tail_ppm_max; /* the last 60 s */
	uint64_t jumps;
	double first_jump_s;
	uint64_t frames, frames_not_1024;
	bool ratio_ever_nonzero;
};

static double sim_jitter(uint64_t *state)
{
	*state = *state * 6364136223846793005ULL + 1442695040888963407ULL;
	return (double)(*state >> 11) / (double)(1ULL << 53) * 2.0 - 1.0;
}

/* The stamp (ns) of frame n. */
static double sim_stamp(const struct sim_case *c, size_t n, uint64_t *seed)
{
	double t = (double)n * SIM_DUR_NS; /* sample time */
	double ts;
	if (c->exact_us)
		ts = floor(1e6 + t / 1000.0) * 1000.0; /* 1 s + whole µs */
	else
		ts = 1e9 + t * (1.0 + c->drift_ppm * 1e-6);
	if (c->jitter_ms > 0)
		ts += sim_jitter(seed) * c->jitter_ms * 1e6;
	double ts_s = t / 1e9;
	if (c->step_at_s > 0 && ts_s >= c->step_at_s) {
		double s = c->step_ms * 1e6;
		if (c->slew_ppm > 0) {
			double back = (ts_s - c->step_at_s) * c->slew_ppm * 1e3; /* ns */
			s = s > 0 ? (back > s ? 0 : s - back) : (back > -s ? 0 : s + back);
		}
		ts += s;
	}
	return ts;
}

static void sim_run(const struct sim_case *c, struct sim_result *r)
{
	memset(r, 0, sizeof *r);
	r->ppm_min = 1e9;
	r->ppm_max = -1e9;
	r->tail_ppm_min = 1e9;
	r->tail_ppm_max = -1e9;
	r->first_jump_s = -1;
	struct swirl_rs_loop l;
	swirl_rs_loop_reset(&l);
	uint64_t seed = 0x5357524c313735ULL; /* "SWRL175" */
	size_t frames = (size_t)(c->seconds * SIM_RATE / SIM_FRAME);
	double fed = 0;      /* input samples fed */
	double pos = 0;      /* input read position of the next output sample */
	double out = 0;      /* output samples */
	double t0 = 0;       /* timeline start (ns) */
	double sum_err = 0, sum_ppm = 0, sum_ppm2 = 0;
	size_t n_stat = 0;
	double last_over_2ms = -1;
	double *stamps = malloc(frames * sizeof *stamps);
	for (size_t n = 0; n < frames; n++)
		stamps[n] = sim_stamp(c, n, &seed);
	if (c->hole_n) {
		/* The ingest's fill: stamped one frame apart before the next real
		 * frame, which carries its own release time (+ jitter). */
		size_t next = c->hole_at + c->hole_n;
		stamps[next] += c->hole_jitter_ms * 1e6;
		for (size_t k = 1; k <= c->hole_n; k++)
			stamps[next - k] = stamps[next] - (double)k * SIM_DUR_NS;
	}
	for (size_t n = 0; n < frames; n++) {
		double ts = stamps[n];
		double now_s = (double)n * SIM_DUR_NS / 1e9;
		if (n == 0)
			t0 = ts;
		double timeline = t0 + out * 1e9 / SIM_RATE;
		double held_ns = (fed - pos) * 1e9 / SIM_RATE;
		int64_t err = (int64_t)llround(ts - held_ns - timeline);
		if (n > 0 && swirl_rs_loop_update(&l, err, (int64_t)SIM_DUR_NS)) {
			r->jumps++;
			if (r->first_jump_s < 0)
				r->first_jump_s = now_s;
			/* The plugin re-places the audio at its stamp: a new timeline. */
			swirl_rs_loop_reset(&l);
			t0 = ts;
			out = 0;
			fed = pos = 0;
		}
		if (l.ppm != 0)
			r->ratio_ever_nonzero = true;
		double ratio = 1.0 + l.ppm * 1e-6;
		fed += SIM_FRAME;
		double produced = 0;
		if (l.ppm == 0 && pos == floor(pos)) {
			produced = fed - pos; /* pass-through */
			pos = fed;
		} else {
			while (pos < fed) {
				pos += 1.0 / ratio;
				produced++;
			}
		}
		out += produced;
		r->frames++;
		if (produced != SIM_FRAME)
			r->frames_not_1024++;
		double ppm_abs = fabs(l.ppm);
		if (ppm_abs > r->ppm_abs_max)
			r->ppm_abs_max = ppm_abs;
		double e_ms = (double)err / 1e6;
		if (fabs(e_ms) > 2.0)
			last_over_2ms = now_s;
		if (now_s >= c->settle_s) {
			if (fabs(e_ms) > r->max_err_ms)
				r->max_err_ms = fabs(e_ms);
			sum_err += e_ms;
			sum_ppm += l.ppm;
			sum_ppm2 += l.ppm * l.ppm;
			n_stat++;
			if (l.ppm < r->ppm_min)
				r->ppm_min = l.ppm;
			if (l.ppm > r->ppm_max)
				r->ppm_max = l.ppm;
		}
		if (now_s >= c->seconds - 60.0) {
			if (l.ppm < r->tail_ppm_min)
				r->tail_ppm_min = l.ppm;
			if (l.ppm > r->tail_ppm_max)
				r->tail_ppm_max = l.ppm;
		}
	}
	free(stamps);
	if (n_stat) {
		r->mean_err_ms = sum_err / (double)n_stat;
		r->ppm_mean = sum_ppm / (double)n_stat;
		double var = sum_ppm2 / (double)n_stat - r->ppm_mean * r->ppm_mean;
		r->ppm_stdev = var > 0 ? sqrt(var) : 0;
	}
	if (c->step_at_s > 0)
		r->back_within_2ms_s = last_over_2ms < c->step_at_s ? 0 : last_over_2ms - c->step_at_s;
	printf("resample %s (%+.0f ppm): %.0f s, from %.0f s: error max %.3f ms mean %+.3f ms, ratio %+.1f..%+.1f mean "
	       "%+.1f stdev %.1f ppm (last 60 s %+.1f..%+.1f); whole run: |ratio| max %.1f ppm, step back within 2 ms "
	       "after %.1f s, jumps %llu, frames not 1024 %llu of %llu\n",
	       c->name, c->drift_ppm, c->seconds, c->settle_s, r->max_err_ms, r->mean_err_ms, r->ppm_min, r->ppm_max,
	       r->ppm_mean, r->ppm_stdev, r->tail_ppm_min, r->tail_ppm_max, r->ppm_abs_max, r->back_within_2ms_s,
	       (unsigned long long)r->jumps,
	       (unsigned long long)r->frames_not_1024, (unsigned long long)r->frames);
}

static void test_resample_loop(void)
{
	struct sim_result r;
	/* Constant drift: steady state within 2 ms, the ratio at the drift
	 * without oscillating (the last 60 s within a few ppm). */
	const double drifts[] = {500.0, -500.0, 300.0, -300.0, 80.0};
	for (size_t i = 0; i < sizeof drifts / sizeof drifts[0]; i++) {
		struct sim_case c = {.name = "drift", .seconds = 600, .drift_ppm = drifts[i], .settle_s = 60};
		sim_run(&c, &r);
		CHECK(r.max_err_ms <= 2.0);
		CHECK(r.jumps == 0);
		CHECK(fabs(r.tail_ppm_min - drifts[i]) <= 5.0 && fabs(r.tail_ppm_max - drifts[i]) <= 5.0);
		CHECK(r.ppm_abs_max <= SWIRL_RS_MAX_PPM);
		/* The start (the drift is there from the first frame, the
		 * integral starts at 0): the transient stays within 3 ms. */
		struct sim_case c0 = c;
		c0.settle_s = 0;
		sim_run(&c0, &r);
		CHECK(r.max_err_ms <= 3.0);
	}
	/* Jitter +-2 ms per frame at 0 ppm: the ratio hardly moves, the mean
	 * error stays at the stamps' mean. The timeline starts at the first
	 * frame's own (jittered) stamp, so the first seconds pull it to the
	 * mean (up to 2 ms at up to ~400 ppm); the wobble counts after that. */
	{
		struct sim_case c = {.name = "jitter +-2 ms", .seconds = 600, .jitter_ms = 2.0, .settle_s = 30};
		sim_run(&c, &r);
		CHECK(r.ppm_min >= -100.0 && r.ppm_max <= 100.0);
		CHECK(r.ppm_stdev <= 30.0);
		CHECK(fabs(r.mean_err_ms) <= 0.5);
		CHECK(r.jumps == 0);
		CHECK(r.ppm_abs_max <= 500.0);
	}
	/* Jitter on a drift. */
	{
		struct sim_case c = {.name = "+500 ppm, jitter +-2 ms", .seconds = 600, .drift_ppm = 500, .jitter_ms = 2.0,
				     .settle_s = 60};
		sim_run(&c, &r);
		CHECK(fabs(r.mean_err_ms) <= 1.0);
		CHECK(r.ppm_min >= 400 && r.ppm_max <= 600);
		CHECK(r.jumps == 0);
	}
	/* A 10 ms step (the phone's audio timestamper: a confirmed overrun
	 * steps it, a phase error is slewed out over ~2 s at up to 5000 ppm,
	 * architecture §3.4), staying, or slewing back at 5000 ppm: absorbed without a
	 * re-placement, back within 2 ms in at most 15 s, never past the ratio
	 * limit. Both directions, also on a drift. */
	const double steps[] = {10.0, -10.0};
	const double slews[] = {0.0, 5000.0};
	for (size_t i = 0; i < 2; i++) {
		for (size_t k = 0; k < 2; k++) {
			for (size_t d = 0; d < 2; d++) {
				struct sim_case c = {.name = slews[k] > 0 ? "10 ms step, slewing back" : "10 ms step",
						     .seconds = 300,
						     .drift_ppm = d == 0 ? 0.0 : 300.0,
						     .step_at_s = 60,
						     .step_ms = steps[i],
						     .slew_ppm = slews[k],
						     .settle_s = 90};
				sim_run(&c, &r);
				CHECK(r.jumps == 0);
				CHECK(r.back_within_2ms_s <= 15.0);
				CHECK(r.ppm_abs_max < SWIRL_RS_MAX_PPM);
				CHECK(r.max_err_ms <= 2.0);
			}
		}
	}
	/* Harder than the phone: a 10 ms step slewing back at only 500 ppm
	 * (20 s of ramp, then a stop): no re-placement, within 3 ms after
	 * 15 s, within 2 ms after 30 s. */
	{
		struct sim_case c = {.name = "10 ms step, slewing back at 500 ppm", .seconds = 300, .step_at_s = 60,
				     .step_ms = 10, .slew_ppm = 500, .settle_s = 75};
		sim_run(&c, &r);
		CHECK(r.jumps == 0);
		CHECK(r.max_err_ms <= 3.5);
		CHECK(r.back_within_2ms_s <= 30.0);
		CHECK(r.ppm_abs_max < SWIRL_RS_MAX_PPM);
	}
	/* Sample-continuous stamps in whole µs (SRT feeds, the ingest's
	 * `continuous` mode): the ratio stays exactly 0 and every frame passes
	 * as 1024 samples; the error is the µs rounding. */
	{
		struct sim_case c = {.name = "exact stamps", .seconds = 600, .exact_us = true, .settle_s = 0};
		sim_run(&c, &r);
		CHECK(!r.ratio_ever_nonzero);
		CHECK(r.frames_not_1024 == 0);
		CHECK(r.max_err_ms <= 0.001);
		CHECK(r.jumps == 0);
	}
	/* A jump of 60 ms either way: not followed, re-placed after the guard
	 * (12 frames). 40 ms: absorbed (inside the threshold). */
	const double jumps[] = {60.0, -60.0, 200.0};
	for (size_t i = 0; i < sizeof jumps / sizeof jumps[0]; i++) {
		struct sim_case c = {.name = "jump", .seconds = 120, .drift_ppm = 200, .step_at_s = 60,
				     .step_ms = jumps[i], .settle_s = 61};
		sim_run(&c, &r);
		CHECK(r.jumps == 1);
		CHECK(r.first_jump_s >= 60.0 + 0.24 && r.first_jump_s <= 60.0 + 0.3);
		/* While the guard runs, only the drift estimate (~200 ppm). */
		CHECK(r.ppm_abs_max <= 300.0);
		CHECK(r.max_err_ms <= 2.0);
	}
	{
		struct sim_case c = {.name = "40 ms step", .seconds = 120, .step_at_s = 30, .step_ms = 40, .settle_s = 80};
		sim_run(&c, &r);
		CHECK(r.jumps == 0);
		CHECK(r.max_err_ms <= 2.0);
		CHECK(r.ppm_abs_max <= SWIRL_RS_MAX_PPM);
	}
	/* An ingest silent-fill burst: 10 frames lost, filled and stamped one
	 * frame apart before the next real frame, released 8 ms off: no jump,
	 * the error stays within the release offset. */
	{
		struct sim_case c = {.name = "silent fill", .seconds = 120, .drift_ppm = 80, .settle_s = 60,
				     .hole_at = 3000, .hole_n = 10, .hole_jitter_ms = 8.0};
		sim_run(&c, &r);
		CHECK(r.jumps == 0);
		CHECK(r.max_err_ms <= 9.0);
	}
	/* Single outliers past the threshold (shorter than the guard) are not
	 * followed and do not re-place. */
	{
		struct swirl_rs_loop l;
		swirl_rs_loop_reset(&l);
		for (int i = 0; i < 100; i++)
			CHECK(!swirl_rs_loop_update(&l, 0, (int64_t)SIM_DUR_NS));
		for (int i = 0; i < 11; i++)
			CHECK(!swirl_rs_loop_update(&l, 80000000, (int64_t)SIM_DUR_NS));
		CHECK(l.ppm == 0.0 && l.integ_ppm == 0.0);
		CHECK(!swirl_rs_loop_update(&l, 0, (int64_t)SIM_DUR_NS));
		CHECK(l.over_ns == 0 && l.ppm == 0.0);
		for (int i = 0; i < 11; i++)
			CHECK(!swirl_rs_loop_update(&l, -80000000, (int64_t)SIM_DUR_NS));
		CHECK(swirl_rs_loop_update(&l, -80000000, (int64_t)SIM_DUR_NS));
	}
	CHECK(strcmp(swirl_audio_why_name(SWIRL_AUDIO_WHY_TS_JUMP), "timestamp jump") == 0);
}

/* --- Presentation clock slew (SWIRL-102), simulated time ------------------
 *
 * A feed of 30 fps video and 48 kHz audio (1024-sample frames), stamped on
 * the ingest's clock (whole µs), which runs `drift_ppm` fast against OBS's
 * clock: a frame released at ingest time ts reaches the plugin at OBS time
 * (ts - ts0) / (1 + drift) + 20 ms (+ jitter, + a burst of extra delay).
 * Like the plugin: every frame is observed when it arrives (push), then
 * mapped (mapped = ts * 1000 + anchor offset + correction), with the
 * clock-jump rule of map_ts re-anchoring; the audio goes through the
 * resampler loop with the rate fed forward (an ideal resampler: output
 * samples = input * (1 + ratio)). Slack = mapped - arrival; it starts at
 * the margin (80 ms). */

struct slew_case {
	const char *name;
	double seconds;
	double drift_ppm;                     /* the ingest clock fast against OBS's */
	double jitter_ms;                     /* uniform +- per frame on the arrival */
	double burst_at_s, burst_s, burst_ms; /* extra arrival delay */
	double step_at_s, step_ms;            /* a lasting change of the arrival delay */
	double jump_at_s, jump_ms;            /* the ingest clock jumps (stamps only) */
	double settle_s;                      /* slack statistics from here on */
};

struct slew_result {
	double slack_dev_max_ms; /* |slack - margin| after settle_s (no jitter, outside a burst) */
	double slack_off_last_s; /* the last time |slack - margin| > 2 ms (no jitter, outside a burst) */
	double corr_abs_max_ms;  /* |correction| until a re-anchor */
	double corr_end_ms;
	double rate_end, rate_tail_min, rate_tail_max; /* ppm; tail: the last 10 min (or half the run) */
	double rate_abs_max;
	double rate_step_max;    /* largest rate change between two frames (ppm) */
	double kink_max_us;      /* largest correction change beyond the previous rate's */
	double audio_err_max_ms; /* resampler loop error after settle_s */
	double audio_ppm_end;
	uint64_t reanchors;
	uint64_t buckets, rejected, rebases;
};

#define SLEW_T0_NS 5000000000ULL
#define SLEW_TS0_US 1000000ULL
#define SLEW_DELAY_NS 20000000.0

static struct swirl_slew g_slew; /* large (its fit scratch): not on the stack */

static void slew_run(const struct slew_case *c, struct slew_result *r)
{
	memset(r, 0, sizeof *r);
	struct swirl_slew *s = &g_slew;
	memset(s, 0, sizeof *s);
	uint64_t seed = 0x5357524c313032ULL; /* "SWRL102" */
	const double k = 1.0 + c->drift_ppm * 1e-6;
	const double vstep = 1e6 / 30.0, astep = 1024.0 * 1e6 / 48000.0; /* µs of the ingest clock */
	size_t vi = 0, ai = 0;
	bool anchored = false;
	int64_t off0 = 0;
	struct swirl_rs_loop l;
	swirl_rs_loop_reset(&l);
	bool audio_started = false;
	double a_t0 = 0, a_out = 0, fed = 0;
	double prev_corr = 0, prev_rate = 0, prev_x = 0;
	bool have_prev = false;
	double tail_from = c->seconds > 1200 ? c->seconds - 600 : c->seconds / 2;
	r->rate_tail_min = 1e9;
	r->rate_tail_max = -1e9;
	for (;;) {
		double tv = (double)vi * vstep, ta = (double)ai * astep;
		bool audio = ta < tv;
		double t_ing = audio ? ta : tv; /* µs since the start, ingest clock */
		if (t_ing / 1e6 > c->seconds)
			break;
		if (audio)
			ai++;
		else
			vi++;
		double t_s = t_ing / 1e6 / k; /* OBS time since the start */
		double ts_d = (double)SLEW_TS0_US + t_ing;
		if (c->jump_at_s > 0 && t_s >= c->jump_at_s)
			ts_d += c->jump_ms * 1000.0;
		uint64_t ts = (uint64_t)llround(ts_d);
		double delay = SLEW_DELAY_NS;
		if (c->jitter_ms > 0)
			delay += sim_jitter(&seed) * c->jitter_ms * 1e6;
		bool in_burst = c->burst_s > 0 && t_s >= c->burst_at_s && t_s < c->burst_at_s + c->burst_s;
		if (in_burst)
			delay += c->burst_ms * 1e6;
		if (c->step_at_s > 0 && t_s >= c->step_at_s)
			delay += c->step_ms * 1e6;
		uint64_t arrival = SLEW_T0_NS + (uint64_t)llround(t_s * 1e9 + delay);

		/* Push: observed. */
		swirl_slew_observe(s, ts, arrival);
		/* Decode thread: mapped (anchoring on the first frame). */
		if (!anchored) {
			off0 = (int64_t)arrival + SWIRL_PRESENT_MARGIN_NS - (int64_t)(ts * 1000ULL);
			swirl_slew_start(s, ts, arrival, false);
			anchored = true;
		}
		int64_t corr = swirl_slew_correction(s, ts);
		int64_t mapped = (int64_t)(ts * 1000ULL) + off0 + corr;
		if (swirl_present_clock_jump(mapped - (int64_t)arrival)) {
			off0 = (int64_t)arrival + SWIRL_PRESENT_MARGIN_NS - (int64_t)(ts * 1000ULL);
			swirl_slew_start(s, ts, arrival, true);
			r->reanchors++;
			have_prev = false;
			audio_started = false;
			corr = swirl_slew_correction(s, ts);
			mapped = (int64_t)(ts * 1000ULL) + off0 + corr;
		}
		double rate = swirl_slew_rate(s);
		double x = (double)(int64_t)(ts - s->ts0_us) / 1e6;
		if (have_prev && x > prev_x) {
			double kink = fabs(((double)corr - prev_corr) - prev_rate * 1000.0 * (x - prev_x)) / 1000.0;
			if (kink > r->kink_max_us)
				r->kink_max_us = kink;
			if (fabs(rate - prev_rate) > r->rate_step_max)
				r->rate_step_max = fabs(rate - prev_rate);
		}
		have_prev = true;
		prev_corr = (double)corr;
		prev_rate = rate;
		prev_x = x;
		double slack_ms = (double)(mapped - (int64_t)arrival) / 1e6;
		double dev = fabs(slack_ms - (double)SWIRL_PRESENT_MARGIN_NS / 1e6);
		if (c->jitter_ms == 0 && !in_burst && dev > 2.0)
			r->slack_off_last_s = t_s;
		if (t_s >= c->settle_s && c->jitter_ms == 0 && !in_burst) {
			if (dev > r->slack_dev_max_ms)
				r->slack_dev_max_ms = dev;
		}
		double corr_ms = (double)corr / 1e6;
		if (r->reanchors == 0 && fabs(corr_ms) > r->corr_abs_max_ms)
			r->corr_abs_max_ms = fabs(corr_ms);
		r->corr_end_ms = corr_ms;
		if (fabs(rate) > r->rate_abs_max)
			r->rate_abs_max = fabs(rate);
		if (t_s >= tail_from) {
			if (rate < r->rate_tail_min)
				r->rate_tail_min = rate;
			if (rate > r->rate_tail_max)
				r->rate_tail_max = rate;
		}
		r->rate_end = rate;

		if (audio) {
			/* The audio's stamp is the mapped time; the resampler gets the
			 * presentation rate fed forward (swirl-decode.c output_audio). */
			if (!audio_started) {
				audio_started = true;
				swirl_rs_loop_reset(&l);
				l.integ_ppm = rate;
				fed = rate;
				a_t0 = (double)mapped;
				a_out = 1024.0;
			} else {
				if (rate != fed) {
					swirl_rs_loop_add_drift(&l, rate - fed);
					fed = rate;
				}
				double timeline = a_t0 + a_out * 1e9 / 48000.0;
				int64_t err = (int64_t)llround((double)mapped - timeline);
				swirl_rs_loop_update(&l, err, (int64_t)(1024.0 * 1e9 / 48000.0));
				a_out += 1024.0 * (1.0 + l.ppm * 1e-6);
				if (t_s >= c->settle_s && fabs((double)err) / 1e6 > r->audio_err_max_ms)
					r->audio_err_max_ms = fabs((double)err) / 1e6;
				r->audio_ppm_end = l.ppm;
			}
		}
	}
	r->buckets = s->buckets;
	r->rejected = s->rejected;
	r->rebases = s->rebases;
	printf("slew %s: %+.0f ppm, %.0f s: slack off the margin max %.3f ms (after %.0f s; > 2 ms last at %.1f s), correction max %.3f ms "
	       "(end %+.3f ms), rate end %+.2f ppm (tail %+.2f..%+.2f), |rate| max %.1f, rate step max %.2f ppm, "
	       "kink max %.3f us; audio error max %.4f ms, ratio end %+.2f ppm; re-anchors %llu, buckets %llu, "
	       "rejected %llu, rebases %llu\n",
	       c->name, c->drift_ppm, c->seconds, r->slack_dev_max_ms, c->settle_s, r->slack_off_last_s, r->corr_abs_max_ms, r->corr_end_ms,
	       r->rate_end, r->rate_tail_min, r->rate_tail_max, r->rate_abs_max, r->rate_step_max, r->kink_max_us,
	       r->audio_err_max_ms, r->audio_ppm_end, (unsigned long long)r->reanchors, (unsigned long long)r->buckets,
	       (unsigned long long)r->rejected, (unsigned long long)r->rebases);
}

/* The rate the correction must reach: dr/dts for r = arrival - ts. */
static double slew_expected(double drift_ppm)
{
	return (1.0 / (1.0 + drift_ppm * 1e-6) - 1.0) * 1e6;
}

static void check_slew_common(const struct slew_result *r)
{
	CHECK(r->rate_abs_max <= SWIRL_SLEW_MAX_PPM);
	/* No step: the correction is continuous (whole-ns rounding only), the
	 * rate moves by at most the acceleration per bucket. */
	CHECK(r->kink_max_us <= 1.0);
	CHECK(r->rate_step_max <= SWIRL_SLEW_ACCEL_PPM_S * 2.0 * (double)SWIRL_SLEW_BUCKET_NS / 1e9 + 1e-9);
	/* The resampler, fed the rate, stays on its stamps. */
	CHECK(r->audio_err_max_ms <= 0.1);
}

static void test_clock_slew(void)
{
	struct slew_result r;
	/* Drift both ways and beyond the test PC's, 30 min: slack within 2 ms
	 * of the margin after the first minute, the rate at the drift. */
	const double drifts[] = {49.0, -49.0, 200.0};
	for (size_t i = 0; i < sizeof drifts / sizeof drifts[0]; i++) {
		struct slew_case c = {.name = "drift", .seconds = 1800, .drift_ppm = drifts[i], .settle_s = 60};
		slew_run(&c, &r);
		double want = slew_expected(drifts[i]);
		CHECK(r.slack_dev_max_ms <= 2.0);
		CHECK(r.slack_off_last_s <= 60.0);
		CHECK(fabs(r.rate_tail_min - want) <= 3.0 && fabs(r.rate_tail_max - want) <= 3.0);
		CHECK(r.reanchors == 0 && r.rejected == 0);
		/* About drift * 30 min. */
		CHECK(fabs(r.corr_end_ms - want * 1e-6 * 1800.0 * 1e3) <= 2.0);
		check_slew_common(&r);
		CHECK(fabs(r.audio_ppm_end - want) <= 3.0);
	}
	/* Exact clocks: nothing moves (whole-µs stamps only). */
	{
		struct slew_case c = {.name = "exact", .seconds = 600, .settle_s = 0};
		slew_run(&c, &r);
		CHECK(r.corr_abs_max_ms <= 0.01);
		CHECK(r.slack_dev_max_ms <= 0.01);
		check_slew_common(&r);
	}
	/* Arrival jitter +-2 ms per frame at 0 ppm: the correction stays within
	 * 1 ms (the bucket minima hardly move). */
	{
		struct slew_case c = {.name = "jitter +-2 ms", .seconds = 1800, .jitter_ms = 2.0, .settle_s = 60};
		slew_run(&c, &r);
		CHECK(r.corr_abs_max_ms <= 1.0);
		CHECK(r.reanchors == 0);
		check_slew_common(&r);
	}
	/* Congestion: 5 s of +150 ms extra delay at 0 ppm: not drift, not
	 * followed (the correction stays within 1 ms); the same on a jittered
	 * arrival, and on a drift (which is still followed through it). */
	{
		struct slew_case c = {.name = "burst +150 ms for 5 s", .seconds = 600, .burst_at_s = 120, .burst_s = 5,
				      .burst_ms = 150, .settle_s = 60};
		slew_run(&c, &r);
		CHECK(r.corr_abs_max_ms <= 1.0);
		CHECK(r.slack_dev_max_ms <= 1.0);
		CHECK(r.rejected >= 4 && r.rejected <= 6 && r.rebases == 0); /* the buckets the burst covers */
		CHECK(r.reanchors == 0);
		check_slew_common(&r);
		c.jitter_ms = 2.0;
		c.name = "burst +150 ms for 5 s, jitter +-2 ms";
		slew_run(&c, &r);
		CHECK(r.corr_abs_max_ms <= 1.0);
		CHECK(r.rebases == 0);
		c.jitter_ms = 0;
		c.drift_ppm = 49;
		c.name = "burst +150 ms for 5 s";
		slew_run(&c, &r);
		CHECK(r.slack_dev_max_ms <= 2.0);
		CHECK(r.rebases == 0);
		check_slew_common(&r);
	}
	/* A lasting +20 ms change of the delay (a slower path the receiver
	 * follows, or a step it could not): held for SWIRL_SLEW_REBASE_BUCKETS,
	 * then followed without a step: the slack back at the margin within
	 * 2 ms about 2 min after it (30 s held, 10 s to the first fit, ~80 s
	 * slewing at up to ~370 ppm). */
	{
		struct slew_case c = {.name = "lasting +20 ms", .seconds = 600, .step_at_s = 120, .step_ms = 20,
				      .settle_s = 250};
		slew_run(&c, &r);
		CHECK(r.rebases == 1);
		CHECK(r.slack_off_last_s <= 250.0);
		CHECK(r.slack_dev_max_ms <= 2.0);
		CHECK(fabs(r.corr_end_ms - 20.0) <= 1.0);
		check_slew_common(&r);
	}
	/* A real clock jump (the ingest clock 1.5 s ahead or back): the jump
	 * rule re-anchors once; the slew restarts there with the rate it had,
	 * so the slack stays flat through it. */
	{
		struct slew_case c = {.name = "clock jump +1.5 s", .seconds = 1200, .drift_ppm = 49, .jump_at_s = 600,
				      .jump_ms = 1500, .settle_s = 60};
		slew_run(&c, &r);
		CHECK(r.reanchors == 1);
		CHECK(r.slack_dev_max_ms <= 2.0);
		CHECK(fabs(r.rate_end - slew_expected(49)) <= 3.0);
		check_slew_common(&r);
		c.jump_ms = -1500;
		c.name = "clock jump -1.5 s";
		slew_run(&c, &r);
		CHECK(r.reanchors == 1);
		CHECK(r.slack_dev_max_ms <= 2.0);
		check_slew_common(&r);
	}
	/* The jump rule itself (map_ts). */
	CHECK(!swirl_present_clock_jump(SWIRL_PRESENT_MARGIN_NS));
	CHECK(!swirl_present_clock_jump(SWIRL_PRESENT_MARGIN_NS + SWIRL_REANCHOR_WINDOW_NS));
	CHECK(swirl_present_clock_jump(SWIRL_PRESENT_MARGIN_NS + SWIRL_REANCHOR_WINDOW_NS + 1));
	CHECK(!swirl_present_clock_jump(-SWIRL_REANCHOR_WINDOW_NS));
	CHECK(swirl_present_clock_jump(-SWIRL_REANCHOR_WINDOW_NS - 1));
	/* Stopped: no correction; a re-anchor carries the rate only on request. */
	{
		struct swirl_slew *s = &g_slew;
		swirl_slew_stop(s);
		CHECK(swirl_slew_correction(s, 123456789) == 0 && swirl_slew_rate(s) == 0.0);
		swirl_slew_observe(s, 1000000, 5000000000ULL); /* ignored */
		CHECK(s->buckets == 0 && !s->b_open);
		swirl_slew_start(s, 1000000, 5000000000ULL, false);
		s->rate_ppm = -40.0;
		swirl_slew_start(s, 1000000, 5000000000ULL, true);
		CHECK(swirl_slew_rate(s) == -40.0 && swirl_slew_correction(s, 1000000) == 0);
		CHECK(swirl_slew_correction(s, 2000000) == -40000); /* 1 s at -40 ppm */
		swirl_slew_start(s, 1000000, 5000000000ULL, false);
		CHECK(swirl_slew_rate(s) == 0.0);
	}
	/* The resampler loop's feed-forward. */
	{
		struct swirl_rs_loop l;
		swirl_rs_loop_reset(&l);
		swirl_rs_loop_add_drift(&l, -48.5);
		CHECK(l.integ_ppm == -48.5 && l.ppm == -48.5);
		swirl_rs_loop_add_drift(&l, -5000.0);
		CHECK(l.integ_ppm == -SWIRL_RS_MAX_PPM);
	}
}

int main(void)
{
	test_codec_detection();
	test_formats();
	test_color();
	test_latency();
	test_audio_place();
	test_resample_loop();
	test_clock_slew();
	if (failures) {
		fprintf(stderr, "swirl-media-test: %d failure(s)\n", failures);
		return 1;
	}
	printf("swirl-media-test: ok\n");
	return 0;
}
