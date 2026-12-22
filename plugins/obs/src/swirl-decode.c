/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Per-source decode pipeline (swirl-decode.h, SWIRL-27).
 *
 * Frames come in as the protocol's payloads (architecture §4.4): video key
 * and delta frames are one Annex B access unit each, VIDEO_CONFIG the Annex
 * B parameter sets, AUDIO one raw AAC-LC access unit, AUDIO_CONFIG the
 * AudioSpecificConfig. capture_ts_us is the presentation time, the same
 * clock for audio and video, so both go to OBS with timestamp =
 * capture_ts_us * 1000 and OBS keeps them aligned (its async video sets the
 * source's timing adjust that its audio path uses). Video of an SRT sender
 * with B-frames (SWIRL-174) comes in decode order: capture_ts_us is its
 * decode time (the queue's order and clock) and the presentation time is
 * capture_ts_us + timing.pts_offset_us (the decoder's pts, and the key the
 * picture's records are found again by).
 *
 * Video: the latest VIDEO_CONFIG goes in front of every keyframe (in-band),
 * the decoder opens at the first keyframe and reopens when the codec
 * changes. Hardware decode (Windows: D3D11VA) downloads every picture to
 * NV12/P010 with av_hwframe_transfer_data, as OBS's media source does.
 */

#include "swirl-decode.h"

#include "swirl-media.h"
#include "swirl-resample.h"
#include "swirl-thread.h"
#include "swirl-trace.h"
#include "swirl_core.h"

#include <util/bmem.h>
#include <util/platform.h>
#include <util/threading.h>

#include <libavcodec/avcodec.h>
#include <libavutil/channel_layout.h>
#include <libavutil/error.h>
#include <libavutil/hwcontext.h>
#include <libavutil/pixdesc.h>
#include <libavutil/samplefmt.h>

#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define LOG_PREFIX "[streamwizard-live] "

/* Queue bounds: about 2 s of media, or a frame / byte cap. */
#define QUEUE_MAX_SPAN_US 2000000ULL
#define QUEUE_MAX_ITEMS 1024
#define QUEUE_MAX_BYTES (32u << 20)
/* The protocol's MAX_FRAME_SIZE. */
#define MAX_FRAME_BYTES (4u << 20)
/* SWIRL-504: a larger capture_ts (µs) is refused, so ts * 1000 and the
 * clock offsets added to it stay inside int64_t. 2^53 µs is 285 years. */
#define MAX_CAPTURE_TS_US (1ULL << 53)
/* SWIRL-504: the decoder refuses a bigger picture. 4K UHD is the
 * largest we send; the margin covers portrait 4K with its 2160 px width
 * aligned to 2176 by libavcodec's buffer check. */
#define MAX_VIDEO_PIXELS (4096 * 2304)
/* Codec config payloads are a few dozen bytes. */
#define MAX_CONFIG_BYTES 4096

/* Presentation (A/V sync): the first frame is mapped this far after it
 * arrived from the core; covers decoding, the half-frame delivery lead
 * and jitter. A picture or audio frame more than SWIRL_REANCHOR_WINDOW_NS off
 * its mapped time is a clock jump (new ingest clock, long stall):
 * re-anchor at once (swirl_present_clock_jump, swirl-media.h). */
#define PRESENT_MARGIN_NS SWIRL_PRESENT_MARGIN_NS
/* ...and after this many late pictures in a row (frames arriving late). */
#define REANCHOR_LATE_RUN 10
/* SWIRL-190: pictures late behind a decode backlog (ready more than the
 * margin after their arrival) re-anchor only when the run has lasted this
 * long and the backlog has not shrunk by more than BACKLOG_DRAIN_NS. */
#define BACKLOG_LASTS_NS 1000000000ULL
#define BACKLOG_DRAIN_NS 20000000LL
/* A picture must reach OBS this long before its tick. */
#define TICK_GUARD_NS 2000000LL
/* Slip hysteresis (SWIRL-101): a picture this close to the middle between
 * two ticks keeps the previous picture's choice once that changed, so
 * timestamp jitter cannot dither it between the ticks. */
#define SLIP_BAND_NS 4000000LL
/* Decoded pictures waiting for their tick (SWIRL-177): video decoding
 * pauses at SWIRL_MAX_PENDING (back-pressure, swirl-decode.h); the array
 * has room for a decoder's burst on top. */
#define PEND_CAP (SWIRL_MAX_PENDING + SWIRL_PEND_BURST)
/* Slack above SWIRL_MAX_PENDING frame intervals for this long: warned once
 * (the feed is later than it needs to be: latency, not sync). */
#define SLACK_HIGH_WARN_NS 10000000000ULL
/* Audio waits this long for the first picture's tick phase, then starts
 * provisionally without one (an audio-only feed, or video waiting for a
 * keyframe) and is placed again when the first picture comes. */
#define AUDIO_PHASE_WAIT_NS 500000000ULL
/* SWIRL-306: after a deferred hold the feed-client still releases the
 * feed's tail from its jitter buffer for up to its latency budget
 * (swirl_core.h latency_ms, at most 2000); its pictures are shown about
 * PRESENT_MARGIN_NS after they arrive, more with shared-clock slack. The
 * hold waits for that at most, with room for the slack. */
#define DEFERRED_HOLD_MAX_NS (2000000000ULL + PRESENT_MARGIN_NS + 500000000ULL)
/* This long without a push or a picture handed to OBS, the tail has ended
 * and OBS has mixed its audio (the hold's reset_obs_audio drops audio
 * OBS has not mixed yet). The feed is offline: a late hold costs nothing. */
#define DEFERRED_HOLD_IDLE_NS 1000000000ULL

/* SWIRL_HW_IN_AUTO: Auto tries the hardware decoder first. On Linux (the
 * cloud OBS on NVIDIA, SWIRL-439) only the explicit Hardware setting uses
 * NVDEC; Auto stays software. */
#ifdef _WIN32
#define SWIRL_HW_TYPE AV_HWDEVICE_TYPE_D3D11VA
#define SWIRL_HW_NAME "D3D11VA"
#define SWIRL_HW_LABEL "D3D11VA"
#define SWIRL_HW_IN_AUTO 1
#else
#define SWIRL_HW_TYPE AV_HWDEVICE_TYPE_CUDA
#define SWIRL_HW_NAME "CUDA"
#define SWIRL_HW_LABEL "NVDEC (CUDA)"
#define SWIRL_HW_IN_AUTO 0
#endif

/* --- presentation clock ------------------------------------------------- */

/* SWIRL-190: a source is "on the clock" while it maps frames: it has mapped
 * one in the last CLOCK_ON_FRESH_NS and its feed was not reset since. Only
 * a source alone on the clock moves it for its own lateness. */
#define CLOCK_ON_FRESH_NS 2000000000ULL

/* One pipeline on the clock (under the clock's lock). */
struct clock_member {
	struct clock_member *next;
	bool on;          /* mapped a frame since its last feed reset */
	uint64_t last_ns; /* os_gettime_ns of that mapping */
};

struct swirl_clock {
	swirl_mutex lock;
	struct clock_member *members;
	bool valid;
	/* OBS time (os_gettime_ns) = capture_ts * 1000 + off_ns + the slew's
	 * correction for that capture_ts (SWIRL-102). */
	int64_t off_ns;
	uint32_t epoch; /* +1 per (re-)anchor */
	uint64_t anchors;
	/* SWIRL-102: the offset follows the drift between the ingest clock and
	 * OBS's (swirl_slew, swirl-media.h) unless SWL_PLUGIN_CLOCK_SLEW=0, or
	 * a source cannot resample its audio onto the slewed stamps
	 * (SWL_PLUGIN_RESAMPLE=0, no resampler): then the offset is fixed, as
	 * before. */
	bool slew_on;
	int sources_without_rs;
	bool logged_slew_held;
	struct swirl_slew slew;
};

static bool slew_active(const struct swirl_clock *c)
{
	return c->slew_on && c->sources_without_rs == 0;
}

static bool env_is_zero(const char *name)
{
	const char *v = getenv(name);
	return v && strcmp(v, "0") == 0;
}

struct swirl_clock *swirl_clock_create(void)
{
	struct swirl_clock *c = bzalloc(sizeof(*c));
	swirl_mutex_init(&c->lock);
	/* Read once, when the module loads (one clock per plugin). */
	if (env_is_zero("SWL_PLUGIN_CLOCK_SLEW")) {
		blog(LOG_INFO, LOG_PREFIX "presentation clock slew off (SWL_PLUGIN_CLOCK_SLEW=0): one fixed offset");
	} else if (env_is_zero("SWL_PLUGIN_RESAMPLE")) {
		blog(LOG_INFO, LOG_PREFIX "presentation clock slew off: audio resampling is off (SWL_PLUGIN_RESAMPLE=0), "
					  "so the audio could not follow it; one fixed offset");
	} else {
		c->slew_on = true;
	}
	return c;
}

/* The slew stops without a step: its correction so far goes into the
 * offset (at the newest stamp it saw). Lock held. */
static void slew_fold(struct swirl_clock *c)
{
	if (!c->slew.running)
		return;
	uint64_t ts_last = c->slew.ts0_us + (uint64_t)(int64_t)llround(c->slew.x_last_s * 1e6);
	c->off_ns += swirl_slew_correction(&c->slew, ts_last);
	swirl_slew_stop(&c->slew);
}

/* A source without an audio resampler: no slew while it exists. */
static void clock_source_without_rs(struct swirl_clock *c, bool add, const char *name)
{
	swirl_mutex_lock(&c->lock);
	if (add) {
		if (c->slew_on && c->sources_without_rs++ == 0) {
			slew_fold(c);
			if (!c->logged_slew_held) {
				c->logged_slew_held = true;
				blog(LOG_INFO,
				     LOG_PREFIX "presentation clock slew held while source '%s' has no audio resampler "
						"(its audio could not follow): one fixed offset",
				     name);
			}
		}
	} else if (c->slew_on && c->sources_without_rs > 0) {
		c->sources_without_rs--; /* the slew starts again at the next frame */
	}
	swirl_mutex_unlock(&c->lock);
}

/* Push (client thread): a media frame arrived (SWIRL-102). */
static void clock_observe(struct swirl_clock *c, uint64_t ts_us, uint64_t arrival)
{
	swirl_mutex_lock(&c->lock);
	if (c->valid && slew_active(c))
		swirl_slew_observe(&c->slew, ts_us, arrival);
	swirl_mutex_unlock(&c->lock);
}

void swirl_clock_destroy(struct swirl_clock *c)
{
	if (!c)
		return;
	swirl_mutex_destroy(&c->lock);
	bfree(c);
}

void swirl_clock_reset(struct swirl_clock *c)
{
	if (!c)
		return;
	swirl_mutex_lock(&c->lock);
	c->valid = false;
	swirl_slew_stop(&c->slew); /* a new ingest clock: no rate carried over */
	swirl_mutex_unlock(&c->lock);
}

static void clock_join(struct swirl_clock *c, struct clock_member *m)
{
	swirl_mutex_lock(&c->lock);
	m->on = false;
	m->next = c->members;
	c->members = m;
	swirl_mutex_unlock(&c->lock);
}

static void clock_leave(struct swirl_clock *c, struct clock_member *m)
{
	swirl_mutex_lock(&c->lock);
	for (struct clock_member **pp = &c->members; *pp; pp = &(*pp)->next) {
		if (*pp == m) {
			*pp = m->next;
			break;
		}
	}
	swirl_mutex_unlock(&c->lock);
}

/* The source's feed was reset: off the clock until it maps again. */
static void clock_member_off(struct swirl_clock *c, struct clock_member *m)
{
	swirl_mutex_lock(&c->lock);
	m->on = false;
	swirl_mutex_unlock(&c->lock);
}

/* Other sources on the clock at `now` (SWIRL-190). */
static int clock_others_on(struct swirl_clock *c, const struct clock_member *self, uint64_t now)
{
	int n = 0;
	swirl_mutex_lock(&c->lock);
	for (const struct clock_member *m = c->members; m; m = m->next) {
		if (m != self && m->on && (m->last_ns >= now || now - m->last_ns < CLOCK_ON_FRESH_NS))
			n++;
	}
	swirl_mutex_unlock(&c->lock);
	return n;
}

/* The shared mapping of ts_us (without any source's own offset), if the
 * clock is still at epoch. */
static bool clock_shared_map(struct swirl_clock *c, uint64_t ts_us, uint32_t epoch, int64_t *mapped)
{
	swirl_mutex_lock(&c->lock);
	bool ok = c->valid && c->epoch == epoch;
	if (ok)
		*mapped = (int64_t)(ts_us * 1000ULL) + c->off_ns + swirl_slew_correction(&c->slew, ts_us);
	swirl_mutex_unlock(&c->lock);
	return ok;
}

/* capture_ts -> OBS time; anchors on the first call: that frame, which
 * arrived at `arrival`, is presented PRESENT_MARGIN_NS after it. *rate_ppm
 * (may be NULL): the rate the mapping runs at against capture_ts (the
 * slew's, SWIRL-102). m (the calling source) is on the clock from now. */
static int64_t clock_map(struct swirl_clock *c, struct clock_member *m, uint64_t ts_us, uint64_t arrival, uint64_t now,
			 uint32_t *epoch, const char *name, double *rate_ppm, bool *anchored)
{
	swirl_mutex_lock(&c->lock);
	m->on = true;
	m->last_ns = now;
	*anchored = !c->valid;
	if (!c->valid) {
		c->off_ns = (int64_t)arrival + PRESENT_MARGIN_NS - (int64_t)(ts_us * 1000ULL);
		c->valid = true;
		c->epoch++;
		c->anchors++;
		if (slew_active(c))
			swirl_slew_start(&c->slew, ts_us, arrival, false);
		blog(LOG_INFO, LOG_PREFIX "presentation clock anchored on source '%s' (margin %lld ms)", name,
		     (long long)(PRESENT_MARGIN_NS / 1000000));
	} else if (slew_active(c) && !c->slew.running) {
		/* Back after a hold (a source without a resampler left): the
		 * slew starts from the offset as it is. */
		swirl_slew_start(&c->slew, ts_us, arrival, false);
	}
	int64_t mapped = (int64_t)(ts_us * 1000ULL) + c->off_ns + swirl_slew_correction(&c->slew, ts_us);
	*epoch = c->epoch;
	if (rate_ppm)
		*rate_ppm = swirl_slew_rate(&c->slew);
	swirl_mutex_unlock(&c->lock);
	return mapped;
}

/* Anchors again on this frame, unless another source did since epoch. The
 * slew starts again there, at the rate it had (same connection: the
 * clocks' rates did not change). true if it did; *shift_ns: how far the
 * mapping of this frame moved (own_ns: the source's own offset on top of
 * the old mapping, which the new epoch clears, SWIRL-190). */
static bool clock_reanchor(struct swirl_clock *c, uint64_t ts_us, uint64_t arrival, uint32_t epoch, int64_t own_ns,
			   const char *name, const char *why, int64_t *shift_ns)
{
	bool done = false;
	swirl_mutex_lock(&c->lock);
	if (c->valid && c->epoch == epoch) {
		int64_t off = (int64_t)arrival + PRESENT_MARGIN_NS - (int64_t)(ts_us * 1000ULL);
		int64_t old = (int64_t)(ts_us * 1000ULL) + c->off_ns + swirl_slew_correction(&c->slew, ts_us) + own_ns;
		*shift_ns = off + (int64_t)(ts_us * 1000ULL) - old;
		blog(LOG_WARNING, LOG_PREFIX "presentation clock re-anchored by source '%s' (%s): shift %+.1f ms", name,
		     why, (double)*shift_ns / 1e6);
		done = true;
		c->off_ns = off;
		c->epoch++;
		c->anchors++;
		if (slew_active(c))
			swirl_slew_start(&c->slew, ts_us, arrival, true);
	}
	swirl_mutex_unlock(&c->lock);
	return done;
}

/* The slew's state for the stats. */
static void clock_slew_stats(struct swirl_clock *c, struct swirl_decode_stats *out)
{
	swirl_mutex_lock(&c->lock);
	out->clock_slew_on = slew_active(c);
	out->clock_slew_ppm = swirl_slew_rate(&c->slew);
	uint64_t ts_last = c->slew.ts0_us + (uint64_t)(int64_t)llround(c->slew.x_last_s * 1e6);
	out->clock_slew_us = swirl_slew_correction(&c->slew, ts_last) / 1000;
	out->clock_slew_rejected = c->slew.rejected;
	out->clock_slew_rebases = c->slew.rebases;
	swirl_mutex_unlock(&c->lock);
}

static uint64_t clock_anchors(struct swirl_clock *c)
{
	swirl_mutex_lock(&c->lock);
	uint64_t n = c->anchors;
	swirl_mutex_unlock(&c->lock);
	return n;
}

/* --- queue --------------------------------------------------------------- */

/* Timing of a video frame sent to the decoder, found again by capture_ts
 * when its picture comes out (SWIRL-101). */
#define VTIMING_RING 32
struct vtiming {
	uint64_t ts;
	uint64_t callback_ns;
	int64_t capture_age_us;
	bool used;
};

struct pending_pic {
	AVFrame *frame; /* holds the planes */
	struct obs_source_frame of;
	uint64_t deliver_ns;
	uint64_t tick; /* the OBS tick it is for */
	int kind;
	/* SWIRL-194: for the trace's present event. */
	uint64_t cap_ts, orig_ts;
	int8_t ftype;
	uint8_t tflags; /* SWIRL_TF_HAS_ORIG, SWIRL_TF_LATE */
};

/* SWIRL-194: a video frame sent to the decoder, for the trace events of
 * its picture (frame type, orig_capture_ts). */
#define TR_VIDEO_RING 32
struct tr_video {
	uint64_t ts, orig_ts;
	int8_t ftype;
	bool has_orig;
	bool used;
};

/* A video frame sent to the decoder, found again by capture_ts when its
 * picture comes out. */
#define VSEQ_RING 32
struct vseq {
	uint64_t ts;
	/* SWIRL-174: when the picture is due by its own frame: the frame's
	 * arrival + its pts_offset (ns, os_gettime_ns). */
	uint64_t due_ns;
	bool used;
};

struct qitem {
	struct qitem *next;
	int type;
	uint64_t ts;
	uint64_t arrival_ns; /* os_gettime_ns when the core handed it over */
	/* SWIRL-177: when the decode thread first left this video item in the
	 * queue because of back-pressure (0: never held). */
	uint64_t held_ns;
	/* SWIRL-101: the core's timing (zero without) and the OBS clock at the
	 * on_frame callback. original_capture_ts_us is kept for timed
	 * metadata (no consumer yet). */
	swirl_frame_timing timing;
	uint64_t callback_ns;
	size_t len;
	uint8_t data[]; /* len bytes + AV_INPUT_BUFFER_PADDING_SIZE zeros */
};

struct swirl_pipeline {
	obs_source_t *source;
	char name[128];
	struct swirl_clock *clock;
	swirl_keyframe_fn keyframe_fn;
	void *keyframe_user;
	swirl_thread thread;

	/* --- under qlock (client thread, decode thread, any) --- */
	swirl_mutex qlock;
	swirl_cond qcond;
	struct qitem *head, *tail;
	size_t q_items, q_bytes;
	bool stop;
	bool flush_pending;    /* flush the decoders before the queued items */
	bool clear_pending;    /* also clear the picture */
	bool hold_pending;     /* SWIRL-231: as clear_pending, but the picture stays */
	uint64_t hold_deadline_ns; /* SWIRL-306: a deferred hold, at the latest then; 0: none */
	uint64_t last_push_ns;     /* os_gettime_ns of the latest push */
	bool overflow_pending; /* the flush is an overflow (for the log) */
	bool keyframe_wanted;
	bool drop_video; /* until the next keyframe */
	bool mode_changed;
	enum swirl_decoder_mode mode;
	uint64_t video_in, audio_in, q_dropped, overflows;
	uint32_t fault_stall_ms; /* SWIRL_FAULT_INJECTION: a stall to do */
	uint32_t fault_delay_ms; /* SWIRL_FAULT_INJECTION: video decoded this long after its arrival */
#ifdef SWIRL_FAULT_INJECTION
	uint32_t fault_present_ms;        /* presentation delay to apply (swirl_pipeline_fault_present_delay) */
	uint32_t fault_present_logged_ms; /* the last one logged */
#endif

	/* --- under slock: decode thread writes, anyone reads --- */
	swirl_mutex slock;
	struct swirl_decode_stats st;
	float audio_peak; /* since the last take */

	/* --- decode thread only --- */
	enum swirl_decoder_mode cur_mode;
	bool wait_key;
	uint64_t key_asked_ns; /* last request_keyframe (decode thread only) */
	bool key_seen;         /* a keyframe arrived since wait_key was last cleared */
	bool hw_failed; /* Auto fell back to software */
	bool hw_dead;   /* Hardware mode: init failed, no retry until a mode change */
	bool logged_hw_refused, logged_pix_fmt, logged_sample_fmt, logged_no_vcfg, logged_no_acfg, logged_bad_vcfg;
	bool a_open_failed;
	uint64_t v_errors_logged, a_errors_logged;

	uint8_t *vcfg;
	size_t vcfg_len;
	enum swirl_vcodec vcfg_codec;

	AVCodecContext *vctx;
	enum swirl_vcodec vcodec;
	/* SWIRL-174: the last keyframe's pts_offset and DTS, for the reorder
	 * depth of an H.264 SPS without one (reorder_depth). */
	uint64_t key_off_us, key_dts_us;
	bool v_hw;
	bool v_hw_strict;
	bool hw_refused; /* get_format found no hardware format */
	enum AVPixelFormat hw_pix_fmt;

	uint8_t *acfg;
	size_t acfg_len;
	AVCodecContext *actx;

	uint8_t *pktbuf;
	size_t pktbuf_cap;
	AVPacket *pkt;
	AVFrame *frame;
	AVFrame *sw_frame;

	struct obs_source_frame oframe;
	enum video_format cur_fmt;
	enum video_colorspace cur_cs;
	enum video_range_type cur_range;
	bool params_ok;

	/* Presentation (decode thread). */
	struct clock_member member; /* under the clock's lock */
	uint32_t epoch_seen;
	bool epoch_known;
	/* SWIRL-190: this source's own offset on top of the shared mapping,
	 * set when its own lateness re-anchors it while other sources are on
	 * the clock (0 otherwise; a new shared epoch or a feed reset clears
	 * it), and a presentation restart due for it at the next mapping. */
	int64_t own_off_ns;
	bool own_restart;
#ifdef SWIRL_FAULT_INJECTION
	/* fault_present_ms as of the item being processed (map_ts). */
	int64_t present_delay_ns;
#endif
	uint64_t own_anchors; /* under slock */
	/* The run of late pictures (late_run): when its first picture was
	 * ready and its decode backlog then (ready - arrival); logged once. */
	uint64_t late_since_ns;
	int64_t late_backlog0_ns;
	bool logged_backlog;
	struct pending_pic pend[PEND_CAP];
	int pend_n;
	uint64_t last_out_ns; /* SWIRL-306: os_gettime_ns of the latest picture handed to OBS */
	bool have_phase; /* a picture has been scheduled since the last reset */
	int64_t phase_ns; /* its tick - its mapped time */
	bool band_valid;  /* the previous picture was in the slip band */
	bool band_upper;  /* ...and went to the later tick */
	bool band_slipped; /* the choice changed during this pass of the band */
	int64_t band_target;
	bool audio_anchored;
	bool audio_provisional; /* anchored without a picture's phase */
	int64_t audio_phase_ns;
	uint64_t audio_wait_ns;
	/* Where OBS puts this source's audio (SWIRL-184, SWIRL-103). */
	struct swirl_audio_place aplace;
	/* SWIRL-175: the audio's output timeline and resampler (NULL: off,
	 * SWL_PLUGIN_RESAMPLE=0, the direct stamps as before). */
	struct swirl_resampler *rs;
	bool logged_rs_error;
	/* The drift estimate carried over a re-placement of the same feed
	 * (late audio, timestamp jump), without the clock's slew rate (below);
	 * 0 after a presentation restart. */
	double rs_drift_ppm;
	/* SWIRL-102: the clock's slew rate already in the running loop's drift
	 * estimate: a change of the rate is fed forward into the loop, so the
	 * resampler follows the slewed stamps without an error. */
	double rs_fed_ppm;
	/* Since the last swirl_pipeline_take_resample (under slock). */
	double rs_ppm_ns_sum;
	int64_t rs_ns_sum;
	int64_t rs_err_max_ns;
	uint64_t rs_frames;
	int late_run;
	uint64_t cur_arrival_ns; /* arrival of the item being processed */
	uint64_t pic_due_ns;     /* SWIRL-174: the picture being mapped (vseq) */
	/* SWIRL-177: how long that item was held by back-pressure; slack and
	 * the clock-jump check count from before the hold. */
	uint64_t cur_hold_ns;
	uint64_t slack_high_since; /* first picture of a run above the safe range */
	bool logged_slack_high;
	int64_t slack_min_ns; /* under slock */

	/* End-to-end latency (SWIRL-101). */
	struct vtiming vt[VTIMING_RING]; /* decode thread */
	unsigned vt_next;
	bool logged_bad_latency;  /* decode thread */
	struct swirl_latency lat; /* under slock */

	/* Frame timing trace (SWIRL-194, swirl-trace.h). slot: set before the
	 * first push. */
	uint8_t slot;
	const struct qitem *cur_it;         /* decode thread: the item being processed */
	struct tr_video trv[TR_VIDEO_RING]; /* decode thread */
	unsigned trv_next;
	int64_t tr_prev_audio_ns; /* decode thread: obs_ts_ns of the previous audio chunk */
	bool tr_have_prev_audio;
	/* An input frame the resampler held whole (switching in): the next
	 * chunk starts with it (decode thread). */
	bool tr_held;
	uint64_t tr_held_ts, tr_held_orig;
	bool tr_held_has_orig;

	/* Decode thread: the video frames sent to the decoder (picture_due). */
	struct vseq vs[VSEQ_RING];
	unsigned vs_next;
};

/* The presentation time of an item (SWIRL-174): its capture_ts plus the
 * pts_offset of B-frame video (0 otherwise, and without timing). */
static uint64_t item_pts(const struct qitem *it)
{
	return it->ts + it->timing.pts_offset_us;
}

/* --- frame timing trace (SWIRL-194) --------------------------------------
 * Every helper is called only after swirl_trace_on(): off, an event costs
 * that one check. */

static void tr_init(struct swirl_trace_rec *r, const struct swirl_pipeline *p, int ev, int type, uint64_t ts)
{
	memset(r, 0, sizeof *r);
	r->ev = (uint8_t)ev;
	r->slot = p->slot;
	r->frame_type = (int8_t)type;
	r->capture_ts = ts;
}

static void tr_timing(struct swirl_trace_rec *r, const swirl_frame_timing *t)
{
	if (t->has_original_capture_ts) {
		r->orig_capture_ts = t->original_capture_ts_us;
		r->flags |= SWIRL_TF_HAS_ORIG;
	}
}

/* A queued item left out (the client thread, or the decode thread with it). */
static void tr_drop_item(const struct swirl_pipeline *p, const struct qitem *it, const char *why)
{
	struct swirl_trace_rec r;
	tr_init(&r, p, SWIRL_TEV_DROP, it->type, it->ts);
	tr_timing(&r, &it->timing);
	r.n = (uint32_t)it->len;
	r.reason = why;
	swirl_trace_put(&r);
}

/* Decode thread: the frame type and orig_capture_ts of capture_ts ts (the
 * item being processed, else a video frame sent to the decoder). */
static void tr_lookup(const struct swirl_pipeline *p, uint64_t ts, struct swirl_trace_rec *r)
{
	if (p->cur_it && item_pts(p->cur_it) == ts) {
		r->frame_type = (int8_t)p->cur_it->type;
		tr_timing(r, &p->cur_it->timing);
		if (r->ev == SWIRL_TEV_DROP)
			r->n = (uint32_t)p->cur_it->len;
		return;
	}
	for (unsigned i = 1; i <= TR_VIDEO_RING; i++) {
		const struct tr_video *v = &p->trv[(p->trv_next + TR_VIDEO_RING - i) % TR_VIDEO_RING];
		if (v->used && v->ts == ts) {
			r->frame_type = v->ftype;
			if (v->has_orig) {
				r->orig_capture_ts = v->orig_ts;
				r->flags |= SWIRL_TF_HAS_ORIG;
			}
			return;
		}
	}
}

/* Decode thread: a decoded picture or audio frame with capture_ts ts left
 * out. */
static void tr_drop_ts(const struct swirl_pipeline *p, uint64_t ts, int type, const char *why)
{
	struct swirl_trace_rec r;
	tr_init(&r, p, SWIRL_TEV_DROP, type, ts);
	tr_lookup(p, ts, &r);
	r.reason = why;
	swirl_trace_put(&r);
}

/* Decode thread: the item being processed left out (NULL: nothing). */
static void tr_drop_cur(const struct swirl_pipeline *p, const char *why)
{
	if (p->cur_it)
		tr_drop_item(p, p->cur_it, why);
}

/* Decode thread: a one-off timing event at capture_ts ts. */
static void tr_event(const struct swirl_pipeline *p, int ev, uint64_t ts, int type, const char *why, int64_t v0,
		     int64_t v1)
{
	struct swirl_trace_rec r;
	tr_init(&r, p, ev, type, ts);
	tr_lookup(p, ts, &r);
	r.reason = why;
	r.v[0] = v0;
	r.v[1] = v1;
	swirl_trace_put(&r);
}

void swirl_pipeline_set_slot(struct swirl_pipeline *p, int slot)
{
	if (p && slot >= 0 && slot <= 255)
		p->slot = (uint8_t)slot;
}

static const char *mode_name(enum swirl_decoder_mode mode)
{
	switch (mode) {
	case SWIRL_DECODER_HARDWARE:
		return "hardware";
	case SWIRL_DECODER_SOFTWARE:
		return "software";
	default:
		return "auto";
	}
}

const char *swirl_hw_decoder_name(void)
{
	return SWIRL_HW_NAME;
}

void swirl_decode_versions(char *buf, size_t n)
{
	unsigned c = avcodec_version(), u = avutil_version();
	char swr[48];
	swirl_resample_version(swr, sizeof swr);
	snprintf(buf, n, "libavcodec %u.%u.%u, libavutil %u.%u.%u, %s", c >> 16, (c >> 8) & 0xff, c & 0xff, u >> 16,
		 (u >> 8) & 0xff, u & 0xff, swr);
}

/* --- queue ------------------------------------------------------------ */

static void free_items(struct qitem *it)
{
	while (it) {
		struct qitem *next = it->next;
		free(it);
		it = next;
	}
}

/* qlock held. Returns the number of items dropped; why: the trace's drop
 * reason. */
static size_t clear_queue_locked(struct swirl_pipeline *p, const char *why)
{
	size_t n = p->q_items;
	if (swirl_trace_on()) {
		for (struct qitem *it = p->head; it; it = it->next)
			tr_drop_item(p, it, why);
	}
	free_items(p->head);
	p->head = p->tail = NULL;
	p->q_items = 0;
	p->q_bytes = 0;
	return n;
}

/* qlock held. Overflow: drops the media but keeps the latest codec config
 * of each kind (a few dozen bytes), so decoding resumes at the next
 * keyframe even if no new config comes with it. The kept configs get
 * timestamp now_ts (configs are state; their time is not used), so they
 * do not count towards the queue's span. Returns the items dropped. */
static size_t drop_media_locked(struct swirl_pipeline *p, uint64_t now_ts)
{
	struct qitem *vcfg = NULL, *acfg = NULL;
	size_t dropped = 0;
	struct qitem *it = p->head;
	while (it) {
		struct qitem *next = it->next;
		struct qitem **slot = it->type == SWIRL_FRAME_VIDEO_CONFIG   ? &vcfg
				      : it->type == SWIRL_FRAME_AUDIO_CONFIG ? &acfg
									     : NULL;
		if (slot) {
			free(*slot);
			*slot = it;
		} else {
			if (swirl_trace_on())
				tr_drop_item(p, it, "queue_overflow");
			free(it);
			dropped++;
		}
		it = next;
	}
	p->head = p->tail = NULL;
	p->q_items = 0;
	p->q_bytes = 0;
	struct qitem *keep[2] = {vcfg, acfg};
	for (int i = 0; i < 2; i++) {
		if (!keep[i])
			continue;
		keep[i]->next = NULL;
		keep[i]->ts = now_ts;
		if (p->tail)
			p->tail->next = keep[i];
		else
			p->head = keep[i];
		p->tail = keep[i];
		p->q_items++;
		p->q_bytes += keep[i]->len;
	}
	return dropped;
}

static struct qitem *pop_locked(struct swirl_pipeline *p)
{
	struct qitem *it = p->head;
	if (!it)
		return NULL;
	p->head = it->next;
	if (!p->head)
		p->tail = NULL;
	p->q_items--;
	p->q_bytes -= it->len;
	it->next = NULL;
	return it;
}

static bool is_video_item(const struct qitem *it)
{
	return it->type == SWIRL_FRAME_VIDEO_KEY || it->type == SWIRL_FRAME_VIDEO_DELTA ||
	       it->type == SWIRL_FRAME_VIDEO_CONFIG;
}

/* qlock held. Back-pressure (SWIRL-177): the first item that is not video
 * (audio and its config pass the waiting video; video configs keep their
 * place among the video frames). Video items passed over are marked
 * held at `now` the first time (mark: not for a fault-injection delay).
 * NULL: only video queued. */
static struct qitem *pop_past_video_locked(struct swirl_pipeline *p, uint64_t now, bool mark)
{
	struct qitem *prev = NULL;
	for (struct qitem *it = p->head; it; prev = it, it = it->next) {
		if (is_video_item(it)) {
			if (mark && !it->held_ns)
				it->held_ns = now;
			continue;
		}
		if (prev)
			prev->next = it->next;
		else
			p->head = it->next;
		if (p->tail == it)
			p->tail = prev;
		p->q_items--;
		p->q_bytes -= it->len;
		it->next = NULL;
		return it;
	}
	return NULL;
}

/* qlock held. Fault injection (SWIRL-190): the first queued video item is
 * not due before *due (its arrival + fault_delay_ms). */
static bool fault_video_delayed_locked(const struct swirl_pipeline *p, uint64_t now, uint64_t *due)
{
	if (!p->fault_delay_ms)
		return false;
	for (const struct qitem *it = p->head; it; it = it->next) {
		if (!is_video_item(it))
			continue;
		*due = it->arrival_ns + (uint64_t)p->fault_delay_ms * 1000000ULL;
		return *due > now;
	}
	return false;
}

void swirl_pipeline_push(struct swirl_pipeline *p, int frame_type, uint64_t capture_ts_us, const uint8_t *data,
			 size_t len)
{
	swirl_pipeline_push_timed(p, frame_type, capture_ts_us, data, len, NULL, 0);
}

void swirl_pipeline_push_timed(struct swirl_pipeline *p, int frame_type, uint64_t capture_ts_us,
			       const uint8_t *data, size_t len, const swirl_frame_timing *timing,
			       uint64_t callback_ns)
{
	if (!p)
		return;
	bool known = frame_type >= SWIRL_FRAME_VIDEO_KEY && frame_type <= SWIRL_FRAME_AUDIO_CONFIG;
	bool valid = known && data && len > 0 && len <= MAX_FRAME_BYTES && capture_ts_us <= MAX_CAPTURE_TS_US;
	if (swirl_trace_on()) {
		/* SWIRL-194: the frame is complete at the plugin. */
		struct swirl_trace_rec r;
		tr_init(&r, p, SWIRL_TEV_ARRIVE, known ? frame_type : -1, capture_ts_us);
		if (timing) {
			tr_timing(&r, timing);
			if (timing->has_capture_age) {
				r.v[0] = timing->capture_age_us;
				r.flags |= SWIRL_TF_HAS_V0;
			}
		}
		r.n = len > UINT32_MAX ? UINT32_MAX : (uint32_t)len;
		swirl_trace_put(&r);
		if (!valid) {
			r.ev = SWIRL_TEV_DROP;
			r.flags &= (uint8_t)~SWIRL_TF_HAS_V0;
			r.reason = known ? "invalid" : "unsupported";
			swirl_trace_put(&r);
		}
	}
	if (!valid)
		return;
	bool video = frame_type == SWIRL_FRAME_VIDEO_KEY || frame_type == SWIRL_FRAME_VIDEO_DELTA;

	/* Copy outside the lock: the decode thread pops meanwhile. */
	struct qitem *it = malloc(sizeof(*it) + len + AV_INPUT_BUFFER_PADDING_SIZE);
	if (!it) {
		if (swirl_trace_on()) {
			struct swirl_trace_rec r;
			tr_init(&r, p, SWIRL_TEV_DROP, frame_type, capture_ts_us);
			if (timing)
				tr_timing(&r, timing);
			r.n = (uint32_t)len;
			r.reason = "no_memory";
			swirl_trace_put(&r);
		}
		return;
	}
	it->next = NULL;
	it->type = frame_type;
	it->ts = capture_ts_us;
	it->arrival_ns = os_gettime_ns();
	it->held_ns = 0;
	if (timing)
		it->timing = *timing;
	else
		memset(&it->timing, 0, sizeof it->timing);
	it->callback_ns = callback_ns;
	it->len = len;
	memcpy(it->data, data, len);
	memset(it->data + len, 0, AV_INPUT_BUFFER_PADDING_SIZE);
	/* SWIRL-102: the slew measures when the core released the frame. */
	if (video || frame_type == SWIRL_FRAME_AUDIO)
		clock_observe(p->clock, capture_ts_us, it->arrival_ns);

	swirl_mutex_lock(&p->qlock);
	if (p->stop) {
		swirl_mutex_unlock(&p->qlock);
		if (swirl_trace_on())
			tr_drop_item(p, it, "stopped");
		free(it);
		return;
	}
	p->last_push_ns = it->arrival_ns;
	if (video)
		p->video_in++;
	else if (frame_type == SWIRL_FRAME_AUDIO)
		p->audio_in++;

	if (p->drop_video) {
		if (frame_type == SWIRL_FRAME_VIDEO_DELTA) {
			p->q_dropped++;
			swirl_mutex_unlock(&p->qlock);
			if (swirl_trace_on())
				tr_drop_item(p, it, "waiting_keyframe");
			free(it);
			return;
		}
		if (frame_type == SWIRL_FRAME_VIDEO_KEY)
			p->drop_video = false;
	}

	bool span_full = p->head && capture_ts_us > p->head->ts && capture_ts_us - p->head->ts > QUEUE_MAX_SPAN_US;
	if (span_full || p->q_items >= QUEUE_MAX_ITEMS || p->q_bytes + len > QUEUE_MAX_BYTES) {
		/* The decode thread is behind: flush, drop video until the next
		 * keyframe, ask for one (from the decode thread). */
		p->q_dropped += drop_media_locked(p, capture_ts_us);
		p->overflows++;
		p->flush_pending = true;
		p->overflow_pending = true;
		p->keyframe_wanted = true;
		if (frame_type != SWIRL_FRAME_VIDEO_KEY)
			p->drop_video = true;
		if (frame_type == SWIRL_FRAME_VIDEO_DELTA) {
			p->q_dropped++;
			swirl_cond_signal(&p->qcond);
			swirl_mutex_unlock(&p->qlock);
			if (swirl_trace_on())
				tr_drop_item(p, it, "queue_overflow");
			free(it);
			return;
		}
	}

	if (p->tail)
		p->tail->next = it;
	else
		p->head = it;
	p->tail = it;
	p->q_items++;
	p->q_bytes += len;
	swirl_cond_signal(&p->qcond);
	swirl_mutex_unlock(&p->qlock);
}

void swirl_pipeline_reset(struct swirl_pipeline *p)
{
	if (!p)
		return;
	swirl_mutex_lock(&p->qlock);
	p->q_dropped += clear_queue_locked(p, "reset");
	p->flush_pending = true;
	p->clear_pending = true;
	p->hold_pending = false; /* the clear covers it */
	p->hold_deadline_ns = 0;
	p->drop_video = false;
	swirl_cond_signal(&p->qcond);
	swirl_mutex_unlock(&p->qlock);
}

/* qlock held. */
static void hold_locked(struct swirl_pipeline *p)
{
	p->q_dropped += clear_queue_locked(p, "reset");
	p->flush_pending = true;
	if (!p->clear_pending)
		p->hold_pending = true;
	p->drop_video = false;
	p->hold_deadline_ns = 0;
}

void swirl_pipeline_hold(struct swirl_pipeline *p)
{
	if (!p)
		return;
	swirl_mutex_lock(&p->qlock);
	hold_locked(p);
	swirl_cond_signal(&p->qcond);
	swirl_mutex_unlock(&p->qlock);
}

void swirl_pipeline_hold_deferred(struct swirl_pipeline *p)
{
	if (!p)
		return;
	swirl_mutex_lock(&p->qlock);
	if (!p->hold_deadline_ns)
		p->hold_deadline_ns = os_gettime_ns() + DEFERRED_HOLD_MAX_NS;
	swirl_cond_signal(&p->qcond); /* the decode thread's wake time changes */
	swirl_mutex_unlock(&p->qlock);
}

void swirl_pipeline_hold_cancel(struct swirl_pipeline *p)
{
	if (!p)
		return;
	swirl_mutex_lock(&p->qlock);
	p->hold_deadline_ns = 0;
	swirl_mutex_unlock(&p->qlock);
}

/* Decode thread, qlock held, a deferred hold pending: when it is due (the
 * tail has played out: nothing queued, no picture waiting for its tick,
 * nothing pushed or handed to OBS for DEFERRED_HOLD_IDLE_NS; or the
 * deadline). */
static uint64_t deferred_hold_at(const struct swirl_pipeline *p)
{
	uint64_t last = p->last_push_ns > p->last_out_ns ? p->last_push_ns : p->last_out_ns;
	uint64_t idle = last + DEFERRED_HOLD_IDLE_NS;
	return !p->head && p->pend_n == 0 && idle < p->hold_deadline_ns ? idle : p->hold_deadline_ns;
}

#ifdef SWIRL_FAULT_INJECTION
void swirl_pipeline_fault_stall(struct swirl_pipeline *p, uint32_t ms)
{
	if (!p || ms == 0)
		return;
	if (ms > 10000)
		ms = 10000;
	swirl_mutex_lock(&p->qlock);
	p->fault_stall_ms = ms;
	swirl_cond_signal(&p->qcond);
	swirl_mutex_unlock(&p->qlock);
}

void swirl_pipeline_fault_delay(struct swirl_pipeline *p, uint32_t ms)
{
	if (!p)
		return;
	if (ms > SWIRL_FAULT_DELAY_MAX_MS)
		ms = SWIRL_FAULT_DELAY_MAX_MS;
	swirl_mutex_lock(&p->qlock);
	bool changed = p->fault_delay_ms != ms;
	p->fault_delay_ms = ms;
	swirl_cond_signal(&p->qcond);
	swirl_mutex_unlock(&p->qlock);
	if (changed && ms)
		blog(LOG_WARNING, LOG_PREFIX "source '%s': fault injection: video decoded %u ms after its arrival", p->name,
		     ms);
	else if (changed)
		blog(LOG_WARNING, LOG_PREFIX "source '%s': fault injection: video decode delay off", p->name);
}

void swirl_pipeline_fault_present_delay(struct swirl_pipeline *p, uint32_t ms)
{
	if (!p)
		return;
	if (ms > SWIRL_FAULT_PRESENT_MAX_MS)
		ms = SWIRL_FAULT_PRESENT_MAX_MS;
	swirl_mutex_lock(&p->qlock);
	p->fault_present_ms = ms;
	/* Ramps change it every second: logged when it turns on or off and
	 * every 50 ms of change, not every step. */
	uint32_t last = p->fault_present_logged_ms;
	bool log = (ms == 0) != (last == 0) || (ms > last ? ms - last : last - ms) >= 50;
	if (log)
		p->fault_present_logged_ms = ms;
	swirl_mutex_unlock(&p->qlock);
	if (log && ms)
		blog(LOG_WARNING, LOG_PREFIX "source '%s': fault injection: audio and video presented %u ms later",
		     p->name, ms);
	else if (log)
		blog(LOG_WARNING, LOG_PREFIX "source '%s': fault injection: presentation delay off", p->name);
}
#endif

void swirl_pipeline_set_mode(struct swirl_pipeline *p, enum swirl_decoder_mode mode)
{
	if (!p)
		return;
	swirl_mutex_lock(&p->qlock);
	if (mode != p->mode) {
		p->mode = mode;
		p->mode_changed = true;
		swirl_cond_signal(&p->qcond);
	}
	swirl_mutex_unlock(&p->qlock);
}

float swirl_pipeline_take_audio_peak(struct swirl_pipeline *p)
{
	if (!p)
		return 0.0f;
	swirl_mutex_lock(&p->slock);
	float peak = p->audio_peak;
	p->audio_peak = 0.0f;
	swirl_mutex_unlock(&p->slock);
	return peak;
}

int64_t swirl_pipeline_take_slack_min(struct swirl_pipeline *p)
{
	if (!p)
		return 0;
	swirl_mutex_lock(&p->slock);
	int64_t v = p->slack_min_ns == INT64_MAX ? 0 : p->slack_min_ns / 1000;
	p->slack_min_ns = INT64_MAX;
	swirl_mutex_unlock(&p->slock);
	return v;
}

void swirl_pipeline_take_latency(struct swirl_pipeline *p, struct swirl_latency_window *out)
{
	memset(out, 0, sizeof *out);
	if (!p)
		return;
	swirl_mutex_lock(&p->slock);
	swirl_latency_take(&p->lat, out);
	swirl_mutex_unlock(&p->slock);
}

void swirl_pipeline_take_resample(struct swirl_pipeline *p, struct swirl_resample_window *out)
{
	memset(out, 0, sizeof *out);
	if (!p)
		return;
	swirl_mutex_lock(&p->slock);
	out->on = p->rs != NULL;
	out->frames = p->rs_frames;
	out->mean_ppm = p->rs_ns_sum > 0 ? p->rs_ppm_ns_sum / (double)p->rs_ns_sum : 0.0;
	out->err_max_ns = p->rs_err_max_ns;
	p->rs_ppm_ns_sum = 0;
	p->rs_ns_sum = 0;
	p->rs_err_max_ns = 0;
	p->rs_frames = 0;
	swirl_mutex_unlock(&p->slock);
}

bool swirl_pipeline_current_latency(struct swirl_pipeline *p, int64_t *out_ns)
{
	if (!p)
		return false;
	uint64_t now = os_gettime_ns();
	swirl_mutex_lock(&p->slock);
	bool ok = swirl_latency_current(&p->lat, now, out_ns);
	swirl_mutex_unlock(&p->slock);
	return ok;
}

void swirl_pipeline_get_stats(struct swirl_pipeline *p, struct swirl_decode_stats *out)
{
	if (!p || !out)
		return;
	swirl_mutex_lock(&p->slock);
	*out = p->st;
	out->slack_min_us = p->slack_min_ns == INT64_MAX ? 0 : p->slack_min_ns / 1000;
	uint64_t own = p->own_anchors;
	swirl_mutex_unlock(&p->slock);
	/* SWIRL-190: the shared clock's anchors and this source's own. */
	out->clock_anchors = clock_anchors(p->clock) + own;
	clock_slew_stats(p->clock, out);
	swirl_mutex_lock(&p->qlock);
	out->video_in = p->video_in;
	out->audio_in = p->audio_in;
	out->dropped += p->q_dropped;
	out->overflows = p->overflows;
	swirl_mutex_unlock(&p->qlock);
}

/* --- stats helpers (decode thread) ---------------------------------- */

#define STAT_ADD(p, field, n)                    \
	do {                                     \
		swirl_mutex_lock(&(p)->slock);   \
		(p)->st.field += (n);            \
		swirl_mutex_unlock(&(p)->slock); \
	} while (0)

#define STAT_SET(p, field, v)                    \
	do {                                     \
		swirl_mutex_lock(&(p)->slock);   \
		(p)->st.field = (v);             \
		swirl_mutex_unlock(&(p)->slock); \
	} while (0)

static void request_keyframe(struct swirl_pipeline *p)
{
	p->key_asked_ns = os_gettime_ns();
	STAT_ADD(p, keyframe_requests, 1);
	if (p->keyframe_fn)
		p->keyframe_fn(p->keyframe_user);
}

/* Video can only continue at the next keyframe. */
static void wait_for_keyframe(struct swirl_pipeline *p)
{
	if (p->vctx)
		avcodec_flush_buffers(p->vctx);
	if (!p->wait_key) {
		p->wait_key = true;
		request_keyframe(p);
	}
}

static bool log_error_now(uint64_t *logged)
{
	uint64_t n = (*logged)++;
	return n < 10 || n % 100 == 0;
}

/* --- video ------------------------------------------------------------ */

static void close_video(struct swirl_pipeline *p)
{
	if (p->vctx)
		avcodec_free_context(&p->vctx); /* also drops the hw device ref */
	p->vcodec = SWIRL_VCODEC_NONE;
	p->v_hw = false;
	p->v_hw_strict = false;
	p->hw_refused = false;
	p->logged_hw_refused = false;
	p->hw_pix_fmt = AV_PIX_FMT_NONE;
	STAT_SET(p, codec, SWIRL_VCODEC_NONE);
}

static void hw_fallback(struct swirl_pipeline *p, const char *why)
{
	if (p->hw_failed)
		return;
	p->hw_failed = true;
	blog(LOG_WARNING, LOG_PREFIX "source '%s': hardware decoding (%s) failed: %s; decoding in software", p->name,
	     SWIRL_HW_LABEL, why);
}

static enum AVPixelFormat get_format(AVCodecContext *ctx, const enum AVPixelFormat *fmts)
{
	struct swirl_pipeline *p = ctx->opaque;
	for (const enum AVPixelFormat *f = fmts; *f != AV_PIX_FMT_NONE; f++) {
		if (*f == p->hw_pix_fmt)
			return *f;
	}
	p->hw_refused = true;
	if (p->v_hw_strict)
		return AV_PIX_FMT_NONE;
	/* Auto: the first software format, FFmpeg then decodes in software. */
	for (const enum AVPixelFormat *f = fmts; *f != AV_PIX_FMT_NONE; f++) {
		const AVPixFmtDescriptor *desc = av_pix_fmt_desc_get(*f);
		if (desc && !(desc->flags & AV_PIX_FMT_FLAG_HWACCEL))
			return *f;
	}
	return AV_PIX_FMT_NONE;
}

static bool codec_hw_format(const AVCodec *codec, enum AVHWDeviceType type, enum AVPixelFormat *out)
{
	for (int i = 0;; i++) {
		const AVCodecHWConfig *cfg = avcodec_get_hw_config(codec, i);
		if (!cfg)
			return false;
		if ((cfg->methods & AV_CODEC_HW_CONFIG_METHOD_HW_DEVICE_CTX) && cfg->device_type == type) {
			*out = cfg->pix_fmt;
			return true;
		}
	}
}

/* Opens the video decoder for codec; hw: with the platform's hardware
 * device. On failure *why says why (static string or errbuf). */
static bool open_video_ctx(struct swirl_pipeline *p, const AVCodec *codec, enum swirl_vcodec vcodec, bool hw,
			   char *errbuf, size_t errbuf_len)
{
	AVCodecContext *ctx = avcodec_alloc_context3(codec);
	if (!ctx) {
		snprintf(errbuf, errbuf_len, "out of memory");
		return false;
	}
	ctx->pkt_timebase = (AVRational){1, 1000000};
	ctx->flags |= AV_CODEC_FLAG_LOW_DELAY;
	/* Slice threading only: frame threading adds a frame of delay per
	 * thread. */
	ctx->thread_type = FF_THREAD_SLICE;
	ctx->thread_count = 0;

	enum AVPixelFormat hw_fmt = AV_PIX_FMT_NONE;
	if (hw) {
		if (SWIRL_HW_TYPE == AV_HWDEVICE_TYPE_NONE || !codec_hw_format(codec, SWIRL_HW_TYPE, &hw_fmt)) {
			snprintf(errbuf, errbuf_len, "%s has no %s support in this FFmpeg", codec->name,
				 SWIRL_HW_LABEL);
			avcodec_free_context(&ctx);
			return false;
		}
		AVBufferRef *dev = NULL;
		int ret = av_hwdevice_ctx_create(&dev, SWIRL_HW_TYPE, NULL, NULL, 0);
		if (ret < 0) {
			snprintf(errbuf, errbuf_len, "device: %s", av_err2str(ret));
			avcodec_free_context(&ctx);
			return false;
		}
		ctx->hw_device_ctx = dev; /* owned by ctx now */
		ctx->opaque = p;
		ctx->get_format = get_format;
	}
	p->hw_pix_fmt = hw_fmt;
	p->v_hw_strict = hw && p->cur_mode == SWIRL_DECODER_HARDWARE;
	p->hw_refused = false;
	ctx->max_pixels = MAX_VIDEO_PIXELS;

	int ret = avcodec_open2(ctx, codec, NULL);
	if (ret < 0) {
		snprintf(errbuf, errbuf_len, "open: %s", av_err2str(ret));
		avcodec_free_context(&ctx);
		return false;
	}
	p->vctx = ctx;
	p->vcodec = vcodec;
	p->v_hw = hw;
	STAT_SET(p, codec, vcodec);
	blog(LOG_INFO, LOG_PREFIX "source '%s': video decoder %s (%s), %s%s%s", p->name, swirl_vcodec_name(vcodec),
	     codec->name, hw ? "hardware (" : "software", hw ? SWIRL_HW_LABEL : "", hw ? ")" : "");
	return true;
}

/* At a keyframe: opens the decoder for the current config, honouring the
 * decoder mode. */
static bool open_video(struct swirl_pipeline *p)
{
	enum AVCodecID id = p->vcfg_codec == SWIRL_VCODEC_HEVC ? AV_CODEC_ID_HEVC : AV_CODEC_ID_H264;
	const AVCodec *codec = avcodec_find_decoder(id);
	if (!codec) {
		if (!p->logged_bad_vcfg) {
			blog(LOG_WARNING, LOG_PREFIX "source '%s': no %s decoder in this FFmpeg", p->name,
			     swirl_vcodec_name(p->vcfg_codec));
			p->logged_bad_vcfg = true;
		}
		return false;
	}
	char err[160];
	enum swirl_decoder_mode mode = p->cur_mode;
	if (mode == SWIRL_DECODER_HARDWARE) {
		if (p->hw_dead)
			return false;
		if (SWIRL_HW_TYPE == AV_HWDEVICE_TYPE_NONE) {
			blog(LOG_WARNING, LOG_PREFIX "source '%s': hardware decoding is not available on this platform",
			     p->name);
			STAT_SET(p, hw_error, SWIRL_HW_NOT_AVAILABLE);
			p->hw_dead = true;
			return false;
		}
		if (open_video_ctx(p, codec, p->vcfg_codec, true, err, sizeof err))
			return true;
		blog(LOG_WARNING, LOG_PREFIX "source '%s': hardware decoding (%s) failed: %s", p->name, SWIRL_HW_LABEL,
		     err);
		STAT_SET(p, hw_error, SWIRL_HW_INIT_FAILED);
		p->hw_dead = true;
		return false;
	}
	if (SWIRL_HW_IN_AUTO && mode == SWIRL_DECODER_AUTO && !p->hw_failed && SWIRL_HW_TYPE != AV_HWDEVICE_TYPE_NONE) {
		if (open_video_ctx(p, codec, p->vcfg_codec, true, err, sizeof err))
			return true;
		hw_fallback(p, err);
	}
	if (open_video_ctx(p, codec, p->vcfg_codec, false, err, sizeof err))
		return true;
	blog(LOG_WARNING, LOG_PREFIX "source '%s': video decoder failed: %s", p->name, err);
	return false;
}

static void video_error(struct swirl_pipeline *p, const char *what, int err)
{
	STAT_ADD(p, decode_errors, 1);
	/* SWIRL-194: the frame being decoded when the decoder failed. */
	if (swirl_trace_on())
		tr_drop_cur(p, "decode");
	if (log_error_now(&p->v_errors_logged))
		blog(LOG_WARNING, LOG_PREFIX "source '%s': video %s error: %s (%s)", p->name, what, av_err2str(err),
		     p->v_hw ? "hardware" : "software");
	if (p->v_hw) {
		if (p->cur_mode == SWIRL_DECODER_AUTO) {
			hw_fallback(p, what);
			close_video(p); /* reopens in software at the next keyframe */
		} else {
			STAT_SET(p, hw_error, SWIRL_HW_DECODE_FAILED);
		}
	}
	wait_for_keyframe(p);
}

/* --- end-to-end latency (decode thread, SWIRL-101) ------------------------- */

/* A video frame goes to the decoder: keep its timing for its picture. */
static void note_video_timing(struct swirl_pipeline *p, const struct qitem *it)
{
	if (!it->timing.has_capture_age)
		return;
	struct vtiming *v = &p->vt[p->vt_next];
	p->vt_next = (p->vt_next + 1) % VTIMING_RING;
	v->ts = item_pts(it);
	v->callback_ns = it->callback_ns;
	v->capture_age_us = it->timing.capture_age_us;
	v->used = true;
}

/* The picture with capture_ts ts is shown on OBS tick present_ns: its
 * latency counts if its frame had a capture age. */
static void count_latency(struct swirl_pipeline *p, uint64_t ts, uint64_t present_ns, uint64_t now)
{
	struct vtiming *v = NULL;
	for (unsigned i = 1; i <= VTIMING_RING; i++) {
		struct vtiming *c = &p->vt[(p->vt_next + VTIMING_RING - i) % VTIMING_RING];
		if (c->used && c->ts == ts) {
			v = c;
			break;
		}
	}
	if (!v)
		return;
	v->used = false;
	int64_t lat = swirl_latency_of(v->capture_age_us, v->callback_ns, present_ns);
	swirl_mutex_lock(&p->slock);
	bool ok = swirl_latency_add(&p->lat, lat, now);
	swirl_mutex_unlock(&p->slock);
	if (!ok && !p->logged_bad_latency) {
		p->logged_bad_latency = true;
		blog(LOG_WARNING, LOG_PREFIX "source '%s': latency %.1f ms out of range (0..%lld s): not shown", p->name,
		     (double)lat / 1e6, (long long)(SWIRL_LATENCY_MAX_NS / 1000000000LL));
	}
}

/* Presentation restarts (feed reset, re-anchor): a new latency interval. */
static void reset_latency(struct swirl_pipeline *p)
{
	p->logged_bad_latency = false;
	swirl_mutex_lock(&p->slock);
	swirl_latency_reset(&p->lat);
	swirl_mutex_unlock(&p->slock);
}

/* --- presentation (decode thread) ------------------------------------------ */

/* Clears OBS's audio buffer for the source and its position in it, so the
 * next audio frame is not appended to what was buffered. Toggling the
 * decoupled flag is the public way to that reset
 * (obs_source_set_async_decoupled: timing_set = false, reset_audio_data(0):
 * buffer, audio_ts and next_audio_sys_ts_min cleared); the source stays
 * coupled. Without it, a frame more than 2 s off the expected system
 * timestamp (feed offline, re-anchor) is re-anchored on its arrival time
 * (source_output_audio_data: reset_audio_timing(os_time - ts)).
 *
 * It does NOT clear next_audio_ts_min, and timing_set comes back at once
 * for our direct timestamps (within 2 s of os_gettime_ns): a frame within
 * 70 ms (TS_SMOOTHING_THRESHOLD) of the old chain is still moved onto it
 * (SWIRL-184). Only the frame the placement rule lets through
 * (swirl_audio_place_check, swirl-media.h) is placed at its own
 * timestamp. */
static void reset_obs_audio(struct swirl_pipeline *p)
{
	obs_source_set_async_decoupled(p->source, true);
	obs_source_set_async_decoupled(p->source, false);
}

/* One mix tick of OBS's audio (AUDIO_OUTPUT_FRAMES samples). */
static int64_t obs_audio_tick_ns(void)
{
	struct obs_audio_info oai;
	uint32_t rate = obs_get_audio_info(&oai) && oai.samples_per_sec ? oai.samples_per_sec : 48000;
	return (int64_t)(AUDIO_OUTPUT_FRAMES * 1000000000ULL / rate);
}

/* why: the trace's drop reason for the pictures still waiting. */
static void drop_pending(struct swirl_pipeline *p, const char *why)
{
	for (int i = 0; i < p->pend_n; i++) {
		if (swirl_trace_on()) {
			struct swirl_trace_rec r;
			tr_init(&r, p, SWIRL_TEV_DROP, p->pend[i].ftype, p->pend[i].cap_ts);
			r.orig_capture_ts = p->pend[i].orig_ts;
			r.flags = p->pend[i].tflags & SWIRL_TF_HAS_ORIG;
			r.reason = why;
			swirl_trace_put(&r);
		}
		av_frame_free(&p->pend[i].frame);
	}
	p->pend_n = 0;
}

/* After a reset or a new clock epoch: audio waits for the next picture's
 * tick phase and is placed afresh, at its own timestamp (SWIRL-184). why:
 * the trace's reason ("reset", "epoch"). */
static void restart_presentation(struct swirl_pipeline *p, const char *why)
{
	if (swirl_trace_on()) {
		struct swirl_trace_rec r;
		tr_init(&r, p, SWIRL_TEV_RESTART, -1, p->cur_it ? p->cur_it->ts : 0);
		if (p->cur_it) {
			r.frame_type = (int8_t)p->cur_it->type;
			tr_timing(&r, &p->cur_it->timing);
		}
		r.reason = why;
		swirl_trace_put(&r);
	}
	reset_obs_audio(p);
	swirl_audio_place_request(&p->aplace, SWIRL_AUDIO_WHY_RESTART);
	swirl_resampler_reset(p->rs); /* SWIRL-175: a new timeline at the placement */
	p->rs_drift_ppm = 0;
	p->rs_fed_ppm = 0;
	p->have_phase = false;
	p->band_valid = false;
	p->audio_anchored = false;
	p->audio_provisional = false;
	p->audio_wait_ns = 0;
	p->late_run = 0;
	p->logged_backlog = false;
	reset_latency(p); /* SWIRL-101 */
}

/* The time the item being processed would have been decoded without
 * back-pressure (SWIRL-177): slack is measured from there. */
static uint64_t unheld_now(const struct swirl_pipeline *p, uint64_t now)
{
	return p->cur_hold_ns < now ? now - p->cur_hold_ns : now;
}

/* The trace's re-anchor event; own: of this source's own offset only. */
static void tr_reanchor(const struct swirl_pipeline *p, uint64_t ts_us, const char *why_code, int64_t shift, bool own,
			int64_t own_off)
{
	struct swirl_trace_rec r;
	tr_init(&r, p, SWIRL_TEV_REANCHOR, -1, ts_us);
	tr_lookup(p, ts_us, &r);
	r.reason = why_code;
	r.v[0] = shift;
	r.v[1] = own_off;
	if (own)
		r.flags |= SWIRL_TF_OWN;
	swirl_trace_put(&r);
}

/* This source's frame ts_us is late (why): it is presented
 * PRESENT_MARGIN_NS after ref from now on. Alone on the clock, the shared
 * clock re-anchors there (as before SWIRL-190; an own offset goes into
 * it). With other sources on it, only this source's own offset moves and
 * only its presentation restarts (at its next mapping): the others keep
 * their mapping, latency and audio. why_code: the trace's reason. */
static void reanchor(struct swirl_pipeline *p, uint64_t ts_us, uint64_t ref, const char *why, const char *why_code)
{
	int64_t shift = 0;
	if (clock_others_on(p->clock, &p->member, os_gettime_ns()) == 0) {
		if (clock_reanchor(p->clock, ts_us, ref, p->epoch_seen, p->own_off_ns, p->name, why, &shift) &&
		    swirl_trace_on())
			tr_reanchor(p, ts_us, why_code, shift, false, 0);
		return;
	}
	int64_t shared;
	if (!clock_shared_map(p->clock, ts_us, p->epoch_seen, &shared))
		return; /* the shared clock moved meanwhile: the next mapping restarts */
	int64_t own = (int64_t)ref + PRESENT_MARGIN_NS - shared;
	shift = own - p->own_off_ns;
	p->own_off_ns = own;
	p->own_restart = true;
	swirl_mutex_lock(&p->slock);
	p->own_anchors++;
	swirl_mutex_unlock(&p->slock);
	blog(LOG_WARNING,
	     LOG_PREFIX "presentation of source '%s' re-anchored on its own (%s): shift %+.1f ms, its offset on the "
			"shared clock now %+.1f ms; the shared clock and the other sources stay",
	     p->name, why, (double)shift / 1e6, (double)own / 1e6);
	if (swirl_trace_on())
		tr_reanchor(p, ts_us, why_code, shift, true, own);
}

/* The shared clock's epoch after a mapping: a new one (first anchor, a new
 * connection, a source alone re-anchoring) clears the own offset and
 * restarts this source's presentation; so does its own re-anchor. */
static void map_epoch(struct swirl_pipeline *p, uint32_t epoch)
{
	if (!p->epoch_known) {
		p->epoch_known = true;
		p->epoch_seen = epoch;
	} else if (epoch != p->epoch_seen) {
		p->epoch_seen = epoch;
		p->own_off_ns = 0;
		p->own_restart = false;
		restart_presentation(p, "epoch");
	} else if (p->own_restart) {
		p->own_restart = false;
		restart_presentation(p, "reanchor");
	}
}

/* capture_ts (us) -> OBS time (ns): the shared clock plus this source's own
 * offset (SWIRL-190). *rate_ppm (may be NULL): the clock's slew rate for
 * this mapping. */
static int64_t map_ts(struct swirl_pipeline *p, uint64_t ts_us, uint64_t now, double *rate_ppm)
{
	uint32_t epoch;
	bool anchored;
	uint64_t arrival = p->cur_arrival_ns && p->cur_arrival_ns <= now ? p->cur_arrival_ns : now;
	/* SWIRL-174: a picture is due its pts_offset after its own frame
	 * arrived, also when the decoder put it out sooner (an H.264 SPS
	 * without its reorder depth: the first picture comes out at once), so
	 * an anchor on it leaves the later pictures their margin. Without an
	 * offset this is the frame's own arrival, as before. */
	if (p->pic_due_ns > arrival)
		arrival = p->pic_due_ns;
	int64_t mapped = clock_map(p->clock, &p->member, ts_us, arrival, now, &epoch, p->name, rate_ppm, &anchored);
	if (anchored && swirl_trace_on())
		tr_event(p, SWIRL_TEV_ANCHOR, ts_us, -1, NULL, mapped - (int64_t)(ts_us * 1000ULL), 0);
	map_epoch(p, epoch);
	mapped += p->own_off_ns;
	/* A frame held by back-pressure is judged by the slack it came with. */
	int64_t slack = mapped - (int64_t)unheld_now(p, now);
	if (swirl_present_clock_jump(slack)) {
		reanchor(p, ts_us, arrival, "clock jump", "clock_jump");
		mapped = clock_map(p->clock, &p->member, ts_us, arrival, now, &epoch, p->name, rate_ppm, &anchored);
		map_epoch(p, epoch);
		mapped += p->own_off_ns;
	}
#ifdef SWIRL_FAULT_INJECTION
	/* Fault injection (fault_present_delay_ms, SWIRL-177): this source's
	 * frames go that much later. Added here, the one place both audio and
	 * pictures get their OBS time, so A/V moves together and everything
	 * downstream (tick choice, back-pressure, the slack in the stats and
	 * the log, the latency) sees the raised slack. Added after the
	 * clock-jump check, which judges the feed against the clock (the
	 * deliberate delay is no clock jump), and outside the clock and the
	 * own offset, so no re-anchor moves or clears it. */
	mapped += p->present_delay_ns;
#endif
	return mapped;
}

static int64_t floor_div(int64_t a, int64_t b)
{
	int64_t q = a / b;
	return (a % b != 0 && ((a < 0) != (b < 0))) ? q - 1 : q;
}

/* OBS's frame interval (0: not known). */
static int64_t obs_interval_ns(void)
{
	struct obs_video_info ovi;
	if (obs_get_video_info(&ovi) && ovi.fps_num > 0 && ovi.fps_den > 0)
		return (int64_t)(1000000000ULL * ovi.fps_den / ovi.fps_num);
	return 0;
}

/* The OBS render tick a picture is shown on: the tick nearest to `target`
 * (the time the audio of its capture time leaves OBS), handed over half a
 * frame before (unbuffered async video shows the newest frame at the next
 * tick). If that is too late, the next reachable tick (*late). OBS ticks
 * lie on a strict grid (obs_get_video_frame_time + n * interval).
 *
 * A camera off OBS's rate (the S24: 30.014 fps) drifts across the ticks,
 * one frame interval every ~70 s: then two pictures share a tick (or one
 * tick gets none) once per pass. Near the middle between two ticks
 * (SLIP_BAND_NS) timestamp jitter would flip the choice back and forth,
 * several drops and repeats per pass; within one pass of the band the
 * choice changes at most once. Outside the band it is always the nearest
 * tick, so the error stays within half a frame plus the jitter. */
static uint64_t pick_tick(struct swirl_pipeline *p, int64_t target, uint64_t now, uint64_t *deliver, bool *late)
{
	int64_t interval = obs_interval_ns();
	int64_t last = (int64_t)obs_get_video_frame_time();
	*late = false;
	if (interval <= 0 || last <= 0) {
		p->band_valid = false;
		*deliver = now;
		return target > (int64_t)now ? (uint64_t)target : now;
	}
	int64_t below = last + floor_div(target - last, interval) * interval;
	int64_t into = target - below; /* 0 .. interval - 1 */
	bool upper = into >= interval / 2;
	int64_t from_mid = into - interval / 2;
	if (from_mid > -SLIP_BAND_NS && from_mid < SLIP_BAND_NS) {
		/* Consecutive pictures of one pass (not after a gap). */
		bool same_pass = p->band_valid && target - p->band_target < 2 * interval;
		if (!same_pass)
			p->band_slipped = false;
		else if (p->band_slipped)
			upper = p->band_upper;
		else if (upper != p->band_upper)
			p->band_slipped = true;
		p->band_valid = true;
		p->band_upper = upper;
		p->band_target = target;
	} else {
		p->band_valid = false;
	}
	int64_t tick = upper ? below + interval : below;
	if (tick - interval / 2 > (int64_t)now) {
		*deliver = (uint64_t)(tick - interval / 2);
	} else if (tick - TICK_GUARD_NS > (int64_t)now) {
		*deliver = now; /* still before its tick */
	} else {
		*late = true;
		tick = last + (floor_div((int64_t)now + TICK_GUARD_NS - last, interval) + 1) * interval;
		*deliver = now;
	}
	return (uint64_t)tick;
}

/* SWIRL-190: would a picture mapped at ref + PRESENT_MARGIN_NS (a re-anchor
 * on ref; the audio phase starts again then) still reach its tick, handed
 * over at `ready`? Not when its decode backlog (ready - arrival) eats the
 * margin: then an anchor on the arrival cures nothing. */
static bool anchor_reaches_tick(uint64_t ref, uint64_t ready)
{
	int64_t target = (int64_t)ref + PRESENT_MARGIN_NS;
	int64_t interval = obs_interval_ns();
	int64_t last = (int64_t)obs_get_video_frame_time();
	int64_t tick = target;
	if (interval > 0 && last > 0) {
		int64_t below = last + floor_div(target - last, interval) * interval;
		tick = target - below >= interval / 2 ? below + interval : below;
	}
	return tick - TICK_GUARD_NS > (int64_t)ready;
}

static void deliver_first(struct swirl_pipeline *p, bool early)
{
	struct pending_pic *pp = &p->pend[0];
	obs_source_output_video(p->source, &pp->of);
	p->last_out_ns = os_gettime_ns();
	if (swirl_trace_on()) {
		/* SWIRL-194: the picture is handed to OBS, for its tick. */
		uint64_t now = os_gettime_ns();
		struct swirl_trace_rec r;
		tr_init(&r, p, SWIRL_TEV_PRESENT, pp->ftype, pp->cap_ts);
		r.t_ns = now;
		r.orig_capture_ts = pp->orig_ts;
		r.flags = pp->tflags | (early ? SWIRL_TF_EARLY : 0);
		r.v[0] = (int64_t)pp->of.timestamp;
		r.v[1] = (int64_t)pp->tick;
		r.v[2] = now > pp->deliver_ns ? (int64_t)(now - pp->deliver_ns) : 0;
		swirl_trace_put(&r);
	}
	swirl_mutex_lock(&p->slock);
	p->st.video_decoded++;
	p->st.width = (int)pp->of.width;
	p->st.height = (int)pp->of.height;
	p->st.decoder = pp->kind;
	if (pp->kind == SWIRL_DEC_HARDWARE)
		p->st.hw_error = SWIRL_HW_OK;
	swirl_mutex_unlock(&p->slock);
	av_frame_free(&pp->frame);
	p->pend_n--;
	memmove(&p->pend[0], &p->pend[1], (size_t)p->pend_n * sizeof(p->pend[0]));
}

static void deliver_due(struct swirl_pipeline *p)
{
	while (p->pend_n > 0 && p->pend[0].deliver_ns <= os_gettime_ns())
		deliver_first(p, false);
}

/* Back-pressure (SWIRL-177): video waits encoded while this holds. A
 * picture that is due goes first (deliver_due), so it does not count. */
static bool video_blocked(const struct swirl_pipeline *p, uint64_t now)
{
	return p->pend_n >= SWIRL_MAX_PENDING && p->pend[0].deliver_ns > now;
}

/* One warning when the slack stays above what the decoded pictures cover
 * (SWIRL_MAX_PENDING frames) for SLACK_HIGH_WARN_NS: sync holds (video
 * waits encoded), but the feed comes in later than it has to. */
static void check_slack_high(struct swirl_pipeline *p, int64_t slack, uint64_t now)
{
	int64_t interval = obs_interval_ns();
	if (interval <= 0 || slack <= SWIRL_MAX_PENDING * interval) {
		p->slack_high_since = 0;
		return;
	}
	if (!p->slack_high_since) {
		p->slack_high_since = now;
		return;
	}
	if (p->logged_slack_high || now - p->slack_high_since < SLACK_HIGH_WARN_NS)
		return;
	p->logged_slack_high = true;
	blog(LOG_WARNING,
	     LOG_PREFIX "source '%s': picture slack %.0f ms, above %.0f ms (%d frames) for %.0f s: pictures wait "
			"encoded for their ticks (A/V stays in sync), but the feed is that much later than needed; "
			"the delay comes from upstream (ingest or sender latency)",
	     p->name, (double)slack / 1e6, (double)(SWIRL_MAX_PENDING * interval) / 1e6, SWIRL_MAX_PENDING,
	     (double)SLACK_HIGH_WARN_NS / 1e9);
}

/* A video frame goes to the decoder: when its picture is due. */
static void note_video_seq(struct swirl_pipeline *p, const struct qitem *it)
{
	struct vseq *v = &p->vs[p->vs_next];
	p->vs_next = (p->vs_next + 1) % VSEQ_RING;
	v->ts = item_pts(it);
	v->due_ns = it->arrival_ns + (uint64_t)it->timing.pts_offset_us * 1000ULL;
	v->used = true;
}

/* SWIRL-174: when the picture with capture_ts ts is due by its own frame
 * (vseq), 0 if not known. */
static uint64_t picture_due(const struct swirl_pipeline *p, uint64_t ts)
{
	for (unsigned i = 1; i <= VSEQ_RING; i++) {
		const struct vseq *v = &p->vs[(p->vs_next + VSEQ_RING - i) % VSEQ_RING];
		if (v->used && v->ts == ts)
			return v->due_ns;
	}
	return 0;
}

/* One decoded picture to OBS. false: an error (already handled). */
static bool output_video(struct swirl_pipeline *p, AVFrame *f)
{
	AVFrame *src = f;
	int kind = SWIRL_DEC_SOFTWARE;
	if (p->v_hw && f->format == p->hw_pix_fmt) {
		av_frame_unref(p->sw_frame);
		int ret = av_hwframe_transfer_data(p->sw_frame, f, 0);
		if (ret >= 0)
			ret = av_frame_copy_props(p->sw_frame, f);
		if (ret < 0) {
			video_error(p, "download", ret);
			return false;
		}
		src = p->sw_frame;
		kind = SWIRL_DEC_HARDWARE;
	} else if (p->v_hw && !p->logged_hw_refused) {
		blog(LOG_WARNING, LOG_PREFIX "source '%s': the %s decoder does not take this stream; decoding in software",
		     p->name, SWIRL_HW_LABEL);
		p->logged_hw_refused = true;
	}

	enum video_format fmt = swirl_video_format_from_av(src->format);
	if (fmt == VIDEO_FORMAT_NONE) {
		if (!p->logged_pix_fmt) {
			const char *name = av_get_pix_fmt_name(src->format);
			blog(LOG_WARNING, LOG_PREFIX "source '%s': unsupported pixel format %s; pictures skipped", p->name,
			     name ? name : "?");
			p->logged_pix_fmt = true;
		}
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_ts(p, src->pts != AV_NOPTS_VALUE ? (uint64_t)src->pts : 0, -1, "unsupported");
		return true;
	}
	if (src->linesize[0] <= 0) {
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_ts(p, src->pts != AV_NOPTS_VALUE ? (uint64_t)src->pts : 0, -1, "unsupported");
		return true;
	}
	int64_t pts = src->pts != AV_NOPTS_VALUE ? src->pts : src->best_effort_timestamp;
	if (pts == AV_NOPTS_VALUE || pts < 0) {
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_cur(p, "bad_ts");
		return true;
	}

	struct obs_source_frame *of = &p->oframe;
	enum video_colorspace cs = swirl_colorspace_from_av(src->colorspace, src->color_trc, src->color_primaries);
	enum video_range_type range = swirl_range_from_av(src->color_range);
	if (fmt != p->cur_fmt || cs != p->cur_cs || range != p->cur_range) {
		p->params_ok = video_format_get_parameters_for_format(cs, range, fmt, of->color_matrix,
								      of->color_range_min, of->color_range_max);
		p->cur_fmt = fmt;
		p->cur_cs = cs;
		p->cur_range = range;
		of->format = fmt;
		of->full_range = range == VIDEO_RANGE_FULL;
		blog(LOG_INFO, LOG_PREFIX "source '%s': picture %s, colorspace %d, %s range", p->name,
		     av_get_pix_fmt_name(src->format), (int)cs, range == VIDEO_RANGE_FULL ? "full" : "limited");
	}
	if (!p->params_ok) {
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_ts(p, (uint64_t)pts, -1, "unsupported");
		return true;
	}
	/* Schedule: hand it to OBS half a frame before the tick nearest to
	 * where the audio of its capture time goes (mapped + the audio's tick
	 * phase, once the audio is placed). For a camera on OBS's frame rate
	 * that is the tick nearest to the mapped time; for one off it (a
	 * phone), the error stays within half a frame around the audio
	 * instead of around the first picture's phase. */
	uint64_t now = os_gettime_ns();
	p->pic_due_ns = picture_due(p, (uint64_t)pts);
	int64_t mapped = map_ts(p, (uint64_t)pts, now, NULL);
	p->pic_due_ns = 0;
	int64_t target = mapped;
	if (p->audio_anchored && !p->audio_provisional)
		target += p->audio_phase_ns;
	uint64_t deliver;
	bool late;
	uint64_t tick = pick_tick(p, target, now, &deliver, &late);
	if (!late) {
		/* Only an on-time picture says where the ticks lie relative to
		 * the mapped times (a late one goes to a later tick). */
		p->phase_ns = (int64_t)tick - mapped;
		p->have_phase = true;
	}
	p->late_run = late ? p->late_run + 1 : 0;
	/* The slack the frame came with: a hold (SWIRL-177) does not hide it. */
	int64_t slack = mapped - (int64_t)unheld_now(p, now);
	swirl_mutex_lock(&p->slock);
	if (late)
		p->st.late_pictures++;
	if (p->cur_hold_ns)
		p->st.held_pictures++;
	p->st.slack_us = slack / 1000;
	if (slack < p->slack_min_ns)
		p->slack_min_ns = slack;
	swirl_mutex_unlock(&p->slock);
	check_slack_high(p, slack, now);
	if (p->late_run > 0) {
		/* SWIRL-190: pictures late in a row. Frames that arrived late
		 * re-anchor on their arrival; a decode backlog (ready well after
		 * arrival) is not cured by that: if it drains, nothing happens;
		 * only one that lasts (BACKLOG_LASTS_NS, not shrinking) re-anchors,
		 * once, on the time the picture is ready. */
		uint64_t arrival = p->cur_arrival_ns && p->cur_arrival_ns <= now ? p->cur_arrival_ns : now;
		uint64_t ready = unheld_now(p, now);
		int64_t backlog = ready > arrival ? (int64_t)(ready - arrival) : 0;
		if (p->late_run == 1) {
			p->late_since_ns = ready;
			p->late_backlog0_ns = backlog;
		}
		if (p->late_run >= REANCHOR_LATE_RUN) {
			if (anchor_reaches_tick(arrival, ready)) {
				reanchor(p, (uint64_t)pts, arrival, "pictures late", "pictures_late");
				p->late_run = 0;
			} else if (ready - p->late_since_ns >= BACKLOG_LASTS_NS) {
				if (backlog > p->late_backlog0_ns - BACKLOG_DRAIN_NS) {
					reanchor(p, (uint64_t)pts, ready, "decode backlog", "decode_backlog");
					p->late_run = 0;
				} else {
					/* Draining: watch it from here. */
					p->late_since_ns = ready;
					p->late_backlog0_ns = backlog;
				}
			} else if (!p->logged_backlog) {
				p->logged_backlog = true;
				blog(LOG_INFO,
				     LOG_PREFIX "source '%s': %d pictures late in a row behind a decode backlog of %.1f ms: "
						"an anchor on their arrival would not cure it; waiting for it to drain",
				     p->name, p->late_run, (double)backlog / 1e6);
			}
		}
	} else {
		p->logged_backlog = false;
	}
	/* SWIRL-101: the tick it is shown on (a late picture's later one). */
	count_latency(p, (uint64_t)pts, tick, now);

	AVFrame *keep = av_frame_clone(src);
	if (!keep) {
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_ts(p, (uint64_t)pts, -1, "no_memory");
		return true;
	}
	if (p->pend_n == PEND_CAP) {
		/* Only a decoder bursting more than SWIRL_PEND_BURST pictures out
		 * of one packet gets here (back-pressure stops video decoding at
		 * SWIRL_MAX_PENDING): the oldest goes now. Unbuffered, OBS shows it
		 * at its next tick: early if that is before the picture's own. */
		int64_t interval = obs_interval_ns();
		bool early = interval > 0 ? (int64_t)p->pend[0].tick - interval > (int64_t)now
					  : p->pend[0].deliver_ns > now;
		deliver_first(p, early);
		if (early)
			STAT_ADD(p, early_pictures, 1);
	}
	struct pending_pic *pp = &p->pend[p->pend_n++];
	pp->frame = keep;
	pp->of = *of;
	for (int i = 0; i < MAX_AV_PLANES; i++) {
		pp->of.data[i] = i < AV_NUM_DATA_POINTERS ? keep->data[i] : NULL;
		pp->of.linesize[i] = i < AV_NUM_DATA_POINTERS && keep->linesize[i] > 0 ? (uint32_t)keep->linesize[i]
											 : 0;
	}
	pp->of.width = (uint32_t)keep->width;
	pp->of.height = (uint32_t)keep->height;
	pp->of.timestamp = (uint64_t)mapped;
	pp->of.max_luminance = 0;
	pp->of.flip = false;
	pp->of.flags = 0;
	pp->of.trc = (uint8_t)swirl_trc_from_av(keep->color_trc);
	pp->deliver_ns = deliver;
	pp->tick = tick;
	pp->kind = kind;
	pp->cap_ts = (uint64_t)pts;
	pp->orig_ts = 0;
	pp->ftype = -1;
	pp->tflags = late ? SWIRL_TF_LATE : 0;
	if (swirl_trace_on()) {
		struct swirl_trace_rec r;
		tr_init(&r, p, SWIRL_TEV_PRESENT, -1, (uint64_t)pts);
		tr_lookup(p, (uint64_t)pts, &r);
		pp->ftype = r.frame_type;
		pp->orig_ts = r.orig_capture_ts;
		pp->tflags |= r.flags & SWIRL_TF_HAS_ORIG;
	}
	swirl_mutex_lock(&p->slock);
	if (p->pend_n > p->st.pending_max)
		p->st.pending_max = p->pend_n;
	swirl_mutex_unlock(&p->slock);
	deliver_due(p);
	return true;
}

static bool drain_video(struct swirl_pipeline *p)
{
	for (;;) {
		int ret = avcodec_receive_frame(p->vctx, p->frame);
		if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF)
			return true;
		if (ret < 0) {
			video_error(p, "receive", ret);
			return false;
		}
		bool ok = output_video(p, p->frame);
		av_frame_unref(p->frame);
		if (!ok)
			return false;
	}
}

/* SWIRL-174: an H.264 SPS without VUI bitstream_restriction leaves FFmpeg
 * without the reorder depth: it shows the first pictures at once, drops the
 * first one out of order and raises its output delay mid-stream (pictures
 * late, a re-anchor; measured on the decode test's no-VUI fixture). The
 * stream says it: a keyframe is shown its pts_offset after its DTS, the
 * DTS shift, which is the depth in frames for x264, FFmpeg and OBS. So
 * before the first delta after a keyframe (whose DTS step is the frame
 * interval), a decoder that found no depth gets that one (at most 16). */
static void reorder_depth(struct swirl_pipeline *p, const struct qitem *it)
{
	if (p->vcodec != SWIRL_VCODEC_H264 || !p->key_off_us || it->ts <= p->key_dts_us ||
	    p->vctx->has_b_frames > 0)
		return;
	uint64_t step = it->ts - p->key_dts_us;
	uint64_t depth = (p->key_off_us + step / 2) / step;
	p->vctx->has_b_frames = depth > 16 ? 16 : (int)depth;
	p->key_off_us = 0; /* once per keyframe */
}

/* dts: the item's capture_ts; pts: its presentation time (item_pts). */
static void decode_video(struct swirl_pipeline *p, uint8_t *data, size_t len, uint64_t dts, uint64_t pts,
			 bool key)
{
	AVPacket *pkt = p->pkt;
	pkt->data = data;
	pkt->size = (int)len;
	pkt->pts = (int64_t)pts;
	pkt->dts = (int64_t)dts;
	pkt->flags = key ? AV_PKT_FLAG_KEY : 0;
	int ret = avcodec_send_packet(p->vctx, pkt);
	if (ret == AVERROR(EAGAIN)) {
		if (drain_video(p))
			ret = avcodec_send_packet(p->vctx, pkt);
		else
			ret = 0; /* error handled */
	}
	pkt->data = NULL;
	pkt->size = 0;
	if (!p->vctx)
		return; /* closed by an error (Auto fallback) */
	if (ret < 0) {
		video_error(p, "send", ret);
		return;
	}
	drain_video(p);
}

static void set_video_config(struct swirl_pipeline *p, const uint8_t *data, size_t len)
{
	enum swirl_vcodec codec = swirl_detect_video_codec(data, len);
	if (codec == SWIRL_VCODEC_NONE || len > MAX_CONFIG_BYTES) {
		if (!p->logged_bad_vcfg) {
			blog(LOG_WARNING, LOG_PREFIX "source '%s': unrecognized video config (%llu bytes) ignored", p->name,
			     (unsigned long long)len);
			p->logged_bad_vcfg = true;
		}
		return;
	}
	if (p->vcfg && p->vcfg_len == len && memcmp(p->vcfg, data, len) == 0)
		return;
	uint8_t *copy = bmemdup(data, len);
	bfree(p->vcfg);
	p->vcfg = copy;
	p->vcfg_len = len;
	p->vcfg_codec = codec;
	if (p->vctx && p->vcodec != codec) {
		blog(LOG_INFO, LOG_PREFIX "source '%s': video codec changed to %s", p->name, swirl_vcodec_name(codec));
		close_video(p);
		p->wait_key = true;
	}
}

static void video_frame(struct swirl_pipeline *p, struct qitem *it, bool key)
{
	note_video_timing(p, it); /* SWIRL-101 */
	note_video_seq(p, it);    /* SWIRL-174 */
	if (swirl_trace_on()) {
		struct tr_video *v = &p->trv[p->trv_next];
		p->trv_next = (p->trv_next + 1) % TR_VIDEO_RING;
		v->ts = item_pts(it);
		v->ftype = (int8_t)it->type;
		v->has_orig = it->timing.has_original_capture_ts != 0;
		v->orig_ts = it->timing.original_capture_ts_us;
		v->used = true;
	}
	if (!key) {
		if (p->wait_key || !p->vctx) {
			/* Nothing may have asked yet (a hold or reset asks while the
			 * feed has no session, and the core drops that): ask while
			 * deltas come in, at most once a second (SWIRL-445). */
			if (p->wait_key && !p->key_seen && os_gettime_ns() - p->key_asked_ns >= 1000000000ULL)
				request_keyframe(p);
			STAT_ADD(p, dropped, 1);
			if (swirl_trace_on())
				tr_drop_item(p, it, "waiting_keyframe");
			return;
		}
		reorder_depth(p, it);
		decode_video(p, it->data, it->len, it->ts, item_pts(it), false);
		return;
	}
	/* A keyframe came: more requests would not help a decoder that
	 * cannot open (no config, hardware dead), only flood the phone. */
	p->key_seen = true;
	if (!p->vcfg) {
		if (!p->logged_no_vcfg) {
			blog(LOG_WARNING, LOG_PREFIX "source '%s': keyframe before any video config; dropped", p->name);
			p->logged_no_vcfg = true;
		}
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_item(p, it, "no_config");
		return;
	}
	if (!p->vctx && !open_video(p)) {
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_item(p, it, "decoder_open");
		return;
	}
	p->wait_key = false;
	p->key_seen = false; /* the next wait asks again */
	p->key_off_us = it->timing.pts_offset_us;
	p->key_dts_us = it->ts;
	/* Parameter sets in-band, in front of the keyframe. */
	size_t need = p->vcfg_len + it->len + AV_INPUT_BUFFER_PADDING_SIZE;
	if (need > p->pktbuf_cap) {
		bfree(p->pktbuf);
		p->pktbuf_cap = need + need / 2;
		p->pktbuf = bmalloc(p->pktbuf_cap);
	}
	memcpy(p->pktbuf, p->vcfg, p->vcfg_len);
	memcpy(p->pktbuf + p->vcfg_len, it->data, it->len);
	memset(p->pktbuf + p->vcfg_len + it->len, 0, AV_INPUT_BUFFER_PADDING_SIZE);
	decode_video(p, p->pktbuf, p->vcfg_len + it->len, it->ts, item_pts(it), true);
}

/* --- audio ------------------------------------------------------------ */

static void close_audio(struct swirl_pipeline *p)
{
	if (p->actx)
		avcodec_free_context(&p->actx);
}

static bool open_audio(struct swirl_pipeline *p)
{
	if (p->a_open_failed)
		return false;
	const AVCodec *codec = avcodec_find_decoder(AV_CODEC_ID_AAC);
	AVCodecContext *ctx = codec ? avcodec_alloc_context3(codec) : NULL;
	int ret = AVERROR_DECODER_NOT_FOUND;
	if (ctx) {
		ctx->pkt_timebase = (AVRational){1, 1000000};
		ctx->extradata = av_mallocz(p->acfg_len + AV_INPUT_BUFFER_PADDING_SIZE);
		if (ctx->extradata) {
			memcpy(ctx->extradata, p->acfg, p->acfg_len);
			ctx->extradata_size = (int)p->acfg_len;
			ret = avcodec_open2(ctx, codec, NULL);
		} else {
			ret = AVERROR(ENOMEM);
		}
	}
	if (ret < 0) {
		blog(LOG_WARNING, LOG_PREFIX "source '%s': audio decoder failed: %s", p->name, av_err2str(ret));
		avcodec_free_context(&ctx);
		p->a_open_failed = true; /* until the config changes */
		return false;
	}
	p->actx = ctx;
	blog(LOG_INFO, LOG_PREFIX "source '%s': audio decoder AAC (%s), %d channels", p->name, codec->name,
	     ctx->ch_layout.nb_channels);
	return true;
}

static void set_audio_config(struct swirl_pipeline *p, const uint8_t *data, size_t len)
{
	if (len < 2 || len > MAX_CONFIG_BYTES)
		return;
	if (p->acfg && p->acfg_len == len && memcmp(p->acfg, data, len) == 0)
		return;
	uint8_t *copy = bmemdup(data, len);
	bfree(p->acfg);
	p->acfg = copy;
	p->acfg_len = len;
	p->a_open_failed = false;
	if (p->actx) {
		blog(LOG_INFO, LOG_PREFIX "source '%s': audio config changed", p->name);
		close_audio(p);
	}
}

static void output_audio(struct swirl_pipeline *p, AVFrame *f)
{
	enum audio_format fmt = swirl_audio_format_from_av(f->format);
	int channels = f->ch_layout.nb_channels;
	enum speaker_layout speakers = swirl_speakers_from_channels(channels);
	if (fmt == AUDIO_FORMAT_UNKNOWN || speakers == SPEAKERS_UNKNOWN) {
		if (!p->logged_sample_fmt) {
			const char *name = av_get_sample_fmt_name(f->format);
			blog(LOG_WARNING, LOG_PREFIX "source '%s': unsupported audio (%s, %d channels); skipped", p->name,
			     name ? name : "?", channels);
			p->logged_sample_fmt = true;
		}
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_cur(p, "unsupported");
		return;
	}
	int64_t pts = f->pts != AV_NOPTS_VALUE ? f->pts : f->best_effort_timestamp;
	if (pts == AV_NOPTS_VALUE || pts < 0 || f->nb_samples <= 0 || f->sample_rate <= 0) {
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_cur(p, "bad_ts");
		return;
	}
	/* Same clock as the pictures, shifted by the tick phase of the picture
	 * scheduled first, so audio lands on the tick its picture is shown. */
	uint64_t now = os_gettime_ns();
	double clk_ppm = 0.0;
	int64_t mapped = map_ts(p, (uint64_t)pts, now, &clk_ppm);
	if (p->audio_provisional && p->have_phase) {
		/* The first picture came: place the audio again, on its tick. */
		reset_obs_audio(p);
		swirl_audio_place_request(&p->aplace, SWIRL_AUDIO_WHY_FIRST_PICTURE);
		p->audio_anchored = false;
		p->audio_provisional = false;
	}
	if (!p->audio_anchored) {
		if (p->have_phase) {
			p->audio_phase_ns = p->phase_ns;
		} else {
			if (!p->audio_wait_ns)
				p->audio_wait_ns = now;
			if (now - p->audio_wait_ns < AUDIO_PHASE_WAIT_NS) {
				STAT_ADD(p, dropped, 1);
				if (swirl_trace_on())
					tr_drop_ts(p, (uint64_t)pts, SWIRL_FRAME_AUDIO, "waiting_picture");
				return;
			}
			p->audio_phase_ns = 0; /* no picture yet */
			p->audio_provisional = true;
		}
		p->audio_anchored = true;
		STAT_SET(p, phase_us, p->audio_phase_ns / 1000);
		blog(LOG_INFO, LOG_PREFIX "source '%s': audio placed: tick phase %+.1f ms, lead %.1f ms", p->name,
		     (double)p->audio_phase_ns / 1e6, (double)(mapped + p->audio_phase_ns - (int64_t)now) / 1e6);
		if (swirl_trace_on()) {
			struct swirl_trace_rec r;
			tr_init(&r, p, SWIRL_TEV_AUDIO_PLACED, SWIRL_FRAME_AUDIO, (uint64_t)pts);
			tr_lookup(p, (uint64_t)pts, &r);
			r.v[0] = p->audio_phase_ns;
			r.v[1] = mapped + p->audio_phase_ns - (int64_t)now;
			if (p->audio_provisional)
				r.flags |= SWIRL_TF_PROVISIONAL;
			swirl_trace_put(&r);
		}
	}
	int64_t in_ts = mapped + p->audio_phase_ns;
	if (in_ts <= 0) {
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_ts(p, (uint64_t)pts, SWIRL_FRAME_AUDIO, "bad_ts");
		return;
	}
	int planes = av_sample_fmt_is_planar(f->format) ? channels : 1;
	int64_t in_dur = (int64_t)((uint64_t)f->nb_samples * 1000000000ULL / (uint64_t)f->sample_rate);
	/* SWIRL-175: on a running output timeline (no re-placement pending)
	 * the frame is resampled onto it; otherwise it goes at its own stamp
	 * (in_ts) and, once handed over, starts a new timeline there. */
	struct swirl_rs_out o;
	memset(&o, 0, sizeof o);
	double tr_ppm = 0.0; /* SWIRL-194: the resampler's state for the trace */
	int64_t tr_err_ns = 0;
	bool on_timeline = p->aplace.why == SWIRL_AUDIO_WHY_NONE &&
			   swirl_resampler_running(p->rs, f->format, channels, f->sample_rate);
	if (!on_timeline)
		swirl_resampler_reset(p->rs);
	if (on_timeline) {
		/* SWIRL-102: the stamps run at the clock's slew rate; a change of
		 * it goes straight into the loop's drift estimate. */
		if (clk_ppm != p->rs_fed_ppm) {
			swirl_resampler_add_drift(p->rs, clk_ppm - p->rs_fed_ppm);
			p->rs_fed_ppm = clk_ppm;
		}
		enum swirl_rs_result res = swirl_resampler_process(p->rs, (const uint8_t *const *)f->extended_data,
								   f->nb_samples, in_ts, &o);
		const struct swirl_rs_loop *loop = swirl_resampler_loop(p->rs);
		if (res == SWIRL_RS_JUMP) {
			/* The stamps left the timeline by more than the resampler
			 * follows: OBS places the audio at its own stamp again. */
			blog(LOG_INFO,
			     LOG_PREFIX "source '%s': audio timestamps %+.1f ms off the output timeline for %.0f ms: "
					"re-placing",
			     p->name, (double)loop->err_ns / 1e6, (double)loop->over_ns / 1e6);
			swirl_audio_place_request(&p->aplace, SWIRL_AUDIO_WHY_TS_JUMP);
			STAT_ADD(p, audio_ts_jumps, 1);
			p->rs_drift_ppm = loop->integ_ppm - p->rs_fed_ppm;
			on_timeline = false;
		} else if (res == SWIRL_RS_ERROR) {
			if (!p->logged_rs_error) {
				blog(LOG_WARNING, LOG_PREFIX "source '%s': audio resampling failed; audio goes at its own "
							     "timestamps until the next placement",
				     p->name);
				p->logged_rs_error = true;
			}
			on_timeline = false;
		} else {
			tr_ppm = loop->ppm;
			tr_err_ns = loop->err_ns;
			swirl_mutex_lock(&p->slock);
			p->st.resample_ppm = loop->ppm;
			p->st.audio_ts_err_us = loop->err_ns / 1000;
			p->st.resample_engaged = swirl_resampler_engaged(p->rs);
			p->st.resample_held_us = swirl_resampler_held_ns(p->rs) / 1000;
			p->rs_ppm_ns_sum += loop->ppm * (double)in_dur;
			p->rs_ns_sum += in_dur;
			int64_t ae = loop->err_ns < 0 ? -loop->err_ns : loop->err_ns;
			if (ae > p->rs_err_max_ns)
				p->rs_err_max_ns = ae;
			p->rs_frames++;
			swirl_mutex_unlock(&p->slock);
			if (o.frames == 0) {
				/* All held by the resampler (switching it in): the next
				 * chunk starts with this frame (SWIRL-194). */
				if (swirl_trace_on() && !p->tr_held) {
					struct swirl_trace_rec r;
					tr_init(&r, p, SWIRL_TEV_AUDIO, SWIRL_FRAME_AUDIO, (uint64_t)pts);
					tr_lookup(p, (uint64_t)pts, &r);
					p->tr_held = true;
					p->tr_held_ts = (uint64_t)pts;
					p->tr_held_orig = r.orig_capture_ts;
					p->tr_held_has_orig = (r.flags & SWIRL_TF_HAS_ORIG) != 0;
				}
				return;
			}
		}
	}
	if (!on_timeline) {
		for (int i = 0; i < planes && i < MAX_AV_PLANES; i++)
			o.data[i] = f->extended_data[i];
		o.frames = (uint32_t)f->nb_samples;
		o.ts_ns = in_ts;
		o.dur_ns = in_dur;
	}
	/* Where OBS will put it (SWIRL-184): a re-placement waits for a frame
	 * OBS places at its own timestamp. A frame OBS has already played past
	 * (it underran: a stall, late frames) is dropped and starts one
	 * (SWIRL-103). */
	int64_t out_ts = o.ts_ns;
	int64_t dur_ns = o.dur_ns;
	enum swirl_audio_verdict verdict =
		swirl_audio_place_check(&p->aplace, out_ts, dur_ns, obs_source_get_audio_timestamp(p->source),
					obs_source_get_sync_offset(p->source), now, obs_audio_tick_ns());
	enum swirl_audio_why why = p->aplace.why;
	if (verdict == SWIRL_AUDIO_DROP_LATE) {
		if (on_timeline)
			p->rs_drift_ppm = swirl_resampler_loop(p->rs)->integ_ppm - p->rs_fed_ppm;
		swirl_resampler_reset(p->rs); /* a re-placement starts */
		swirl_mutex_lock(&p->slock);
		p->st.dropped++;
		p->st.audio_late++;
		swirl_mutex_unlock(&p->slock);
		if (swirl_trace_on())
			tr_drop_ts(p, (uint64_t)pts, SWIRL_FRAME_AUDIO, "late");
		if (p->aplace.late_run_ns >= SWIRL_AUDIO_LATE_REANCHOR_NS) {
			/* Not a stall: the feed stays later than the clock allows
			 * (pictures late would have re-anchored it already). */
			reanchor(p, (uint64_t)pts, p->cur_arrival_ns ? p->cur_arrival_ns : now, "audio late", "audio_late");
			p->aplace.late_run_ns = 0;
		}
		return;
	}
	if (verdict == SWIRL_AUDIO_DROP_NEAR) {
		STAT_ADD(p, dropped, 1);
		if (swirl_trace_on())
			tr_drop_ts(p, (uint64_t)pts, SWIRL_FRAME_AUDIO, "near");
		return;
	}
	if (verdict == SWIRL_AUDIO_HAND_PLACED) {
		/* One line per re-placement: why, how far the new timestamps are
		 * from where OBS would have put them (the shift OBS smooths away
		 * under 70 ms), and the audio dropped to get there. */
		reset_obs_audio(p);
		blog(LOG_INFO,
		     LOG_PREFIX "source '%s': audio re-placed (%s): shift %+.1f ms from OBS's audio timeline, "
				"late %.1f ms, %u frames (%.1f ms) dropped",
		     p->name, swirl_audio_why_name(why), (double)p->aplace.shift_ns / 1e6,
		     (double)p->aplace.late_max_ns / 1e6, p->aplace.dropped, (double)p->aplace.dropped_ns / 1e6);
		STAT_ADD(p, audio_replaced, 1);
		if (swirl_trace_on()) {
			static const char *const why_code[] = {"none", "restart", "first_picture", "late", "ts_jump"};
			struct swirl_trace_rec r;
			tr_init(&r, p, SWIRL_TEV_AUDIO_REPLACED, SWIRL_FRAME_AUDIO, (uint64_t)pts);
			tr_lookup(p, (uint64_t)pts, &r);
			r.reason = (unsigned)why < sizeof why_code / sizeof why_code[0] ? why_code[why] : "unknown";
			r.v[0] = p->aplace.shift_ns;
			r.v[1] = p->aplace.late_max_ns;
			r.v[2] = (int64_t)p->aplace.dropped;
			r.v[3] = p->aplace.dropped_ns;
			swirl_trace_put(&r);
		}
	}
	struct obs_source_audio a;
	memset(&a, 0, sizeof a);
	for (int i = 0; i < planes && i < MAX_AV_PLANES; i++)
		a.data[i] = o.data[i];
	a.frames = o.frames;
	a.speakers = speakers;
	a.format = fmt;
	a.samples_per_sec = (uint32_t)f->sample_rate;
	a.timestamp = (uint64_t)out_ts;
	float peak = 0.0f;
	if (fmt == AUDIO_FORMAT_FLOAT_PLANAR || fmt == AUDIO_FORMAT_FLOAT) {
		size_t per_plane = fmt == AUDIO_FORMAT_FLOAT ? (size_t)o.frames * (size_t)channels : (size_t)o.frames;
		for (int i = 0; i < planes && i < MAX_AV_PLANES; i++) {
			const float *s = (const float *)a.data[i];
			for (size_t k = 0; k < per_plane; k++) {
				float v = s[k] < 0 ? -s[k] : s[k];
				if (v > peak)
					peak = v;
			}
		}
	}
	obs_source_output_audio(p->source, &a);
	if (swirl_trace_on()) {
		/* SWIRL-194: one chunk handed to OBS; capture_ts / orig: the first
		 * input frame in it (the frame being processed, or the one the
		 * resampler held whole before it; not counting the held_us of the
		 * frame before that libswresample's filter carries over). */
		struct swirl_trace_rec r;
		tr_init(&r, p, SWIRL_TEV_AUDIO, SWIRL_FRAME_AUDIO, (uint64_t)pts);
		tr_lookup(p, (uint64_t)pts, &r);
		if (p->tr_held && on_timeline) {
			r.capture_ts = p->tr_held_ts;
			r.orig_capture_ts = p->tr_held_orig;
			r.flags = (uint8_t)((r.flags & ~SWIRL_TF_HAS_ORIG) | (p->tr_held_has_orig ? SWIRL_TF_HAS_ORIG : 0));
		}
		r.v[0] = out_ts;
		if (p->tr_have_prev_audio) {
			r.v[1] = out_ts - p->tr_prev_audio_ns;
			r.flags |= SWIRL_TF_HAS_V1;
		}
		r.v[2] = dur_ns;
		r.v[3] = tr_err_ns;
		r.v[4] = on_timeline ? swirl_resampler_held_ns(p->rs) : 0;
		r.ppm = tr_ppm;
		r.n = o.frames;
		r.rate = (uint32_t)f->sample_rate;
		if (verdict == SWIRL_AUDIO_HAND_PLACED)
			r.flags |= SWIRL_TF_PLACED;
		if (on_timeline)
			r.flags |= SWIRL_TF_RESAMPLED;
		swirl_trace_put(&r);
		p->tr_prev_audio_ns = out_ts;
		p->tr_have_prev_audio = true;
		p->tr_held = false;
	}
	swirl_audio_place_handed(&p->aplace, out_ts, dur_ns);
	if (!on_timeline && p->rs) {
		/* The new timeline's drift estimate: the feed's own (carried
		 * over a re-placement) plus the clock's slew rate (SWIRL-102). */
		swirl_resampler_start(p->rs, (const uint8_t *const *)f->extended_data, f->nb_samples, f->format, channels,
				      f->sample_rate, in_ts, p->rs_drift_ppm + clk_ppm);
		p->rs_fed_ppm = clk_ppm;
	}
	swirl_mutex_lock(&p->slock);
	p->st.audio_decoded++;
	if (peak > p->audio_peak)
		p->audio_peak = peak;
	swirl_mutex_unlock(&p->slock);
}

static void audio_error(struct swirl_pipeline *p, const char *what, int err)
{
	STAT_ADD(p, decode_errors, 1);
	if (swirl_trace_on())
		tr_drop_cur(p, "decode");
	if (log_error_now(&p->a_errors_logged))
		blog(LOG_WARNING, LOG_PREFIX "source '%s': audio %s error: %s", p->name, what, av_err2str(err));
}

static void audio_frame(struct swirl_pipeline *p, struct qitem *it)
{
	if (!p->actx) {
		if (!p->acfg) {
			if (!p->logged_no_acfg) {
				blog(LOG_WARNING, LOG_PREFIX "source '%s': audio before any audio config; dropped",
				     p->name);
				p->logged_no_acfg = true;
			}
			STAT_ADD(p, dropped, 1);
			if (swirl_trace_on())
				tr_drop_item(p, it, "no_config");
			return;
		}
		if (!open_audio(p)) {
			STAT_ADD(p, dropped, 1);
			if (swirl_trace_on())
				tr_drop_item(p, it, "decoder_open");
			return;
		}
	}
	AVPacket *pkt = p->pkt;
	pkt->data = it->data;
	pkt->size = (int)it->len;
	pkt->pts = (int64_t)it->ts;
	pkt->dts = (int64_t)it->ts;
	pkt->flags = AV_PKT_FLAG_KEY;
	int ret = avcodec_send_packet(p->actx, pkt);
	pkt->data = NULL;
	pkt->size = 0;
	if (ret < 0 && ret != AVERROR(EAGAIN)) {
		audio_error(p, "send", ret);
		return;
	}
	for (;;) {
		ret = avcodec_receive_frame(p->actx, p->frame);
		if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF)
			break;
		if (ret < 0) {
			audio_error(p, "receive", ret);
			break;
		}
		output_audio(p, p->frame);
		av_frame_unref(p->frame);
	}
}

/* --- decode thread ---------------------------------------------------- */

static void process(struct swirl_pipeline *p, struct qitem *it)
{
	switch (it->type) {
	case SWIRL_FRAME_VIDEO_CONFIG:
		set_video_config(p, it->data, it->len);
		break;
	case SWIRL_FRAME_VIDEO_KEY:
		video_frame(p, it, true);
		break;
	case SWIRL_FRAME_VIDEO_DELTA:
		video_frame(p, it, false);
		break;
	case SWIRL_FRAME_AUDIO_CONFIG:
		set_audio_config(p, it->data, it->len);
		break;
	case SWIRL_FRAME_AUDIO:
		audio_frame(p, it);
		break;
	default:
		break;
	}
}

static void *decode_thread(void *arg)
{
	struct swirl_pipeline *p = arg;
	os_set_thread_name("swl-decode");
	for (;;) {
		/* pend is decode-thread state: read under qlock is fine. */
		struct qitem *it = NULL;
		uint64_t popped_at = 0;
		swirl_mutex_lock(&p->qlock);
		while (!p->stop) {
			uint64_t now = os_gettime_ns();
			if (p->hold_deadline_ns && deferred_hold_at(p) <= now) {
				if (p->head || p->pend_n > 0)
					blog(LOG_INFO,
					     LOG_PREFIX "source '%s': feed offline: tail not played out by the "
							"deadline; %llu queued frames and %d pictures dropped",
					     p->name, (unsigned long long)p->q_items, p->pend_n);
				hold_locked(p);
			}
			bool flags = p->flush_pending || p->keyframe_wanted || p->mode_changed || p->fault_stall_ms;
			/* Fault injection (SWIRL-190): video not due yet waits as
			 * behind back-pressure, but is not counted as held. */
			uint64_t vdue = 0;
			bool vdelayed = fault_video_delayed_locked(p, now, &vdue);
			/* Back-pressure (SWIRL-177): with SWIRL_MAX_PENDING pictures
			 * waiting, video stays queued (a flush drops them, so not
			 * then) and audio goes past it. */
			if (!p->flush_pending && video_blocked(p, now))
				it = pop_past_video_locked(p, now, true);
			else if (!p->flush_pending && vdelayed)
				it = pop_past_video_locked(p, now, false);
			else
				it = pop_locked(p); /* anything queued now came after a flush */
			popped_at = now;
			if (it || flags)
				break;
			uint64_t wake = p->pend_n > 0 ? p->pend[0].deliver_ns : 0;
			if (vdelayed && (!wake || vdue < wake))
				wake = vdue;
			if (p->hold_deadline_ns && (!wake || deferred_hold_at(p) < wake))
				wake = deferred_hold_at(p);
			if (!wake) {
				swirl_cond_wait(&p->qcond, &p->qlock);
				continue;
			}
			if (wake <= now)
				break;
			swirl_cond_timedwait(&p->qcond, &p->qlock, wake - now);
		}
		if (p->stop) {
			swirl_mutex_unlock(&p->qlock);
			if (it && swirl_trace_on())
				tr_drop_item(p, it, "stopped");
			free(it);
			break;
		}
		bool flush = p->flush_pending, clear = p->clear_pending, overflow = p->overflow_pending;
		bool hold = p->hold_pending;
		bool want_key = p->keyframe_wanted, mode_changed = p->mode_changed;
		enum swirl_decoder_mode mode = p->mode;
		uint32_t stall_ms = p->fault_stall_ms;
		p->flush_pending = p->clear_pending = p->overflow_pending = p->hold_pending = false;
		p->keyframe_wanted = p->mode_changed = false;
		p->fault_stall_ms = 0;
#ifdef SWIRL_FAULT_INJECTION
		p->present_delay_ns = (int64_t)p->fault_present_ms * 1000000LL;
#endif
		swirl_mutex_unlock(&p->qlock);

		if (stall_ms) {
			/* Fault injection (SWIRL-103): as if this thread stalled. */
			blog(LOG_WARNING, LOG_PREFIX "source '%s': fault injection: decode thread stalls for %u ms",
			     p->name, stall_ms);
			os_sleep_ms(stall_ms);
		}

		if (mode_changed) {
			p->cur_mode = mode;
			close_video(p);
			p->hw_failed = false;
			p->hw_dead = false;
			STAT_SET(p, hw_error, SWIRL_HW_OK);
			blog(LOG_INFO, LOG_PREFIX "source '%s': decoder mode %s", p->name, mode_name(mode));
			/* The decoder reopens at the next keyframe: ask for one. */
			p->wait_key = true;
			want_key = true;
		}
		if (flush) {
			if (overflow)
				blog(LOG_WARNING, LOG_PREFIX "source '%s': decode queue overflow; waiting for a keyframe",
				     p->name);
			if (p->vctx)
				avcodec_flush_buffers(p->vctx);
			if (p->actx)
				avcodec_flush_buffers(p->actx);
			p->wait_key = true;
			drop_pending(p, overflow ? "queue_overflow" : "reset");
		}
		if (clear)
			obs_source_output_video(p->source, NULL);
		if (clear || hold) {
			/* A hold (SWIRL-231) is a reset that keeps the picture. */
			restart_presentation(p, "reset");
			/* SWIRL-190: off the clock until it maps again; its own
			 * lateness is measured afresh. */
			p->own_off_ns = 0;
			p->own_restart = false;
			clock_member_off(p->clock, &p->member);
			p->slack_high_since = 0;
			p->logged_slack_high = false;
		}
		if (clear) {
			swirl_mutex_lock(&p->slock);
			p->st.decoder = SWIRL_DEC_NONE;
			p->st.width = p->st.height = 0;
			swirl_mutex_unlock(&p->slock);
		}
		if (want_key)
			request_keyframe(p);
		deliver_due(p);
		if (it) {
			p->cur_arrival_ns = it->arrival_ns;
			p->cur_hold_ns = it->held_ns && it->held_ns < popped_at ? popped_at - it->held_ns : 0;
			p->cur_it = it;
			process(p, it);
			p->cur_it = NULL;
			p->cur_arrival_ns = 0;
			p->cur_hold_ns = 0;
			free(it);
		}
		deliver_due(p);
	}
	drop_pending(p, "stopped");
	close_video(p);
	close_audio(p);
	return NULL;
}

struct swirl_pipeline *swirl_pipeline_create(obs_source_t *source, const char *name, enum swirl_decoder_mode mode,
					     struct swirl_clock *clock, swirl_keyframe_fn keyframe_fn,
					     void *keyframe_user)
{
	if (!clock)
		return NULL;
	struct swirl_pipeline *p = bzalloc(sizeof(*p));
	p->source = source;
	p->clock = clock;
	p->slack_min_ns = INT64_MAX;
	snprintf(p->name, sizeof p->name, "%s", name ? name : "");
	p->keyframe_fn = keyframe_fn;
	p->keyframe_user = keyframe_user;
	p->mode = mode;
	p->cur_mode = mode;
	p->wait_key = true;
	p->vcodec = SWIRL_VCODEC_NONE;
	p->hw_pix_fmt = AV_PIX_FMT_NONE;
	p->cur_fmt = VIDEO_FORMAT_NONE;
	swirl_mutex_init(&p->qlock);
	swirl_mutex_init(&p->slock);
	swirl_cond_init(&p->qcond);
	/* SWIRL-175: SWL_PLUGIN_RESAMPLE=0 turns the audio resampling off
	 * (each frame at its own stamp, as before), for A/B measurements. */
	const char *rs_env = getenv("SWL_PLUGIN_RESAMPLE");
	if (rs_env && strcmp(rs_env, "0") == 0) {
		blog(LOG_INFO, LOG_PREFIX "source '%s': audio resampling off (SWL_PLUGIN_RESAMPLE=0)", p->name);
	} else {
		p->rs = swirl_resampler_create();
		if (!p->rs)
			blog(LOG_WARNING, LOG_PREFIX "source '%s': no audio resampler (out of memory)", p->name);
	}
	p->st.resample_on = p->rs != NULL;
	p->pkt = av_packet_alloc();
	p->frame = av_frame_alloc();
	p->sw_frame = av_frame_alloc();
	clock_join(clock, &p->member);
	if (!p->pkt || !p->frame || !p->sw_frame || !swirl_thread_create(&p->thread, decode_thread, p)) {
		blog(LOG_ERROR, LOG_PREFIX "source '%s': decoder not started", p->name);
		clock_leave(clock, &p->member);
		av_packet_free(&p->pkt);
		av_frame_free(&p->frame);
		av_frame_free(&p->sw_frame);
		swirl_resampler_destroy(p->rs);
		swirl_cond_destroy(&p->qcond);
		swirl_mutex_destroy(&p->slock);
		swirl_mutex_destroy(&p->qlock);
		bfree(p);
		return NULL;
	}
	/* SWIRL-102: without a resampler this source's audio could not follow
	 * a slewing clock: the shared clock keeps a fixed offset meanwhile. */
	if (!p->rs)
		clock_source_without_rs(clock, true, p->name);
	/* Pictures go to OBS when they are due (see swirl-decode.h): OBS shows
	 * the newest at the next tick instead of re-timing them. */
	obs_source_set_async_unbuffered(source, true);
	return p;
}

void swirl_pipeline_destroy(struct swirl_pipeline *p)
{
	if (!p)
		return;
	swirl_mutex_lock(&p->qlock);
	p->stop = true;
	swirl_cond_signal(&p->qcond);
	swirl_mutex_unlock(&p->qlock);
	swirl_thread_join(p->thread);
	clock_leave(p->clock, &p->member);

	clear_queue_locked(p, "stopped");
	av_packet_free(&p->pkt);
	av_frame_free(&p->frame);
	av_frame_free(&p->sw_frame);
	if (!p->rs)
		clock_source_without_rs(p->clock, false, p->name);
	swirl_resampler_destroy(p->rs);
	bfree(p->vcfg);
	bfree(p->acfg);
	bfree(p->pktbuf);
	swirl_cond_destroy(&p->qcond);
	swirl_mutex_destroy(&p->slock);
	swirl_mutex_destroy(&p->qlock);
	bfree(p);
}
