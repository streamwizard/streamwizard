/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Per-source decode pipeline of the StreamWizard source (SWIRL-27,
 * architecture §11.3/§11.4): a bounded frame queue fed from the core's
 * client thread and a decode thread that decodes with OBS's own FFmpeg
 * (libavcodec + libavutil) and hands video and audio to OBS.
 *
 * Threads:
 * - swirl_pipeline_push / _reset run on the core's client thread (for all
 *   slots). They only copy into the queue and signal: no FFmpeg, no OBS.
 * - The decode thread ("swl-decode") owns every FFmpeg object and is the
 *   only caller of obs_source_output_video / _audio for its source. It
 *   calls the keyframe callback (never from the client thread).
 * - _set_mode, _get_stats and _hold may be called from any thread; like
 *   _reset they only set a request under the queue lock and signal.
 * - _destroy stops and joins the decode thread; the caller must make sure
 *   no push / reset runs concurrently (unpublish the slot first).
 *
 * Presentation (A/V sync, SWIRL-27): capture_ts (the ingest's release
 * clock) is mapped into OBS's clock (os_gettime_ns) with ONE offset per
 * plugin connection (struct swirl_clock), shared by every source and by
 * audio and video, anchored on the first frame plus a margin for decoding.
 * Since SWIRL-102 the offset slews (at most 500 ppm, no steps) after the
 * drift between the ingest clock and OBS's, measured on the frames'
 * arrival (swirl_slew, swirl-media.h; SWL_PLUGIN_CLOCK_SLEW=0: fixed).
 * Re-anchors (clock jump, 10 late pictures, 500 ms of late audio) move
 * the shared clock only for a source alone on it; with other sources on
 * the clock (mapped a frame in the last 2 s, no feed reset since) the
 * late source gets an offset of its own on top and only its presentation
 * restarts (SWIRL-190). Pictures late behind a decode backlog re-anchor
 * only if it lasts (1 s, not draining), on the time they are ready.
 * Audio's stamps are these mapped times, shifted by the tick phase of the
 * first picture (its tick - its mapped time). It goes to OBS on a
 * sample-continuous output timeline that starts at its own stamp at each
 * placement and is resampled by a few hundred ppm to follow the stamps
 * (SWIRL-175, swirl-resample.h; SWL_PLUGIN_RESAMPLE=0: each frame at its
 * stamp, OBS keeping it sample-continuous). Video is unbuffered
 * (obs_source_set_async_unbuffered) and the decode thread hands each
 * picture to OBS half a frame before the OBS render tick nearest to the
 * time the audio of its capture time leaves OBS (mapped + that phase). A
 * camera on OBS's frame rate thus comes out with every picture on the tick
 * of its audio, whatever the startup timing; one off it (a phone at
 * 30.014 fps) within half a frame around its audio, with one dropped or
 * repeated picture per frame-interval slip (SWIRL-101).
 *
 * Back-pressure (SWIRL-177): at most SWIRL_MAX_PENDING decoded pictures
 * wait for their ticks. While that many wait, video (frames and video
 * configs) stays encoded in the queue and is decoded when the oldest
 * picture has gone to OBS; audio passes it and is decoded and handed to
 * OBS at once. So no picture is shown before its tick however much slack
 * the feed has (up to the re-anchor window), and memory stays at
 * SWIRL_MAX_PENDING decoded pictures plus the queue's caps.
 */

#pragma once

#include <obs-module.h>

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Decoded pictures waiting for their tick before video decoding pauses
 * (SWIRL-177). Software copies: hardware pictures are downloaded first,
 * so they hold no decoder surface (1080p NV12: 3.1 MB each). */
#define SWIRL_MAX_PENDING 8
/* Room for pictures one packet may still produce while SWIRL_MAX_PENDING
 * wait; only past that is a picture handed over early (early_pictures). */
#define SWIRL_PEND_BURST 8

/* The "decoder" property. */
enum swirl_decoder_mode {
	SWIRL_DECODER_AUTO = 0,     /* Windows: hardware, else software; Linux: software */
	SWIRL_DECODER_HARDWARE = 1, /* hardware only, no fallback */
	SWIRL_DECODER_SOFTWARE = 2,
};

/* Decoder in use (stats). */
enum swirl_decoder_kind {
	SWIRL_DEC_NONE = 0,
	SWIRL_DEC_SOFTWARE = 1,
	SWIRL_DEC_HARDWARE = 2,
};

/* Why hardware decoding is not running in SWIRL_DECODER_HARDWARE mode. */
enum swirl_hw_error {
	SWIRL_HW_OK = 0,
	SWIRL_HW_NOT_AVAILABLE = 1, /* no hardware decoder on this platform */
	SWIRL_HW_INIT_FAILED = 2,   /* device or decoder could not be opened */
	SWIRL_HW_DECODE_FAILED = 3, /* decode or download error */
};

struct swirl_decode_stats {
	uint64_t video_in;      /* video frames queued (key + delta) */
	uint64_t audio_in;      /* audio frames queued */
	uint64_t video_decoded; /* pictures handed to OBS */
	uint64_t audio_decoded; /* audio frames handed to OBS */
	uint64_t decode_errors; /* video + audio send/receive errors */
	uint64_t keyframe_requests;
	uint64_t dropped;   /* frames dropped (overflow, waiting for a keyframe) */
	uint64_t overflows; /* queue overflows */
	int codec;          /* enum swirl_vcodec of the open video decoder */
	int width, height;  /* of the last picture */
	int decoder;        /* enum swirl_decoder_kind of the last picture */
	int hw_error;       /* enum swirl_hw_error */
	/* Presentation (all in microseconds). */
	uint64_t late_pictures; /* handed to OBS after their tick */
	/* SWIRL-177: handed to OBS so early that it shows them on a tick
	 * before their own, because a bound forced it; 0 unless a decoder
	 * bursts more than SWIRL_PEND_BURST pictures out of one packet. */
	uint64_t early_pictures;
	/* Pictures whose encoded frame waited in the queue because
	 * SWIRL_MAX_PENDING decoded pictures were already waiting for their
	 * ticks (back-pressure at slack above about that many frames). */
	uint64_t held_pictures;
	int pending_max; /* most decoded pictures waiting at once so far */
	/* Last picture: mapped time - decode done, without the time its frame
	 * was held by back-pressure (the slack it arrived with). */
	int64_t slack_us;
	int64_t slack_min_us;   /* minimum since the last swirl_pipeline_take_slack_min */
	int64_t phase_us;       /* audio shift: tick - mapped time of the anchor picture */
	/* Anchors of the shared clock so far plus this source's own re-anchors
	 * (SWIRL-190): another source's own re-anchor does not count. */
	uint64_t clock_anchors;
	/* SWIRL-184/103: audio placed again at its own timestamp on OBS's
	 * timeline (after a presentation restart, the first picture, or late
	 * audio), and audio frames dropped because OBS had already played
	 * past their place (also counted in dropped). */
	uint64_t audio_replaced;
	uint64_t audio_late;
	/* SWIRL-175: audio resampled onto its stamps (false: off,
	 * SWL_PLUGIN_RESAMPLE=0); the current ratio (output samples per input
	 * sample - 1, ppm) and timestamp error (input stamp of the next sample
	 * - the output timeline handed to OBS), libswresample switched in, and
	 * re-placements because the stamps jumped (also in audio_replaced). */
	bool resample_on;
	bool resample_engaged;
	int64_t resample_held_us; /* input libswresample holds (17 samples: 354 us at 48 kHz) */
	double resample_ppm;
	int64_t audio_ts_err_us;
	uint64_t audio_ts_jumps;
	/* SWIRL-102: the shared clock's slew (false: off, SWL_PLUGIN_CLOCK_SLEW=0,
	 * or held because a source has no audio resampler): the rate it maps
	 * capture_ts at (ppm against capture_ts), its correction since the
	 * (re-)anchor, and bucket minima it did not follow (rejected: off the
	 * fitted line; rebases: a lasting new level it then followed). */
	bool clock_slew_on;
	double clock_slew_ppm;
	int64_t clock_slew_us;
	uint64_t clock_slew_rejected;
	uint64_t clock_slew_rebases;
};

/* The audio resampling since the previous swirl_pipeline_take_resample
 * (the 10 s log line). */
struct swirl_resample_window {
	bool on;            /* resampling is on (SWL_PLUGIN_RESAMPLE not 0) */
	uint64_t frames;    /* audio frames on the output timeline */
	double mean_ppm;    /* their ratio, weighted by duration */
	int64_t err_max_ns; /* largest |timestamp error| */
};

/* One offset from capture_ts to OBS's clock per plugin connection. */
struct swirl_clock;

struct swirl_clock *swirl_clock_create(void);
void swirl_clock_destroy(struct swirl_clock *c);
/* A new connection (new ingest clock): the next frame anchors again. */
void swirl_clock_reset(struct swirl_clock *c);

/* Called from the decode thread when the pipeline wants a keyframe. */
typedef void (*swirl_keyframe_fn)(void *user);

struct swirl_pipeline;

/* Starts the decode thread. name is copied (for log lines only). NULL on
 * failure (logged). */
struct swirl_pipeline *swirl_pipeline_create(obs_source_t *source, const char *name, enum swirl_decoder_mode mode,
					     struct swirl_clock *clock, swirl_keyframe_fn keyframe_fn,
					     void *keyframe_user);

/* The source's slot (0..63) for the frame timing trace (SWIRL-194,
 * swirl-trace.h; default 0). Call before the first push. */
void swirl_pipeline_set_slot(struct swirl_pipeline *p, int slot);

/* Stops and joins the decode thread, frees everything. NULL-safe. */
void swirl_pipeline_destroy(struct swirl_pipeline *p);

/* Client thread: copies one released frame (SWIRL_FRAME_*) into the queue.
 * On overflow (about 2 s of media, or the frame/byte caps): the queue is
 * flushed, video is dropped until the next keyframe and a keyframe is
 * requested. */
void swirl_pipeline_push(struct swirl_pipeline *p, int frame_type, uint64_t capture_ts_us, const uint8_t *data,
			 size_t len);

/* End-to-end latency (SWIRL-101). */
struct swirl_frame_timing;   /* swirl_core.h */
struct swirl_latency_window; /* swirl-media.h */

/* swirl_pipeline_push with the core's timing of the frame (NULL: none) and
 * callback_ns, the OBS clock (os_gettime_ns) at the core's on_frame
 * callback. The timing stays with the queued frame; a video picture with
 * a capture age gets the latency
 *   capture_age_us * 1000 + (its OBS render tick - callback_ns)
 * (swirl-media.h), counted when it is scheduled. */
void swirl_pipeline_push_timed(struct swirl_pipeline *p, int frame_type, uint64_t capture_ts_us,
			       const uint8_t *data, size_t len, const struct swirl_frame_timing *timing,
			       uint64_t callback_ns);

/* Latency of the pictures since the previous call (the 10 s log line);
 * starts a new interval. Feed resets and presentation re-anchors start one
 * too. */
void swirl_pipeline_take_latency(struct swirl_pipeline *p, struct swirl_latency_window *out);

/* The current latency (mean of the last ~1 s of pictures, see
 * swirl-media.h); false while not known. */
bool swirl_pipeline_current_latency(struct swirl_pipeline *p, int64_t *out_ns);

/* Any thread: a different feed (the output key changed) or no picture
 * wanted. Drops the queue, flushes the decoders (video waits for a
 * keyframe), restarts the presentation, leaves the shared clock, resets
 * OBS's audio for the source and clears the picture
 * (obs_source_output_video(NULL)). */
void swirl_pipeline_reset(struct swirl_pipeline *p);

/* Any thread. The feed stopped delivering for a known reason (feed state
 * offline or unknown key, connection lost, client failed): like
 * swirl_pipeline_reset, except that the picture OBS shows stays (no
 * obs_source_output_video(NULL)), and so do the stats' width, height and
 * decoder (they describe that picture). */
void swirl_pipeline_hold(struct swirl_pipeline *p);

/* Any thread (SWIRL-306). Feed state offline: the feed's tail still comes
 * (the ingest drained its held media first; the feed-client releases what
 * it holds for up to its latency budget), so the hold waits until it has
 * played out: nothing queued, every picture handed to OBS and nothing
 * pushed or handed for 1 s (so OBS has mixed the tail's audio); at the
 * latest about 2.6 s after the call (the largest latency budget plus the
 * presentation margin and room for clock slack; what is left then is
 * dropped, logged). Then it is swirl_pipeline_hold. A second call keeps
 * the first deadline.
 * swirl_pipeline_hold, swirl_pipeline_reset and swirl_pipeline_hold_cancel
 * (the feed is back) drop a pending one. */
void swirl_pipeline_hold_deferred(struct swirl_pipeline *p);
void swirl_pipeline_hold_cancel(struct swirl_pipeline *p);

/* Changes the decoder mode; the video decoder reopens at the next keyframe
 * (one is requested). */
void swirl_pipeline_set_mode(struct swirl_pipeline *p, enum swirl_decoder_mode mode);

void swirl_pipeline_get_stats(struct swirl_pipeline *p, struct swirl_decode_stats *out);

/* Peak sample magnitude (0..1, float formats only) of the audio handed to
 * OBS since the previous call; resets it. */
float swirl_pipeline_take_audio_peak(struct swirl_pipeline *p);

/* Minimum picture slack (us) since the previous call; resets it. */
int64_t swirl_pipeline_take_slack_min(struct swirl_pipeline *p);

/* SWIRL-175: the audio resampling since the previous call; starts a new
 * interval. */
void swirl_pipeline_take_resample(struct swirl_pipeline *p, struct swirl_resample_window *out);

#ifdef SWIRL_FAULT_INJECTION
/* Tests only (SWIRL-103): the decode thread stops for ms milliseconds
 * (at most 10 s) once, at its next turn (logged), as a stalled thread
 * would; the queue fills meanwhile. Built only with SWIRL_FAULT_INJECTION
 * (CMake option, or SWL_CORE_FEATURES=fault-injection for the Windows
 * cross build). */
void swirl_pipeline_fault_stall(struct swirl_pipeline *p, uint32_t ms);
/* Tests only (SWIRL-190): from now on every video frame (and config) is
 * decoded no earlier than ms milliseconds after it arrived, as behind a
 * decoder with that much delay; audio passes it. 0: off. Persistent until
 * set again; at most SWIRL_FAULT_DELAY_MAX_MS. Logged when it changes. */
#define SWIRL_FAULT_DELAY_MAX_MS 1000
void swirl_pipeline_fault_delay(struct swirl_pipeline *p, uint32_t ms);
/* Tests only (SWIRL-177): from the next frame on, this source's audio and
 * pictures are presented ms milliseconds later than the presentation clock
 * maps them, so its pictures are ready that much earlier before their
 * ticks (picture slack + ms) while A/V stays together. The clock-jump
 * check does not count it (no re-anchor up to the maximum); the slack in
 * the stats and the log does. Change it in steps of a few ms: the audio
 * follows by resampling (at most SWIRL_RS_MAX_PPM, about 3 ms/s). 0: off.
 * Persistent until set again; at most SWIRL_FAULT_PRESENT_MAX_MS. */
#define SWIRL_FAULT_PRESENT_MAX_MS 900
void swirl_pipeline_fault_present_delay(struct swirl_pipeline *p, uint32_t ms);
#endif

/* Name of the platform's hardware decoder: "D3D11VA" on Windows, "CUDA" on Linux. */
const char *swirl_hw_decoder_name(void);

/* "libavcodec 61.19.101, libavutil 59.39.100, libswresample 5.3.100" (the
 * libraries loaded at run time) into buf. */
void swirl_decode_versions(char *buf, size_t n);
