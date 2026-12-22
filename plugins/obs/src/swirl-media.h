/* SPDX-License-Identifier: GPL-2.0-or-later */
/*
 * Pure helpers for the StreamWizard source's decoder (SWIRL-27): codec
 * detection from Annex B parameter sets and the FFmpeg -> OBS format
 * mappings; the end-to-end latency statistics (SWIRL-101). No global
 * state, no clock reads, no FFmpeg or libobs calls (only their enums), so
 * tests/swirl_media_test.c can test them without OBS running.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include <media-io/audio-io.h>
#include <media-io/video-io.h>

enum swirl_vcodec {
	SWIRL_VCODEC_NONE = 0,
	SWIRL_VCODEC_H264 = 1,
	SWIRL_VCODEC_HEVC = 2,
};

/* Codec of a VIDEO_CONFIG payload (architecture §4.4): Annex B, codec from
 * the first NAL unit: H.264 nal_unit_type 7 (SPS), HEVC 32 (VPS) or 33
 * (SPS). SWIRL_VCODEC_NONE if data does not start with a start code or the
 * first NAL unit is neither. */
enum swirl_vcodec swirl_detect_video_codec(const uint8_t *data, size_t len);

/* "H.264", "HEVC" or "none". */
const char *swirl_vcodec_name(enum swirl_vcodec codec);

/* AVPixelFormat -> OBS video format. Only 4:2:0 formats the phone
 * encoders and the hardware download produce: yuv420p/yuvj420p -> I420,
 * nv12 -> NV12, yuv420p10le -> I010, p010le -> P010. Anything else:
 * VIDEO_FORMAT_NONE. */
enum video_format swirl_video_format_from_av(int pix_fmt);

/* AVSampleFormat -> OBS audio format (AUDIO_FORMAT_UNKNOWN if none). */
enum audio_format swirl_audio_format_from_av(int sample_fmt);

/* Channel count -> OBS speaker layout (SPEAKERS_UNKNOWN if none). */
enum speaker_layout swirl_speakers_from_channels(int channels);

/* AVFrame colorspace / transfer / primaries -> OBS colorspace. Unknown or
 * unspecified: BT.709 (phones tag BT.709 or BT.601; an untagged stream is
 * treated as HD). */
enum video_colorspace swirl_colorspace_from_av(int colorspace, int trc, int primaries);

/* AVColorRange -> OBS range: JPEG (full) -> full, anything else limited. */
enum video_range_type swirl_range_from_av(int range);

/* AVColorTransferCharacteristic -> enum video_trc, as OBS's media source. */
enum video_trc swirl_trc_from_av(int trc);

/* --- End-to-end latency (SWIRL-101) ------------------------------------
 *
 * Latency of a picture: phone capture -> its OBS render tick,
 *   capture_age_us * 1000 + (present_ns - callback_ns)
 * with capture_age_us from the core (age at the on_frame callback),
 * callback_ns the OBS clock (os_gettime_ns) at that callback and present_ns
 * the OBS render tick the picture is shown on. Values outside
 * [0, SWIRL_LATENCY_MAX_NS] are a bad clock mapping, never a latency. */

#define SWIRL_LATENCY_MAX_NS (60LL * 1000000000LL)
/* The "current" value: mean of the last completed window of this length,
 * valid while pictures with a latency keep coming (SWIRL_LATENCY_STALE_NS). */
#define SWIRL_LATENCY_WINDOW_NS 1000000000ULL
#define SWIRL_LATENCY_STALE_NS 2000000000ULL

struct swirl_latency_window {
	uint64_t n;        /* pictures with a latency in range */
	int64_t sum_ns;    /* of those */
	int64_t min_ns;    /* valid when n > 0 */
	int64_t max_ns;
	uint64_t rejected; /* pictures with a latency out of range */
};

struct swirl_latency {
	struct swirl_latency_window interval; /* since the last _take (the 10 s log line) */
	struct swirl_latency_window win;      /* the running "current" window */
	uint64_t win_start_ns;
	int64_t current_ns;  /* mean of the last completed window */
	bool current_valid;
	uint64_t last_ns;    /* time of the last sample in range */
};

/* The formula above. */
int64_t swirl_latency_of(int64_t capture_age_us, uint64_t callback_ns, uint64_t present_ns);

/* 0 <= ns <= SWIRL_LATENCY_MAX_NS. */
bool swirl_latency_in_range(int64_t ns);

/* Forgets everything (feed offline, re-anchor). */
void swirl_latency_reset(struct swirl_latency *l);

/* One picture's latency at now_ns (OBS clock). Out of range: only counted
 * as rejected; returns false. */
bool swirl_latency_add(struct swirl_latency *l, int64_t latency_ns, uint64_t now_ns);

/* The current value at now_ns: the mean of the last completed window, if
 * the last sample is at most SWIRL_LATENCY_STALE_NS old. */
bool swirl_latency_current(const struct swirl_latency *l, uint64_t now_ns, int64_t *out_ns);

/* The interval since the previous take; starts a new one. */
void swirl_latency_take(struct swirl_latency *l, struct swirl_latency_window *out);

/* Mean of a window (n > 0). */
int64_t swirl_latency_mean(const struct swirl_latency_window *w);

/* The 10 s log line's field: "latency 1412.3 ms (min 1401.0 max 1433.9)"
 * (mean, min, max in ms, one decimal), plus ", N out of range" inside the
 * parentheses when pictures were rejected; "latency -" (or
 * "latency - (N out of range)") without a value. The first
 * "latency <number> ms" in the line is the mean (glass-to-glass.py's
 * PLUGIN_LATENCY_PATTERN). */
void swirl_latency_log_text(char *buf, size_t n, const struct swirl_latency_window *w);

/* Human form for the properties: "1.41 s". */
void swirl_latency_human(char *buf, size_t n, int64_t ns);

/* --- Audio placement on OBS's audio timeline (SWIRL-184, SWIRL-103) -----
 *
 * What OBS 32.1 does with a source's audio (libobs/obs-source.c
 * source_output_audio_data, obs-audio.c discard_audio):
 * - A timestamp within 70 ms (TS_SMOOTHING_THRESHOLD) of the end of the
 *   previous frame (next_audio_ts_min) is replaced by that end, so the
 *   audio stays sample-continuous; only a frame 70 ms or more off is
 *   placed at its own timestamp. obs_source_set_async_decoupled() clears
 *   the buffer and the buffer position, but not next_audio_ts_min: after
 *   that reset a shift under 70 ms is still smoothed away.
 * - When the source's buffer holds less than one mix tick (1024 samples)
 *   at its tick, OBS moves the buffer start one tick on and keeps the
 *   data (obs-audio.c discard_audio): everything after plays a tick later,
 *   for good (an underrun). Three such ticks without new data and OBS
 *   clears the source (discard_if_stopped); the next frame is then placed
 *   at its timestamp, in the past, and OBS adds audio buffering (latency)
 *   for every source.
 *
 * The rule: the plugin mirrors next_audio_ts_min (chain_ns) and knows
 * where OBS plays (obs_source_get_audio_timestamp: the timestamp of the
 * next sample OBS mixes for the source; without underruns never past the
 * end of what was handed over). A frame is late when OBS's position has
 * passed the place OBS would put it at (it underran, SWIRL-103): it is
 * dropped and a re-placement starts. A re-placement (after late audio, a
 * presentation restart, or when provisional audio gets the first
 * picture's tick phase) drops frames until one is at least
 * SWIRL_AUDIO_REPLACE_MIN_NS away from the chain and ahead of OBS's
 * position (a tick ahead; without a position: not before now); that one
 * goes to OBS right after the decoupled reset, so OBS places it at its own
 * timestamp. Jitter within the lead never makes a frame late. Since
 * SWIRL-175 the timestamps this rule sees are the output timeline's
 * (swirl-resample.h); a placement starts a new timeline at the frame's own
 * stamp. */

/* OBS's TS_SMOOTHING_THRESHOLD (obs-source.c). */
#define SWIRL_OBS_TS_SMOOTHING_NS 70000000LL
/* Distance from the chain a re-placed frame keeps: the threshold plus a
 * margin for the mirror (rounding, resampling). */
#define SWIRL_AUDIO_REPLACE_MIN_NS (SWIRL_OBS_TS_SMOOTHING_NS + 5000000LL)
/* Late audio for this long in a row: the feed is later than the
 * presentation clock allows (and no late pictures re-anchored it, e.g. an
 * audio-only feed): the caller re-anchors the clock. */
#define SWIRL_AUDIO_LATE_REANCHOR_NS 500000000LL

enum swirl_audio_why {
	SWIRL_AUDIO_WHY_NONE = 0,
	SWIRL_AUDIO_WHY_RESTART,       /* presentation restart (feed reset, new clock epoch) */
	SWIRL_AUDIO_WHY_FIRST_PICTURE, /* provisional audio moves to the first picture's tick phase */
	SWIRL_AUDIO_WHY_LATE,          /* audio reached OBS after its place had played (underrun) */
	SWIRL_AUDIO_WHY_TS_JUMP,       /* the stamps jumped away from the output timeline (SWIRL-175) */
};

enum swirl_audio_verdict {
	SWIRL_AUDIO_HAND = 0,    /* hand to OBS as usual */
	SWIRL_AUDIO_HAND_PLACED, /* reset OBS's audio first, then hand: placed at its own timestamp */
	SWIRL_AUDIO_DROP_LATE,   /* OBS has played past its place: dropped */
	SWIRL_AUDIO_DROP_NEAR,   /* OBS would smooth it onto the old chain: dropped */
};

struct swirl_audio_place {
	int64_t chain_ns;         /* mirror of OBS's next_audio_ts_min (0: none) */
	enum swirl_audio_why why; /* re-placement pending unless NONE */
	/* Since the request (for the log line): */
	bool seen;           /* a frame came since */
	int64_t shift_ns;    /* first frame - chain_ns */
	int64_t late_max_ns; /* most OBS's position was past a late frame's place */
	uint32_t dropped;    /* frames dropped */
	int64_t dropped_ns;  /* their duration */
	/* Late audio in a row (SWIRL_AUDIO_LATE_REANCHOR_NS). */
	int64_t late_run_ns;
};

/* "restart", "first picture", "late audio", "timestamp jump". */
const char *swirl_audio_why_name(enum swirl_audio_why why);

/* A fresh source in OBS (no chain). */
void swirl_audio_place_reset(struct swirl_audio_place *s);

/* The next frame handed to OBS must be placed at its own timestamp. A
 * late-audio request does not replace a pending one. */
void swirl_audio_place_request(struct swirl_audio_place *s, enum swirl_audio_why why);

/* Where OBS puts a frame with timestamp ts_ns: the chain end if within
 * TS_SMOOTHING_THRESHOLD of it, else ts_ns. */
int64_t swirl_audio_obs_position(const struct swirl_audio_place *s, int64_t ts_ns);

/* What to do with the next frame (timestamp ts_ns, dur_ns long).
 * obs_audio_ts: obs_source_get_audio_timestamp() (0: OBS has no position
 * for the source, e.g. right after a reset; then now_ns stands in for it);
 * sync_ns: obs_source_get_sync_offset(); tick_ns: one OBS mix tick
 * (AUDIO_OUTPUT_FRAMES at OBS's sample rate). */
enum swirl_audio_verdict swirl_audio_place_check(struct swirl_audio_place *s, int64_t ts_ns, int64_t dur_ns,
						 uint64_t obs_audio_ts, int64_t sync_ns, uint64_t now_ns,
						 int64_t tick_ns);

/* The frame went to OBS: the chain moves on; a re-placement is done. */
void swirl_audio_place_handed(struct swirl_audio_place *s, int64_t ts_ns, int64_t dur_ns);

/* --- Audio resampling toward the stamps (SWIRL-175) ---------------------
 *
 * OBS keeps a source's audio sample-continuous (above: a timestamp within
 * 70 ms of the chain is replaced by it) and shows the pictures by their
 * timestamps, so audio stamps that run faster or slower than 1 s per
 * sample_rate samples (the phone's sample clock against the ingest's
 * release clock) put A/V off by up to 70 ms, and then OBS jumps. The plugin
 * therefore hands OBS its own sample-continuous output timeline (first
 * frame after a placement at its own stamp, then + samples handed / rate)
 * and resamples the audio by a small ratio so that the timeline follows
 * the stamps (src/swirl-resample.c). This loop sets that ratio.
 *
 * Input per frame: the error, the input stamp of the next sample to be
 * output (the frame's stamp minus what the resampler still holds) minus
 * the output timeline; > 0: the stamps are ahead, output more samples.
 * PI on the error low-passed over SWIRL_RS_FILTER_NS, with a dead band of
 * SWIRL_RS_DEADBAND_NS (sample-continuous stamps, µs-rounded, keep the
 * ratio at exactly 0, so the audio passes unchanged), ratio limited to
 * +-SWIRL_RS_MAX_PPM. Gains: critically damped (KI = KP^2 / 4): a 10 ms
 * step is back within 2 ms in about 6 s at up to ~1700 ppm; a constant
 * drift is followed to within the dead band after about a minute. The
 * dead band is far below the jitter's effect, so it does not make the loop
 * hunt; it only keeps whole-µs rounding from moving it. An error past
 * SWIRL_RS_JUMP_NS for SWIRL_RS_JUMP_GUARD_NS of audio in a row is a jump
 * in the stamps: the loop stops resampling toward it (ratio = the drift
 * estimate alone) and reports it once the guard is over; the caller then
 * re-places the audio at its own stamp (SWIRL_AUDIO_WHY_TS_JUMP) and
 * resets the loop. */

#define SWIRL_RS_MAX_PPM 3000.0
#define SWIRL_RS_KP 0.2   /* ppm per µs of error: 0.2 / s */
#define SWIRL_RS_KI 0.01  /* 1 / s^2 */
#define SWIRL_RS_FILTER_NS 1000000000LL
#define SWIRL_RS_DEADBAND_NS 50000LL
#define SWIRL_RS_JUMP_NS 50000000LL
#define SWIRL_RS_JUMP_GUARD_NS 250000000LL

struct swirl_rs_loop {
	bool primed;      /* err_f_ns holds a value */
	double err_f_ns;  /* low-passed error */
	double integ_ppm; /* integral term: the drift estimate */
	double ppm;       /* the ratio (output samples per input sample - 1, in ppm) */
	int64_t err_ns;   /* the last error */
	int64_t over_ns;  /* audio in a row with |error| > SWIRL_RS_JUMP_NS */
};

/* A new timeline (after a placement): no history. */
void swirl_rs_loop_reset(struct swirl_rs_loop *l);

/* One input frame dur_ns long with error err_ns (above): sets l->ppm, the
 * ratio for this frame. true: the stamps jumped (the guard is over). */
bool swirl_rs_loop_update(struct swirl_rs_loop *l, int64_t err_ns, int64_t dur_ns);

/* SWIRL-102: the stamps' rate changed by delta_ppm (the presentation clock
 * slewed, swirl_slew below): the drift estimate moves by as much at once,
 * so the loop does not have to find it through an error. */
void swirl_rs_loop_add_drift(struct swirl_rs_loop *l, double delta_ppm);

/* --- Presentation clock slew (SWIRL-102) --------------------------------
 *
 * The presentation clock maps capture_ts (the ingest's release clock, µs)
 * into OBS's clock: mapped = ts * 1000 + offset, the offset anchored on
 * the first frame's arrival + a margin (swirl-decode.c). No two clocks run
 * at the same rate (the test PC: the ingest clock 42-49 ppm fast against
 * Windows QPC), so a fixed offset lets the slack (mapped - arrival) and
 * the latency drift away by up to tens of ms per 10 min, and pictures
 * arrive late for their tick when the drift goes the other way. This
 * controller lets the offset follow the arrivals instead, slowly, without
 * steps: offset(ts) = anchor offset + correction(ts), the correction a
 * piecewise-linear function of ts (rate_ppm * (ts - x_base) + corr_base),
 * so a frame's mapping depends only on its stamp (audio and video of one
 * capture time get the same) and keeps the last rate through a gap.
 *
 * What it measures: r = arrival - ts * 1000 of every media frame, the
 * frame's release offset on OBS's clock. The core's receiver releases
 * every frame at its playout time (feed-client, §4.5 "Playout clock":
 * minimum delay + budget, slewed at most 500 µs/s, holding through
 * queues; late frames are dropped, not released late), so the floor of r
 * is that release clock seen on OBS's clock: the clock drift plus the
 * receiver's own slow moves. Above the floor: only the client thread's
 * scheduling (a few ms, a stall). All sources of a connection share the
 * receiver and its clock, so one controller per clock takes the frames of
 * every source.
 *
 * - Buckets of SWIRL_SLEW_BUCKET_NS (arrival time): the minimum r of each,
 *   from SWIRL_SLEW_SKIP_NS after the anchor (the receiver's first second
 *   takes new minima at once).
 * - A bucket minimum more than SWIRL_SLEW_REJECT_NS off the line fitted so
 *   far (before a fit: off the last accepted one) is not drift (a burst,
 *   a stall, congestion the receiver let through): not used. Drift moves
 *   the floor at most 0.5 ms per bucket at 500 ppm. After
 *   SWIRL_SLEW_REBASE_BUCKETS such buckets in a row the level has changed
 *   for good: the history restarts at the newest one (rebases).
 * - The line: Theil-Sen (median of pairwise slopes, then median intercept)
 *   over the last SWIRL_SLEW_FIT_MAX accepted minima (at most
 *   SWIRL_SLEW_MAX_AGE_S old), once SWIRL_SLEW_FIT_MIN are in.
 * - Target: the correction that keeps the slack the anchor gave,
 *   line(ts) - line(anchor), the reference taken at the first fit (so the
 *   anchor frame's own delay and the receiver's first second are kept, not
 *   followed; drift from the anchor on is).
 * - Rate, once per bucket: the line's slope plus a term that closes the
 *   error (target - correction): error / SWIRL_SLEW_TC_S, at most
 *   sqrt(2 * SWIRL_SLEW_DECEL_PPM_S * |error|) (so the extra rate can be
 *   taken back at that deceleration by the time the error is 0: no
 *   overshoot), limited to +-SWIRL_SLEW_MAX_PPM; it changes by at most
 *   SWIRL_SLEW_ACCEL_PPM_S per second. Without a fit (start, after a
 *   rebase) the rate is held (0 at the start).
 *
 * Times are parameters (no clock reads): tests run it in simulated time.
 * The caller (swirl-decode.c) holds the clock's lock around every call. */

#define SWIRL_SLEW_MAX_PPM 500.0
#define SWIRL_SLEW_ACCEL_PPM_S 10.0
#define SWIRL_SLEW_DECEL_PPM_S 5.0
#define SWIRL_SLEW_TC_S 20.0
#define SWIRL_SLEW_BUCKET_NS 1000000000LL
#define SWIRL_SLEW_SKIP_NS 2000000000LL
#define SWIRL_SLEW_FIT_MIN 10
#define SWIRL_SLEW_FIT_MAX 120
#define SWIRL_SLEW_MAX_AGE_S 600.0
#define SWIRL_SLEW_REJECT_NS 10000000LL
#define SWIRL_SLEW_REBASE_BUCKETS 30

struct swirl_slew_point {
	double x_s;  /* ts - the anchor's ts, s */
	double y_ns; /* r - the anchor frame's r, ns */
};

struct swirl_slew {
	bool running; /* started (anchored) */
	uint64_t ts0_us;   /* the anchor frame's stamp */
	uint64_t t0_ns;    /* its arrival (OBS clock) */
	uint64_t r0_ns;    /* its r (arrival - ts * 1000, modulo 2^64) */
	/* The correction: corr(x) = corr_base_ns + rate_ppm * 1000 * (x - x_base_s) ns. */
	double x_base_s;
	double corr_base_ns;
	double rate_ppm;
	double x_last_s; /* the newest frame seen (stats) */
	/* The open bucket. */
	bool b_open;
	uint64_t b_end_ns;
	struct swirl_slew_point b_min;
	/* Accepted minima, oldest first. */
	struct swirl_slew_point pts[SWIRL_SLEW_FIT_MAX];
	int n;
	bool fit;
	double slope_ppm; /* the line (unclamped) */
	double icpt_ns;   /* its value at x = 0 */
	bool have_ref;
	double ref_ns; /* target(x) = line(x) - ref_ns */
	double err_ns; /* target - correction at the last update */
	int rejected_run;
	/* Counters since the start. */
	uint64_t buckets, rejected, rebases;
	double scratch[SWIRL_SLEW_FIT_MAX * (SWIRL_SLEW_FIT_MAX - 1) / 2];
};

/* Starts anew on an anchor: frame ts_us arrived at arrival_ns. The rate
 * carries over (carry_rate: a re-anchor on the same connection, where the
 * clocks' rates did not change), else it starts at 0. */
void swirl_slew_start(struct swirl_slew *s, uint64_t ts_us, uint64_t arrival_ns, bool carry_rate);

/* Not running: correction 0 (new connection, or the slew switched off). */
void swirl_slew_stop(struct swirl_slew *s);

/* The correction (ns) for a frame stamped ts_us; 0 when not running. */
int64_t swirl_slew_correction(const struct swirl_slew *s, uint64_t ts_us);

/* The rate (ppm) the correction runs at; 0 when not running. */
double swirl_slew_rate(const struct swirl_slew *s);

/* A media frame stamped ts_us reached the plugin at arrival_ns (OBS clock).
 * Closes a bucket and updates the rate when the bucket is over. */
void swirl_slew_observe(struct swirl_slew *s, uint64_t ts_us, uint64_t arrival_ns);

/* The presentation clock's fallback for real jumps (swirl-decode.c
 * map_ts): the first frame is presented SWIRL_PRESENT_MARGIN_NS after its
 * arrival; a frame whose slack (mapped - arrival, before any hold) is
 * outside [-window, margin + window] means a new ingest clock or a long
 * stall: the clock re-anchors. The slew never gets there (it moves at most
 * 500 µs/s, and only toward the arrivals). */
#define SWIRL_PRESENT_MARGIN_NS 80000000LL
#define SWIRL_REANCHOR_WINDOW_NS 1000000000LL
bool swirl_present_clock_jump(int64_t slack_ns);
