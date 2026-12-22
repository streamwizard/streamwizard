/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Pipeline test for src/swirl-decode.c (SWIRL-27): feeds the repository's
 * A/V fixture (crates/ingest/tests/fixtures: H.264 Annex B 320x240 30 fps,
 * keyframe every 1 s, SPS/PPS before every keyframe; AAC-LC 48 kHz stereo
 * in ADTS) through a pipeline, frame by frame as the protocol carries it
 * (§4.4), in real time, and checks what reaches OBS, including A/V sync:
 * every picture must be shown on the OBS tick where the audio of its
 * capture time is placed, and the end-to-end latency (SWIRL-101) of every
 * picture with a capture age. The OBS functions the pipeline calls for output
 * and timing are defined here (obs_source_output_video/_audio, a 30 fps
 * tick grid with an arbitrary phase, the async flags), so libobs' own are
 * not called; everything else (blog, bmem, os_gettime_ns,
 * video_format_get_parameters_for_format) is the real libobs. The audio
 * stubs (obs_source_output_audio, obs_source_set_async_decoupled,
 * obs_source_get_audio_timestamp) drive a model of OBS's audio path
 * (tests/obs_audio_model.c, SWIRL-184/103), which says where each audio
 * frame was really mixed.
 *
 *   swirl-decode-test <fixture dir> [--audio]   (--audio: only the audio placement tests)
 *   swirl-decode-test <fixture dir> --sources   (only SWIRL-190: two sources on one clock, decode backlog)
 *   swirl-decode-test <fixture dir> --hold      (only the hold of a stopped feed, SWIRL-306 included)
 *   swirl-decode-test <fixture dir> --bframes   (only SWIRL-174: B-frames in decode order)
 *   swirl-decode-test <fixture dir> --hw        (only SWIRL-439: Hardware/Auto decoding, NVDEC with a GPU)
 *   swirl-decode-test <fixture dir> --rate <fps> <jitter us> <seconds> [anchor ms past a tick]
 *   swirl-decode-test <fixture dir> --slack <start ms> <end ms> <seconds>
 *   swirl-decode-test <fixture dir> --present <start ms> <end ms> <ms per s> [step ms]
 *   swirl-decode-test <fixture dir> --drift | --drift-bursts | --drift-off <ppm> <seconds>
 *   swirl-decode-test <fixture dir> --clock | --clock-off <ppm> <seconds>
 *   swirl-decode-test <fixture dir> --trace <dir>
 *
 * --trace (SWIRL-194 part B): the plugin's frame timing trace, written
 * into a new directory under <dir> and checked (test_trace); not part of
 * the default suite (ctest runs it as swirl-decode-trace-test).
 *
 * --clock (SWIRL-102): one run with the ingest clock <ppm> fast against
 * OBS's, checked (the default suite runs +200 ppm for 80 s);
 * --clock-off the same with SWL_PLUGIN_CLOCK_SLEW=0, printed only.
 *
 * Run by ctest in the Docker build (plugins/obs/docker/Dockerfile).
 * The --rate form is one uneven-camera run without checks (SWIRL-101
 * reproduction, e.g. 30.014 500 150): it prints the A/V error
 * distribution, collisions and repeats. The --slack form is one
 * high-slack run without checks (SWIRL-177, e.g. 80 700 60): it prints
 * the A/V error, early/held pictures and the audio delay. The --present
 * form is one checked run of the presentation delay fault (SWIRL-177,
 * fault_present_delay_ms), ramped from start to end at <ms per s> in
 * steps of [step ms] (default: one step per second), e.g. 0 600 2 as the
 * OBS run does; up to 2.5 ms/s the audio must follow without a
 * re-placement.
 */

#define _DEFAULT_SOURCE

#include "obs_audio_model.h"
#include "swirl-decode.h"
#include "swirl-media.h"
#include "swirl-resample.h"
#include "swirl-thread.h"
#include "swirl-trace.h"
#include "swirl_core.h"

#include <libavcodec/avcodec.h>
#include <libavutil/hwcontext.h>
#include <libavutil/samplefmt.h>
#include <util/base.h>
#include <util/platform.h>

#include <math.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static int failures;

#define CHECK(cond)                                                                      \
	do {                                                                             \
		if (!(cond)) {                                                           \
			fprintf(stderr, "%s:%d: FAIL: %s\n", __FILE__, __LINE__, #cond); \
			failures++;                                                      \
		}                                                                        \
	} while (0)

/* --- OBS output stubs ----------------------------------------------------- */

#define MAX_TS 32768
static swirl_mutex g_out_lock = SWIRL_MUTEX_INIT;
static uint64_t g_video_ts[MAX_TS];
static uint64_t g_video_at[MAX_TS]; /* os time it reached OBS */
static size_t g_video_n;
static uint64_t g_audio_ts[MAX_TS];
static uint64_t g_audio_at[MAX_TS]; /* os time it reached OBS */
static size_t g_audio_n;
static size_t g_video_null;
static int g_video_format = -1, g_width, g_height;
static int g_audio_format = -1, g_speakers, g_rate;
static uint64_t g_audio_frames_bad;
static atomic_bool g_stall;
static atomic_int g_stall_once_ms; /* SWIRL-103: the next picture handover stalls this long */
static atomic_int g_keyframe_requests;

/* SWIRL-190: a second OBS source (fake_source_b) for the tests with two
 * pipelines on one clock. Its outputs go here and to audio model 1; the
 * globals above (and audio model 0) stay those of every other source. */
static int g_dummy_a, g_dummy_b;
static uint64_t g_b_video_ts[MAX_TS];
static uint64_t g_b_video_at[MAX_TS];
static size_t g_b_video_n;
static uint64_t g_b_audio_ts[MAX_TS];
static size_t g_b_audio_n;
static atomic_int g_decoupled_by[2]; /* decoupled resets per source (0: not B) */

static obs_source_t *fake_source(void)
{
	return (obs_source_t *)&g_dummy_a;
}

static obs_source_t *fake_source_b(void)
{
	return (obs_source_t *)&g_dummy_b;
}

static int src_index(const obs_source_t *source)
{
	return source == (const obs_source_t *)&g_dummy_b ? 1 : 0;
}

void obs_source_output_video(obs_source_t *source, const struct obs_source_frame *frame)
{
	if (src_index(source) == 1) {
		swirl_mutex_lock(&g_out_lock);
		if (frame) {
			if (g_b_video_n < MAX_TS) {
				g_b_video_ts[g_b_video_n] = frame->timestamp;
				g_b_video_at[g_b_video_n] = os_gettime_ns();
			}
			g_b_video_n++;
		}
		swirl_mutex_unlock(&g_out_lock);
		return;
	}
	while (atomic_load(&g_stall))
		usleep(1000);
	int stall_ms = atomic_exchange(&g_stall_once_ms, 0);
	if (stall_ms > 0)
		usleep((useconds_t)stall_ms * 1000);
	swirl_mutex_lock(&g_out_lock);
	if (!frame) {
		g_video_null++;
	} else {
		if (g_video_n < MAX_TS) {
			g_video_ts[g_video_n] = frame->timestamp;
			g_video_at[g_video_n] = os_gettime_ns();
		}
		g_video_n++;
		g_video_format = frame->format;
		g_width = (int)frame->width;
		g_height = (int)frame->height;
	}
	swirl_mutex_unlock(&g_out_lock);
}

void obs_source_output_audio(obs_source_t *source, const struct obs_source_audio *audio)
{
	if (src_index(source) == 1) {
		swirl_mutex_lock(&g_out_lock);
		if (g_b_audio_n < MAX_TS)
			g_b_audio_ts[g_b_audio_n] = audio->timestamp;
		g_b_audio_n++;
		swirl_mutex_unlock(&g_out_lock);
		oam_output_at(1, audio->timestamp, audio->frames, os_gettime_ns());
		return;
	}
	swirl_mutex_lock(&g_out_lock);
	if (g_audio_n < MAX_TS) {
		g_audio_ts[g_audio_n] = audio->timestamp;
		g_audio_at[g_audio_n] = os_gettime_ns();
	}
	g_audio_n++;
	g_audio_format = audio->format;
	g_speakers = audio->speakers;
	g_rate = (int)audio->samples_per_sec;
	if (audio->frames != 1024 || !audio->data[0] || !audio->data[1])
		g_audio_frames_bad++;
	swirl_mutex_unlock(&g_out_lock);
	oam_output(audio->timestamp, audio->frames, os_gettime_ns());
}

uint64_t obs_source_get_audio_timestamp(const obs_source_t *source)
{
	return oam_audio_ts_at(src_index(source), os_gettime_ns());
}

int64_t obs_source_get_sync_offset(const obs_source_t *source)
{
	(void)source;
	return 0;
}

/* OBS's render tick grid: 30 fps with a phase no source knows. */
#define TICK_NS 33333333ULL
static const uint64_t g_tick_phase_ns = 11000000ULL;
static atomic_int g_decoupled_resets;

uint64_t obs_get_video_frame_time(void)
{
	uint64_t now = os_gettime_ns();
	return (now - g_tick_phase_ns) / TICK_NS * TICK_NS + g_tick_phase_ns;
}

bool obs_get_video_info(struct obs_video_info *ovi)
{
	memset(ovi, 0, sizeof *ovi);
	ovi->fps_num = 30;
	ovi->fps_den = 1;
	return true;
}

/* OBS's audio at 48 kHz (the pipeline's mix tick). Without it libobs'
 * own reads its core, which no test starts (libobs 30.0.2, Ubuntu's,
 * crashes there; later versions return false). */
bool obs_get_audio_info(struct obs_audio_info *oai)
{
	memset(oai, 0, sizeof *oai);
	oai->samples_per_sec = 48000;
	oai->speakers = SPEAKERS_STEREO;
	return true;
}

void obs_source_set_async_decoupled(obs_source_t *source, bool decouple)
{
	if (decouple) {
		int i = src_index(source);
		if (i == 0)
			atomic_fetch_add(&g_decoupled_resets, 1);
		atomic_fetch_add(&g_decoupled_by[i], 1);
		oam_decouple_at(i, os_gettime_ns());
	}
}

void obs_source_set_async_unbuffered(obs_source_t *source, bool unbuffered)
{
	(void)source;
	(void)unbuffered;
}

/* The tick an unbuffered async frame handed over at `at` is shown on. */
static uint64_t display_tick(uint64_t at)
{
	return (at - g_tick_phase_ns) / TICK_NS * TICK_NS + g_tick_phase_ns + TICK_NS;
}

static uint64_t tsv(size_t i)
{
	return 1000000ULL + i * 1000000ULL / 30;
}

static uint64_t tsa(size_t n)
{
	return 1000000ULL + n * 1024ULL * 1000000ULL / 48000ULL;
}

/* The OBS audio model's mix ticks run this far off the start (any phase). */
#define MIX_PHASE_NS 7000000LL

static void reset_outputs(void)
{
	swirl_mutex_lock(&g_out_lock);
	g_video_n = g_audio_n = g_video_null = 0;
	g_audio_frames_bad = 0;
	swirl_mutex_unlock(&g_out_lock);
	/* A fresh OBS source for the audio model. */
	oam_reset(os_gettime_ns(), MIX_PHASE_NS);
}

static void on_keyframe(void *user)
{
	(void)user;
	atomic_fetch_add(&g_keyframe_requests, 1);
}

/* --- fixture -> protocol frames ------------------------------------------- */

enum { MAX_FRAMES = 1024 };
struct frame {
	int type;
	uint64_t ts;
	const uint8_t *data;
	size_t len;
	uint8_t *owned;
	size_t idx;
};
static struct frame g_frames[MAX_FRAMES];
static size_t g_nframes;
static size_t g_nvideo, g_naudio, g_nkey;

static uint8_t *read_file(const char *path, size_t *len)
{
	FILE *f = fopen(path, "rb");
	if (!f) {
		fprintf(stderr, "cannot open %s\n", path);
		exit(2);
	}
	fseek(f, 0, SEEK_END);
	long n = ftell(f);
	fseek(f, 0, SEEK_SET);
	uint8_t *buf = malloc((size_t)n);
	if (fread(buf, 1, (size_t)n, f) != (size_t)n)
		exit(2);
	fclose(f);
	*len = (size_t)n;
	return buf;
}

static void add_frame(int type, uint64_t ts, const uint8_t *data, size_t len, uint8_t *owned)
{
	if (g_nframes == MAX_FRAMES)
		exit(2);
	g_frames[g_nframes] = (struct frame){type, ts, data, len, owned, g_nframes};
	g_nframes++;
}

/* Start of the next start code at or after i (or len). */
static size_t next_start(const uint8_t *b, size_t len, size_t i)
{
	for (; i + 3 <= len; i++) {
		if (b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1)
			return (i > 0 && b[i - 1] == 0) ? i - 1 : i;
	}
	return len;
}

static size_t sc_len(const uint8_t *b)
{
	return b[2] == 1 ? 3 : 4;
}

/* Video: SPS+PPS -> VIDEO_CONFIG, slice (+ preceding SEI) -> one AU. */
static void load_video(const uint8_t *h264, size_t len, size_t *nvideo)
{
	size_t i = next_start(h264, len, 0);
	size_t cfg_start = SIZE_MAX, cfg_end = 0, au_start = SIZE_MAX;
	size_t frame = 0;
	while (i < len) {
		size_t j = next_start(h264, len, i + 3);
		int type = h264[i + sc_len(h264 + i)] & 0x1f;
		if (type == 7 || type == 8) {
			if (cfg_start == SIZE_MAX)
				cfg_start = i;
			cfg_end = j;
		} else if (type == 6 || type == 9) {
			if (au_start == SIZE_MAX)
				au_start = i;
		} else if (type == 1 || type == 5) {
			uint64_t ts = 1000000ULL + frame * 1000000ULL / 30;
			if (type == 5) {
				if (cfg_start == SIZE_MAX)
					exit(3);
				add_frame(SWIRL_FRAME_VIDEO_CONFIG, ts, h264 + cfg_start, cfg_end - cfg_start, NULL);
				g_nkey++;
			}
			size_t s = au_start == SIZE_MAX ? i : au_start;
			add_frame(type == 5 ? SWIRL_FRAME_VIDEO_KEY : SWIRL_FRAME_VIDEO_DELTA, ts, h264 + s, j - s, NULL);
			frame++;
			cfg_start = au_start = SIZE_MAX;
		}
		i = j;
	}
	*nvideo = frame;
}

/* Audio: ADTS -> AUDIO_CONFIG (once) + raw AUs. */
static void load_audio(const uint8_t *adts, size_t len, size_t *naudio)
{
	size_t i = 0, n = 0;
	while (i + 7 <= len) {
		const uint8_t *h = adts + i;
		if (h[0] != 0xff || (h[1] & 0xf0) != 0xf0)
			exit(4);
		int protection_absent = h[1] & 1;
		int profile = h[2] >> 6;
		int sfi = (h[2] >> 2) & 0xf;
		int chan = ((h[2] & 1) << 2) | (h[3] >> 6);
		size_t flen = ((size_t)(h[3] & 3) << 11) | ((size_t)h[4] << 3) | (h[5] >> 5);
		size_t hlen = protection_absent ? 7 : 9;
		uint64_t ts = 1000000ULL + n * 1024ULL * 1000000ULL / 48000ULL;
		if (n == 0) {
			uint8_t *asc = malloc(2);
			unsigned v = ((unsigned)(profile + 1) << 11) | ((unsigned)sfi << 7) | ((unsigned)chan << 3);
			asc[0] = (uint8_t)(v >> 8);
			asc[1] = (uint8_t)v;
			add_frame(SWIRL_FRAME_AUDIO_CONFIG, ts, asc, 2, asc);
		}
		add_frame(SWIRL_FRAME_AUDIO, ts, h + hlen, flen - hlen, NULL);
		n++;
		i += flen;
	}
	*naudio = n;
}

static int rank(int type)
{
	return type == SWIRL_FRAME_VIDEO_CONFIG || type == SWIRL_FRAME_AUDIO_CONFIG ? 0 : 1;
}

/* Capture order; at equal times configs first, then load order. */
static int cmp_frame(const void *a, const void *b)
{
	const struct frame *x = a, *y = b;
	if (x->ts != y->ts)
		return x->ts < y->ts ? -1 : 1;
	if (rank(x->type) != rank(y->type))
		return rank(x->type) - rank(y->type);
	return x->idx < y->idx ? -1 : (x->idx > y->idx ? 1 : 0);
}

static void sleep_ms(int ms)
{
	usleep((useconds_t)ms * 1000);
}

/* Waits until video/audio counts reach the targets (or 10 s). */
static void wait_outputs(size_t video, size_t audio)
{
	for (int i = 0; i < 1000; i++) {
		swirl_mutex_lock(&g_out_lock);
		bool done = g_video_n >= video && g_audio_n >= audio;
		swirl_mutex_unlock(&g_out_lock);
		if (done)
			break;
		sleep_ms(10);
	}
	sleep_ms(100); /* nothing more should come */
}

/* Pushes frames [from, to) in real time, as the core's client thread
 * would (in capture order, paced by capture time). */
static void push_all(struct swirl_pipeline *p, size_t from, size_t to, uint64_t ts_offset)
{
	for (size_t i = from; i < to; i++) {
		if (i > from && g_frames[i].ts > g_frames[i - 1].ts)
			usleep((useconds_t)(g_frames[i].ts - g_frames[i - 1].ts));
		swirl_pipeline_push(p, g_frames[i].type, g_frames[i].ts + ts_offset, g_frames[i].data, g_frames[i].len);
	}
}

/* --- tests ------------------------------------------------------------------ */

static struct swirl_clock *g_clock;

static void test_full_stream(void)
{
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-full", SWIRL_DECODER_AUTO, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	push_all(p, 0, g_nframes, 0);
	wait_outputs(g_nvideo, g_naudio);
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);

	swirl_mutex_lock(&g_out_lock);
	printf("full: %zu pictures (%zu frames), %zu audio (%zu), %dx%d fmt %d, audio fmt %d spk %d %d Hz\n",
	       g_video_n, g_nvideo, g_audio_n, g_naudio, g_width, g_height, g_video_format, g_audio_format, g_speakers,
	       g_rate);
	CHECK(g_video_n == g_nvideo);
	/* Audio before the first picture waits for its tick phase: at most
	 * the first one or two frames are dropped. */
	size_t skip = g_naudio - g_audio_n;
	CHECK(g_audio_n <= g_naudio && skip <= 3);
	CHECK(g_width == 320 && g_height == 240);
	CHECK(g_video_format == VIDEO_FORMAT_I420);
	CHECK(g_audio_format == AUDIO_FORMAT_FLOAT_PLANAR);
	CHECK(g_speakers == SPEAKERS_STEREO);
	CHECK(g_rate == 48000);
	CHECK(g_audio_frames_bad == 0);
	/* One clock: capture time differences come out unchanged. */
	for (size_t i = 0; i < g_video_n && i < MAX_TS; i++)
		CHECK(g_video_ts[i] - g_video_ts[0] == (tsv(i) - tsv(0)) * 1000ULL);
	/* SWIRL-175: audio goes on the sample-continuous output timeline
	 * (1024 samples = 21333333.3 ns per frame), the stamps are whole µs:
	 * within 1 µs of them. */
	for (size_t j = 0; j < g_audio_n && j < MAX_TS; j++)
		CHECK(llabs((int64_t)(g_audio_ts[j] - g_audio_ts[0]) - (int64_t)(tsa(j + skip) - tsa(skip)) * 1000) <
		      1000);
	/* The fixture's stamps are sample-continuous: passed through, ratio 0. */
	CHECK(st.resample_on && !st.resample_engaged && st.resample_ppm == 0.0 && st.audio_ts_jumps == 0);
	/* Audio is shifted by the tick phase... */
	int64_t phase = (int64_t)(g_audio_ts[0] - tsa(skip) * 1000ULL) - (int64_t)(g_video_ts[0] - tsv(0) * 1000ULL);
	CHECK(phase >= -(int64_t)TICK_NS / 2 && phase <= (int64_t)TICK_NS / 2);
	/* ...so every picture is shown on the tick where the audio of its
	 * capture time is placed (within 1 ms). */
	size_t off_tick = 0;
	int64_t worst = 0;
	for (size_t i = 0; i < g_video_n && i < MAX_TS; i++) {
		int64_t err = (int64_t)display_tick(g_video_at[i]) - (int64_t)g_video_ts[i] - phase;
		if (err > 1000000 || err < -1000000)
			off_tick++;
		if (llabs(err) > llabs(worst))
			worst = err;
	}
	printf("full: tick phase %+.2f ms, %zu of %zu pictures off their audio tick (worst %+.2f ms), late %llu, "
	       "slack min %.1f ms\n",
	       (double)phase / 1e6, off_tick, g_video_n, (double)worst / 1e6, (unsigned long long)st.late_pictures,
	       (double)st.slack_min_us / 1000.0);
	CHECK(off_tick <= st.late_pictures);
	CHECK(st.late_pictures <= 2);
	swirl_mutex_unlock(&g_out_lock);

	CHECK(st.decode_errors == 0);
	CHECK(st.keyframe_requests == 0);
	CHECK(st.overflows == 0);
	CHECK(st.dropped == skip);
	/* Normal slack (~80 ms): back-pressure never engages (SWIRL-177). */
	printf("full: early %llu, held %llu, pending max %d\n", (unsigned long long)st.early_pictures,
	       (unsigned long long)st.held_pictures, st.pending_max);
	CHECK(st.early_pictures == 0);
	CHECK(st.held_pictures == 0);
	CHECK(st.pending_max >= 1 && st.pending_max <= 4);
	CHECK(st.video_decoded == g_nvideo);
	CHECK(st.clock_anchors == 1);
	CHECK(st.decoder == SWIRL_DEC_SOFTWARE);
	CHECK(st.codec == 1 /* SWIRL_VCODEC_H264 */);
	/* The fixture is a sine at about -20.6 dBFS (0.093): not silent; the
	 * peak resets when taken. */
	float peak = swirl_pipeline_take_audio_peak(p);
	printf("full: audio peak %.3f\n", peak);
	CHECK(peak > 0.05f && peak < 0.2f);
	CHECK(swirl_pipeline_take_audio_peak(p) == 0.0f);

	/* A reset (the output key changed; offline only holds since SWIRL-231):
	 * the picture is cleared, OBS's audio timing reset. */
	int resets = atomic_load(&g_decoupled_resets);
	swirl_pipeline_reset(p);
	sleep_ms(100);
	swirl_mutex_lock(&g_out_lock);
	CHECK(g_video_null == 1);
	swirl_mutex_unlock(&g_out_lock);
	CHECK(atomic_load(&g_decoupled_resets) == resets + 1);

	/* Back live later (a new stream from its first keyframe): plays again. */
	reset_outputs();
	/* The capture clock jumped 60 s ahead of OBS's: re-anchored. */
	push_all(p, 0, g_nframes, 60000000ULL);
	wait_outputs(g_nvideo, g_naudio - 3);
	swirl_pipeline_get_stats(p, &st);
	swirl_mutex_lock(&g_out_lock);
	CHECK(g_video_n == g_nvideo);
	CHECK(g_audio_n + 3 >= g_naudio);
	swirl_mutex_unlock(&g_out_lock);
	printf("restart: clock anchors %llu, late %llu\n", (unsigned long long)st.clock_anchors,
	       (unsigned long long)st.late_pictures);
	CHECK(st.clock_anchors == 2);
	swirl_pipeline_destroy(p);
}

/* --- SWIRL-174: B-frames ----------------------------------------------------- */

static int cmp_u64(const void *a, const void *b)
{
	uint64_t x = *(const uint64_t *)a, y = *(const uint64_t *)b;
	return x < y ? -1 : (x > y ? 1 : 0);
}

/* One push of the B-frame test, in the core's order. */
struct bf_push {
	uint64_t at;  /* capture_ts: video DTS, audio PTS */
	uint32_t off; /* pts_offset_us */
	int type;
	const uint8_t *data;
	size_t len;
};

/* x264's veryfast defaults (OBS's: 3 B-frames, B-pyramid), 60 access units
 * in decode order with "pts,dts," per unit (90 kHz), from
 * crates/ingest/tests/fixtures/make-ts-fixtures.sh; `h264` is that stream
 * or the same with its SPS's VUI bitstream_restriction (max_num_reorder_
 * frames) stripped, so the decoder has to find the reorder depth itself.
 * Pushed as the core hands it over (capture_ts = DTS, timing.pts_offset_us
 * = PTS - DTS), twice (the second pass 2 s later: its keyframe flushes the
 * first pass's last pictures), with the A/V fixture's audio from the first
 * picture's PTS on. Every picture reaches OBS once, in presentation order,
 * stamped with its PTS, nothing is dropped or late, and the audio sits on
 * the pictures' timeline (within half a tick, as test_full_stream). */
static void test_b_frames(const char *dir, const char *h264_name)
{
	enum { N = 60, PASSES = 2, MAX_PUSH = 1024 };
	char path[1024];
	size_t len;
	snprintf(path, sizeof path, "%s/%s", dir, h264_name);
	uint8_t *h264 = read_file(path, &len);
	snprintf(path, sizeof path, "%s/h264-bf3-pyramid.times", dir);
	FILE *tf = fopen(path, "r");
	if (!tf) {
		fprintf(stderr, "cannot open %s\n", path);
		exit(2);
	}
	uint64_t pts[N], dts[N];
	size_t n = 0;
	unsigned long long a, b;
	while (n < N && fscanf(tf, "%llu,%llu,", &a, &b) == 2) {
		pts[n] = a * 100 / 9; /* µs, as the ingest's demuxer */
		dts[n] = b * 100 / 9;
		n++;
	}
	fclose(tf);
	CHECK(n == N);

	/* The pushes: video of both passes, then the audio, by capture_ts. */
	static struct bf_push pushes[MAX_PUSH];
	size_t np = 0, nvideo = 0, naudio = 0;
	const uint64_t base = 5000000ULL;
	for (int pass = 0; pass < PASSES; pass++) {
		uint64_t pass_base = base + (uint64_t)pass * 2000000ULL;
		size_t i = next_start(h264, len, 0), k = 0;
		size_t cfg_start = SIZE_MAX, cfg_end = 0, au_start = SIZE_MAX;
		while (i < len && k < n) {
			size_t j = next_start(h264, len, i + 3);
			int type = h264[i + sc_len(h264 + i)] & 0x1f;
			if (type == 7 || type == 8) {
				if (cfg_start == SIZE_MAX)
					cfg_start = i;
				cfg_end = j;
			} else if (type == 6 || type == 9) {
				if (au_start == SIZE_MAX)
					au_start = i;
			} else if (type == 1 || type == 5) {
				uint64_t at = pass_base + dts[k] - dts[0];
				if (type == 5)
					pushes[np++] = (struct bf_push){at, 0, SWIRL_FRAME_VIDEO_CONFIG, h264 + cfg_start,
									cfg_end - cfg_start};
				size_t s = au_start == SIZE_MAX ? i : au_start;
				pushes[np++] = (struct bf_push){at, (uint32_t)(pts[k] - dts[k]),
								type == 5 ? SWIRL_FRAME_VIDEO_KEY : SWIRL_FRAME_VIDEO_DELTA,
								h264 + s, j - s};
				k++;
				nvideo++;
				cfg_start = au_start = SIZE_MAX;
			}
			i = j;
		}
		CHECK(k == n);
	}
	/* Audio from the first picture's presentation time, 3.8 s of it. */
	uint64_t audio0 = base + pts[0] - dts[0];
	for (size_t i = 0; i < g_nframes && np < MAX_PUSH; i++) {
		const struct frame *f = &g_frames[i];
		if (f->type != SWIRL_FRAME_AUDIO && f->type != SWIRL_FRAME_AUDIO_CONFIG)
			continue;
		if (f->ts - 1000000ULL > 3800000ULL)
			break;
		pushes[np++] = (struct bf_push){audio0 + f->ts - 1000000ULL, 0, f->type, f->data, f->len};
		if (f->type == SWIRL_FRAME_AUDIO)
			naudio++;
	}
	/* Stable by capture_ts: configs before their keyframe, audio config
	 * before its audio. */
	for (size_t i = 1; i < np; i++) {
		struct bf_push x = pushes[i];
		size_t j = i;
		for (; j > 0 && pushes[j - 1].at > x.at; j--)
			pushes[j] = pushes[j - 1];
		pushes[j] = x;
	}

	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-bframes", SWIRL_DECODER_AUTO, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	for (size_t i = 0; i < np; i++) {
		if (i > 0 && pushes[i].at > pushes[i - 1].at)
			usleep((useconds_t)(pushes[i].at - pushes[i - 1].at));
		swirl_frame_timing t;
		memset(&t, 0, sizeof t);
		t.pts_offset_us = pushes[i].off;
		swirl_pipeline_push_timed(p, pushes[i].type, pushes[i].at, pushes[i].data, pushes[i].len, &t,
					  os_gettime_ns());
	}
	/* The decoder keeps its reorder depth (2 here) of the last pass. */
	wait_outputs(nvideo - 2, naudio - 3);
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);
	uint64_t want[N];
	memcpy(want, pts, sizeof want);
	qsort(want, n, sizeof want[0], cmp_u64);
	swirl_mutex_lock(&g_out_lock);
	size_t skip = naudio - g_audio_n;
	int64_t phase = 0;
	if (g_video_n && g_audio_n)
		phase = (int64_t)(g_audio_ts[0] - (audio0 + (tsa(skip) - 1000000ULL)) * 1000ULL) -
			(int64_t)(g_video_ts[0] - (base + want[0] - dts[0]) * 1000ULL);
	printf("b-frames (%s): %zu pictures of %zu pushed, %zu audio of %zu, decode errors %llu, dropped %llu, "
	       "late %llu, A/V tick phase %+.2f ms\n",
	       h264_name, g_video_n, nvideo, g_audio_n, naudio, (unsigned long long)st.decode_errors,
	       (unsigned long long)st.dropped, (unsigned long long)st.late_pictures, (double)phase / 1e6);
	CHECK(g_video_n >= nvideo - 3 && g_video_n <= nvideo);
	/* The first pass: every picture, by its PTS. */
	for (size_t j = 0; j < n && j < g_video_n; j++)
		CHECK(g_video_ts[j] - g_video_ts[0] == (want[j] - want[0]) * 1000ULL);
	for (size_t j = 1; j < g_video_n && j < MAX_TS; j++)
		CHECK(g_video_ts[j] > g_video_ts[j - 1]);
	CHECK(skip <= 3);
	CHECK(phase >= -(int64_t)TICK_NS / 2 && phase <= (int64_t)TICK_NS / 2);
	swirl_mutex_unlock(&g_out_lock);
	CHECK(st.decode_errors == 0);
	CHECK(st.dropped == skip);
	CHECK(st.late_pictures <= 2);
	CHECK(st.keyframe_requests == 0);
	swirl_pipeline_destroy(p);
	free(h264);
}

/* Joining mid-stream: deltas before the first keyframe are dropped. */
static void test_start_at_delta(void)
{
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-delta", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	/* Skip the first config and keyframe: start at the 5th video frame. */
	size_t start = 0, seen = 0;
	for (size_t i = 0; i < g_nframes; i++) {
		if (g_frames[i].type == SWIRL_FRAME_VIDEO_DELTA && ++seen == 5) {
			start = i;
			break;
		}
	}
	/* The audio config still comes first. */
	for (size_t i = 0; i < g_nframes; i++) {
		if (g_frames[i].type == SWIRL_FRAME_AUDIO_CONFIG) {
			swirl_pipeline_push(p, g_frames[i].type, g_frames[i].ts, g_frames[i].data, g_frames[i].len);
			break;
		}
	}
	push_all(p, start, g_nframes, 0);
	size_t expected = g_nvideo - 30; /* from the 2nd keyframe (frame 30) */
	wait_outputs(expected, 1);
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);
	swirl_mutex_lock(&g_out_lock);
	printf("delta start: %zu pictures (expected %zu), dropped %llu\n", g_video_n, expected,
	       (unsigned long long)st.dropped);
	CHECK(g_video_n == expected);
	swirl_mutex_unlock(&g_out_lock);
	CHECK(st.decode_errors == 0);
	CHECK(st.dropped >= 25); /* frames 5..29, and audio before the first picture */
	/* Deltas waiting for a keyframe ask for one (SWIRL-445: nothing
	 * else asked here, as after a hold). */
	CHECK(st.keyframe_requests >= 1);
	swirl_pipeline_destroy(p);
}

/* A stalled decode thread: the queue overflows (> 2 s of media), is
 * flushed, video waits for the next keyframe and one is requested. */
static void test_overflow(void)
{
	reset_outputs();
	swirl_clock_reset(g_clock);
	atomic_store(&g_keyframe_requests, 0);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-overflow", SWIRL_DECODER_AUTO, g_clock, on_keyframe, NULL);
	/* Let the first picture through, then stall in the output. */
	push_all(p, 0, 3, 0);
	sleep_ms(200);
	/* 2.6 s of media while stalled: more than the queue's 2 s. */
	size_t mid = 3;
	while (mid < g_nframes && g_frames[mid].ts < 3600000ULL)
		mid++;
	atomic_store(&g_stall, true);
	push_all(p, 3, mid, 0);
	sleep_ms(50);
	atomic_store(&g_stall, false);
	push_all(p, mid, g_nframes, 0);
	wait_outputs(g_nvideo, 1);
	sleep_ms(300);
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);
	printf("overflow: %llu overflows, %llu keyframe requests (cb %d), %llu dropped, %llu decoded, errors %llu\n",
	       (unsigned long long)st.overflows, (unsigned long long)st.keyframe_requests,
	       atomic_load(&g_keyframe_requests), (unsigned long long)st.dropped,
	       (unsigned long long)st.video_decoded, (unsigned long long)st.decode_errors);
	CHECK(st.overflows >= 1);
	CHECK(st.keyframe_requests >= 1);
	CHECK(atomic_load(&g_keyframe_requests) >= 1);
	CHECK(st.dropped > 0);
	CHECK(st.decode_errors == 0);
	/* After the flush, decoding resumed at a keyframe: the last frames
	 * of the stream came out. */
	swirl_mutex_lock(&g_out_lock);
	CHECK(g_video_n >= 30); /* at least the last GOP */
	swirl_mutex_unlock(&g_out_lock);
	swirl_pipeline_destroy(p);
}

/* Garbage after a keyframe: an error (or concealment) never crashes; after
 * an error a keyframe is requested and decoding resumes. */
static void test_garbage(void)
{
	reset_outputs();
	swirl_clock_reset(g_clock);
	atomic_store(&g_keyframe_requests, 0);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-garbage", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	uint8_t junk[2048];
	for (size_t i = 0; i < sizeof junk; i++)
		junk[i] = (uint8_t)(i * 37 + 11);
	junk[0] = 0;
	junk[1] = 0;
	junk[2] = 0;
	junk[3] = 1;
	junk[4] = 0x41; /* non-IDR slice header byte, garbage after it */
	push_all(p, 0, 4, 0);
	/* SWIRL-504: a capture_ts past 2^53 us is dropped before the queue. */
	struct swirl_decode_stats st0, st1;
	swirl_pipeline_get_stats(p, &st0);
	swirl_pipeline_push(p, SWIRL_FRAME_VIDEO_DELTA, (1ULL << 53) + 1, junk, sizeof junk);
	swirl_pipeline_push(p, SWIRL_FRAME_VIDEO_DELTA, UINT64_MAX, junk, sizeof junk);
	swirl_pipeline_get_stats(p, &st1);
	CHECK(st1.video_in == st0.video_in);
	for (int i = 0; i < 5; i++)
		swirl_pipeline_push(p, SWIRL_FRAME_VIDEO_DELTA, 1100000 + (uint64_t)i, junk, sizeof junk);
	/* A garbage audio frame too. */
	swirl_pipeline_push(p, SWIRL_FRAME_AUDIO, 1100000, junk + 7, 300);
	push_all(p, 4, g_nframes, 200000);
	wait_outputs(g_nvideo - 30, 1);
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);
	printf("garbage: errors %llu, keyframe requests %llu, decoded %llu\n", (unsigned long long)st.decode_errors,
	       (unsigned long long)st.keyframe_requests, (unsigned long long)st.video_decoded);
	CHECK(st.video_decoded >= g_nvideo - 30);
	CHECK(st.decode_errors == 0 || st.keyframe_requests >= 1);
	swirl_pipeline_destroy(p);
}

/* --- end-to-end latency (SWIRL-101) ----------------------------------------- */

/* The timing each pushed video frame got, in push order (= picture order:
 * every picture of these phases is decoded). */
struct sent_timing {
	bool has_age;
	int64_t age_us;
	uint64_t callback_ns;
};
static struct sent_timing g_sent[MAX_TS];
static size_t g_sent_n;
static uint64_t g_t0_ns; /* os time of the first push of test_latency */

/* Start of GOP k in g_frames (its VIDEO_CONFIG); k == 5: the end. */
static size_t gop_start(int k)
{
	int seen = 0;
	for (size_t i = 0; i < g_nframes; i++) {
		if (g_frames[i].type == SWIRL_FRAME_VIDEO_CONFIG && seen++ == k)
			return i;
	}
	return g_nframes;
}

/* Pushes GOPs [0, gops) in real time with timing, capture times
 * continuing the shared clock's mapping (no re-anchor) plus jump_us.
 * Video frame j: age age_us + (j % 7) ms, the callback (j % 4) * 3 ms
 * before the push, no age for every 5th frame unless all_age. Audio frames
 * carry an age too: it must not count. */
static void push_timed_gops(struct swirl_pipeline *p, int gops, int64_t age_us, bool all_age, uint64_t jump_us)
{
	size_t to = gop_start(gops);
	uint64_t now = os_gettime_ns();
	if (!g_t0_ns)
		g_t0_ns = now;
	uint64_t offset = (now - g_t0_ns) / 1000 + jump_us;
	for (size_t i = 0; i < to; i++) {
		const struct frame *f = &g_frames[i];
		if (i > 0 && f->ts > g_frames[i - 1].ts)
			usleep((useconds_t)(f->ts - g_frames[i - 1].ts));
		swirl_frame_timing t;
		memset(&t, 0, sizeof t);
		t.has_original_capture_ts = 1;
		t.original_capture_ts_us = f->ts + 7000000;
		t.has_capture_age = 1;
		t.capture_age_us = age_us;
		uint64_t cb = os_gettime_ns();
		if (f->type == SWIRL_FRAME_VIDEO_KEY || f->type == SWIRL_FRAME_VIDEO_DELTA) {
			size_t j = g_sent_n++;
			bool has = all_age || j % 5 != 4;
			t.has_capture_age = has ? 1 : 0;
			t.capture_age_us = has ? age_us + (int64_t)(j % 7) * 1000 : 0;
			cb -= (uint64_t)(j % 4) * 3000000ULL;
			if (j < MAX_TS)
				g_sent[j] = (struct sent_timing){has, t.capture_age_us, cb};
		}
		swirl_pipeline_push_timed(p, f->type, f->ts + offset, f->data, f->len, &t, cb);
	}
}

/* What the pipeline must report for pictures [from, g_video_n): each
 * picture's age + (the tick it was shown on - its callback time). */
static void expected_latency(size_t from, struct swirl_latency_window *e)
{
	memset(e, 0, sizeof *e);
	swirl_mutex_lock(&g_out_lock);
	for (size_t k = from; k < g_video_n && k < g_sent_n && k < MAX_TS; k++) {
		if (!g_sent[k].has_age)
			continue;
		int64_t lat = g_sent[k].age_us * 1000 + (int64_t)display_tick(g_video_at[k]) - (int64_t)g_sent[k].callback_ns;
		if (lat < 0 || lat > SWIRL_LATENCY_MAX_NS) {
			e->rejected++;
			continue;
		}
		if (e->n == 0 || lat < e->min_ns)
			e->min_ns = lat;
		if (e->n == 0 || lat > e->max_ns)
			e->max_ns = lat;
		e->sum_ns += lat;
		e->n++;
	}
	swirl_mutex_unlock(&g_out_lock);
}

/* Exact unless pictures were late: a late picture's tick is the first
 * reachable one, which the stub's display tick may put one tick later. */
static void check_latency(const char *what, const struct swirl_latency_window *got,
			  const struct swirl_latency_window *want, uint64_t late)
{
	char g[128], w[128];
	swirl_latency_log_text(g, sizeof g, got);
	swirl_latency_log_text(w, sizeof w, want);
	printf("latency %s: got '%s' (n %llu), want '%s' (n %llu), late %llu\n", what, g, (unsigned long long)got->n, w,
	       (unsigned long long)want->n, (unsigned long long)late);
	CHECK(got->n == want->n);
	CHECK(got->rejected == want->rejected);
	if (late == 0) {
		CHECK(got->sum_ns == want->sum_ns);
		CHECK(got->min_ns == want->min_ns);
		CHECK(got->max_ns == want->max_ns);
	} else {
		CHECK(llabs(got->sum_ns - want->sum_ns) <= (long long)(late * TICK_NS));
		CHECK(llabs(got->min_ns - want->min_ns) <= (long long)TICK_NS);
		CHECK(llabs(got->max_ns - want->max_ns) <= (long long)TICK_NS);
	}
}

static void start_phase(void)
{
	reset_outputs();
	g_sent_n = 0;
}

static void test_latency(void)
{
	swirl_clock_reset(g_clock);
	g_t0_ns = 0;
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-latency", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	struct swirl_latency_window got, want;
	struct swirl_decode_stats st;
	int64_t cur;
	CHECK(!swirl_pipeline_current_latency(p, &cur));

	/* 2 s, every 5th picture without an age: 48 of 60 count. */
	start_phase();
	push_timed_gops(p, 2, 1300000, false, 0);
	wait_outputs(60, 0);
	swirl_pipeline_get_stats(p, &st);
	CHECK(g_video_n == 60);
	expected_latency(0, &want);
	swirl_pipeline_take_latency(p, &got);
	CHECK(want.n == 48);
	check_latency("2 s", &got, &want, st.late_pictures);
	/* age 1300..1306 ms + 0..9 ms before the push + queue, decode and the
	 * presentation margin (~80 ms): */
	CHECK(got.min_ns > 1300 * 1000000LL && got.max_ns < 1306 * 1000000LL + 9000000LL + 200000000LL);
	CHECK(swirl_pipeline_current_latency(p, &cur));
	CHECK(cur >= want.min_ns && cur <= want.max_ns);
	/* The interval was taken. */
	swirl_pipeline_take_latency(p, &got);
	CHECK(got.n == 0);

	/* A reset: interval and current value reset. */
	start_phase();
	push_timed_gops(p, 2, 1300000, true, 0);
	wait_outputs(60, 0);
	CHECK(swirl_pipeline_current_latency(p, &cur));
	swirl_pipeline_reset(p);
	sleep_ms(100);
	CHECK(!swirl_pipeline_current_latency(p, &cur));
	swirl_pipeline_take_latency(p, &got);
	CHECK(got.n == 0 && got.rejected == 0);

	/* Out of range (a bad mapping): never a number. */
	start_phase();
	push_timed_gops(p, 1, 70000000, true, 0);
	wait_outputs(30, 0);
	swirl_pipeline_take_latency(p, &got);
	char text[128];
	swirl_latency_log_text(text, sizeof text, &got);
	printf("latency 70 s age: '%s'\n", text);
	CHECK(g_video_n == 30);
	CHECK(got.n == 0 && got.rejected == 30);
	CHECK(strcmp(text, "latency - (30 out of range)") == 0);
	CHECK(!swirl_pipeline_current_latency(p, &cur));
	start_phase();
	push_timed_gops(p, 1, -5000000, true, 0);
	wait_outputs(30, 0);
	swirl_pipeline_take_latency(p, &got);
	CHECK(got.n == 0 && got.rejected == 30);

	/* A presentation re-anchor (capture clock 60 s ahead) starts a new
	 * interval: only the pictures after it count. */
	swirl_pipeline_get_stats(p, &st);
	uint64_t anchors = st.clock_anchors, late = st.late_pictures;
	start_phase();
	push_timed_gops(p, 1, 1300000, true, 0);
	wait_outputs(30, 0);
	push_timed_gops(p, 1, 1300000, true, 60000000ULL);
	wait_outputs(60, 0);
	swirl_pipeline_get_stats(p, &st);
	CHECK(st.clock_anchors == anchors + 1);
	CHECK(g_video_n == 60);
	expected_latency(30, &want);
	swirl_pipeline_take_latency(p, &got);
	CHECK(want.n == 30);
	check_latency("after re-anchor", &got, &want, st.late_pictures - late);
	swirl_pipeline_destroy(p);
}

/* --- SWIRL-439: Hardware (GPU) decoding on Linux is NVDEC (CUDA) ------------ */

/* The decoder offers CUDA through a device context (what the plugin uses). */
static bool has_cuda_config(enum AVCodecID id)
{
	const AVCodec *c = avcodec_find_decoder(id);
	for (int i = 0; c; i++) {
		const AVCodecHWConfig *cfg = avcodec_get_hw_config(c, i);
		if (!cfg)
			return false;
		if ((cfg->methods & AV_CODEC_HW_CONFIG_METHOD_HW_DEVICE_CTX) &&
		    cfg->device_type == AV_HWDEVICE_TYPE_CUDA)
			return true;
	}
	return false;
}

/* One pipeline in mode on the first GOP. want_pictures: waits for them,
 * else gives the decoder a moment and checks none came. */
static void hw_case(enum swirl_decoder_mode mode, const char *name, bool want_pictures,
		    struct swirl_decode_stats *st, size_t *pictures, size_t *nv)
{
	reset_outputs();
	swirl_mutex_lock(&g_out_lock);
	g_video_format = -1;
	swirl_mutex_unlock(&g_out_lock);
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p = swirl_pipeline_create(fake_source(), name, mode, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	size_t end = gop_start(1);
	*nv = 0;
	for (size_t i = 0; i < end; i++)
		*nv += g_frames[i].type == SWIRL_FRAME_VIDEO_KEY || g_frames[i].type == SWIRL_FRAME_VIDEO_DELTA;
	push_all(p, 0, end, 0);
	if (want_pictures)
		wait_outputs(*nv, 0);
	else
		sleep_ms(300);
	swirl_pipeline_get_stats(p, st);
	swirl_mutex_lock(&g_out_lock);
	*pictures = g_video_n;
	swirl_mutex_unlock(&g_out_lock);
	swirl_pipeline_destroy(p);
}

static void test_hw_decoder(void)
{
	/* An FFmpeg without NVDEC would leave Hardware (GPU) dead on the cloud OBS. */
	CHECK(has_cuda_config(AV_CODEC_ID_H264));
	CHECK(has_cuda_config(AV_CODEC_ID_HEVC));
	CHECK(swirl_hw_decoder_name() && strcmp(swirl_hw_decoder_name(), "CUDA") == 0);

	AVBufferRef *dev = NULL;
	bool gpu = av_hwdevice_ctx_create(&dev, AV_HWDEVICE_TYPE_CUDA, NULL, NULL, 0) >= 0;
	av_buffer_unref(&dev);
	printf("hw: CUDA device %s\n", gpu ? "opened: checking NVDEC decoding" : "not available: checking the failure");

	struct swirl_decode_stats st;
	size_t pictures, nv;
	hw_case(SWIRL_DECODER_HARDWARE, "test-hw", gpu, &st, &pictures, &nv);
	printf("hw: Hardware mode: %zu of %zu pictures, decoder %d, hw_error %d, format %d\n", pictures, nv,
	       st.decoder, st.hw_error, g_video_format);
	if (gpu) {
		CHECK(pictures == nv);
		CHECK(st.decoder == SWIRL_DEC_HARDWARE);
		CHECK(st.hw_error == SWIRL_HW_OK);
		CHECK(st.decode_errors == 0);
		CHECK(g_video_format == VIDEO_FORMAT_NV12);
	} else {
		/* Strict: no software fallback, the status says it could not be opened. */
		CHECK(pictures == 0);
		CHECK(st.decoder == SWIRL_DEC_NONE);
		CHECK(st.hw_error == SWIRL_HW_INIT_FAILED);
	}

	/* Auto stays software on Linux, GPU or not. */
	hw_case(SWIRL_DECODER_AUTO, "test-hw-auto", true, &st, &pictures, &nv);
	printf("hw: Auto mode: %zu of %zu pictures, decoder %d, hw_error %d\n", pictures, nv, st.decoder,
	       st.hw_error);
	CHECK(pictures == nv);
	CHECK(st.decoder == SWIRL_DEC_SOFTWARE);
	CHECK(st.hw_error == SWIRL_HW_OK);
}

/* --- uneven frame rate (SWIRL-101) ---------------------------------------- */

/* A phone camera is not on OBS's 30.000 fps grid (the S24: 30.014 fps) and
 * its timestamps jitter. rate_case() streams the fixture looped for
 * `seconds` with the video re-timed: picture j is captured at exactly
 * 1 s + j / fps (its content time) and stamped with that plus a
 * deterministic jitter in [-jitter_us, +jitter_us]; the audio stays 48 kHz,
 * sample-continuous, as a phone's. Only timing is checked, so the
 * fixture's pictures need not match their new times. The error of a
 * picture is the tick it is shown on minus the OBS time at which the audio
 * of its capture time is placed (+ = picture late). */

struct rate_result {
	double fps;
	size_t pictures, expected;
	double mean_ms, stdev_ms, min_ms, max_ms;
	size_t collisions; /* pictures replaced before their tick (never shown) */
	size_t repeats;    /* ticks without a new picture between two pictures */
	size_t slips;      /* expected collisions: frame interval slips over the run */
	uint64_t late;
	uint64_t early, held; /* SWIRL-177 */
	double phase_ms; /* audio tick phase */
	int hist[36];    /* errors in 2 ms bins from -36 ms */
};

static struct frame *g_rate_frames;
static size_t g_rate_n, g_rate_cap;

static void rate_add(int type, uint64_t ts, const uint8_t *data, size_t len)
{
	if (g_rate_n == g_rate_cap) {
		g_rate_cap = g_rate_cap ? g_rate_cap * 2 : 4096;
		g_rate_frames = realloc(g_rate_frames, g_rate_cap * sizeof *g_rate_frames);
		if (!g_rate_frames)
			exit(2);
	}
	g_rate_frames[g_rate_n] = (struct frame){type, ts, data, len, NULL, g_rate_n};
	g_rate_n++;
}

/* Deterministic jitter in [-1, 1). */
static double jitter_unit(uint64_t *state)
{
	*state = *state * 6364136223846793005ULL + 1442695040888963407ULL;
	return (double)(*state >> 11) / (double)(1ULL << 53) * 2.0 - 1.0;
}

/* Content (true capture) time of picture j, ns. */
static double rate_true_ns(size_t j, double fps)
{
	return 1e9 + (double)j * 1e9 / fps;
}

static void rate_schedule(double fps, double jitter_us, double seconds, size_t *nv_out, size_t *na_out)
{
	const struct frame *vid[MAX_FRAMES], *cfg[MAX_FRAMES], *aud[MAX_FRAMES], *acfg = NULL;
	size_t nvid = 0, naud = 0;
	for (size_t i = 0; i < g_nframes; i++) {
		const struct frame *f = &g_frames[i];
		if (f->type == SWIRL_FRAME_VIDEO_KEY || f->type == SWIRL_FRAME_VIDEO_DELTA) {
			cfg[nvid] = NULL;
			if (f->type == SWIRL_FRAME_VIDEO_KEY) {
				for (size_t k = i; k-- > 0;) {
					if (g_frames[k].type == SWIRL_FRAME_VIDEO_CONFIG && g_frames[k].ts == f->ts) {
						cfg[nvid] = &g_frames[k];
						break;
					}
				}
			}
			vid[nvid++] = f;
		} else if (f->type == SWIRL_FRAME_AUDIO) {
			aud[naud++] = f;
		} else if (f->type == SWIRL_FRAME_AUDIO_CONFIG && !acfg) {
			acfg = f;
		}
	}
	g_rate_n = 0;
	size_t nv = (size_t)(seconds * fps);
	size_t na = (size_t)(seconds * 48000.0 / 1024.0);
	uint64_t seed = 0x5157524c313031ULL; /* "SWIRL101" */
	rate_add(SWIRL_FRAME_AUDIO_CONFIG, tsa(0), acfg->data, acfg->len);
	for (size_t j = 0; j < nv; j++) {
		const struct frame *f = vid[j % nvid];
		double jit = j == 0 ? 0.0 : jitter_unit(&seed) * jitter_us * 1000.0;
		uint64_t ts = (uint64_t)llround((rate_true_ns(j, fps) + jit) / 1000.0);
		if (f->type == SWIRL_FRAME_VIDEO_KEY) {
			if (!cfg[j % nvid])
				exit(3);
			rate_add(SWIRL_FRAME_VIDEO_CONFIG, ts, cfg[j % nvid]->data, cfg[j % nvid]->len);
		}
		rate_add(f->type, ts, f->data, f->len);
	}
	for (size_t n = 0; n < na; n++)
		rate_add(SWIRL_FRAME_AUDIO, tsa(n), aud[n % naud]->data, aud[n % naud]->len);
	qsort(g_rate_frames, g_rate_n, sizeof g_rate_frames[0], cmp_frame);
	*nv_out = nv;
	*na_out = na;
}

/* Waits until the presentation anchor (first frame's arrival + the 80 ms
 * margin) lies `into_ms` past an OBS tick, so the first picture's tick
 * phase (the audio shift) is known: -into_ms (into < half a frame) or
 * frame - into_ms. */
static void align_start(double into_ms)
{
	const uint64_t margin = 80000000ULL;
	uint64_t want = (uint64_t)(into_ms * 1e6);
	for (;;) {
		uint64_t now = os_gettime_ns();
		uint64_t into = (now + margin - g_tick_phase_ns) % TICK_NS;
		uint64_t wait = (want + TICK_NS - into) % TICK_NS;
		if (wait < 200000ULL)
			break;
		usleep((useconds_t)((wait - 100000ULL) / 1000ULL));
	}
}

/* Pushes the schedule paced against one start time (no drift over long
 * runs). */
static void rate_push(struct swirl_pipeline *p)
{
	uint64_t t0 = os_gettime_ns();
	uint64_t ts0 = g_rate_frames[0].ts;
	for (size_t i = 0; i < g_rate_n; i++) {
		uint64_t due = t0 + (g_rate_frames[i].ts - ts0) * 1000ULL;
		uint64_t now = os_gettime_ns();
		if (due > now + 50000ULL)
			usleep((useconds_t)((due - now) / 1000ULL));
		swirl_pipeline_push(p, g_rate_frames[i].type, g_rate_frames[i].ts, g_rate_frames[i].data,
				    g_rate_frames[i].len);
	}
}

static void rate_case(double fps, double jitter_us, double seconds, double into_ms, struct rate_result *r)
{
	memset(r, 0, sizeof *r);
	r->fps = fps;
	size_t nv, na;
	rate_schedule(fps, jitter_us, seconds, &nv, &na);
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-rate", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	if (into_ms >= 0)
		align_start(into_ms);
	rate_push(p);
	wait_outputs(nv, na - 3);
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);
	swirl_pipeline_destroy(p);

	swirl_mutex_lock(&g_out_lock);
	size_t n = g_video_n < MAX_TS ? g_video_n : MAX_TS;
	size_t skip = na > g_audio_n ? na - g_audio_n : 0;
	r->pictures = g_video_n;
	r->expected = nv;
	r->late = st.late_pictures;
	r->early = st.early_pictures;
	r->held = st.held_pictures;
	/* OBS time of the audio of capture time 0. */
	double audio_off = (double)g_audio_ts[0] - (double)tsa(skip) * 1000.0;
	r->phase_ms = (double)st.phase_us / 1000.0;
	double sum = 0, sum2 = 0;
	r->min_ms = 1e9;
	r->max_ms = -1e9;
	uint64_t prev = 0;
	for (size_t i = 0; i < n; i++) {
		uint64_t tick = display_tick(g_video_at[i]);
		double e = ((double)tick - (rate_true_ns(i, fps) + audio_off)) / 1e6;
		sum += e;
		sum2 += e * e;
		if (e < r->min_ms)
			r->min_ms = e;
		if (e > r->max_ms)
			r->max_ms = e;
		int bin = (int)floor((e + 36.0) / 2.0);
		r->hist[bin < 0 ? 0 : (bin > 35 ? 35 : bin)]++;
		if (i > 0) {
			if (tick == prev)
				r->collisions++;
			else if (tick > prev + TICK_NS)
				r->repeats += (size_t)((tick - prev) / TICK_NS - 1);
		}
		prev = tick;
	}
	swirl_mutex_unlock(&g_out_lock);
	if (n) {
		r->mean_ms = sum / (double)n;
		double var = sum2 / (double)n - r->mean_ms * r->mean_ms;
		r->stdev_ms = var > 0 ? sqrt(var) : 0;
	}
	r->slips = (size_t)((double)(nv - 1) * fabs(1e9 / 30.0 - 1e9 / fps) / (double)TICK_NS);
	printf("rate %.3f fps, jitter +-%.0f us, %.0f s: %zu/%zu pictures, A/V error mean %+.2f ms, stdev %.2f, "
	       "min %+.2f, max %+.2f; audio tick phase %+.2f ms; collisions %zu (slips %zu), repeats %zu, late %llu\n",
	       fps, jitter_us, seconds, r->pictures, r->expected, r->mean_ms, r->stdev_ms, r->min_ms, r->max_ms,
	       r->phase_ms, r->collisions, r->slips, r->repeats, (unsigned long long)r->late);
}

static void print_hist(const struct rate_result *r)
{
	for (int b = 0; b < 36; b++) {
		if (r->hist[b])
			printf("  [%+3d, %+3d) ms %5d\n", -36 + 2 * b, -34 + 2 * b, r->hist[b]);
	}
}

/* Every picture is shown on the tick nearest to the audio of its capture
 * time (within the jitter), whatever the start phase, and each frame
 * interval slip costs one picture: no dithering on the tick boundary. */
static void check_rate(const struct rate_result *r, double jitter_us)
{
	const double half = (double)TICK_NS / 2e6;
	double tol = jitter_us / 1000.0 + 1.0;
	CHECK(r->pictures == r->expected);
	CHECK(r->late <= 2);
	CHECK(r->early == 0 && r->held == 0);
	CHECK(r->max_ms <= half + tol);
	CHECK(r->min_ms >= -half - tol);
	CHECK(fabs(r->mean_ms) <= 4.0);
	CHECK(r->stdev_ms >= 7.0 && r->stdev_ms <= 11.5);
	/* A faster camera slips by two pictures on one tick, a slower one by a
	 * tick without a new picture; never both. */
	size_t slips = r->fps > 30.0 ? r->collisions : r->repeats;
	size_t other = r->fps > 30.0 ? r->repeats : r->collisions;
	CHECK(slips <= r->slips + 1 + r->late && slips + 1 >= r->slips);
	CHECK(other <= r->late);
}

static void test_uneven_rate(void)
{
	struct rate_result r;
	/* Audio tick phase -12 ms (anchor 12 ms past a tick), +-1 ms jitter. */
	rate_case(30.3, 1000.0, 10.0, 12.0, &r);
	check_rate(&r, 1000.0);
	/* Audio tick phase +12 ms, no jitter, the camera slower than OBS. */
	rate_case(29.7, 0.0, 6.0, 33.333 - 12.0, &r);
	check_rate(&r, 0.0);
}

/* --- high slack (SWIRL-177) ------------------------------------------------ */

/* A feed that comes in earlier than the presentation needs: the ingest's
 * SRT input slewing its delay up (Larix, 2026-11-24: slack 75 -> 421 ms in
 * 11 min), or a clock step just under the re-anchor window. slack_case()
 * streams an exact 30 fps schedule (rate_schedule) whose frames after the
 * first arrive lead(t) before real time, lead rising linearly from
 * slack0 - 80 ms to slack1 - 80 ms (80 ms: the margin the first frame
 * anchors the presentation clock with), so the picture slack goes from
 * slack0 to slack1. Before SWIRL-177 the 8-picture pending list handed
 * pictures to OBS before their ticks from about 290 ms of slack on (video
 * early, A/V audio-late by slack - ~294 ms); now video waits encoded and
 * every picture must be shown on the tick of its audio. */

#define PRESENT_MARGIN_MS 80.0

struct slack_result {
	size_t pictures, expected;
	size_t audio, audio_expected;
	size_t off_tick;       /* pictures not on the tick of their audio (+-1 ms) */
	size_t early_shown;    /* ...of those, shown before it */
	double worst_ms;       /* worst A/V error (tick - audio time of the picture) */
	double audio_delay_ms; /* worst: audio reached OBS this long after its push */
	int warnings;          /* "picture slack" warnings */
	uint64_t anchors;      /* clock anchors during the run */
	struct swirl_decode_stats st;
};

static atomic_int g_slack_warnings;
static log_handler_t g_prev_log;
static void *g_prev_log_param;
static uint64_t g_slack_t0;

/* Counts the pipeline's high-slack warning, passes everything on. */
static void test_log(int lvl, const char *msg, va_list args, void *param)
{
	(void)param;
	if (lvl == LOG_WARNING && strstr(msg, "picture slack"))
		atomic_fetch_add(&g_slack_warnings, 1);
	if (g_prev_log)
		g_prev_log(lvl, msg, args, g_prev_log_param);
}

static double slack_lead_ms(double dt_s, double seconds, double slack0, double slack1)
{
	if (dt_s <= 0.0)
		return 0.0; /* the anchoring frame */
	return slack0 + (slack1 - slack0) * dt_s / seconds - PRESENT_MARGIN_MS;
}

/* When frame i of the schedule is pushed (os time, ns). */
static double slack_due(size_t i, double seconds, double slack0, double slack1)
{
	double dt_s = (double)(g_rate_frames[i].ts - g_rate_frames[0].ts) / 1e6;
	return (double)g_slack_t0 + dt_s * 1e9 - slack_lead_ms(dt_s, seconds, slack0, slack1) * 1e6;
}

static void slack_push(struct swirl_pipeline *p, double seconds, double slack0, double slack1)
{
	g_slack_t0 = os_gettime_ns();
	for (size_t i = 0; i < g_rate_n; i++) {
		double due = slack_due(i, seconds, slack0, slack1);
		uint64_t now = os_gettime_ns();
		if (due > (double)now + 50000.0)
			usleep((useconds_t)((due - (double)now) / 1000.0));
		swirl_pipeline_push(p, g_rate_frames[i].type, g_rate_frames[i].ts, g_rate_frames[i].data,
				    g_rate_frames[i].len);
	}
}

static void slack_case(double slack0, double slack1, double seconds, struct slack_result *r)
{
	memset(r, 0, sizeof *r);
	size_t nv, na;
	rate_schedule(30.0, 0.0, seconds, &nv, &na);
	reset_outputs();
	swirl_clock_reset(g_clock);
	atomic_store(&g_slack_warnings, 0);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-slack", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	swirl_pipeline_get_stats(p, &r->st);
	uint64_t anchors0 = r->st.clock_anchors; /* the shared clock's count so far */
	align_start(33.333 - 12.0);              /* audio tick phase +12 ms */
	slack_push(p, seconds, slack0, slack1);
	wait_outputs(nv, na - 3);
	swirl_pipeline_get_stats(p, &r->st);
	r->anchors = r->st.clock_anchors - anchors0;
	swirl_pipeline_destroy(p);
	r->warnings = atomic_load(&g_slack_warnings);

	swirl_mutex_lock(&g_out_lock);
	size_t n = g_video_n < MAX_TS ? g_video_n : MAX_TS;
	size_t na_out = g_audio_n < MAX_TS ? g_audio_n : MAX_TS;
	size_t skip = na > g_audio_n ? na - g_audio_n : 0;
	r->pictures = g_video_n;
	r->expected = nv;
	r->audio = g_audio_n;
	r->audio_expected = na;
	/* Picture timestamps are the mapped times: the mapping's offset, and the
	 * audio's shift on top of it (the tick phase). */
	int64_t off = n ? (int64_t)g_video_ts[0] - (int64_t)tsv(0) * 1000 : 0;
	int64_t phase = na_out ? (int64_t)g_audio_ts[0] - ((int64_t)tsa(skip) * 1000 + off) : 0;
	double worst = 0;
	for (size_t i = 0; i < n; i++) {
		double err = ((double)display_tick(g_video_at[i]) - ((double)g_video_ts[i] + (double)phase)) / 1e6;
		if (fabs(err) > 1.0) {
			r->off_tick++;
			if (err < 0)
				r->early_shown++;
		}
		if (fabs(err) > fabs(worst))
			worst = err;
	}
	r->worst_ms = worst;
	/* Audio is never held behind waiting video: each audio frame reaches
	 * OBS right after its push. Output audio j is schedule audio skip + j
	 * (the first `skip` waited for the first picture and were dropped). */
	size_t aj = 0, seen = 0;
	for (size_t i = 0; i < g_rate_n && aj < na_out; i++) {
		if (g_rate_frames[i].type != SWIRL_FRAME_AUDIO)
			continue;
		if (seen++ < skip)
			continue;
		/* Pushed at its due time, or at the start for the burst after the
		 * anchoring frame (due before it). */
		double pushed = fmax(slack_due(i, seconds, slack0, slack1), (double)g_slack_t0);
		double delay = ((double)g_audio_at[aj] - pushed) / 1e6;
		if (delay > r->audio_delay_ms)
			r->audio_delay_ms = delay;
		aj++;
	}
	swirl_mutex_unlock(&g_out_lock);
	printf("slack %.0f -> %.0f ms, %.0f s: %zu/%zu pictures, %zu/%zu audio; off tick %zu (early %zu), "
	       "worst %+.2f ms; late %llu, early %llu, held %llu, pending max %d; slack min %.1f, last %.1f ms; "
	       "phase %+.1f ms; audio delay max %.1f ms; anchors %llu, overflows %llu, warnings %d\n",
	       slack0, slack1, seconds, r->pictures, r->expected, r->audio, r->audio_expected, r->off_tick,
	       r->early_shown, r->worst_ms, (unsigned long long)r->st.late_pictures,
	       (unsigned long long)r->st.early_pictures, (unsigned long long)r->st.held_pictures, r->st.pending_max,
	       (double)r->st.slack_min_us / 1000.0, (double)r->st.slack_us / 1000.0, (double)phase / 1e6,
	       r->audio_delay_ms, (unsigned long long)r->anchors, (unsigned long long)r->st.overflows,
	       r->warnings);
}

/* Never early, every picture on the tick of its audio, audio not held,
 * memory bounded (SWIRL_MAX_PENDING decoded pictures), no re-anchor. */
static void check_slack(const struct slack_result *r, double slack1, bool held, int warnings)
{
	CHECK(r->pictures == r->expected);
	CHECK(r->audio + 3 >= r->audio_expected);
	CHECK(r->st.early_pictures == 0);
	CHECK(r->early_shown == 0);
	CHECK(r->st.late_pictures <= 2);
	CHECK(r->off_tick <= r->st.late_pictures);
	CHECK(r->st.pending_max >= 1 && r->st.pending_max <= SWIRL_MAX_PENDING);
	CHECK(held ? r->st.held_pictures > 0 : r->st.held_pictures == 0);
	CHECK(r->st.overflows == 0);
	CHECK(r->st.decode_errors == 0);
	CHECK(r->anchors == 1); /* the first frame's, no re-anchor */
	/* The slack it came with, not the shorter wait after a hold. */
	CHECK(fabs((double)r->st.slack_us / 1000.0 - slack1) <= 20.0);
	CHECK(r->audio_delay_ms <= 50.0);
	CHECK(r->warnings == warnings);
}

static void test_high_slack(void)
{
	base_get_log_handler(&g_prev_log, &g_prev_log_param);
	base_set_log_handler(test_log, NULL);
	struct slack_result r;
	/* Constant slack past the old cap (~290 ms at 30 fps). */
	slack_case(300.0, 300.0, 5.0, &r);
	check_slack(&r, 300.0, true, 0);
	/* Long enough for the one-time warning (10 s above 8 frames). */
	slack_case(500.0, 500.0, 12.0, &r);
	check_slack(&r, 500.0, true, 1);
	slack_case(700.0, 700.0, 5.0, &r);
	check_slack(&r, 700.0, true, 0);
	/* A clock step just under the re-anchor window (80 ms + 1 s): not
	 * re-anchored, ~0.8 s of video waits encoded, still never early. */
	slack_case(1050.0, 1050.0, 5.0, &r);
	check_slack(&r, 1050.0, true, 0);
	/* Slowly rising (here 62 ms/s; the Larix run rose ~0.5 ms/s). */
	slack_case(PRESENT_MARGIN_MS, 700.0, 10.0, &r);
	check_slack(&r, 700.0, true, 0);
	base_set_log_handler(g_prev_log, g_prev_log_param);
}

/* --- audio placement on OBS's timeline (SWIRL-184) ------------------------- */

#define AFRAME_NS 21333333LL /* 1024 samples at 48 kHz */

/* The model itself (virtual time): frames every 21.33 ms with a 90 ms
 * lead, then the decoupled reset and a frame `shift` off the chain. OBS
 * moves it onto the old chain under 70 ms, places it at its own timestamp
 * from 70 ms on. Returns the mixed position's error of that frame. */
static int64_t model_shift_after_reset(int64_t shift)
{
	const uint64_t t0 = 1000000000000ULL;
	oam_reset(t0, MIX_PHASE_NS);
	uint64_t now = t0, ts = t0 + 90000000ULL;
	for (int i = 0; i < 20; i++) {
		oam_output(ts, 1024, now);
		ts += (uint64_t)AFRAME_NS;
		now += (uint64_t)AFRAME_NS;
	}
	oam_decouple(now);
	size_t id = oam_frame_count();
	uint64_t t = (uint64_t)((int64_t)ts + shift);
	for (int i = 0; i < 10; i++) {
		oam_output(t, 1024, now);
		t += (uint64_t)AFRAME_NS;
		now += (uint64_t)AFRAME_NS;
	}
	oam_advance(now + 500000000ULL);
	struct oam_frame f;
	CHECK(oam_frame(id, &f) && f.mixed == f.frames && f.lost == 0);
	return f.err_min_ns;
}

/* Positions are whole samples off the mix grid: 20.8 us at 48 kHz. */
#define SAMPLE_TOL_NS 25000

/* Frames every 21.33 ms with a 90 ms lead, a pause of `gap` after the
 * 20th, then the frames due meanwhile at once and on as before. Returns
 * the error of the last frame (where everything after the pause ends up). */
static int64_t model_after_gap(int64_t gap, struct oam_stats *st)
{
	const uint64_t t0 = 1000000000000ULL;
	oam_reset(t0, MIX_PHASE_NS);
	uint64_t ts = t0 + 90000000ULL;
	for (int i = 0; i < 60; i++) {
		uint64_t due = t0 + (uint64_t)i * (uint64_t)AFRAME_NS;
		uint64_t pause_end = t0 + 19 * (uint64_t)AFRAME_NS + (uint64_t)gap;
		if (i >= 20 && due < pause_end)
			due = pause_end;
		oam_output(ts, 1024, due);
		ts += (uint64_t)AFRAME_NS;
	}
	/* Before the end of the stream (its own underrun and clear). */
	oam_get_stats(st);
	oam_advance(t0 + 2000000000ULL);
	struct oam_frame f;
	CHECK(oam_frame(55, &f) && f.mixed == f.frames);
	return f.err_min_ns;
}

static void test_obs_model(void)
{
	/* Before the reset everything plays at its timestamp. */
	struct oam_frame f;
	model_shift_after_reset(0);
	CHECK(oam_frame(5, &f) && f.mixed == 1024 && llabs(f.err_min_ns) < SAMPLE_TOL_NS &&
	      llabs(f.err_max_ns) < SAMPLE_TOL_NS);
	int64_t e5 = model_shift_after_reset(5000000);
	int64_t em66 = model_shift_after_reset(-66000000);
	int64_t e71 = model_shift_after_reset(71000000);
	int64_t em71 = model_shift_after_reset(-71000000);
	printf("model: after the decoupled reset a shift of +5 / -66 / +71 / -71 ms plays %+.3f / %+.3f / %+.3f / "
	       "%+.3f ms off its timestamp\n",
	       (double)e5 / 1e6, (double)em66 / 1e6, (double)e71 / 1e6, (double)em71 / 1e6);
	CHECK(llabs(e5 + 5000000) < SAMPLE_TOL_NS);   /* smoothed onto the old chain */
	CHECK(llabs(em66 - 66000000) < SAMPLE_TOL_NS); /* ditto */
	CHECK(llabs(e71) < SAMPLE_TOL_NS);            /* placed at its own timestamp */
	CHECK(llabs(em71) < SAMPLE_TOL_NS);
	/* SWIRL-103: delivery pauses for `gap`, then the backlog comes at
	 * once. Within the lead nothing happens; a little longer and OBS
	 * underruns: the rest plays whole ticks late, for good; long enough
	 * for discard_if_stopped and OBS clears the source, places the backlog
	 * at its (past) timestamp and adds audio buffering. */
	struct oam_stats st;
	int64_t e80 = model_after_gap(80000000, &st);
	CHECK(llabs(e80) < SAMPLE_TOL_NS && st.underruns == 0 && st.buffering_ticks == 0);
	int64_t e140 = model_after_gap(140000000, &st);
	int64_t ticks140 = (e140 + AFRAME_NS / 2) / AFRAME_NS;
	CHECK(ticks140 >= 1 && llabs(e140 - ticks140 * AFRAME_NS) < SAMPLE_TOL_NS && st.underruns >= 1);
	int64_t e300 = model_after_gap(300000000, &st);
	CHECK(llabs(e300) < SAMPLE_TOL_NS && st.stopped_clears == 1 && st.buffering_ticks > 0);
	printf("model: a pause of 80 / 140 / 300 ms, then the backlog: plays %+.3f / %+.3f / %+.3f ms off "
	       "(the last: OBS cleared the source and added %llu ticks of buffering)\n",
	       (double)e80 / 1e6, (double)e140 / 1e6, (double)e300 / 1e6, (unsigned long long)st.buffering_ticks);
}

/* Mixed positions of the frames the model got since `from`: every mixed
 * sample must play within tol_ns of its own timestamp. */
struct place_result {
	size_t handed;   /* frames handed to OBS since `from` */
	size_t mixed;    /* ...fully mixed */
	size_t off;      /* frames with a mixed sample not within tol */
	size_t lost;     /* frames with samples removed unmixed (not the last
			  * few: OBS clears what is left when a stream stops) */
	int64_t worst_ns;
};

#define STREAM_END_FRAMES 3

static void check_positions(size_t from, int64_t tol_ns, struct place_result *r)
{
	memset(r, 0, sizeof *r);
	size_t n = oam_frame_count();
	for (size_t i = from; i < n; i++) {
		struct oam_frame f;
		if (!oam_frame(i, &f))
			break;
		r->handed++;
		if (f.lost && i + STREAM_END_FRAMES < n)
			r->lost++;
		if (f.mixed == 0)
			continue;
		if (f.mixed == f.frames)
			r->mixed++;
		/* A partly mixed frame counts for its position too. */
		int64_t e = llabs(f.err_min_ns) > llabs(f.err_max_ns) ? f.err_min_ns : f.err_max_ns;
		if (llabs(e) > tol_ns)
			r->off++;
		if (llabs(e) > llabs(r->worst_ns))
			r->worst_ns = e;
	}
}

/* One frame of a schedule: pushed at t0 + (due_ts - ts0) us. */
struct sched {
	const struct frame *f;
	uint64_t ts;     /* the capture time pushed */
	uint64_t due_ts; /* the capture time it is paced by */
	int order;       /* tie-break: lower first */
};

static int cmp_sched(const void *a, const void *b)
{
	const struct sched *x = a, *y = b;
	if (x->order != y->order)
		return x->order - y->order;
	if (x->due_ts != y->due_ts)
		return x->due_ts < y->due_ts ? -1 : 1;
	return x->f->idx < y->f->idx ? -1 : (x->f->idx > y->f->idx ? 1 : 0);
}

static void push_sched(struct swirl_pipeline *p, const struct sched *s, size_t n, uint64_t t0, uint64_t ts0)
{
	for (size_t i = 0; i < n; i++) {
		int64_t due = (int64_t)t0 + ((int64_t)s[i].due_ts - (int64_t)ts0) * 1000;
		int64_t now = (int64_t)os_gettime_ns();
		if (due > now + 50000)
			usleep((useconds_t)((due - now) / 1000));
		swirl_pipeline_push(p, s[i].f->type, s[i].ts, s[i].f->data, s[i].f->len);
	}
}

/* Lets the model mix what was handed, then reads the result. */
static void settle_audio(void)
{
	sleep_ms(300);
	oam_advance(os_gettime_ns());
}

#define RESTART_TS 2000000ULL /* the fixture's second keyframe */
#define RESTART_END_TS 2700000ULL

/* A presentation restart (feed reset) right before a keyframe, the stream
 * continuing at once with its audio `shift_ms` off (the audio capture
 * times jump by that much, paced by the new times): the first audio after
 * the restart is that far from OBS's old chain. Mapping and tick phase
 * (+12 ms) stay, so the plugin's timestamps continue the old ones +
 * shift. */
static void restart_case(double shift_ms)
{
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-shift", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	int64_t shift_us = (int64_t)llround(shift_ms * 1000.0);
	static struct sched before[MAX_FRAMES], after[MAX_FRAMES];
	size_t nb = 0, na = 0;
	for (size_t i = 0; i < g_nframes; i++) {
		const struct frame *f = &g_frames[i];
		bool audio = f->type == SWIRL_FRAME_AUDIO;
		if (f->ts < RESTART_TS) {
			before[nb++] = (struct sched){f, f->ts, f->ts, 0};
		} else if (f->ts < RESTART_END_TS) {
			uint64_t ts = audio ? (uint64_t)((int64_t)f->ts + shift_us) : f->ts;
			/* The keyframe (and its config) first: it gives the tick
			 * phase before any audio comes. */
			int order = f->ts == RESTART_TS && !audio ? 0 : 1;
			after[na++] = (struct sched){f, ts, ts, order};
		}
	}
	qsort(after, na, sizeof after[0], cmp_sched);
	align_start(33.333 - 12.0); /* audio tick phase +12 ms */
	uint64_t t0 = os_gettime_ns(), ts0 = before[0].due_ts;
	push_sched(p, before, nb, t0, ts0);
	/* Until just before the keyframe is due; everything before is in OBS. */
	int64_t due = (int64_t)t0 + ((int64_t)RESTART_TS - (int64_t)ts0) * 1000 - 2000000;
	int64_t now = (int64_t)os_gettime_ns();
	if (due > now)
		usleep((useconds_t)((due - now) / 1000));
	size_t from = oam_frame_count();
	swirl_pipeline_reset(p);
	push_sched(p, after, na, t0, ts0);
	wait_outputs(0, 0);
	settle_audio();
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);
	swirl_pipeline_destroy(p);
	struct place_result before_r, r;
	check_positions(0, 1000000, &before_r);
	check_positions(from, 1000000, &r);
	struct oam_stats ms;
	oam_get_stats(&ms);
	printf("restart, audio %+.0f ms off OBS's chain: %zu frames after (%zu mixed, %zu off > 1 ms, worst %+.2f ms, "
	       "%zu lost), re-placed %llu, OBS moved %llu onto its chain, buffering +%llu ticks\n",
	       shift_ms, r.handed, r.mixed, r.off, (double)r.worst_ns / 1e6, r.lost,
	       (unsigned long long)st.audio_replaced, (unsigned long long)ms.moved,
	       (unsigned long long)ms.buffering_ticks);
	CHECK(before_r.mixed - r.mixed >= 30); /* the part before played too */
	CHECK(r.mixed >= 15);
	CHECK(r.off == 0);
	CHECK(r.lost == 0);
	CHECK(ms.moved == 0); /* OBS never had to move a timestamp */
	CHECK(ms.buffering_ticks == 0);
	CHECK(st.audio_replaced == 1);
}

static void test_restart_shifts(void)
{
	const double shifts[] = {5, 21, 43, 66, 69, 71, 150};
	for (size_t i = 0; i < sizeof shifts / sizeof shifts[0]; i++) {
		restart_case(shifts[i]);
		restart_case(-shifts[i]);
	}
}

/* Audio before any picture (video from the second keyframe on): it starts
 * provisionally with phase 0 after 500 ms and must move to the first
 * picture's tick phase (phase_ms, ±12 ms: always under OBS's 70 ms). */
static void first_picture_case(double phase_ms)
{
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-provisional", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	static struct sched s[MAX_FRAMES];
	size_t n = 0;
	for (size_t i = 0; i < g_nframes; i++) {
		const struct frame *f = &g_frames[i];
		bool video = f->type == SWIRL_FRAME_VIDEO_CONFIG || f->type == SWIRL_FRAME_VIDEO_KEY ||
			     f->type == SWIRL_FRAME_VIDEO_DELTA;
		if (f->ts >= RESTART_END_TS + 200000ULL || (video && f->ts < RESTART_TS))
			continue;
		s[n++] = (struct sched){f, f->ts, f->ts, 0};
	}
	align_start(phase_ms < 0 ? -phase_ms : 33.333 - phase_ms);
	push_sched(p, s, n, os_gettime_ns(), s[0].due_ts);
	wait_outputs(0, 0);
	settle_audio();
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);
	swirl_pipeline_destroy(p);
	struct place_result r;
	check_positions(0, 1000000, &r);
	struct oam_stats ms;
	oam_get_stats(&ms);
	printf("first picture, tick phase %+.1f (stats %+.1f) ms: %zu frames (%zu mixed, %zu off > 1 ms, worst %+.2f ms), "
	       "re-placed %llu, OBS moved %llu onto its chain\n",
	       phase_ms, (double)st.phase_us / 1000.0, r.handed, r.mixed, r.off, (double)r.worst_ns / 1e6,
	       (unsigned long long)st.audio_replaced, (unsigned long long)ms.moved);
	CHECK(llabs(st.phase_us - (int64_t)llround(phase_ms * 1000.0)) <= 1500);
	CHECK(r.mixed >= 40);
	CHECK(r.off == 0);
	CHECK(ms.moved == 0);
	CHECK(ms.buffering_ticks == 0);
	CHECK(st.audio_replaced == 1);
}

static void test_first_picture(void)
{
	first_picture_case(12.0);
	first_picture_case(-12.0);
}

/* --- the resampler on its own (SWIRL-175), simulated time ------------------
 *
 * src/swirl-resample.c with the real libswresample, no pipeline and no real
 * time: a sine in 1024-sample stereo float-planar frames, stamped at
 * (1 + drift) s per 48000 samples (from `from_s` on; before that exactly).
 * Checks the output timeline against the stamps, and the signal: in
 * windows of 1024 samples every 512 (across frame boundaries and the
 * switch-in), a least-squares fit of a sine at the frequency the ratio
 * makes of it; the residual is noise, distortion or a click. */

#define RS_RATE 48000
#define RS_FRAME 1024

struct rs_result {
	double err_max_ms;     /* after 60 s */
	double ppm_last;
	double snr_min_db;     /* worst window */
	double d2_max;         /* largest second difference / the sine's own */
	uint64_t frames_not_1024, jumps;
	bool engaged;
	bool bit_exact;        /* every output sample == its input sample */
};

/* Fits a*sin(w n) + b*cos(w n) + c to x[0..n); returns the residual power
 * and the signal power in *sig. */
static double fit_sine(const float *x, int n, double w, double *sig)
{
	double m[3][4] = {{0}};
	for (int i = 0; i < n; i++) {
		double v[3] = {sin(w * i), cos(w * i), 1.0};
		for (int r = 0; r < 3; r++) {
			for (int c = 0; c < 3; c++)
				m[r][c] += v[r] * v[c];
			m[r][3] += v[r] * x[i];
		}
	}
	for (int c = 0; c < 3; c++) { /* Gauss-Jordan, well conditioned */
		for (int r = 0; r < 3; r++) {
			if (r == c)
				continue;
			double k = m[r][c] / m[c][c];
			for (int j = c; j < 4; j++)
				m[r][j] -= k * m[c][j];
		}
	}
	double a = m[0][3] / m[0][0], b = m[1][3] / m[1][1], cc = m[2][3] / m[2][2];
	double res = 0, s = 0;
	for (int i = 0; i < n; i++) {
		double f = a * sin(w * i) + b * cos(w * i);
		double e = x[i] - (f + cc);
		res += e * e;
		s += f * f;
	}
	*sig = s;
	return res;
}

static void rs_case(const char *name, double freq, double drift_ppm, double from_s, double seconds, double jump_at_s,
		    double jump_ms, struct rs_result *r)
{
	memset(r, 0, sizeof *r);
	r->snr_min_db = 1e9;
	r->bit_exact = true;
	struct swirl_resampler *rs = swirl_resampler_create();
	CHECK(rs != NULL);
	size_t frames = (size_t)(seconds * RS_RATE / RS_FRAME);
	size_t cap = frames * RS_FRAME + frames * RS_FRAME / 100 + 4096;
	float *outv = malloc(cap * sizeof *outv);
	float *ppm_at = malloc(cap * sizeof *ppm_at); /* the ratio an output sample was made at */
	float l[RS_FRAME], rr[RS_FRAME];
	size_t on = 0;
	const double t0 = 5e9;
	for (size_t n = 0; n < frames; n++) {
		for (int i = 0; i < RS_FRAME; i++) {
			double k = (double)(n * RS_FRAME + (size_t)i);
			l[i] = (float)(0.5 * sin(2.0 * M_PI * freq * k / RS_RATE));
			rr[i] = -l[i];
		}
		double t = (double)n * RS_FRAME * 1e9 / RS_RATE, t_s = t / 1e9;
		double ts = t0 + t;
		if (t_s > from_s)
			ts += (t_s - from_s) * 1e9 * drift_ppm * 1e-6;
		if (jump_at_s > 0 && t_s >= jump_at_s)
			ts += jump_ms * 1e6;
		ts = floor(ts / 1000.0) * 1000.0; /* whole µs, as the protocol carries it */
		const uint8_t *data[2] = {(const uint8_t *)l, (const uint8_t *)rr};
		struct swirl_rs_out o;
		memset(&o, 0, sizeof o);
		if (!swirl_resampler_running(rs, AV_SAMPLE_FMT_FLTP, 2, RS_RATE)) {
			swirl_resampler_start(rs, data, RS_FRAME, AV_SAMPLE_FMT_FLTP, 2, RS_RATE, (int64_t)ts, 0.0);
			o.data[0] = data[0];
			o.data[1] = data[1];
			o.frames = RS_FRAME;
		} else {
			enum swirl_rs_result res = swirl_resampler_process(rs, data, RS_FRAME, (int64_t)ts, &o);
			if (res == SWIRL_RS_JUMP) {
				r->jumps++;
				continue; /* the pipeline re-places; the next frame starts a new timeline */
			}
			CHECK(res == SWIRL_RS_OUT);
			const struct swirl_rs_loop *lp = swirl_resampler_loop(rs);
			double e = fabs((double)lp->err_ns) / 1e6;
			if (t_s >= 60.0 && lp->over_ns == 0 && e > r->err_max_ms)
				r->err_max_ms = e;
			r->ppm_last = lp->ppm;
		}
		if (o.frames != RS_FRAME)
			r->frames_not_1024++;
		const float *ol = (const float *)o.data[0], *orr = (const float *)o.data[1];
		double ppm = swirl_resampler_loop(rs)->ppm;
		for (uint32_t i = 0; i < o.frames && on < cap; i++) {
			if (ol[i] != -orr[i])
				CHECK(!"channels differ");
			outv[on] = ol[i];
			ppm_at[on] = (float)ppm;
			if (on < frames * RS_FRAME && ol[i] != (float)(0.5 * sin(2.0 * M_PI * freq * (double)on / RS_RATE)))
				r->bit_exact = false;
			on++;
		}
		if (swirl_resampler_engaged(rs))
			r->engaged = true;
	}
	/* The signal: windows of 1024 every 512, from the second window. */
	const double w0 = 2.0 * M_PI * freq / RS_RATE;
	const double d2_sine = 0.5 * w0 * w0;
	for (size_t s = RS_FRAME; s + RS_FRAME <= on; s += RS_FRAME / 2) {
		double ppm = ppm_at[s + RS_FRAME / 2];
		double sig, res = fit_sine(outv + s, RS_FRAME, w0 / (1.0 + ppm * 1e-6), &sig);
		double snr = res > 0 ? 10.0 * log10(sig / res) : 200.0;
		if (snr < r->snr_min_db)
			r->snr_min_db = snr;
	}
	for (size_t j = 1; j + 1 < on; j++) {
		double d2 = fabs((double)outv[j + 1] - 2.0 * outv[j] + outv[j - 1]) / d2_sine;
		if (d2 > r->d2_max)
			r->d2_max = d2;
	}
	printf("resampler %s: %.0f Hz, %+.0f ppm from %.0f s, %.0f s: ratio %+.1f ppm, error max %.3f ms (after 60 s), "
	       "%s, %s, SNR min %.1f dB, 2nd difference max %.3f x the sine's, frames not 1024 %llu, jumps %llu\n",
	       name, freq, drift_ppm, from_s, seconds, r->ppm_last, r->err_max_ms,
	       r->engaged ? "libswresample in" : "pass-through", r->bit_exact ? "bit-exact" : "not bit-exact",
	       r->snr_min_db, r->d2_max, (unsigned long long)r->frames_not_1024, (unsigned long long)r->jumps);
	free(outv);
	free(ppm_at);
	swirl_resampler_destroy(rs);
}

static void test_resampler(void)
{
	struct rs_result r;
	/* Sample-continuous stamps (µs-rounded): never switched in, every
	 * sample unchanged, 1024 out per 1024 in. */
	rs_case("exact stamps", 997.0, 0.0, 0.0, 300.0, 0, 0, &r);
	CHECK(!r.engaged && r.bit_exact && r.frames_not_1024 == 0 && r.err_max_ms <= 0.001 && r.jumps == 0);
	/* +500 / -300 ppm from the start, 5 min: the timeline follows the
	 * stamps within 2 ms, no click, SNR >= 60 dB. */
	const double drifts[] = {500.0, -300.0};
	for (size_t i = 0; i < 2; i++) {
		rs_case("drift", 997.0, drifts[i], 0.0, 300.0, 0, 0, &r);
		CHECK(r.engaged && r.jumps == 0);
		CHECK(r.err_max_ms <= 2.0);
		CHECK(fabs(r.ppm_last - drifts[i]) <= 5.0);
		CHECK(r.snr_min_db >= 60.0);
		CHECK(r.d2_max <= 1.05);
	}
	/* High frequency, and the switch-in in the middle of a sine (exact for
	 * 20 s, then +500 ppm): no transient where libswresample takes over. */
	rs_case("drift", 9973.0, 500.0, 0.0, 120.0, 0, 0, &r);
	CHECK(r.snr_min_db >= 60.0 && r.err_max_ms <= 2.0);
	rs_case("switch-in", 997.0, 500.0, 20.0, 120.0, 0, 0, &r);
	CHECK(r.engaged && r.snr_min_db >= 60.0 && r.d2_max <= 1.05 && r.err_max_ms <= 2.0);
	/* A jump of 80 ms: reported once (the pipeline re-places), then the
	 * new timeline runs on. */
	rs_case("jump", 997.0, 200.0, 0.0, 120.0, 60.0, 80.0, &r);
	CHECK(r.jumps == 1 && r.err_max_ms <= 2.0);
}

/* --- drifting stamps end to end (SWIRL-175), real time ---------------------
 *
 * drift_case() streams the fixture looped for `seconds` with every stamp
 * (audio and video) running at (1 + ppm) s per second of media, released
 * at its stamp: the phone's sample clock against the ingest's release
 * clock (`release` mode). OBS's model plays the audio sample-continuously
 * at 48 kHz on the timestamps the plugin hands over; the audio "played" of
 * an input frame is where the model mixed the output frame made of it,
 * minus the frame's own stamp (mapped + tick phase). With bursts, every
 * 10 s three audio frames are held and released with the fourth (an
 * ingest silent-fill burst within the lead: frames arriving together,
 * stamped in the past). */

struct drift_result {
	size_t audio, audio_expected, pictures, pictures_expected;
	double played_max_ms;  /* |played - own stamp|, after settle */
	double played_mean_ms; /* after settle */
	double played_end_ms;  /* mean over the last 5 s */
	double av_mean_ms;     /* picture tick - its audio's place, mean */
	double av_max_ms;      /* ...largest |error| (the tick rounding: half a frame) */
	double seconds;
	struct oam_stats ms;
	struct swirl_decode_stats st;
	size_t not_mixed;
};

static void drift_case(double ppm, double seconds, bool bursts, bool resample, struct drift_result *r)
{
	memset(r, 0, sizeof *r);
	if (resample)
		unsetenv("SWL_PLUGIN_RESAMPLE");
	else
		setenv("SWL_PLUGIN_RESAMPLE", "0", 1);
	/* The schedule: rate_schedule's frames, re-stamped with the drift. */
	size_t nv, na;
	rate_schedule(30.0, 0.0, seconds, &nv, &na);
	const double k = 1.0 + ppm * 1e-6;
	size_t vi = 0, ai = 0;
	for (size_t i = 0; i < g_rate_n; i++) {
		struct frame *f = &g_rate_frames[i];
		if (f->type == SWIRL_FRAME_AUDIO) {
			f->ts = (uint64_t)llround(1e6 + (double)ai * 1024.0 * 1e6 / 48000.0 * k);
			ai++;
		} else if (f->type == SWIRL_FRAME_VIDEO_KEY || f->type == SWIRL_FRAME_VIDEO_DELTA) {
			f->ts = (uint64_t)llround(1e6 + (double)vi * 1e6 / 30.0 * k);
			vi++;
		}
	}
	/* A keyframe's config goes with it (the next keyframe after it). */
	for (size_t i = 0; i < g_rate_n; i++) {
		if (g_rate_frames[i].type != SWIRL_FRAME_VIDEO_CONFIG)
			continue;
		for (size_t j = i + 1; j < g_rate_n; j++) {
			if (g_rate_frames[j].type == SWIRL_FRAME_VIDEO_KEY) {
				g_rate_frames[i].ts = g_rate_frames[j].ts;
				break;
			}
		}
	}
	struct sched *s = malloc(g_rate_n * sizeof *s);
	uint64_t *ats = malloc(na * sizeof *ats); /* audio frame n's stamp */
	ai = 0;
	for (size_t i = 0; i < g_rate_n; i++) {
		struct frame *f = &g_rate_frames[i];
		f->idx = i;
		s[i] = (struct sched){f, f->ts, f->ts, 0};
		if (f->type == SWIRL_FRAME_AUDIO)
			ats[ai++] = f->ts;
	}
	if (bursts) {
		/* Audio frames 3 of every 470 (~10 s) wait for the next one. */
		size_t n = 0; /* audio frames appear in order */
		for (size_t i = 0; i < g_rate_n; i++) {
			if (s[i].f->type != SWIRL_FRAME_AUDIO)
				continue;
			if (n >= 470 && n % 470 < 3 && n + 3 - n % 470 < na)
				s[i].due_ts = ats[n + 3 - n % 470];
			n++;
		}
	}
	qsort(s, g_rate_n, sizeof *s, cmp_sched);
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-drift", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	unsetenv("SWL_PLUGIN_RESAMPLE");
	CHECK(p != NULL);
	align_start(33.333 - 12.0); /* audio tick phase +12 ms */
	push_sched(p, s, g_rate_n, os_gettime_ns(), s[0].due_ts);
	wait_outputs(nv, na - 3);
	settle_audio();
	swirl_pipeline_get_stats(p, &r->st);
	swirl_pipeline_destroy(p);
	oam_get_stats(&r->ms);

	swirl_mutex_lock(&g_out_lock);
	size_t nout = g_audio_n < MAX_TS ? g_audio_n : MAX_TS;
	size_t skip = na > g_audio_n ? na - g_audio_n : 0;
	r->audio = g_audio_n;
	r->audio_expected = na;
	r->pictures = g_video_n;
	r->pictures_expected = nv;
	/* The first handed frame went at its own stamp: mapping offset + tick
	 * phase. Output j is made of input skip + j (none dropped after the
	 * first picture: checked by the counts). */
	double offph = (double)g_audio_ts[0] - (double)ats[skip] * 1000.0;
	/* With libswresample in, an output frame's first sample is the input
	 * sample `held` before its input frame's first. */
	double held = r->st.resample_engaged ? (double)r->st.resample_held_us * 1000.0 : 0.0;
	double sum = 0, sum_end = 0;
	size_t n_stat = 0, n_end = 0;
	const double settle_s = seconds > 90 ? 60.0 : 20.0;
	for (size_t j = 0; j < nout && j < oam_frame_count(); j++) {
		struct oam_frame f;
		oam_frame(j, &f);
		if (f.mixed == 0) {
			if (j + STREAM_END_FRAMES < nout)
				r->not_mixed++;
			continue;
		}
		/* Where its first sample played - the input frame's own stamp. */
		double own = (double)ats[skip + j] * 1000.0 + offph - held;
		double played = ((double)g_audio_ts[j] + (double)f.err_min_ns - own) / 1e6;
		double t_s = (double)(ats[skip + j] - ats[0]) / 1e6;
		if (t_s >= settle_s) {
			if (fabs(played) > r->played_max_ms)
				r->played_max_ms = fabs(played);
			sum += played;
			n_stat++;
		}
		if (t_s >= seconds - 5.0) {
			sum_end += played;
			n_end++;
		}
	}
	r->played_mean_ms = n_stat ? sum / (double)n_stat : 0;
	r->played_end_ms = n_end ? sum_end / (double)n_end : 0;
	/* A/V: each picture's tick against where the audio of its stamp is
	 * placed (its stamp mapped + the tick phase, as for the audio). */
	size_t nvid = g_video_n < MAX_TS ? g_video_n : MAX_TS;
	double av = 0;
	int64_t voff = nvid ? (int64_t)g_video_ts[0] - (int64_t)llround(1e6) * 1000 : 0;
	double phase = offph - (double)voff;
	for (size_t i = 0; i < nvid; i++) {
		double vts = (double)(uint64_t)llround(1e6 + (double)i * 1e6 / 30.0 * k) * 1000.0 + (double)voff;
		double e = ((double)display_tick(g_video_at[i]) - (vts + phase)) / 1e6;
		av += e;
		if (fabs(e) > r->av_max_ms)
			r->av_max_ms = fabs(e);
	}
	r->av_mean_ms = nvid ? av / (double)nvid : 0;
	r->seconds = seconds;
	swirl_mutex_unlock(&g_out_lock);
	printf("drift %+.0f ppm, %.0f s%s, resampling %s: %zu/%zu audio, %zu/%zu pictures; audio played vs its stamp "
	       "(after %.0f s): max %.2f ms, mean %+.2f ms, last 5 s %+.2f ms; A/V mean %+.2f ms, max %.2f; ratio %+.1f ppm, "
	       "ts error %+.2f ms; OBS moved %llu onto its chain, placed %llu, buffering +%llu ticks; re-placed %llu, "
	       "ts jumps %llu, late %llu, not mixed %zu\n",
	       ppm, seconds, bursts ? " with bursts" : "", resample ? "on" : "off", r->audio, r->audio_expected,
	       r->pictures, r->pictures_expected, settle_s, r->played_max_ms, r->played_mean_ms, r->played_end_ms,
	       r->av_mean_ms, r->av_max_ms, r->st.resample_ppm, (double)r->st.audio_ts_err_us / 1000.0,
	       (unsigned long long)r->ms.moved, (unsigned long long)r->ms.placed,
	       (unsigned long long)r->ms.buffering_ticks, (unsigned long long)r->st.audio_replaced,
	       (unsigned long long)r->st.audio_ts_jumps, (unsigned long long)r->st.audio_late, r->not_mixed);
	free(s);
	free(ats);
}

static void check_drift(const struct drift_result *r, double ppm)
{
	CHECK(r->pictures == r->pictures_expected);
	CHECK(r->audio + 3 >= r->audio_expected);
	CHECK(r->played_max_ms <= 2.0);
	CHECK(fabs(r->played_mean_ms) <= 1.0);
	CHECK(r->ms.moved == 0);          /* OBS never moved a timestamp */
	CHECK(r->ms.placed == 1);         /* placed once, at the start */
	CHECK(r->ms.buffering_ticks == 0);
	CHECK(r->st.audio_replaced == 0);
	CHECK(r->st.audio_ts_jumps == 0);
	CHECK(r->st.audio_late == 0);
	CHECK(r->not_mixed == 0);
	CHECK(r->st.resample_on && r->st.resample_engaged);
	/* The loop settles in about a minute. */
	CHECK(fabs(r->st.resample_ppm - ppm) <= (r->seconds >= 120 ? 5.0 : 40.0));
	/* Pictures stay on the tick nearest their audio (the tick rule is
	 * unchanged): within half a frame, + the audio's 2 ms, + 1 ms. */
	CHECK(r->av_max_ms <= (double)TICK_NS / 2e6 + 3.0);
}

static void test_drift(void)
{
	struct drift_result r;
	drift_case(500.0, 40.0, false, true, &r);
	check_drift(&r, 500.0);
	drift_case(-300.0, 40.0, true, true, &r);
	check_drift(&r, -300.0);
	/* Without the resampler (SWL_PLUGIN_RESAMPLE=0, the direct stamps):
	 * OBS keeps the audio sample-continuous, so it falls behind its
	 * stamps by the drift (20 ms in 40 s) and A/V with it. */
	drift_case(500.0, 40.0, false, false, &r);
	CHECK(r.played_end_ms <= -15.0);
	CHECK(!r.st.resample_on);
}

#ifdef SWIRL_FAULT_INJECTION
/* --- presentation delay fault (SWIRL-177) ----------------------------------
 *
 * The OBS check of the back-pressure needs high slack, and no real feed has
 * it any more. The test-only source setting fault_present_delay_ms
 * (swirl_pipeline_fault_present_delay) presents a source's audio and
 * pictures that much later than the presentation clock maps them, so the
 * pictures are ready that much earlier before their ticks. present_case()
 * streams an exact 30 fps schedule in real time (normal slack: the 80 ms
 * margin), sets the delay to start_ms before the first frame, holds it for
 * lead_s, ramps it to end_ms at ms_per_s in steps of step_ms (as the OBS
 * run does with SetInputSettings) and holds it for tail_s. The slack min
 * must rise by the ramp, no picture may be early and nothing may
 * re-anchor. The error of a picture is its tick minus where its audio
 * goes (its mapped time + the audio tick phase, both carrying the delay).
 * Pictures can only be on ticks: while the delay moves the mapping against
 * the tick grid, the tick rule (SWIRL-101) keeps each picture on the tick
 * nearest its audio, so the error sweeps through +-half a frame (plus the
 * slip band) as for a camera off OBS's rate. While the delay is constant
 * it stays put within 1 ms: 0 before the ramp, the ramp's remainder modulo
 * a frame interval after it (0 for 600 ms at 30 fps, 18 frames). The
 * audio follows its moving stamps by resampling (at most SWIRL_RS_MAX_PPM:
 * up to about 3 ms/s); its timeline's worst error against its stamps is
 * the rest of the A/V error. */

struct present_result {
	size_t pictures, expected, audio, audio_expected;
	size_t off_tick;    /* pictures not on the tick nearest their audio */
	size_t early_shown; /* ...of those, shown before it */
	double worst_ms;    /* worst error */
	size_t lead_n, tail_n;
	double lead_min_ms, lead_max_ms; /* error range before the ramp */
	double tail_min_ms, tail_max_ms; /* ...from 1 s after it */
	double slack_before_ms; /* slack min during the lead (delay start_ms) */
	double slack_after_ms;  /* slack min from 1 s after the ramp to the end (end_ms) */
	double rs_err_max_ms;   /* audio timeline against its stamps, worst after the lead */
	double rs_mean_ppm;
	int warnings;
	uint64_t anchors;
	struct oam_stats ms;
	struct swirl_decode_stats st;
};

static double present_delay_at(double t_s, double start_ms, double end_ms, double ms_per_s, double step_ms,
			       double lead_s)
{
	if (t_s < lead_s)
		return start_ms;
	double up = floor((t_s - lead_s) * ms_per_s / step_ms) * step_ms;
	return end_ms >= start_ms ? fmin(start_ms + up, end_ms) : fmax(start_ms - up, end_ms);
}

static void present_case(double start_ms, double end_ms, double ms_per_s, double step_ms, double lead_s,
			 double tail_s, struct present_result *r)
{
	memset(r, 0, sizeof *r);
	double ramp_s = fabs(end_ms - start_ms) / ms_per_s;
	double seconds = lead_s + ramp_s + tail_s;
	size_t nv, na;
	rate_schedule(30.0, 0.0, seconds, &nv, &na);
	reset_outputs();
	swirl_clock_reset(g_clock);
	atomic_store(&g_slack_warnings, 0);
	struct swirl_pipeline *p = swirl_pipeline_create(fake_source(), "test-present", SWIRL_DECODER_SOFTWARE,
							 g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	swirl_pipeline_get_stats(p, &r->st);
	uint64_t anchors0 = r->st.clock_anchors;
	uint32_t delay = (uint32_t)llround(start_ms);
	swirl_pipeline_fault_present_delay(p, delay);
	align_start(33.333 - 12.0); /* audio tick phase +12 ms */
	uint64_t t0 = os_gettime_ns();
	uint64_t ts0 = g_rate_frames[0].ts;
	bool lead_done = false, after_started = false;
	struct swirl_resample_window rw;
	for (size_t i = 0; i < g_rate_n; i++) {
		uint64_t due = t0 + (g_rate_frames[i].ts - ts0) * 1000ULL;
		uint64_t now = os_gettime_ns();
		if (due > now + 50000ULL)
			usleep((useconds_t)((due - now) / 1000ULL));
		double t_s = (double)(g_rate_frames[i].ts - ts0) / 1e6;
		if (!lead_done && t_s >= lead_s) {
			lead_done = true;
			r->slack_before_ms = (double)swirl_pipeline_take_slack_min(p) / 1000.0;
			swirl_pipeline_take_resample(p, &rw); /* the audio's start is not counted */
		}
		if (!after_started && t_s >= lead_s + ramp_s + 1.0) {
			after_started = true;
			(void)swirl_pipeline_take_slack_min(p);
		}
		uint32_t want =
			(uint32_t)llround(present_delay_at(t_s, start_ms, end_ms, ms_per_s, step_ms, lead_s));
		if (want != delay) {
			delay = want;
			swirl_pipeline_fault_present_delay(p, delay);
		}
		swirl_pipeline_push(p, g_rate_frames[i].type, g_rate_frames[i].ts, g_rate_frames[i].data,
				    g_rate_frames[i].len);
	}
	wait_outputs(nv, na - 3);
	settle_audio();
	r->slack_after_ms = (double)swirl_pipeline_take_slack_min(p) / 1000.0;
	swirl_pipeline_take_resample(p, &rw);
	r->rs_err_max_ms = (double)rw.err_max_ns / 1e6;
	r->rs_mean_ppm = rw.mean_ppm;
	swirl_pipeline_get_stats(p, &r->st);
	r->anchors = r->st.clock_anchors - anchors0;
	swirl_pipeline_destroy(p);
	oam_get_stats(&r->ms);
	r->warnings = atomic_load(&g_slack_warnings);

	swirl_mutex_lock(&g_out_lock);
	size_t n = g_video_n < MAX_TS ? g_video_n : MAX_TS;
	r->pictures = g_video_n;
	r->expected = nv;
	r->audio = g_audio_n;
	r->audio_expected = na;
	/* Each picture's timestamp is its mapped time with the delay it got;
	 * its audio goes the audio tick phase later (the plugin's, as the
	 * audio may be re-placed: dropped frames would shift a count). */
	double phase = (double)r->st.phase_us * 1000.0;
	const double half = (double)TICK_NS / 2e6;
	double worst = 0;
	r->lead_min_ms = r->tail_min_ms = INFINITY;
	r->lead_max_ms = r->tail_max_ms = -INFINITY;
	for (size_t i = 0; i < n; i++) {
		double err = ((double)display_tick(g_video_at[i]) - ((double)g_video_ts[i] + phase)) / 1e6;
		/* The tick nearest its audio, within the slip band (2 ms past
		 * the middle) and 1 ms. */
		if (fabs(err) > half + 3.0) {
			r->off_tick++;
			if (err < 0)
				r->early_shown++;
		}
		if (fabs(err) > fabs(worst))
			worst = err;
		double t_s = (double)i / 30.0;
		if (t_s < lead_s - 0.2) {
			r->lead_n++;
			r->lead_min_ms = fmin(r->lead_min_ms, err);
			r->lead_max_ms = fmax(r->lead_max_ms, err);
		} else if (t_s >= lead_s + ramp_s + 1.0) {
			r->tail_n++;
			r->tail_min_ms = fmin(r->tail_min_ms, err);
			r->tail_max_ms = fmax(r->tail_max_ms, err);
		}
	}
	r->worst_ms = worst;
	swirl_mutex_unlock(&g_out_lock);
	printf("present delay %.0f -> %.0f ms at %.1f ms/s (steps %.0f ms), %.0f s: %zu/%zu pictures, %zu/%zu audio; "
	       "off tick %zu (early %zu), worst %+.2f ms, before the ramp %+.2f..%+.2f, after it %+.2f..%+.2f ms; late "
	       "%llu, early %llu, held %llu, pending max %d; slack min "
	       "%.1f -> %.1f ms (%+.1f), last %.1f ms; audio timeline error max %.2f ms, %+.0f ppm mean; re-placed "
	       "%llu, ts jumps %llu, late %llu; OBS placed %llu, moved %llu; anchors %llu, overflows %llu, "
	       "warnings %d\n",
	       start_ms, end_ms, ms_per_s, step_ms, seconds, r->pictures, r->expected, r->audio, r->audio_expected,
	       r->off_tick, r->early_shown, r->worst_ms, r->lead_min_ms, r->lead_max_ms, r->tail_min_ms,
	       r->tail_max_ms, (unsigned long long)r->st.late_pictures,
	       (unsigned long long)r->st.early_pictures, (unsigned long long)r->st.held_pictures, r->st.pending_max,
	       r->slack_before_ms, r->slack_after_ms, r->slack_after_ms - r->slack_before_ms,
	       (double)r->st.slack_us / 1000.0, r->rs_err_max_ms, r->rs_mean_ppm,
	       (unsigned long long)r->st.audio_replaced, (unsigned long long)r->st.audio_ts_jumps,
	       (unsigned long long)r->st.audio_late, (unsigned long long)r->ms.placed, (unsigned long long)r->ms.moved,
	       (unsigned long long)r->anchors, (unsigned long long)r->st.overflows, r->warnings);
}

/* The audio timeline's allowed error against its stamps while the delay
 * ramps at 2 ms/s: the resampling loop lags a ramp until it has its rate
 * (critically damped at 0.1 / s: ramp / (0.1 / s * e) = 7.4 ms, plus the
 * 2 ms steps and its 1 s filter; 9.0 ms measured). */
#define PRESENT_RS_TOL_MS 12.0

/* warnings: the "picture slack" warnings expected (-1: not checked).
 * audio_follows: the ramp is slow enough for the resampler (no
 * re-placement); its timeline then stays within PRESENT_RS_TOL_MS. */
static void check_present(const struct present_result *r, double start_ms, double end_ms, int warnings,
			  bool audio_follows)
{
	CHECK(r->pictures == r->expected);
	CHECK(r->st.early_pictures == 0);
	CHECK(r->early_shown == 0);
	CHECK(r->st.late_pictures <= 2);
	CHECK(r->off_tick <= r->st.late_pictures);
	/* Constant delay: on the tick of its audio within 1 ms; after the ramp
	 * the error is its remainder modulo a frame interval (either tick
	 * around it, by the slip hysteresis). */
	const double frame = (double)TICK_NS / 1e6;
	double rem = fmod(end_ms - start_ms, frame);
	if (rem < 0)
		rem += frame;
	double mid = (r->tail_min_ms + r->tail_max_ms) / 2.0;
	CHECK(r->lead_n > 0 && r->tail_n > 0);
	CHECK(r->lead_min_ms >= -1.0 && r->lead_max_ms <= 1.0);
	CHECK(r->tail_max_ms - r->tail_min_ms <= 2.0);
	CHECK(fabs(mid + rem) <= 1.0 || fabs(mid + rem - frame) <= 1.0);
	CHECK(r->st.pending_max >= 1 && r->st.pending_max <= SWIRL_MAX_PENDING);
	CHECK(r->st.held_pictures > 0);
	CHECK(r->st.overflows == 0);
	CHECK(r->st.decode_errors == 0);
	CHECK(r->anchors == 1); /* the first frame's: the delay never re-anchors */
	CHECK(r->st.audio_late == 0);
	/* The slack min rises by the ramp; the last slack is the margin plus
	 * the delay. */
	CHECK(fabs(r->slack_after_ms - r->slack_before_ms - (end_ms - start_ms)) <= 20.0);
	CHECK(fabs((double)r->st.slack_us / 1000.0 - (PRESENT_MARGIN_MS + end_ms)) <= 20.0);
	if (warnings >= 0)
		CHECK(r->warnings == warnings);
	if (audio_follows) {
		CHECK(r->audio + 3 >= r->audio_expected);
		CHECK(r->st.audio_replaced == 0 && r->st.audio_ts_jumps == 0);
		CHECK(r->ms.placed == 1 && r->ms.moved == 0);
		CHECK(r->rs_err_max_ms <= PRESENT_RS_TOL_MS);
	}
}

static void test_present_delay(void)
{
	base_get_log_handler(&g_prev_log, &g_prev_log_param);
	base_set_log_handler(test_log, NULL);
	struct present_result r;
	/* 0 -> 600 ms in 20 s (3 ms every 100 ms): the pictures and the slack
	 * (above 8 frames from ~190 ms on: held, warned once). Faster than the
	 * audio can follow by resampling: it is re-placed at its stamps (not
	 * checked here; the OBS run ramps at 2 ms/s, below). */
	present_case(0.0, 600.0, 30.0, 3.0, 3.0, 5.0, &r);
	check_present(&r, 0.0, 600.0, 1, false);
	/* At the OBS run's speed (2 ms every second), from 300 ms: held from
	 * the start, the audio follows by resampling, never re-placed. The full
	 * 0 -> 600 ms at 2 ms/s (5 min): --present 0 600 2. */
	present_case(300.0, 340.0, 2.0, 2.0, 3.0, 10.0, &r);
	check_present(&r, 300.0, 340.0, 1, true);
	base_set_log_handler(g_prev_log, g_prev_log_param);
}
#endif

/* --- the ingest clock against OBS's (SWIRL-102), real time ------------------
 *
 * clock_case() streams the fixture looped for `seconds` on exact stamps
 * (30 fps, 1024 samples per 21333 µs: the ingest's clock), but released
 * against OBS's clock as if the ingest clock ran `ppm` fast: a frame
 * stamped ts reaches the plugin at t0 + (ts - ts0) / (1 + ppm). Every
 * video frame carries the same capture age (1 s at the callback, as the
 * core reports it when its clock sync follows the drift), so the latency
 * is flat exactly when the presentation keeps pace with the arrivals.
 * Without the slew the slack and the latency move by the drift (+200 ppm:
 * +12 ms per minute).
 *
 * The latency a picture gets is that of the OBS tick it is shown on: its
 * mapped time + the audio tick phase, rounded to the tick grid. With the
 * slew the stamps run at the arrivals' rate, which is not OBS's tick rate
 * (30 fps on a +200 ppm clock is 30.006 fps on OBS's), so that rounding
 * sweeps through a frame interval, like a camera off OBS's rate (SWIRL-101:
 * within half a frame around the audio, one dropped picture per sweep).
 * So the checks are on the latency without the rounding (= capture age +
 * slack + phase, per 2 s window of pictures) and on the rounding staying
 * within half a frame; the plugin's own latency windows are printed. */

struct clock_result {
	size_t audio, audio_expected, pictures, pictures_expected;
	double lat_ref_ms;        /* the plugin's first 2 s window */
	double lat_dev_all_ms;    /* |plugin window - ref| over the whole run (incl. the tick rounding) */
	double lat_end_ms;        /* the last window - ref */
	double pres_dev_max_ms;   /* |latency without the rounding, 2 s window - the first| after settle */
	double round_min_ms, round_max_ms; /* the tick rounding (tick - mapped - phase) */
	uint64_t anchors;         /* of this run */
	double slack_dev_max_ms;  /* |picture slack - the first's| after settle */
	double played_max_ms;     /* |audio played - its own stamp| after settle */
	double played_mean_ms;
	double av_max_ms;         /* |picture tick - its audio's place| */
	struct oam_stats ms;
	struct swirl_decode_stats st;
	size_t not_mixed;
};

#define CLOCK_LAT_WINDOW_NS 2000000000ULL
#define CLOCK_AGE_US 1000000

static void clock_case(double ppm, double seconds, double settle_s, struct swirl_clock *clock, struct clock_result *r)
{
	memset(r, 0, sizeof *r);
	size_t nv, na;
	rate_schedule(30.0, 0.0, seconds, &nv, &na);
	const double k = 1.0 + ppm * 1e-6;
	uint64_t *vts = malloc(nv * sizeof *vts);    /* video frame i's stamp */
	uint64_t *varr = malloc(nv * sizeof *varr);  /* ...its push time */
	uint64_t *ats = malloc(na * sizeof *ats);    /* audio frame n's stamp */
	size_t nwin = (size_t)(seconds * 1e9 / (double)CLOCK_LAT_WINDOW_NS) + 4;
	double *lat = calloc(nwin, sizeof *lat);
	size_t vi = 0, ai = 0, wi = 0;
	reset_outputs();
	swirl_clock_reset(clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-clock", SWIRL_DECODER_SOFTWARE, clock, on_keyframe, NULL);
	CHECK(p != NULL);
	swirl_pipeline_get_stats(p, &r->st);
	uint64_t anchors0 = r->st.clock_anchors; /* the clock's count so far */
	align_start(33.333 - 12.0); /* audio tick phase +12 ms */
	uint64_t t0 = os_gettime_ns(), ts0 = g_rate_frames[0].ts;
	uint64_t next_win = t0 + CLOCK_LAT_WINDOW_NS;
	for (size_t i = 0; i < g_rate_n; i++) {
		const struct frame *f = &g_rate_frames[i];
		uint64_t due = t0 + (uint64_t)llround((double)(f->ts - ts0) * 1000.0 / k);
		uint64_t now = os_gettime_ns();
		if (due > now + 50000ULL)
			usleep((useconds_t)((due - now) / 1000ULL));
		now = os_gettime_ns();
		if (now >= next_win) {
			struct swirl_latency_window w;
			swirl_pipeline_take_latency(p, &w);
			if (wi < nwin)
				lat[wi++] = w.n ? (double)swirl_latency_mean(&w) / 1e6 : NAN;
			next_win += CLOCK_LAT_WINDOW_NS;
		}
		swirl_frame_timing t;
		memset(&t, 0, sizeof t);
		bool video = f->type == SWIRL_FRAME_VIDEO_KEY || f->type == SWIRL_FRAME_VIDEO_DELTA;
		if (video) {
			t.has_capture_age = 1;
			t.capture_age_us = CLOCK_AGE_US;
			if (vi < nv) {
				vts[vi] = f->ts;
				varr[vi] = now;
			}
			vi++;
		} else if (f->type == SWIRL_FRAME_AUDIO && ai < na) {
			ats[ai++] = f->ts;
		}
		swirl_pipeline_push_timed(p, f->type, f->ts, f->data, f->len, video ? &t : NULL, now);
	}
	wait_outputs(nv, na - 3);
	settle_audio();
	swirl_pipeline_get_stats(p, &r->st);
	r->anchors = r->st.clock_anchors - anchors0;
	swirl_pipeline_destroy(p);
	oam_get_stats(&r->ms);

	swirl_mutex_lock(&g_out_lock);
	size_t nvid = g_video_n < MAX_TS ? g_video_n : MAX_TS;
	size_t nout = g_audio_n < MAX_TS ? g_audio_n : MAX_TS;
	size_t skip = na > g_audio_n ? na - g_audio_n : 0;
	r->audio = g_audio_n;
	r->audio_expected = na;
	r->pictures = g_video_n;
	r->pictures_expected = nv;
	/* The plugin's latency windows (with the tick rounding). */
	r->lat_ref_ms = wi ? lat[0] : NAN;
	for (size_t w = 1; w < wi; w++) {
		if (isnan(lat[w]))
			continue;
		double d = fabs(lat[w] - r->lat_ref_ms);
		if (d > r->lat_dev_all_ms)
			r->lat_dev_all_ms = d;
		r->lat_end_ms = lat[w] - r->lat_ref_ms;
	}
	/* Per picture: latency = age + shown tick - callback (the plugin's
	 * formula), rounding = shown tick - (mapped + phase). Without the
	 * rounding, per 2 s window of pictures: flat against the first. */
	double phase_ns = (double)r->st.phase_us * 1000.0;
	r->round_min_ms = 1e9;
	r->round_max_ms = -1e9;
	double pres0 = NAN, wsum = 0, rsum = 0;
	size_t wn = 0, wcur = 0;
	printf("clock %+.0f ppm trace (per 10 s: plugin latency - first, tick rounding, latency without it - first):",
	       ppm);
	for (size_t i = 0; i <= nvid && i <= nv; i++) {
		size_t w = i < nvid && i < nv ? (size_t)((double)(varr[i] - t0) / (double)CLOCK_LAT_WINDOW_NS) : SIZE_MAX;
		if (w != wcur && wn) {
			double m = wsum / (double)wn;
			if (isnan(pres0))
				pres0 = m;
			double d = fabs(m - pres0);
			if ((double)wcur * (double)CLOCK_LAT_WINDOW_NS / 1e9 >= settle_s && d > r->pres_dev_max_ms)
				r->pres_dev_max_ms = d;
			if (wcur % 5 == 4)
				printf(" %.0fs %+.2f/%+.2f/%+.2f", (double)(wcur + 1) * (double)CLOCK_LAT_WINDOW_NS / 1e9,
				       wcur < wi ? lat[wcur] - r->lat_ref_ms : NAN, rsum / (double)wn, m - pres0);
			wsum = rsum = 0;
			wn = 0;
		}
		if (w == SIZE_MAX)
			break;
		wcur = w;
		double tick = (double)display_tick(g_video_at[i]);
		double round_ms = (tick - ((double)g_video_ts[i] + phase_ns)) / 1e6;
		if (round_ms < r->round_min_ms)
			r->round_min_ms = round_ms;
		if (round_ms > r->round_max_ms)
			r->round_max_ms = round_ms;
		double lat_ms = (double)CLOCK_AGE_US / 1000.0 + (tick - (double)varr[i]) / 1e6;
		wsum += lat_ms - round_ms;
		rsum += round_ms;
		wn++;
	}
	printf("\n");
	/* Picture slack (mapped - arrival) against the first picture's. The
	 * slew's correction at a video stamp: mapped - stamp, relative. */
	double slack0 = nvid ? (double)g_video_ts[0] - (double)varr[0] : 0;
	for (size_t i = 0; i < nvid && i < nv; i++) {
		double t_s = (double)(varr[i] - t0) / 1e9;
		double d = fabs(((double)g_video_ts[i] - (double)varr[i]) - slack0) / 1e6;
		if (t_s >= settle_s && d > r->slack_dev_max_ms)
			r->slack_dev_max_ms = d;
	}
	/* Audio: where OBS played each frame's first sample against its own
	 * stamp (mapped + tick phase). The mapping at an audio stamp is
	 * interpolated from the pictures' (both are mapped by the same
	 * clock). The first frame went at its own stamp. */
	double offph = (double)g_audio_ts[0] - (double)ats[skip] * 1000.0;
	double held = r->st.resample_engaged ? (double)r->st.resample_held_us * 1000.0 : 0.0;
	size_t v = 0;
	double sum = 0;
	size_t n_stat = 0;
	double corr_first = 0;
	for (size_t j = 0; j < nout && j < oam_frame_count() && skip + j < na; j++) {
		uint64_t a = ats[skip + j];
		while (v + 2 < nvid && vts[v + 1] <= a)
			v++;
		double c0 = (double)g_video_ts[v] - (double)vts[v] * 1000.0;
		double c1 = (double)g_video_ts[v + 1] - (double)vts[v + 1] * 1000.0;
		double fr = ((double)a - (double)vts[v]) / ((double)vts[v + 1] - (double)vts[v]);
		double corr = c0 + (c1 - c0) * fr; /* the offset at the audio stamp */
		if (j == 0)
			corr_first = corr;
		struct oam_frame f;
		oam_frame(j, &f);
		if (f.mixed == 0) {
			if (j + STREAM_END_FRAMES < nout)
				r->not_mixed++;
			continue;
		}
		double own = (double)a * 1000.0 + offph + (corr - corr_first) - held;
		double played = ((double)g_audio_ts[j] + (double)f.err_min_ns - own) / 1e6;
		double t_s = (double)(a - ats[0]) / 1e6 / k;
		if (t_s >= settle_s) {
			if (fabs(played) > r->played_max_ms)
				r->played_max_ms = fabs(played);
			sum += played;
			n_stat++;
		}
	}
	r->played_mean_ms = n_stat ? sum / (double)n_stat : 0;
	/* A/V: each picture's tick against where its audio is placed (its
	 * mapped time + the audio tick phase). */
	double phase = (double)r->st.phase_us * 1000.0;
	for (size_t i = 0; i < nvid; i++) {
		double e = ((double)display_tick(g_video_at[i]) - ((double)g_video_ts[i] + phase)) / 1e6;
		if (fabs(e) > r->av_max_ms)
			r->av_max_ms = fabs(e);
	}
	swirl_mutex_unlock(&g_out_lock);
	printf("clock %+.0f ppm, %.0f s, slew %s: %zu/%zu audio, %zu/%zu pictures; plugin latency %.1f ms at the start, "
	       "off it max %.2f ms (end %+.2f; with the tick rounding %+.2f..%+.2f ms); without the rounding off the "
	       "start max %.2f ms after %.0f s; picture slack off the first max %.2f ms; audio played vs its stamp max "
	       "%.2f ms, mean %+.3f ms; A/V max %.2f ms; slew %+.1f ppm (%+.2f ms), ratio %+.1f ppm; late %llu, anchors "
	       "%llu; OBS moved %llu, placed %llu, buffering +%llu ticks; re-placed %llu, ts jumps %llu, not mixed %zu\n",
	       ppm, seconds, r->st.clock_slew_on ? "on" : "off", r->audio, r->audio_expected, r->pictures,
	       r->pictures_expected, r->lat_ref_ms, r->lat_dev_all_ms, r->lat_end_ms, r->round_min_ms, r->round_max_ms,
	       r->pres_dev_max_ms, settle_s, r->slack_dev_max_ms, r->played_max_ms, r->played_mean_ms, r->av_max_ms,
	       r->st.clock_slew_ppm, (double)r->st.clock_slew_us / 1000.0, r->st.resample_ppm,
	       (unsigned long long)r->st.late_pictures, (unsigned long long)r->anchors, (unsigned long long)r->ms.moved,
	       (unsigned long long)r->ms.placed, (unsigned long long)r->ms.buffering_ticks,
	       (unsigned long long)r->st.audio_replaced, (unsigned long long)r->st.audio_ts_jumps, r->not_mixed);
	free(vts);
	free(varr);
	free(ats);
	free(lat);
}

static void check_clock(const struct clock_result *r, double ppm, double seconds)
{
	double want = (1.0 / (1.0 + ppm * 1e-6) - 1.0) * 1e6; /* the rate that keeps pace */
	CHECK(r->st.clock_slew_on);
	CHECK(r->pictures == r->pictures_expected);
	CHECK(r->audio + 3 >= r->audio_expected);
	CHECK(r->pres_dev_max_ms <= 2.0);
	CHECK(r->slack_dev_max_ms <= 2.0);
	/* The tick rounding within half a frame (+ 1 ms of scheduling). */
	CHECK(r->round_min_ms >= -(double)TICK_NS / 2e6 - 1.0 && r->round_max_ms <= (double)TICK_NS / 2e6 + 1.0);
	CHECK(r->st.late_pictures == 0);
	CHECK(r->anchors == 1);
	CHECK(r->played_max_ms <= 1.0);
	CHECK(r->ms.moved == 0 && r->ms.placed == 1 && r->ms.buffering_ticks == 0);
	CHECK(r->st.audio_replaced == 0 && r->st.audio_ts_jumps == 0 && r->st.audio_late == 0);
	CHECK(r->not_mixed == 0);
	CHECK(r->av_max_ms <= (double)TICK_NS / 2e6 + 2.0);
	/* The slew at the drift, the resampler's ratio with it (a short run
	 * ends while the rate still takes back the start's error: -230 ppm
	 * at 80 s for +200). */
	double tol = seconds >= 180 ? 3.0 : 40.0;
	CHECK(fabs(r->st.clock_slew_ppm - want) <= tol);
	CHECK(fabs(r->st.resample_ppm - want) <= tol);
}

static void test_clock_drift(void)
{
	struct clock_result r;
	/* Settled after about a minute at +200 ppm (the long run, --clock 200
	 * 300, shows the rest). */
	clock_case(200.0, 80.0, 60.0, g_clock, &r);
	check_clock(&r, 200.0, 80.0);
}

/* --- late audio (SWIRL-103) ----------------------------------------------- */

#define STALL_TS 2000000ULL
#define STALL_END_TS 3400000ULL

enum stall_kind {
	STALL_OUTPUT,  /* the decode thread stalls in obs_source_output_video */
	STALL_FAULT,   /* ...by swirl_pipeline_fault_stall (the OBS demo path) */
	STALL_TRICKLE, /* the client releases frames at half speed for ms, then catches up */
};

/* A steady stream (audio tick phase +12 ms: the audio reaches OBS ~90 ms
 * before its timestamp) with one disturbance at STALL_TS: OBS underruns
 * once the delay passes the lead. Afterwards the audio must play at its
 * timestamp again; a delay within the lead must change nothing. */
static void stall_case(enum stall_kind kind, int ms, bool expect_replace)
{
	static const char *names[] = {"decode stall", "fault-injection stall", "half-speed release"};
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-stall", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	static struct sched s[MAX_FRAMES];
	size_t n = 0;
	const uint64_t half_us = (uint64_t)ms * 500ULL; /* trickle: media released in ms of wall time */
	for (size_t i = 0; i < g_nframes && g_frames[i].ts < STALL_END_TS; i++) {
		const struct frame *f = &g_frames[i];
		uint64_t due = f->ts;
		if (kind == STALL_TRICKLE && f->ts >= STALL_TS && f->ts < STALL_TS + half_us)
			due = STALL_TS + 2 * (f->ts - STALL_TS);
		s[n++] = (struct sched){f, f->ts, due, 0};
	}
	align_start(33.333 - 12.0);
	uint64_t t0 = os_gettime_ns(), ts0 = s[0].due_ts;
	bool fired = false;
	for (size_t i = 0; i < n; i++) {
		int64_t due = (int64_t)t0 + ((int64_t)s[i].due_ts - (int64_t)ts0) * 1000;
		int64_t now = (int64_t)os_gettime_ns();
		if (due > now + 50000)
			usleep((useconds_t)((due - now) / 1000));
		if (!fired && s[i].ts >= STALL_TS) {
			fired = true;
			if (kind == STALL_OUTPUT)
				atomic_store(&g_stall_once_ms, ms);
#ifdef SWIRL_FAULT_INJECTION
			if (kind == STALL_FAULT)
				swirl_pipeline_fault_stall(p, (uint32_t)ms);
#endif
		}
		swirl_pipeline_push(p, s[i].f->type, s[i].ts, s[i].f->data, s[i].f->len);
	}
	wait_outputs(0, 0);
	settle_audio();
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);
	swirl_pipeline_destroy(p);
	struct place_result r;
	check_positions(0, 1000000, &r);
	struct oam_stats ms_;
	oam_get_stats(&ms_);
	printf("%s %d ms: %zu frames (%zu mixed, %zu off > 1 ms, worst %+.2f ms, %zu lost); re-placed %llu, late %llu, "
	       "anchors %llu, late pictures %llu; OBS underrun ticks %llu, cleared %llu, moved %llu, buffering +%llu "
	       "ticks\n",
	       names[kind], ms, r.handed, r.mixed, r.off, (double)r.worst_ns / 1e6, r.lost,
	       (unsigned long long)st.audio_replaced, (unsigned long long)st.audio_late,
	       (unsigned long long)st.clock_anchors, (unsigned long long)st.late_pictures,
	       (unsigned long long)ms_.underruns, (unsigned long long)ms_.stopped_clears,
	       (unsigned long long)ms_.moved, (unsigned long long)ms_.buffering_ticks);
	CHECK(r.mixed >= 40);
	CHECK(r.off == 0);
	CHECK(ms_.moved == 0);
	CHECK(ms_.buffering_ticks == 0);
	if (expect_replace) {
		CHECK(st.audio_replaced >= 1);
		CHECK(st.audio_late >= 1);
	} else {
		CHECK(st.audio_replaced == 0);
		CHECK(st.audio_late == 0);
		CHECK(r.lost == 0);
	}
}

static void test_late_audio(void)
{
	/* Within the lead (~90 ms): nothing to do. */
	stall_case(STALL_OUTPUT, 40, false);
	stall_case(STALL_OUTPUT, 60, false);
	stall_case(STALL_TRICKLE, 100, false); /* up to 50 ms late */
	/* Longer: OBS underruns. */
	stall_case(STALL_OUTPUT, 150, true);
	stall_case(STALL_OUTPUT, 200, true);
	stall_case(STALL_OUTPUT, 300, true);
	stall_case(STALL_TRICKLE, 300, true); /* up to 150 ms late, frames dribbling in */
#ifdef SWIRL_FAULT_INJECTION
	stall_case(STALL_FAULT, 200, true);
#endif
}

/* --- one late source among several on one clock (SWIRL-190) ---------------
 *
 * All sources of a plugin connection share one presentation clock. One
 * source's own lateness (its frames arrive later than the others', or
 * its pictures come out of the decoder late) must not move the others:
 * no re-anchor of the shared clock, no presentation restart, no extra
 * latency for them. And a picture that is late because of a decode
 * backlog, not because it arrived late, is not cured by anchoring on its
 * arrival: it must not re-anchor every 10 pictures. */

/* Log lines matching two substrings, counted (and passed on). */
enum { W_REANCHOR_OK, W_REANCHOR_LATE, W_PLACED_OK, W_PLACED_LATE, W_REANCHOR_BL, W_PLACED_BL, W_COUNT };
static const char *const g_watch_a[W_COUNT] = {"re-anchored", "re-anchored", "audio placed",
					       "audio placed", "re-anchored", "audio placed"};
static const char *const g_watch_b[W_COUNT] = {"'swirl190-ok'", "'swirl190-late'", "'swirl190-ok'",
					       "'swirl190-late'", "'swirl190-backlog'", "'swirl190-backlog'"};
static atomic_int g_watch_n[W_COUNT];
static log_handler_t g_watch_prev;
static void *g_watch_prev_param;

static void watch_log(int lvl, const char *msg, va_list args, void *param)
{
	(void)param;
	char line[1024];
	va_list c;
	va_copy(c, args);
	vsnprintf(line, sizeof line, msg, c);
	va_end(c);
	for (int i = 0; i < W_COUNT; i++) {
		if (strstr(line, g_watch_a[i]) && strstr(line, g_watch_b[i]))
			atomic_fetch_add(&g_watch_n[i], 1);
	}
	if (g_watch_prev)
		g_watch_prev(lvl, msg, args, g_watch_prev_param);
}

static void watch_start(void)
{
	for (int i = 0; i < W_COUNT; i++)
		atomic_store(&g_watch_n[i], 0);
	base_get_log_handler(&g_watch_prev, &g_watch_prev_param);
	base_set_log_handler(watch_log, NULL);
}

static void watch_stop(void)
{
	base_set_log_handler(g_watch_prev, g_watch_prev_param);
}

static int watched(int i)
{
	return atomic_load(&g_watch_n[i]);
}

/* check_positions for audio model src (0: fake_source, 1: fake_source_b). */
static void check_positions_src(int src, size_t from, int64_t tol_ns, struct place_result *r)
{
	memset(r, 0, sizeof *r);
	size_t n = oam_frame_count_at(src);
	for (size_t i = from; i < n; i++) {
		struct oam_frame f;
		if (!oam_frame_at(src, i, &f))
			break;
		r->handed++;
		if (f.lost && i + STREAM_END_FRAMES < n)
			r->lost++;
		if (f.mixed == 0)
			continue;
		if (f.mixed == f.frames)
			r->mixed++;
		int64_t e = llabs(f.err_min_ns) > llabs(f.err_max_ns) ? f.err_min_ns : f.err_max_ns;
		if (llabs(e) > tol_ns)
			r->off++;
		if (llabs(e) > llabs(r->worst_ns))
			r->worst_ns = e;
	}
}

#define TWO_SECONDS 20.0
#define TWO_LATE_AT_US 5000000ULL   /* the late source's frames arrive later from here on (media time) */
#define TWO_LATE_NS 150000000ULL     /* ...by this much */
#define TWO_SETTLE_US 3000000ULL     /* the "after" window starts this long after TWO_LATE_AT_US */
#define TWO_WARM_US 2000000ULL       /* the "before" window starts here */
#define TWO_AGE_US 1000000

struct two_entry {
	const struct frame *f;
	uint64_t due_ns; /* push time after the start */
	int src;         /* 0: healthy (fake_source), 1: late (fake_source_b) */
	size_t idx;
};

static int cmp_two(const void *a, const void *b)
{
	const struct two_entry *x = a, *y = b;
	if (x->due_ns != y->due_ns)
		return x->due_ns < y->due_ns ? -1 : 1;
	if (x->src != y->src)
		return x->src - y->src;
	return x->idx < y->idx ? -1 : (x->idx > y->idx ? 1 : 0);
}

/* Two sources on one clock, the same capture timeline (two cameras of one
 * phone, or two phones on one connection), both on time for 5 s; then
 * every frame of the second one arrives 150 ms later (its path got
 * slower). Before SWIRL-190 its late pictures re-anchored the shared
 * clock: the healthy source restarted its presentation (audio placed
 * again) and got 150 ms more latency. */
static void test_two_sources(void)
{
	size_t nv, na;
	rate_schedule(30.0, 0.0, TWO_SECONDS, &nv, &na);
	uint64_t ts0 = g_rate_frames[0].ts;
	struct two_entry *e = malloc(2 * g_rate_n * sizeof *e);
	uint64_t *vts = malloc(nv * sizeof *vts); /* video frame i's stamp (both sources) */
	size_t ne = 0, vi = 0;
	for (size_t i = 0; i < g_rate_n; i++) {
		const struct frame *f = &g_rate_frames[i];
		uint64_t due = (f->ts - ts0) * 1000ULL;
		e[ne++] = (struct two_entry){f, due, 0, i};
		e[ne++] = (struct two_entry){f, due + (f->ts - ts0 >= TWO_LATE_AT_US ? TWO_LATE_NS : 0), 1, i};
		if ((f->type == SWIRL_FRAME_VIDEO_KEY || f->type == SWIRL_FRAME_VIDEO_DELTA) && vi < nv)
			vts[vi++] = f->ts;
	}
	qsort(e, ne, sizeof *e, cmp_two);

	reset_outputs();
	swirl_mutex_lock(&g_out_lock);
	g_b_video_n = g_b_audio_n = 0;
	swirl_mutex_unlock(&g_out_lock);
	oam_reset_at(1, os_gettime_ns(), MIX_PHASE_NS + 3000000LL);
	atomic_store(&g_decoupled_by[0], 0);
	atomic_store(&g_decoupled_by[1], 0);
	swirl_clock_reset(g_clock);
	watch_start();
	struct swirl_pipeline *pa =
		swirl_pipeline_create(fake_source(), "swirl190-ok", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	struct swirl_pipeline *pb =
		swirl_pipeline_create(fake_source_b(), "swirl190-late", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	CHECK(pa != NULL && pb != NULL);
	swirl_pipeline_set_slot(pb, 1);
	struct swirl_decode_stats a0, a1, b1, a2, b2;
	memset(&a1, 0, sizeof a1);
	memset(&b1, 0, sizeof b1);
	memset(&b2, 0, sizeof b2);
	swirl_pipeline_get_stats(pa, &a0);
	uint64_t anchors0 = a0.clock_anchors;

	align_start(33.333 - 12.0); /* audio tick phase +12 ms (healthy source) */
	uint64_t t0 = os_gettime_ns();
	int stage = 0; /* 0: warm-up, 1: before, 2: the step, 3: after */
	struct swirl_latency_window lw;
	struct swirl_latency_window lat_before, lat_after;
	memset(&lat_before, 0, sizeof lat_before);
	int placed_ok_before = 0, resets_a_before = 0, reanchor_late_before = 0;
	size_t b_audio_from = 0;
	for (size_t i = 0; i < ne; i++) {
		uint64_t due = t0 + e[i].due_ns;
		uint64_t now = os_gettime_ns();
		if (due > now + 50000ULL)
			usleep((useconds_t)((due - now) / 1000ULL));
		now = os_gettime_ns();
		uint64_t media = now - t0; /* ns of media time */
		if (stage == 0 && media >= TWO_WARM_US * 1000ULL) {
			swirl_pipeline_take_latency(pa, &lw); /* the start-up out */
			stage = 1;
		}
		if (stage == 1 && media >= TWO_LATE_AT_US * 1000ULL) {
			swirl_pipeline_take_latency(pa, &lat_before);
			swirl_pipeline_get_stats(pa, &a1);
			swirl_pipeline_get_stats(pb, &b1);
			placed_ok_before = watched(W_PLACED_OK);
			reanchor_late_before = watched(W_REANCHOR_LATE);
			resets_a_before = atomic_load(&g_decoupled_by[0]);
			stage = 2;
		}
		if (stage == 2 && media >= (TWO_LATE_AT_US + TWO_SETTLE_US) * 1000ULL) {
			swirl_pipeline_take_latency(pa, &lw); /* the step out */
			swirl_pipeline_get_stats(pb, &b2);
			b_audio_from = oam_frame_count_at(1);
			stage = 3;
		}
		const struct frame *f = e[i].f;
		bool video = f->type == SWIRL_FRAME_VIDEO_KEY || f->type == SWIRL_FRAME_VIDEO_DELTA;
		swirl_frame_timing t;
		memset(&t, 0, sizeof t);
		t.has_capture_age = video ? 1 : 0;
		t.capture_age_us = video ? TWO_AGE_US : 0;
		swirl_pipeline_push_timed(e[i].src ? pb : pa, f->type, f->ts, f->data, f->len, video ? &t : NULL, now);
	}
	wait_outputs(nv, na - 3);
	settle_audio();
	oam_advance_at(1, os_gettime_ns());
	swirl_pipeline_take_latency(pa, &lat_after);
	swirl_pipeline_get_stats(pa, &a2);
	struct swirl_decode_stats bend;
	swirl_pipeline_get_stats(pb, &bend);
	swirl_pipeline_destroy(pb);
	swirl_pipeline_destroy(pa);
	watch_stop();

	/* The healthy source, per picture: its mapping (OBS time - stamp) and
	 * A/V error (its tick - where the audio of its stamp goes: mapped +
	 * the audio's tick phase). */
	struct place_result pr_a, pr_b;
	check_positions_src(0, 0, 1000000, &pr_a);
	check_positions_src(1, b_audio_from, 1000000, &pr_b);
	swirl_mutex_lock(&g_out_lock);
	size_t n_a = g_video_n < nv ? g_video_n : nv, n_b = g_b_video_n;
	double off_before = 0, av_before = 0, av_after = 0, off_dev_max = 0;
	size_t nb = 0, nf = 0;
	for (size_t i = 0; i < n_a; i++) {
		if (vts[i] - ts0 < TWO_WARM_US || vts[i] - ts0 >= TWO_LATE_AT_US)
			continue;
		off_before += (double)((int64_t)g_video_ts[i] - (int64_t)vts[i] * 1000);
		av_before += (double)((int64_t)display_tick(g_video_at[i]) - (int64_t)g_video_ts[i] - a1.phase_us * 1000);
		nb++;
	}
	off_before = nb ? off_before / (double)nb : 0;
	av_before = nb ? av_before / (double)nb : 0;
	for (size_t i = 0; i < n_a; i++) {
		if (vts[i] - ts0 < TWO_LATE_AT_US)
			continue;
		double off = (double)((int64_t)g_video_ts[i] - (int64_t)vts[i] * 1000);
		if (fabs(off - off_before) > off_dev_max)
			off_dev_max = fabs(off - off_before);
		if (vts[i] - ts0 < TWO_LATE_AT_US + TWO_SETTLE_US)
			continue;
		av_after += (double)((int64_t)display_tick(g_video_at[i]) - (int64_t)g_video_ts[i] - a2.phase_us * 1000);
		nf++;
	}
	av_after = nf ? av_after / (double)nf : 0;
	/* The late source: its mapping before and after the step. */
	double b_off_before = 0, b_off_after = 0;
	size_t bb = 0, ba = 0;
	for (size_t i = 0; i < n_b && i < nv && i < MAX_TS; i++) {
		double off = (double)((int64_t)g_b_video_ts[i] - (int64_t)vts[i] * 1000);
		if (vts[i] - ts0 >= TWO_WARM_US && vts[i] - ts0 < TWO_LATE_AT_US) {
			b_off_before += off;
			bb++;
		} else if (vts[i] - ts0 >= TWO_LATE_AT_US + TWO_SETTLE_US) {
			b_off_after += off;
			ba++;
		}
	}
	b_off_before = bb ? b_off_before / (double)bb : 0;
	b_off_after = ba ? b_off_after / (double)ba : 0;
	size_t pictures_a = g_video_n;
	swirl_mutex_unlock(&g_out_lock);
	double lat_b_ms = lat_before.n ? (double)swirl_latency_mean(&lat_before) / 1e6 : NAN;
	double lat_a_ms = lat_after.n ? (double)swirl_latency_mean(&lat_after) / 1e6 : NAN;
	printf("two sources, one late by %.0f ms from %.0f s: healthy: %zu/%zu pictures, re-anchored lines %d, audio "
	       "placed %d (%d before), presentation restarts (decoupled resets) %d (%d before), audio re-placed %llu "
	       "(%llu before), clock anchors %llu (%llu before); latency %.2f -> %.2f ms; mapping moved max %.2f ms; "
	       "A/V mean %+.2f -> %+.2f ms; audio %zu mixed, %zu off > 1 ms, %zu lost; slew %+.1f ppm (%+.2f ms), "
	       "rejected %llu, rebases %llu\n",
	       (double)TWO_LATE_NS / 1e6, (double)TWO_LATE_AT_US / 1e6, pictures_a, nv, watched(W_REANCHOR_OK),
	       watched(W_PLACED_OK), placed_ok_before, atomic_load(&g_decoupled_by[0]), resets_a_before,
	       (unsigned long long)a2.audio_replaced, (unsigned long long)a1.audio_replaced,
	       (unsigned long long)(a2.clock_anchors - anchors0), (unsigned long long)(a1.clock_anchors - anchors0),
	       lat_b_ms, lat_a_ms, off_dev_max / 1e6, av_before / 1e6, av_after / 1e6, pr_a.mixed, pr_a.off, pr_a.lost,
	       a2.clock_slew_ppm, (double)a2.clock_slew_us / 1000.0, (unsigned long long)a2.clock_slew_rejected,
	       (unsigned long long)a2.clock_slew_rebases);
	printf("two sources: late source: %zu pictures, re-anchored lines %d (%d before), audio placed %d, late pictures "
	       "%llu (%llu at the step, %llu %.0f s after it), mapping %+.1f -> %+.1f ms, audio after %zu mixed, %zu off "
	       "> 1 ms\n",
	       n_b, watched(W_REANCHOR_LATE), reanchor_late_before, watched(W_PLACED_LATE),
	       (unsigned long long)bend.late_pictures, (unsigned long long)b1.late_pictures,
	       (unsigned long long)b2.late_pictures, (double)TWO_SETTLE_US / 1e6, b_off_before / 1e6,
	       b_off_after / 1e6, pr_b.mixed, pr_b.off);

	/* The healthy source: untouched by the other one's lateness. */
	CHECK(pictures_a == nv);
	CHECK(watched(W_REANCHOR_OK) == 0);
	CHECK(placed_ok_before == 1 && watched(W_PLACED_OK) == 1);
	CHECK(atomic_load(&g_decoupled_by[0]) == resets_a_before);
	CHECK(a2.audio_replaced == a1.audio_replaced);
	CHECK(a2.clock_anchors == a1.clock_anchors);
	CHECK(lat_before.n > 0 && lat_after.n > 0 && fabs(lat_a_ms - lat_b_ms) <= 5.0);
	CHECK(off_dev_max <= 5e6);
	CHECK(fabs(av_after - av_before) <= 5e6);
	CHECK(pr_a.off == 0 && pr_a.lost == 0);
	/* The late source's higher floor does not drag the shared slew. */
	CHECK(a2.clock_slew_rejected == 0);
	/* The late source: re-anchored once for itself, then on time again. */
	CHECK(reanchor_late_before == 0 && watched(W_REANCHOR_LATE) == 1);
	CHECK(n_b == nv);
	CHECK(b2.late_pictures > b1.late_pictures);
	CHECK(bend.late_pictures == b2.late_pictures);
	CHECK(fabs(b_off_after - b_off_before - (double)TWO_LATE_NS) <= 20e6);
	CHECK(pr_b.mixed >= 40 && pr_b.off == 0);
	free(e);
	free(vts);
}

/* One source whose pictures come out of the decoder late: a persistent
 * decode delay (fault injection, delay_ms per video frame) or one stall of
 * the decode thread (stall_ms at 3 s) that then drains. */
struct backlog_result {
	size_t pictures, expected;
	int reanchored; /* "re-anchored" lines */
	int placed;     /* "audio placed" lines */
	uint64_t anchors, late, late_end; /* late_end: in the last 3 s */
	double shift_ms; /* the last picture's mapping - the first's */
};

static void backlog_case(int delay_ms, int stall_ms, double seconds, struct backlog_result *r)
{
	memset(r, 0, sizeof *r);
	size_t nv, na;
	rate_schedule(30.0, 0.0, seconds, &nv, &na);
	reset_outputs();
	swirl_clock_reset(g_clock);
	watch_start();
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "swirl190-backlog", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	struct swirl_decode_stats st, st_end3;
	swirl_pipeline_get_stats(p, &st);
	uint64_t anchors0 = st.clock_anchors;
	memset(&st_end3, 0, sizeof st_end3);
	if (delay_ms)
		swirl_pipeline_fault_delay(p, (uint32_t)delay_ms);
	align_start(33.333 - 12.0);
	uint64_t t0 = os_gettime_ns(), ts0 = g_rate_frames[0].ts;
	bool fired = false, marked = false;
	for (size_t i = 0; i < g_rate_n; i++) {
		uint64_t due = t0 + (g_rate_frames[i].ts - ts0) * 1000ULL;
		uint64_t now = os_gettime_ns();
		if (due > now + 50000ULL)
			usleep((useconds_t)((due - now) / 1000ULL));
		if (stall_ms && !fired && g_rate_frames[i].ts - ts0 >= 3000000ULL) {
			fired = true;
			swirl_pipeline_fault_stall(p, (uint32_t)stall_ms);
		}
		if (!marked && (double)(g_rate_frames[i].ts - ts0) / 1e6 >= seconds - 3.0) {
			marked = true;
			swirl_pipeline_get_stats(p, &st_end3);
		}
		swirl_pipeline_push(p, g_rate_frames[i].type, g_rate_frames[i].ts, g_rate_frames[i].data,
				    g_rate_frames[i].len);
	}
	wait_outputs(nv, na / 2);
	swirl_pipeline_get_stats(p, &st);
	swirl_pipeline_destroy(p);
	watch_stop();
	r->expected = nv;
	r->reanchored = watched(W_REANCHOR_BL);
	r->placed = watched(W_PLACED_BL);
	r->anchors = st.clock_anchors - anchors0;
	r->late = st.late_pictures;
	r->late_end = st.late_pictures - st_end3.late_pictures;
	swirl_mutex_lock(&g_out_lock);
	r->pictures = g_video_n;
	size_t last = (g_video_n < MAX_TS ? g_video_n : MAX_TS) - 1;
	if (g_video_n > 1)
		r->shift_ms = (double)(((int64_t)g_video_ts[last] - (int64_t)g_video_ts[0]) -
				       (int64_t)(tsv(last) - tsv(0)) * 1000) /
			      1e6;
	swirl_mutex_unlock(&g_out_lock);
	printf("decode backlog: delay %d ms, stall %d ms, %.0f s: %zu/%zu pictures, re-anchored lines %d, clock anchors "
	       "%llu, audio placed %d, late pictures %llu (%llu in the last 3 s), mapping moved %+.1f ms\n",
	       delay_ms, stall_ms, seconds, r->pictures, r->expected, r->reanchored, (unsigned long long)r->anchors,
	       r->placed, (unsigned long long)r->late, (unsigned long long)r->late_end, r->shift_ms);
}

static void test_decode_backlog(void)
{
	struct backlog_result r;
	/* Pictures 150 ms behind their arrival for good: an anchor on the
	 * arrival leaves them late. Once, on the time they are ready. */
	backlog_case(150, 0, 8.0, &r);
	CHECK(r.pictures == r.expected);
	CHECK(r.reanchored == 1);
	CHECK(r.anchors == 2); /* the first frame's and that one */
	CHECK(r.late_end == 0);
	CHECK(r.shift_ms >= 100.0 && r.shift_ms <= 250.0);
	CHECK(r.placed >= 1 && r.placed <= 3);
	/* A 450 ms stall of the decode thread: a dozen pictures late in a row
	 * while it catches up, then on time with no re-anchor and no added
	 * latency. */
	backlog_case(0, 450, 7.0, &r);
	CHECK(r.pictures == r.expected);
	CHECK(r.late >= 10);
	CHECK(r.reanchored == 0);
	CHECK(r.anchors == 1);
	CHECK(r.late_end == 0);
	CHECK(fabs(r.shift_ms) <= 2.0);
}

/* --- the frame timing trace (SWIRL-194 part B) -----------------------------
 *
 * test_trace() runs the pipeline with the trace off (no file may appear),
 * then on (SWL_PLUGIN_TRACE_DIR, as the plugin reads it) for the fixture
 * with frames left out on purpose (an unknown type, an empty frame, deltas
 * before the first keyframe, audio made late by a 200 ms stall of the
 * decode thread) and a capture clock jump, and checks the file against
 * what reached the OBS stubs; then once with a 16 KiB size limit and two
 * connections (two files, the second truncated). */

#define TRACE_ORIG_OFFSET_US 7000000ULL /* orig_capture_ts = capture_ts + this */
#define TRACE_LINE_LIMIT 1024

struct trace_push {
	int type;
	uint64_t ts;
	size_t len;
	bool has_orig;
	bool seen; /* an arrive line for it */
};
static struct trace_push g_tpush[4096];
static size_t g_tpush_n;

static void trace_push(struct swirl_pipeline *p, int type, uint64_t ts, const uint8_t *data, size_t len, bool orig)
{
	swirl_frame_timing t;
	memset(&t, 0, sizeof t);
	if (orig) {
		t.has_original_capture_ts = 1;
		t.original_capture_ts_us = ts + TRACE_ORIG_OFFSET_US;
	}
	t.has_capture_age = 1;
	t.capture_age_us = 1300000;
	if (g_tpush_n < sizeof g_tpush / sizeof g_tpush[0])
		g_tpush[g_tpush_n++] = (struct trace_push){type, ts, len, orig, false};
	swirl_pipeline_push_timed(p, type, ts, data, len, &t, os_gettime_ns());
}

/* Frames [from, to) of the fixture in real time, capture_ts + offset; the
 * decode thread's next picture handover stalls stall_ms once the capture
 * time passes stall_ts (0: never). */
static void trace_push_range(struct swirl_pipeline *p, size_t from, size_t to, uint64_t offset, uint64_t stall_ts,
			     int stall_ms)
{
	uint64_t t0 = os_gettime_ns(), ts0 = g_frames[from].ts;
	bool fired = stall_ts == 0;
	for (size_t i = from; i < to; i++) {
		uint64_t due = t0 + (g_frames[i].ts - ts0) * 1000ULL;
		uint64_t now = os_gettime_ns();
		if (due > now + 50000ULL)
			usleep((useconds_t)((due - now) / 1000ULL));
		if (!fired && g_frames[i].ts >= stall_ts) {
			fired = true;
			atomic_store(&g_stall_once_ms, stall_ms);
		}
		trace_push(p, g_frames[i].type, g_frames[i].ts + offset, g_frames[i].data, g_frames[i].len, true);
	}
}

static bool jfind(const char *line, const char *key, const char **val)
{
	char pat[64];
	snprintf(pat, sizeof pat, "\"%s\":", key);
	const char *p = strstr(line, pat);
	if (!p)
		return false;
	*val = p + strlen(pat);
	return true;
}

/* An integer field; false if missing or null. */
static bool jint(const char *line, const char *key, int64_t *out)
{
	const char *v;
	if (!jfind(line, key, &v) || strncmp(v, "null", 4) == 0)
		return false;
	*out = strtoll(v, NULL, 10);
	return true;
}

static double jnum(const char *line, const char *key)
{
	const char *v;
	return jfind(line, key, &v) ? strtod(v, NULL) : NAN;
}

static bool jbool(const char *line, const char *key)
{
	const char *v;
	return jfind(line, key, &v) && strncmp(v, "true", 4) == 0;
}

/* A string field into buf ("" if missing or not a string). */
static void jstr(const char *line, const char *key, char *buf, size_t n)
{
	const char *v;
	buf[0] = '\0';
	if (!jfind(line, key, &v) || *v != '"')
		return;
	v++;
	size_t k = 0;
	while (v[k] && v[k] != '"' && k + 1 < n) {
		buf[k] = v[k];
		k++;
	}
	buf[k] = '\0';
}

static bool jev(const char *line, const char *ev)
{
	char e[32];
	jstr(line, "ev", e, sizeof e);
	return strcmp(e, ev) == 0;
}

static int type_of_name(const char *s)
{
	if (strcmp(s, "video_key") == 0)
		return SWIRL_FRAME_VIDEO_KEY;
	if (strcmp(s, "video_delta") == 0)
		return SWIRL_FRAME_VIDEO_DELTA;
	if (strcmp(s, "video_config") == 0)
		return SWIRL_FRAME_VIDEO_CONFIG;
	if (strcmp(s, "audio") == 0)
		return SWIRL_FRAME_AUDIO;
	if (strcmp(s, "audio_config") == 0)
		return SWIRL_FRAME_AUDIO_CONFIG;
	return -1;
}

struct trace_file {
	char **lines;
	size_t n;
	size_t longest;
	size_t bytes;
};

static void trace_read(const char *path, struct trace_file *tf)
{
	memset(tf, 0, sizeof *tf);
	FILE *f = fopen(path, "rb");
	CHECK(f != NULL);
	if (!f)
		return;
	size_t cap = 0;
	char *buf = NULL;
	size_t bufcap = 0;
	ssize_t len;
	while ((len = getline(&buf, &bufcap, f)) >= 0) {
		tf->bytes += (size_t)len;
		if ((size_t)len > tf->longest)
			tf->longest = (size_t)len;
		if (len > 0 && buf[len - 1] == '\n')
			buf[--len] = '\0';
		if (tf->n == cap) {
			cap = cap ? cap * 2 : 1024;
			tf->lines = realloc(tf->lines, cap * sizeof *tf->lines);
		}
		tf->lines[tf->n++] = strdup(buf);
	}
	free(buf);
	fclose(f);
}

static void trace_free(struct trace_file *tf)
{
	for (size_t i = 0; i < tf->n; i++)
		free(tf->lines[i]);
	free(tf->lines);
	memset(tf, 0, sizeof *tf);
}

/* Files in dir (names into out, at most max); their count. */
static size_t trace_files(const char *dir, char out[][1024], size_t max)
{
	char cmd[1200];
	snprintf(cmd, sizeof cmd, "ls -1 '%s' 2>/dev/null | sort", dir);
	FILE *ls = popen(cmd, "r");
	size_t n = 0;
	char name[512];
	while (ls && fgets(name, sizeof name, ls)) {
		name[strcspn(name, "\n")] = '\0';
		if (n < max)
			snprintf(out[n], 1024, "%s/%s", dir, name);
		n++;
	}
	if (ls)
		pclose(ls);
	return n;
}

/* Nothing that looks like payload: no run of 32+ letters/digits (hex or
 * base64 bytes would make one), and only the trace's own keys. */
static bool looks_clean(const char *line)
{
	size_t run = 0;
	for (const char *c = line; *c; c++) {
		bool alnum = (*c >= 'a' && *c <= 'z') || (*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9');
		run = alnum ? run + 1 : 0;
		if (run >= 32)
			return false;
	}
	return strstr(line, "\"data\"") == NULL && strstr(line, "key\":\"") == NULL && strstr(line, "secret") == NULL &&
	       strstr(line, "://") == NULL;
}

static void test_trace(const char *parent)
{
	/* A new directory per run: the off case checks that nothing appears. */
	char base[800], off_dir[900], on_dir[900], trunc_dir[900];
	snprintf(base, sizeof base, "%s/trace-test-%ld-%llu", parent, (long)getpid(),
		 (unsigned long long)(os_gettime_ns() / 1000000ULL));
	printf("trace test directory: %s\n", base);
	snprintf(off_dir, sizeof off_dir, "%s/off", base);
	snprintf(on_dir, sizeof on_dir, "%s/on", base);
	snprintf(trunc_dir, sizeof trunc_dir, "%s/trunc", base);
	static char files[8][1024];

	/* 1. Off (the switch unset, or empty): nothing is written. */
	unsetenv("SWL_PLUGIN_TRACE_DIR");
	CHECK(!swirl_trace_init_from_env());
	setenv("SWL_PLUGIN_TRACE_DIR", "", 1);
	CHECK(!swirl_trace_init_from_env());
	CHECK(!swirl_trace_on());
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), "test-trace-off", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	swirl_trace_connection();
	trace_push_range(p, 0, gop_start(1), 0, 0, 0);
	wait_outputs(30, 0);
	swirl_pipeline_destroy(p);
	swirl_trace_stop();
	CHECK(trace_files(off_dir, files, 8) == 0);
	CHECK(trace_files(base, files, 8) == 0);
	printf("trace off: no file\n");

	/* 2. On. */
	setenv("SWL_PLUGIN_TRACE_DIR", on_dir, 1);
	CHECK(swirl_trace_init_from_env());
	unsetenv("SWL_PLUGIN_TRACE_DIR");
	CHECK(swirl_trace_on());
	CHECK(!swirl_trace_start(on_dir, 0)); /* already running */
	swirl_trace_connection();
	reset_outputs();
	swirl_clock_reset(g_clock);
	g_tpush_n = 0;
	p = swirl_pipeline_create(fake_source(), "test-trace", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	swirl_pipeline_set_slot(p, 3);
	static const uint8_t junk[16] = {0};
	/* Left out on purpose: an unknown type, an empty frame, four deltas
	 * before the first keyframe. */
	trace_push(p, 99, 500000, junk, sizeof junk, false);
	trace_push(p, SWIRL_FRAME_AUDIO, 600000, junk, 0, true);
	size_t deltas = 0;
	for (size_t i = 0; i < g_nframes && deltas < 4; i++) {
		if (g_frames[i].type != SWIRL_FRAME_VIDEO_DELTA)
			continue;
		trace_push(p, SWIRL_FRAME_VIDEO_DELTA, 900000 + deltas, g_frames[i].data, g_frames[i].len, true);
		deltas++;
	}
	/* The fixture with the decode thread stalled 200 ms at 2 s (audio
	 * late: dropped and placed again), then one GOP with the capture clock
	 * 60 s ahead (re-anchored). */
	align_start(33.333 - 12.0);
	trace_push_range(p, 0, g_nframes, 0, 2000000ULL, 200);
	wait_outputs(g_nvideo, g_naudio - 20);
	settle_audio();
	size_t before_jump_v;
	swirl_mutex_lock(&g_out_lock);
	before_jump_v = g_video_n;
	swirl_mutex_unlock(&g_out_lock);
	trace_push_range(p, 0, gop_start(1), 60000000ULL, 0, 0);
	wait_outputs(before_jump_v + 30, 0);
	settle_audio();
	struct swirl_decode_stats st;
	swirl_pipeline_get_stats(p, &st);
	swirl_pipeline_destroy(p);
	swirl_trace_stop();
	CHECK(!swirl_trace_on());
	uint64_t written, lost;
	swirl_trace_counts(&written, &lost);

	size_t nf = trace_files(on_dir, files, 8);
	CHECK(nf == 1);
	if (nf != 1)
		return;
	const char *name = strrchr(files[0], '/') + 1;
	CHECK(strncmp(name, "frames-plugin-", 14) == 0);
	CHECK(strstr(name, "-c1-") != NULL);
	CHECK(strlen(name) > 6 && strcmp(name + strlen(name) - 6, ".jsonl") == 0);
	struct trace_file tf;
	trace_read(files[0], &tf);
	CHECK(tf.n > 100);
	if (tf.n < 3) {
		trace_free(&tf);
		return;
	}
	/* Header first, stats last. */
	const char *head = tf.lines[0], *last = tf.lines[tf.n - 1];
	char s[64];
	jstr(head, "trace", s, sizeof s);
	CHECK(strcmp(s, "swl-plugin-frames") == 0);
	int64_t v;
	CHECK(jint(head, "version", &v) && v == 1);
	CHECK(jint(head, "wall_us", &v) && v > 1600000000000000LL);
	CHECK(jint(head, "t_us", &v) && v > 0);
	CHECK(strstr(last, "\"stats\":{") != NULL);
	int64_t records = -1, lost_records = -1;
	CHECK(jint(last, "records", &records) && records == (int64_t)tf.n - 2);
	CHECK(jint(last, "lost_records", &lost_records) && lost_records == 0);
	CHECK(!jbool(last, "truncated"));
	CHECK((uint64_t)records == written && lost == 0);
	CHECK(tf.longest <= TRACE_LINE_LIMIT);

	size_t n_arrive = 0, n_present = 0, n_audio = 0, n_placed = 0, n_replaced = 0, n_replaced_late = 0;
	size_t n_anchor = 0, n_reanchor_jump = 0, n_restart_epoch = 0, n_audio_placed = 0;
	size_t d_unsupported = 0, d_invalid = 0, d_waiting = 0, d_late = 0, d_other = 0;
	size_t bad_slot = 0, unclean = 0, bad_orig = 0, tick_off = 0, vts_off = 0, ats_off = 0, diff_off = 0;
	size_t late_present = 0;
	int64_t prev_dur = -1;
	bool prev_placed_break = true;
	swirl_mutex_lock(&g_out_lock);
	for (size_t i = 1; i + 1 < tf.n; i++) {
		const char *l = tf.lines[i];
		if (!looks_clean(l))
			unclean++;
		int64_t slot = -1;
		if (!jint(l, "slot", &slot) || slot != 3)
			bad_slot++;
		int64_t cap = 0, orig = 0;
		jint(l, "capture_ts", &cap);
		/* Every orig_capture_ts is the one pushed for its frame. */
		if (jint(l, "orig_capture_ts", &orig) && orig != cap + (int64_t)TRACE_ORIG_OFFSET_US)
			bad_orig++;
		char ft[32];
		jstr(l, "frame_type", ft, sizeof ft);
		if (jev(l, "arrive")) {
			int64_t size = -1;
			jint(l, "size", &size);
			int type = type_of_name(ft);
			for (size_t k = 0; k < g_tpush_n; k++) {
				struct trace_push *tp = &g_tpush[k];
				if (!tp->seen && tp->ts == (uint64_t)cap && (tp->type == type || (type < 0 && tp->type == 99)) &&
				    tp->len == (size_t)size) {
					tp->seen = true;
					break;
				}
			}
			n_arrive++;
		} else if (jev(l, "present")) {
			int64_t ots = 0, tick = 0;
			CHECK(jint(l, "obs_ts_ns", &ots) && jint(l, "tick_ns", &tick) && tick > 0);
			CHECK(type_of_name(ft) == SWIRL_FRAME_VIDEO_KEY || type_of_name(ft) == SWIRL_FRAME_VIDEO_DELTA);
			bool late = jbool(l, "late");
			late_present += late;
			if (n_present < MAX_TS) {
				if ((uint64_t)ots != g_video_ts[n_present])
					vts_off++;
				/* Shown on the tick it was scheduled for: unless late (the
				 * next reachable tick, which the stub may put one later) or
				 * handed over well after its planned time (the stall). */
				int64_t dl = 0;
				jint(l, "deliver_late_us", &dl);
				if (!late && dl < 8000 && (uint64_t)tick != display_tick(g_video_at[n_present]))
					tick_off++;
			}
			n_present++;
		} else if (jev(l, "audio")) {
			int64_t ots = 0, dur = 0, frames = 0, rate = 0, diff = 0;
			CHECK(jint(l, "obs_ts_ns", &ots) && jint(l, "dur_ns", &dur) && jint(l, "frames", &frames) &&
			      jint(l, "rate", &rate));
			CHECK(rate == 48000 && frames > 0 && dur == frames * 1000000000LL / rate);
			CHECK(!isnan(jnum(l, "ratio_ppm")) && !isnan(jnum(l, "ts_err_us")) && !isnan(jnum(l, "held_us")));
			CHECK(!jbool(l, "fill"));
			bool placed = jbool(l, "placed");
			n_placed += placed;
			bool has_diff = jint(l, "obs_ts_diff_ns", &diff);
			CHECK(has_diff == (n_audio > 0));
			/* An unbroken timeline: the previous chunk's duration (the
			 * output timeline counts samples: within 1 ns). */
			if (has_diff && !placed && !prev_placed_break && llabs(diff - prev_dur) > 1)
				diff_off++;
			if (n_audio < MAX_TS && (uint64_t)ots != g_audio_ts[n_audio])
				ats_off++;
			prev_dur = dur;
			prev_placed_break = false;
			n_audio++;
		} else if (jev(l, "drop")) {
			char r[32];
			jstr(l, "reason", r, sizeof r);
			if (strcmp(r, "unsupported") == 0 && cap == 500000)
				d_unsupported++;
			else if (strcmp(r, "invalid") == 0 && cap == 600000)
				d_invalid++;
			else if (strcmp(r, "waiting_keyframe") == 0 && cap >= 900000 && cap < 900004 &&
				 type_of_name(ft) == SWIRL_FRAME_VIDEO_DELTA)
				d_waiting++;
			else if (strcmp(r, "late") == 0 && type_of_name(ft) == SWIRL_FRAME_AUDIO)
				d_late++;
			else
				d_other++;
			/* A drop in the audio breaks the timeline: the next chunk is
			 * placed again (checked by the placed count). */
		} else if (jev(l, "anchor")) {
			n_anchor++;
		} else if (jev(l, "reanchor")) {
			char r[32];
			jstr(l, "reason", r, sizeof r);
			n_reanchor_jump += strcmp(r, "clock_jump") == 0 && fabs(jnum(l, "shift_us")) > 10e6;
		} else if (jev(l, "restart")) {
			char r[32];
			jstr(l, "reason", r, sizeof r);
			n_restart_epoch += strcmp(r, "epoch") == 0;
		} else if (jev(l, "audio_placed")) {
			n_audio_placed++;
		} else if (jev(l, "audio_replaced")) {
			char r[32];
			jstr(l, "reason", r, sizeof r);
			n_replaced++;
			n_replaced_late += strcmp(r, "late") == 0;
		} else {
			CHECK(!"unknown trace event");
		}
	}
	size_t unseen = 0;
	for (size_t k = 0; k < g_tpush_n; k++)
		unseen += !g_tpush[k].seen;
	printf("trace on: %zu lines (longest %zu bytes), %zu arrive (%zu pushed, %zu without), %zu present (%zu "
	       "delivered, %zu late, %zu ts off, %zu tick off), %zu audio (%zu handed, %zu ts off, %zu diff off, %zu "
	       "placed, %llu re-placed), drops: %zu unsupported %zu invalid %zu waiting_keyframe %zu late %zu other; "
	       "anchor %zu, reanchor (clock jump) %zu, restart (epoch) %zu, audio_placed %zu, audio_replaced %zu (%zu "
	       "late)\n",
	       tf.n, tf.longest, n_arrive, g_tpush_n, unseen, n_present, g_video_n, late_present, vts_off, tick_off,
	       n_audio, g_audio_n, ats_off, diff_off, n_placed, (unsigned long long)st.audio_replaced, d_unsupported,
	       d_invalid, d_waiting, d_late, d_other, n_anchor, n_reanchor_jump, n_restart_epoch, n_audio_placed,
	       n_replaced, n_replaced_late);
	CHECK(n_arrive == g_tpush_n && unseen == 0);
	CHECK(n_present == g_video_n && vts_off == 0);
	CHECK(tick_off <= 1);
	CHECK(late_present <= st.late_pictures);
	CHECK(n_audio == g_audio_n && ats_off == 0);
	CHECK(diff_off == 0);
	CHECK(n_placed == st.audio_replaced && n_replaced == st.audio_replaced);
	CHECK(d_unsupported == 1 && d_invalid == 1 && d_waiting == 4);
	CHECK(st.audio_late >= 1 && d_late == st.audio_late && n_replaced_late >= 1);
	CHECK(n_anchor >= 1 && n_reanchor_jump == 1 && n_restart_epoch >= 1 && n_audio_placed >= 2);
	CHECK(bad_slot == 0 && unclean == 0 && bad_orig == 0);
	swirl_mutex_unlock(&g_out_lock);
	trace_free(&tf);

	/* 3. A 16 KiB limit and two connections: two files, the first only its
	 * header and stats, the second truncated. */
	CHECK(swirl_trace_start(trunc_dir, 16384));
	swirl_trace_connection();
	swirl_trace_connection();
	reset_outputs();
	swirl_clock_reset(g_clock);
	p = swirl_pipeline_create(fake_source(), "test-trace-limit", SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	trace_push_range(p, 0, gop_start(1), 0, 0, 0);
	wait_outputs(30, 0);
	swirl_pipeline_destroy(p);
	swirl_trace_stop();
	nf = trace_files(trunc_dir, files, 8);
	CHECK(nf == 2);
	if (nf == 2) {
		/* Sorted by name: c1 before c2. */
		trace_read(files[0], &tf);
		CHECK(tf.n == 2 && strstr(tf.lines[0], "swl-plugin-frames") && strstr(tf.lines[1], "\"stats\":{"));
		CHECK(strstr(files[0], "-c1-") != NULL);
		trace_free(&tf);
		trace_read(files[1], &tf);
		CHECK(strstr(files[1], "-c2-") != NULL);
		CHECK(tf.bytes <= 16384);
		CHECK(tf.n >= 3 && strcmp(tf.lines[tf.n - 2], "{\"truncated\":true}") == 0);
		CHECK(tf.n >= 1 && jbool(tf.lines[tf.n - 1], "truncated") && strstr(tf.lines[tf.n - 1], "\"stats\":{"));
		printf("trace limit: %zu bytes, %zu lines, truncated\n", tf.bytes, tf.n);
		trace_free(&tf);
	}
}

/* --- hold of a stopped feed ---------------------------------------------------
 *
 * swirl_pipeline_hold / _hold_deferred: the picture OBS shows stays while
 * the feed is stopped, and the return keeps the sync rules of an
 * offline -> live restart (tick rule, phase, placement). */

static bool is_video_type(int type)
{
	return type == SWIRL_FRAME_VIDEO_CONFIG || type == SWIRL_FRAME_VIDEO_KEY || type == SWIRL_FRAME_VIDEO_DELTA;
}

/* The first frame of g_frames at or after capture time ts. */
static size_t frame_at(uint64_t ts)
{
	size_t i = 0;
	while (i < g_nframes && g_frames[i].ts < ts)
		i++;
	return i;
}

/* Pushes frames [from, to) of g_frames (video and/or audio) with their
 * capture times + shift_us, each when t0 + (its new capture time - ts0) is
 * reached. Returns the video frames (key, delta) pushed. */
static size_t push_paced(struct swirl_pipeline *p, size_t from, size_t to, uint64_t t0, uint64_t ts0, int64_t shift_us,
			 bool video, bool audio)
{
	size_t nv = 0;
	for (size_t i = from; i < to; i++) {
		const struct frame *f = &g_frames[i];
		bool v = is_video_type(f->type);
		if ((v && !video) || (!v && !audio))
			continue;
		uint64_t ts = (uint64_t)((int64_t)f->ts + shift_us);
		int64_t due = (int64_t)t0 + ((int64_t)ts - (int64_t)ts0) * 1000;
		int64_t now = (int64_t)os_gettime_ns();
		if (due > now + 50000)
			usleep((useconds_t)((due - now) / 1000));
		swirl_pipeline_push(p, f->type, ts, f->data, f->len);
		if (f->type == SWIRL_FRAME_VIDEO_KEY || f->type == SWIRL_FRAME_VIDEO_DELTA)
			nv++;
	}
	return nv;
}

static void sleep_until_ns(uint64_t t)
{
	uint64_t now = os_gettime_ns();
	if (t > now)
		usleep((useconds_t)((t - now) / 1000));
}

/* Audio handed to OBS in [from_ns, to_ns). Lock held. */
static size_t audio_between(uint64_t from_ns, uint64_t to_ns)
{
	size_t n = 0;
	for (size_t j = 0; j < g_audio_n && j < MAX_TS; j++) {
		if (g_audio_at[j] >= from_ns && g_audio_at[j] < to_ns)
			n++;
	}
	return n;
}

/* Sync after a return (SWIRL-101/184, as test_full_stream and
 * restart_case): every picture from index `first` on is shown on the OBS
 * tick where the audio of its capture time is placed, within 1 ms (late
 * pictures excepted), and the audio handed to OBS from `audio_from` (its
 * os time) on sits on the same mapping + tick phase as those pictures,
 * within 1 ms. first_ts: the capture time of picture `first`; the audio's
 * capture times are tsa(n) + shift_us. */
static void check_return_sync(const char *what, size_t first, uint64_t first_ts, uint64_t audio_from,
			      int64_t shift_us, const struct swirl_decode_stats *st)
{
	swirl_mutex_lock(&g_out_lock);
	int64_t phase = st->phase_us * 1000;
	size_t off_tick = 0;
	int64_t worst = 0;
	for (size_t i = first; i < g_video_n && i < MAX_TS; i++) {
		int64_t err = (int64_t)display_tick(g_video_at[i]) - (int64_t)g_video_ts[i] - phase;
		if (llabs(err) > 1000000)
			off_tick++;
		if (llabs(err) > llabs(worst))
			worst = err;
	}
	/* mapped(ts) = ts * 1000 + off; audio = mapped(its capture time) + phase,
	 * its capture time one of tsa(n). */
	int64_t off = first < g_video_n ? (int64_t)g_video_ts[first] - (int64_t)first_ts * 1000 : 0;
	size_t na = 0, a_off = 0;
	int64_t a_worst = 0;
	for (size_t j = 0; j < g_audio_n && j < MAX_TS; j++) {
		if (g_audio_at[j] < audio_from)
			continue;
		na++;
		int64_t cap_ns = (int64_t)g_audio_ts[j] - phase - off - shift_us * 1000;
		long long n = llround(((double)cap_ns / 1000.0 - 1e6) * 48000.0 / 1024.0 / 1e6);
		int64_t err = cap_ns - (int64_t)tsa((size_t)(n < 0 ? 0 : n)) * 1000;
		if (llabs(err) > 1000000)
			a_off++;
		if (llabs(err) > llabs(a_worst))
			a_worst = err;
	}
	printf("%s: tick phase %+.2f ms, %zu of %zu pictures off their audio tick (worst %+.2f ms), late %llu; "
	       "%zu audio, %zu off their pictures' mapping (worst %+.3f ms)\n",
	       what, (double)phase / 1e6, off_tick, g_video_n - first, (double)worst / 1e6,
	       (unsigned long long)st->late_pictures, na, a_off, (double)a_worst / 1e6);
	CHECK(phase >= -(int64_t)TICK_NS / 2 && phase <= (int64_t)TICK_NS / 2);
	CHECK(off_tick <= st->late_pictures);
	CHECK(st->late_pictures <= 2);
	CHECK(na > 0 && a_off == 0);
	swirl_mutex_unlock(&g_out_lock);
}

/* A stopped feed in the middle of the fixture: GOPs 0-1 (60 pictures),
 * then swirl_pipeline_hold (as for feed state offline) and nothing for
 * GOP 2's second, then GOPs 3-4 from their keyframe. The picture is never
 * cleared, nothing from before the hold follows it, and the return keeps
 * the sync rules of a restart. */
static void hold_case(void)
{
	const char *name = "test-hold";
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), name, SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	size_t g2 = gop_start(2), g3 = gop_start(3);
	align_start(33.333 - 12.0); /* audio tick phase +12 ms */
	uint64_t t0 = os_gettime_ns(), ts0 = g_frames[0].ts;
	size_t nv_pre = push_paced(p, 0, g2, t0, ts0, 0, true, true);
	/* The feed stops: the last pictures go out meanwhile. */
	sleep_until_ns(t0 + (g_frames[g2].ts - ts0) * 1000ULL + 150000000ULL);
	swirl_mutex_lock(&g_out_lock);
	size_t pre = g_video_n;
	uint64_t last_pre_ts = pre ? g_video_ts[pre - 1] : 0;
	swirl_mutex_unlock(&g_out_lock);
	size_t from = oam_frame_count();
	uint64_t t_hold = os_gettime_ns();
	swirl_pipeline_hold(p);
	struct swirl_decode_stats st;
	sleep_ms(100);
	swirl_pipeline_get_stats(p, &st);
	CHECK(st.video_decoded == nv_pre);
	CHECK(st.width == 320 && st.height == 240); /* the stats keep the picture's size */
	uint64_t anchors = st.clock_anchors; /* the shared clock's count goes on across tests */
	/* Back, from GOP 3's keyframe, when its capture time is due. */
	size_t nv_post = push_paced(p, g3, g_nframes, t0, ts0, 0, true, true);
	wait_outputs(nv_pre + nv_post, 0);
	settle_audio();
	swirl_pipeline_get_stats(p, &st);
	swirl_pipeline_destroy(p);

	swirl_mutex_lock(&g_out_lock);
	uint64_t t_back = g_video_n > pre ? g_video_at[pre] : UINT64_MAX;
	size_t a_after = audio_between(t_back, UINT64_MAX);
	size_t after_hold = 0, back_in_time = 0;
	for (size_t i = 0; i < g_video_n && i < MAX_TS; i++) {
		if (g_video_at[i] > t_hold) {
			after_hold++;
			if (g_video_ts[i] <= last_pre_ts)
				back_in_time++;
		}
	}
	printf("%s: %zu pictures before, %zu after (back %+.0f ms after the hold), %zu audio after\n", name, pre,
	       after_hold, t_back != UINT64_MAX ? (double)(t_back - t_hold) / 1e6 : -1.0, a_after);
	CHECK(pre == nv_pre);
	CHECK(g_video_null == 0); /* the picture is never cleared */
	CHECK(g_video_n == nv_pre + nv_post);
	CHECK(after_hold == nv_post && back_in_time == 0);
	CHECK(a_after >= 80); /* 2 s of audio after the return, less the placement */
	CHECK(g_video_format == VIDEO_FORMAT_I420);
	swirl_mutex_unlock(&g_out_lock);
	CHECK(st.video_decoded == nv_pre + nv_post);
	CHECK(st.decode_errors == 0);
	CHECK(st.clock_anchors == anchors); /* the return needs no re-anchor */
	struct place_result r;
	check_positions(from, 1000000, &r);
	struct oam_stats ms;
	oam_get_stats(&ms);
	printf("%s: after the hold %zu audio frames (%zu mixed, %zu off > 1 ms, worst %+.2f ms, %zu lost), "
	       "re-placed %llu, OBS moved %llu, buffering +%llu ticks\n",
	       name, r.handed, r.mixed, r.off, (double)r.worst_ns / 1e6, r.lost, (unsigned long long)st.audio_replaced,
	       (unsigned long long)ms.moved, (unsigned long long)ms.buffering_ticks);
	CHECK(r.mixed >= 60 && r.off == 0 && r.lost == 0);
	CHECK(ms.moved == 0);
	CHECK(ms.buffering_ticks == 0);
	check_return_sync(name, pre, tsv(90), t_back, 0, &st);
}

/* SWIRL-306: feed state offline (swirl_pipeline_hold_deferred) while the
 * feed's tail still comes, as the feed-client releases it. drain: the tail
 * stops mid GOP 1; every picture reaches OBS and OBS mixes all its audio,
 * then the hold happens (the next delta waits for a keyframe, the picture
 * stays). lag: the same with pictures still waiting for their ticks past
 * the idle time after the last push (presented 900 ms later, the tail
 * pushed in a burst). cancel: the feed goes on to the end and is back live
 * at once: no hold. deadline: the same without the cancel: the hold
 * happens anyway (deltas dropped). */
enum deferred_kind { DEFERRED_DRAIN, DEFERRED_LAG, DEFERRED_CANCEL, DEFERRED_DEADLINE };

static void deferred_case(enum deferred_kind kind)
{
	static const char *const names[] = {"drain", "lag", "cancel", "deadline"};
	bool ends = kind == DEFERRED_DRAIN || kind == DEFERRED_LAG; /* the tail stops mid GOP 1 */
	char name[64];
	snprintf(name, sizeof name, "test-deferred-hold-%s", names[kind]);
	reset_outputs();
	swirl_clock_reset(g_clock);
	struct swirl_pipeline *p =
		swirl_pipeline_create(fake_source(), name, SWIRL_DECODER_SOFTWARE, g_clock, on_keyframe, NULL);
	CHECK(p != NULL);
	if (kind == DEFERRED_LAG)
		swirl_pipeline_fault_present_delay(p, SWIRL_FAULT_PRESENT_MAX_MS);
	/* The call 300 ms (the default latency budget) before the tail ends. */
	size_t tail = frame_at(tsv(36)), cut = ends ? frame_at(tsv(45)) : g_nframes;
	uint64_t t0 = os_gettime_ns(), ts0 = g_frames[0].ts;
	size_t nv = push_paced(p, 0, tail, t0, ts0, 0, true, true);
	swirl_pipeline_hold_deferred(p);
	if (kind == DEFERRED_CANCEL)
		swirl_pipeline_hold_cancel(p);
	/* t0 0: the lag case's tail at once. */
	nv += push_paced(p, tail, cut, kind == DEFERRED_LAG ? 0 : t0, ts0, 0, true, true);
	uint64_t t_last = os_gettime_ns();
	if (kind == DEFERRED_DEADLINE)
		sleep_ms(300); /* not every picture comes */
	else
		wait_outputs(nv, 0);
	sleep_ms(1300); /* past the idle time since the last push or picture */
	settle_audio();
	struct swirl_decode_stats st0, st;
	swirl_pipeline_get_stats(p, &st0);
	struct place_result r;
	check_positions(0, INT64_MAX / 2, &r);
	if (ends) {
		/* The next delta: after the hold it waits for a keyframe. */
		CHECK(g_frames[cut].type == SWIRL_FRAME_VIDEO_DELTA);
		swirl_pipeline_push(p, g_frames[cut].type, g_frames[cut].ts, g_frames[cut].data, g_frames[cut].len);
		sleep_ms(200);
	}
	swirl_pipeline_get_stats(p, &st);
	swirl_pipeline_destroy(p);

	swirl_mutex_lock(&g_out_lock);
	double last_ms = g_video_n && g_video_n <= MAX_TS ? ((double)g_video_at[g_video_n - 1] - (double)t_last) / 1e6
							  : 0.0;
	printf("%s: %zu pictures pushed, %zu to OBS (the last %.0f ms after the last push), dropped %llu (then "
	       "%llu), audio %zu handed, %zu mixed, %zu lost\n",
	       name, nv, g_video_n, last_ms, (unsigned long long)st0.dropped, (unsigned long long)st.dropped,
	       r.handed, r.mixed, r.lost);
	CHECK(g_video_null == 0); /* the picture stays */
	if (kind == DEFERRED_DEADLINE) {
		/* Held about 2.6 s after the call (pic 36 + 77): deltas up to
		 * GOP 4's keyframe (pic 120) dropped. */
		CHECK(st.dropped > 0);
		CHECK(g_video_n < nv && g_video_n >= 90);
	} else {
		CHECK(g_video_n == nv);
		CHECK(st0.dropped == 0);
	}
	if (ends) {
		CHECK(st.dropped == 1 && st.video_decoded == nv);
		/* The hold's audio reset wiped nothing OBS had not mixed (the
		 * last few frames: OBS clears them when a stream stops). */
		CHECK(r.handed >= 60 && r.lost == 0 && r.mixed + STREAM_END_FRAMES >= r.handed);
	}
	if (kind == DEFERRED_LAG)
		CHECK(last_ms > 1000.0); /* pictures waited past the idle time */
	CHECK(st.decode_errors == 0);
	swirl_mutex_unlock(&g_out_lock);
}

static void test_deferred_hold(void)
{
	deferred_case(DEFERRED_DRAIN);
	deferred_case(DEFERRED_LAG);
	deferred_case(DEFERRED_CANCEL);
	deferred_case(DEFERRED_DEADLINE);
}

int main(int argc, char **argv)
{
	if (argc != 2 && argc != 3 && argc != 4 && argc != 5 && argc != 6 && argc != 7) {
		fprintf(stderr,
			"usage: %s <fixture dir> [--audio | --resampler | --sources | --hold | --bframes]\n"
			"       %s <fixture dir> --rate <fps> <jitter us> <seconds> [anchor ms past a tick]\n"
			"       %s <fixture dir> --slack <start ms> <end ms> <seconds>\n"
			"       %s <fixture dir> --present <start ms> <end ms> <ms per s> [step ms]\n"
			"       %s <fixture dir> --drift | --drift-bursts | --drift-off <ppm> <seconds>\n"
			"       %s <fixture dir> --clock | --clock-off <ppm> <seconds>\n"
			"       %s <fixture dir> --trace <dir>\n",
			argv[0], argv[0], argv[0], argv[0], argv[0], argv[0], argv[0]);
		return 2;
	}
	bool audio_only = argc == 3 && strcmp(argv[2], "--audio") == 0;
	bool rs_only = argc == 3 && strcmp(argv[2], "--resampler") == 0;
	bool sources_only = argc == 3 && strcmp(argv[2], "--sources") == 0;
	bool hold_only = argc == 3 && strcmp(argv[2], "--hold") == 0;
	bool bframes_only = argc == 3 && strcmp(argv[2], "--bframes") == 0;
	bool hw_only = argc == 3 && strcmp(argv[2], "--hw") == 0;
	if (argc == 3 && !audio_only && !rs_only && !sources_only && !hold_only && !bframes_only && !hw_only)
		return 2;
	if (rs_only) {
		/* SWIRL-175: the resampler alone, simulated time (seconds). */
		test_resampler();
		printf("swirl-decode-test --resampler: %s\n", failures ? "FAILED" : "ok");
		return failures ? 1 : 0;
	}
	char path[1024];
	size_t vlen, alen;
	snprintf(path, sizeof path, "%s/av.h264", argv[1]);
	uint8_t *h264 = read_file(path, &vlen);
	snprintf(path, sizeof path, "%s/av.aac", argv[1]);
	uint8_t *aac = read_file(path, &alen);
	load_video(h264, vlen, &g_nvideo);
	load_audio(aac, alen, &g_naudio);
	qsort(g_frames, g_nframes, sizeof g_frames[0], cmp_frame);
	printf("fixture: %zu video frames (%zu keyframes), %zu audio frames\n", g_nvideo, g_nkey, g_naudio);
	CHECK(g_nvideo == 150 && g_nkey == 5);

	g_clock = swirl_clock_create();
	if (hw_only) {
		test_hw_decoder(); /* SWIRL-439 */
		swirl_clock_destroy(g_clock);
		printf("swirl-decode-test --hw: %s\n", failures ? "FAILED" : "ok");
		return failures ? 1 : 0;
	}
	if (bframes_only) {
		/* SWIRL-174: B-frames, with and without the SPS's reorder depth. */
		test_b_frames(argv[1], "h264-bf3-pyramid.h264");
		test_b_frames(argv[1], "h264-bf3-pyramid-novui.h264");
		swirl_clock_destroy(g_clock);
		printf("swirl-decode-test --bframes: %s\n", failures ? "FAILED" : "ok");
		return failures ? 1 : 0;
	}
	if (sources_only) {
		/* SWIRL-190: one late source among two on one clock, and a
		 * decode backlog. */
		test_two_sources();
		test_decode_backlog();
		swirl_clock_destroy(g_clock);
		printf("swirl-decode-test --sources: %s\n", failures ? "FAILED" : "ok");
		return failures ? 1 : 0;
	}
	if (hold_only) {
		hold_case();
		test_deferred_hold();
		swirl_clock_destroy(g_clock);
		printf("swirl-decode-test --hold: %s\n", failures ? "FAILED" : "ok");
		return failures ? 1 : 0;
	}
	if (argc == 4) {
		/* SWIRL-194 part B: the frame timing trace, into <dir>. */
		if (strcmp(argv[2], "--trace") != 0)
			return 2;
		test_trace(argv[3]);
		swirl_clock_destroy(g_clock);
		printf("swirl-decode-test --trace: %s\n", failures ? "FAILED" : "ok");
		return failures ? 1 : 0;
	}
	if (argc == 5 && (strcmp(argv[2], "--clock") == 0 || strcmp(argv[2], "--clock-off") == 0)) {
		/* SWIRL-102: one run with the ingest clock off OBS's; --clock is
		 * checked, --clock-off (SWL_PLUGIN_CLOCK_SLEW=0) only printed. */
		bool off = strcmp(argv[2], "--clock-off") == 0;
		if (off)
			setenv("SWL_PLUGIN_CLOCK_SLEW", "0", 1);
		struct swirl_clock *clock = off ? swirl_clock_create() : g_clock;
		unsetenv("SWL_PLUGIN_CLOCK_SLEW");
		double seconds = atof(argv[4]);
		struct clock_result r;
		clock_case(atof(argv[3]), seconds, seconds >= 120 ? 60.0 : seconds * 2.0 / 3.0, clock, &r);
		if (!off)
			check_clock(&r, atof(argv[3]), seconds);
		else
			swirl_clock_destroy(clock);
		swirl_clock_destroy(g_clock);
		printf("swirl-decode-test %s: %s\n", argv[2], failures ? "FAILED" : "ok");
		return failures ? 1 : 0;
	}
	if (argc == 5) {
		/* SWIRL-175: one drifting-stamps run; --drift and --drift-bursts
		 * are checked, --drift-off (SWL_PLUGIN_RESAMPLE=0) only printed. */
		bool off = strcmp(argv[2], "--drift-off") == 0;
		bool bursts = strcmp(argv[2], "--drift-bursts") == 0;
		if (!off && !bursts && strcmp(argv[2], "--drift") != 0)
			return 2;
		struct drift_result r;
		drift_case(atof(argv[3]), atof(argv[4]), bursts, !off, &r);
		if (!off)
			check_drift(&r, atof(argv[3]));
		swirl_clock_destroy(g_clock);
		printf("swirl-decode-test %s: %s\n", argv[2], failures ? "FAILED" : "ok");
		return failures ? 1 : 0;
	}
#ifdef SWIRL_FAULT_INJECTION
	if ((argc == 6 || argc == 7) && strcmp(argv[2], "--present") == 0) {
		/* SWIRL-177: one presentation delay ramp, checked. */
		double from = atof(argv[3]), to = atof(argv[4]), rate = atof(argv[5]);
		double step = argc == 7 ? atof(argv[6]) : rate;
		if (rate <= 0 || step <= 0 || from < 0 || to < 0 || from > SWIRL_FAULT_PRESENT_MAX_MS ||
		    to > SWIRL_FAULT_PRESENT_MAX_MS)
			return 2;
		base_get_log_handler(&g_prev_log, &g_prev_log_param);
		base_set_log_handler(test_log, NULL);
		struct present_result r;
		present_case(from, to, rate, step, 3.0, 10.0, &r);
		base_set_log_handler(g_prev_log, g_prev_log_param);
		check_present(&r, from, to, -1, rate <= 2.5);
		swirl_clock_destroy(g_clock);
		printf("swirl-decode-test --present: %s\n", failures ? "FAILED" : "ok");
		return failures ? 1 : 0;
	}
#endif
	if (argc == 6 && strcmp(argv[2], "--slack") == 0) {
		/* Reproduction only (SWIRL-177): one high-slack run, no checks. */
		struct slack_result r;
		slack_case(atof(argv[3]), atof(argv[4]), atof(argv[5]), &r);
		swirl_clock_destroy(g_clock);
		return 0;
	}
	if (argc >= 6) {
		/* Reproduction only (SWIRL-101): one uneven-rate run, no checks. */
		if (strcmp(argv[2], "--rate") != 0)
			return 2;
		struct rate_result r;
		rate_case(atof(argv[3]), atof(argv[4]), atof(argv[5]), argc == 7 ? atof(argv[6]) : -1.0, &r);
		print_hist(&r);
		swirl_clock_destroy(g_clock);
		return 0;
	}
	if (!audio_only) {
		test_full_stream();
		test_hw_decoder(); /* SWIRL-439 */
		test_start_at_delta();
		test_overflow();
		test_garbage();
		test_latency();
		test_uneven_rate();
		test_high_slack();
		/* SWIRL-174: with and without the SPS's reorder depth. */
		test_b_frames(argv[1], "h264-bf3-pyramid.h264");
		test_b_frames(argv[1], "h264-bf3-pyramid-novui.h264");
#ifdef SWIRL_FAULT_INJECTION
		test_present_delay(); /* SWIRL-177: high slack by the fault setting */
#endif
	}
	/* Audio placement on OBS's timeline (SWIRL-184, SWIRL-103), the
	 * resampler (SWIRL-175). */
	test_resampler();
	test_drift();
	test_clock_drift();
	test_obs_model();
	test_restart_shifts();
	test_first_picture();
	test_late_audio();
	if (!audio_only) {
		/* SWIRL-190: a late source among several, a decode backlog. */
		test_two_sources();
		test_decode_backlog();
		hold_case();
		test_deferred_hold(); /* SWIRL-306 */
	}

	swirl_clock_destroy(g_clock);
	free(g_rate_frames);
	for (size_t i = 0; i < g_nframes; i++)
		free(g_frames[i].owned);
	free(h264);
	free(aac);
	if (failures) {
		fprintf(stderr, "swirl-decode-test: %d failure(s)\n", failures);
		return 1;
	}
	printf("swirl-decode-test: ok\n");
	return 0;
}
