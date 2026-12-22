/* SPDX-License-Identifier: GPL-2.0-or-later */
/* Pure helpers for the decoder (swirl-media.h). Only FFmpeg's enum
 * headers are used: nothing here calls into libavcodec or libavutil. */

#include "swirl-media.h"

#include <libavutil/pixfmt.h>
#include <libavutil/samplefmt.h>

#include <math.h>
#include <stdio.h>
#include <string.h>

enum swirl_vcodec swirl_detect_video_codec(const uint8_t *data, size_t len)
{
	size_t i;
	if (!data)
		return SWIRL_VCODEC_NONE;
	/* Start code 00 00 01 or 00 00 00 01, then the NAL header. */
	if (len >= 4 && data[0] == 0 && data[1] == 0 && data[2] == 1)
		i = 3;
	else if (len >= 5 && data[0] == 0 && data[1] == 0 && data[2] == 0 && data[3] == 1)
		i = 4;
	else
		return SWIRL_VCODEC_NONE;
	uint8_t nal = data[i];
	if (nal & 0x80) /* forbidden_zero_bit */
		return SWIRL_VCODEC_NONE;
	if ((nal & 0x1f) == 7)
		return SWIRL_VCODEC_H264;
	/* HEVC: 2-byte NAL header, type in bits 1..6 of the first byte. */
	unsigned hevc_type = (nal >> 1) & 0x3f;
	if ((hevc_type == 32 || hevc_type == 33) && len > i + 1)
		return SWIRL_VCODEC_HEVC;
	return SWIRL_VCODEC_NONE;
}

const char *swirl_vcodec_name(enum swirl_vcodec codec)
{
	switch (codec) {
	case SWIRL_VCODEC_H264:
		return "H.264";
	case SWIRL_VCODEC_HEVC:
		return "HEVC";
	default:
		return "none";
	}
}

enum video_format swirl_video_format_from_av(int pix_fmt)
{
	switch (pix_fmt) {
	case AV_PIX_FMT_YUV420P:
	case AV_PIX_FMT_YUVJ420P:
		return VIDEO_FORMAT_I420;
	case AV_PIX_FMT_NV12:
		return VIDEO_FORMAT_NV12;
	case AV_PIX_FMT_YUV420P10LE:
		return VIDEO_FORMAT_I010;
	case AV_PIX_FMT_P010LE:
		return VIDEO_FORMAT_P010;
	default:
		return VIDEO_FORMAT_NONE;
	}
}

enum audio_format swirl_audio_format_from_av(int sample_fmt)
{
	switch (sample_fmt) {
	case AV_SAMPLE_FMT_U8:
		return AUDIO_FORMAT_U8BIT;
	case AV_SAMPLE_FMT_S16:
		return AUDIO_FORMAT_16BIT;
	case AV_SAMPLE_FMT_S32:
		return AUDIO_FORMAT_32BIT;
	case AV_SAMPLE_FMT_FLT:
		return AUDIO_FORMAT_FLOAT;
	case AV_SAMPLE_FMT_U8P:
		return AUDIO_FORMAT_U8BIT_PLANAR;
	case AV_SAMPLE_FMT_S16P:
		return AUDIO_FORMAT_16BIT_PLANAR;
	case AV_SAMPLE_FMT_S32P:
		return AUDIO_FORMAT_32BIT_PLANAR;
	case AV_SAMPLE_FMT_FLTP:
		return AUDIO_FORMAT_FLOAT_PLANAR;
	default:
		return AUDIO_FORMAT_UNKNOWN;
	}
}

enum speaker_layout swirl_speakers_from_channels(int channels)
{
	switch (channels) {
	case 1:
		return SPEAKERS_MONO;
	case 2:
		return SPEAKERS_STEREO;
	case 3:
		return SPEAKERS_2POINT1;
	case 4:
		return SPEAKERS_4POINT0;
	case 5:
		return SPEAKERS_4POINT1;
	case 6:
		return SPEAKERS_5POINT1;
	case 8:
		return SPEAKERS_7POINT1;
	default:
		return SPEAKERS_UNKNOWN;
	}
}

enum video_colorspace swirl_colorspace_from_av(int colorspace, int trc, int primaries)
{
	switch (colorspace) {
	case AVCOL_SPC_BT709:
		return trc == AVCOL_TRC_IEC61966_2_1 ? VIDEO_CS_SRGB : VIDEO_CS_709;
	case AVCOL_SPC_FCC:
	case AVCOL_SPC_BT470BG:
	case AVCOL_SPC_SMPTE170M:
	case AVCOL_SPC_SMPTE240M:
		return VIDEO_CS_601;
	case AVCOL_SPC_BT2020_NCL:
		return trc == AVCOL_TRC_ARIB_STD_B67 ? VIDEO_CS_2100_HLG : VIDEO_CS_2100_PQ;
	default:
		if (primaries == AVCOL_PRI_BT2020)
			return trc == AVCOL_TRC_ARIB_STD_B67 ? VIDEO_CS_2100_HLG : VIDEO_CS_2100_PQ;
		return VIDEO_CS_709;
	}
}

enum video_range_type swirl_range_from_av(int range)
{
	return range == AVCOL_RANGE_JPEG ? VIDEO_RANGE_FULL : VIDEO_RANGE_PARTIAL;
}

enum video_trc swirl_trc_from_av(int trc)
{
	switch (trc) {
	case AVCOL_TRC_BT709:
	case AVCOL_TRC_GAMMA22:
	case AVCOL_TRC_GAMMA28:
	case AVCOL_TRC_SMPTE170M:
	case AVCOL_TRC_SMPTE240M:
	case AVCOL_TRC_IEC61966_2_1:
		return VIDEO_TRC_SRGB;
	case AVCOL_TRC_SMPTE2084:
		return VIDEO_TRC_PQ;
	case AVCOL_TRC_ARIB_STD_B67:
		return VIDEO_TRC_HLG;
	default:
		return VIDEO_TRC_DEFAULT;
	}
}

/* --- End-to-end latency (SWIRL-101) ------------------------------------ */

int64_t swirl_latency_of(int64_t capture_age_us, uint64_t callback_ns, uint64_t present_ns)
{
	/* SWIRL-504: the age comes from the wire; clamped, the multiply
	 * cannot overflow and the result is still far out of range. */
	const int64_t lim = SWIRL_LATENCY_MAX_NS; /* in µs: 1000x the range */
	if (capture_age_us > lim)
		capture_age_us = lim;
	else if (capture_age_us < -lim)
		capture_age_us = -lim;
	return capture_age_us * 1000 + ((int64_t)present_ns - (int64_t)callback_ns);
}

bool swirl_latency_in_range(int64_t ns)
{
	return ns >= 0 && ns <= SWIRL_LATENCY_MAX_NS;
}

void swirl_latency_reset(struct swirl_latency *l)
{
	memset(l, 0, sizeof *l);
}

static void window_add(struct swirl_latency_window *w, int64_t ns)
{
	if (w->n == 0 || ns < w->min_ns)
		w->min_ns = ns;
	if (w->n == 0 || ns > w->max_ns)
		w->max_ns = ns;
	w->sum_ns += ns;
	w->n++;
}

int64_t swirl_latency_mean(const struct swirl_latency_window *w)
{
	return w->n ? w->sum_ns / (int64_t)w->n : 0;
}

bool swirl_latency_add(struct swirl_latency *l, int64_t latency_ns, uint64_t now_ns)
{
	if (!swirl_latency_in_range(latency_ns)) {
		l->interval.rejected++;
		return false;
	}
	if (l->win.n == 0) {
		l->win_start_ns = now_ns;
	} else if (now_ns - l->win_start_ns >= SWIRL_LATENCY_WINDOW_NS) {
		l->current_ns = swirl_latency_mean(&l->win);
		l->current_valid = true;
		memset(&l->win, 0, sizeof l->win);
		l->win_start_ns = now_ns;
	}
	window_add(&l->win, latency_ns);
	window_add(&l->interval, latency_ns);
	l->last_ns = now_ns;
	return true;
}

bool swirl_latency_current(const struct swirl_latency *l, uint64_t now_ns, int64_t *out_ns)
{
	if (!l->current_valid || now_ns - l->last_ns > SWIRL_LATENCY_STALE_NS)
		return false;
	*out_ns = l->current_ns;
	return true;
}

void swirl_latency_take(struct swirl_latency *l, struct swirl_latency_window *out)
{
	*out = l->interval;
	memset(&l->interval, 0, sizeof l->interval);
}

void swirl_latency_log_text(char *buf, size_t n, const struct swirl_latency_window *w)
{
	char rej[48] = "";
	if (w->rejected)
		snprintf(rej, sizeof rej, "%s%llu out of range", w->n ? ", " : "", (unsigned long long)w->rejected);
	if (w->n == 0) {
		if (w->rejected)
			snprintf(buf, n, "latency - (%s)", rej);
		else
			snprintf(buf, n, "latency -");
		return;
	}
	snprintf(buf, n, "latency %.1f ms (min %.1f max %.1f%s)", (double)swirl_latency_mean(w) / 1e6,
		 (double)w->min_ns / 1e6, (double)w->max_ns / 1e6, rej);
}

void swirl_latency_human(char *buf, size_t n, int64_t ns)
{
	snprintf(buf, n, "%.2f s", (double)ns / 1e9);
}

/* --- Audio placement (SWIRL-184, SWIRL-103) ------------------------------- */

const char *swirl_audio_why_name(enum swirl_audio_why why)
{
	switch (why) {
	case SWIRL_AUDIO_WHY_RESTART:
		return "restart";
	case SWIRL_AUDIO_WHY_FIRST_PICTURE:
		return "first picture";
	case SWIRL_AUDIO_WHY_LATE:
		return "late audio";
	case SWIRL_AUDIO_WHY_TS_JUMP:
		return "timestamp jump";
	default:
		return "none";
	}
}

void swirl_audio_place_reset(struct swirl_audio_place *s)
{
	memset(s, 0, sizeof *s);
}

static void start_request(struct swirl_audio_place *s, enum swirl_audio_why why)
{
	s->why = why;
	s->seen = false;
	s->shift_ns = 0;
	s->late_max_ns = 0;
	s->dropped = 0;
	s->dropped_ns = 0;
}

void swirl_audio_place_request(struct swirl_audio_place *s, enum swirl_audio_why why)
{
	if (why == SWIRL_AUDIO_WHY_NONE || (why == SWIRL_AUDIO_WHY_LATE && s->why != SWIRL_AUDIO_WHY_NONE))
		return;
	start_request(s, why);
}

static int64_t abs64(int64_t v)
{
	return v < 0 ? -v : v;
}

int64_t swirl_audio_obs_position(const struct swirl_audio_place *s, int64_t ts_ns)
{
	/* obs-source.c: if (next_audio_ts_min != 0 && diff < TS_SMOOTHING_THRESHOLD)
	 *     in.timestamp = next_audio_ts_min; */
	if (s->chain_ns != 0 && abs64(ts_ns - s->chain_ns) < SWIRL_OBS_TS_SMOOTHING_NS)
		return s->chain_ns;
	return ts_ns;
}

static void note_dropped(struct swirl_audio_place *s, int64_t dur_ns)
{
	s->dropped++;
	s->dropped_ns += dur_ns;
}

enum swirl_audio_verdict swirl_audio_place_check(struct swirl_audio_place *s, int64_t ts_ns, int64_t dur_ns,
						 uint64_t obs_audio_ts, int64_t sync_ns, uint64_t now_ns,
						 int64_t tick_ns)
{
	bool replacing = s->why != SWIRL_AUDIO_WHY_NONE;
	if (replacing && !s->seen) {
		s->seen = true;
		s->shift_ns = s->chain_ns ? ts_ns - s->chain_ns : 0;
	}
	int64_t where = swirl_audio_obs_position(s, ts_ns);
	/* How far OBS's play position is past the frame's place (> 0: late;
	 * without an underrun it never is: OBS's position does not pass the
	 * end of what it got). OBS's position includes the sync offset (added
	 * before the frame goes into the buffer). Without a position (reset,
	 * stopped source), now stands in: OBS mixes no window that starts
	 * later; a negative sync offset is then OBS's own buffering's
	 * business. A re-placed frame must also be a tick ahead: OBS may mix
	 * one tick while it is handed over, and a frame placed before OBS's
	 * position makes OBS add audio buffering (obs-audio.c
	 * add_audio_buffering) for every source. */
	int64_t late_ns = obs_audio_ts ? (int64_t)obs_audio_ts - (where + sync_ns) : (int64_t)now_ns - where;
	int64_t guard = replacing && obs_audio_ts ? tick_ns : 0;
	if (late_ns + guard > 0) {
		if (!replacing) {
			/* SWIRL-103: OBS underran. Handed over, the frame would be
			 * appended behind OBS's position: late for good. */
			start_request(s, SWIRL_AUDIO_WHY_LATE);
			s->seen = true;
			s->shift_ns = s->chain_ns ? ts_ns - s->chain_ns : 0;
		}
		if (late_ns > s->late_max_ns)
			s->late_max_ns = late_ns;
		note_dropped(s, dur_ns);
		s->late_run_ns += dur_ns;
		return SWIRL_AUDIO_DROP_LATE;
	}
	s->late_run_ns = 0;
	if (!replacing)
		return SWIRL_AUDIO_HAND;
	if (s->chain_ns != 0 && abs64(ts_ns - s->chain_ns) < SWIRL_AUDIO_REPLACE_MIN_NS) {
		note_dropped(s, dur_ns);
		return SWIRL_AUDIO_DROP_NEAR;
	}
	return SWIRL_AUDIO_HAND_PLACED;
}

void swirl_audio_place_handed(struct swirl_audio_place *s, int64_t ts_ns, int64_t dur_ns)
{
	/* obs-source.c: next_audio_ts_min = in.timestamp + duration */
	s->chain_ns = swirl_audio_obs_position(s, ts_ns) + dur_ns;
	s->why = SWIRL_AUDIO_WHY_NONE;
}

/* --- Audio resampling toward the stamps (SWIRL-175) ----------------------- */

void swirl_rs_loop_reset(struct swirl_rs_loop *l)
{
	memset(l, 0, sizeof *l);
}

static double clamp_ppm(double v)
{
	return v > SWIRL_RS_MAX_PPM ? SWIRL_RS_MAX_PPM : (v < -SWIRL_RS_MAX_PPM ? -SWIRL_RS_MAX_PPM : v);
}

bool swirl_rs_loop_update(struct swirl_rs_loop *l, int64_t err_ns, int64_t dur_ns)
{
	l->err_ns = err_ns;
	if (dur_ns <= 0)
		return false;
	if (abs64(err_ns) > SWIRL_RS_JUMP_NS) {
		/* A jump, or an outlier: not followed. The drift estimate goes
		 * on; after the guard the caller re-places the audio. */
		l->over_ns += dur_ns;
		l->ppm = clamp_ppm(l->integ_ppm);
		return l->over_ns >= SWIRL_RS_JUMP_GUARD_NS;
	}
	l->over_ns = 0;
	double dt_s = (double)dur_ns / 1e9;
	if (!l->primed) {
		l->err_f_ns = (double)err_ns;
		l->primed = true;
	} else {
		double a = (double)dur_ns / (double)SWIRL_RS_FILTER_NS;
		l->err_f_ns += (a > 1.0 ? 1.0 : a) * ((double)err_ns - l->err_f_ns);
	}
	/* Dead band: µs-rounded sample-continuous stamps (and jitter's mean)
	 * leave the ratio at exactly 0. */
	double e = l->err_f_ns;
	double db = (double)SWIRL_RS_DEADBAND_NS;
	double ed_us = (e > db ? e - db : (e < -db ? e + db : 0.0)) / 1000.0;
	double p = SWIRL_RS_KP * ed_us;
	double integ = l->integ_ppm + SWIRL_RS_KI * ed_us * dt_s;
	double out = p + integ;
	/* Anti-windup: at the limit, the integral does not grow further. */
	if ((out > SWIRL_RS_MAX_PPM && ed_us > 0) || (out < -SWIRL_RS_MAX_PPM && ed_us < 0))
		integ = l->integ_ppm;
	l->integ_ppm = clamp_ppm(integ);
	l->ppm = clamp_ppm(p + l->integ_ppm);
	return false;
}

void swirl_rs_loop_add_drift(struct swirl_rs_loop *l, double delta_ppm)
{
	l->integ_ppm = clamp_ppm(l->integ_ppm + delta_ppm);
	l->ppm = clamp_ppm(l->ppm + delta_ppm);
}

/* --- Presentation clock slew (SWIRL-102) ---------------------------------- */

bool swirl_present_clock_jump(int64_t slack_ns)
{
	return slack_ns > SWIRL_PRESENT_MARGIN_NS + SWIRL_REANCHOR_WINDOW_NS || slack_ns < -SWIRL_REANCHOR_WINDOW_NS;
}

static double clamp_d(double v, double lim)
{
	return v > lim ? lim : (v < -lim ? -lim : v);
}

/* The k-th smallest of a[0..n) (quickselect; reorders a). */
static double select_kth(double *a, int n, int k)
{
	int lo = 0, hi = n - 1;
	while (lo < hi) {
		double pivot = a[lo + (hi - lo) / 2];
		int i = lo, j = hi;
		while (i <= j) {
			while (a[i] < pivot)
				i++;
			while (a[j] > pivot)
				j--;
			if (i <= j) {
				double t = a[i];
				a[i] = a[j];
				a[j] = t;
				i++;
				j--;
			}
		}
		if (k <= j)
			hi = j;
		else if (k >= i)
			lo = i;
		else
			return a[k];
	}
	return a[k];
}

static double median(double *a, int n)
{
	if (n % 2)
		return select_kth(a, n, n / 2);
	double hi = select_kth(a, n, n / 2);
	/* After the select, a[0 .. n/2) holds the lower half. */
	double lo = a[0];
	for (int i = 1; i < n / 2; i++)
		if (a[i] > lo)
			lo = a[i];
	return (lo + hi) / 2.0;
}

static double x_of(const struct swirl_slew *s, uint64_t ts_us)
{
	return (double)(int64_t)(ts_us - s->ts0_us) / 1e6;
}

static double corr_at(const struct swirl_slew *s, double x_s)
{
	return s->corr_base_ns + s->rate_ppm * 1000.0 * (x_s - s->x_base_s);
}

void swirl_slew_start(struct swirl_slew *s, uint64_t ts_us, uint64_t arrival_ns, bool carry_rate)
{
	double rate = carry_rate && s->running ? s->rate_ppm : 0.0;
	memset(s, 0, offsetof(struct swirl_slew, scratch));
	s->running = true;
	s->ts0_us = ts_us;
	s->t0_ns = arrival_ns;
	s->r0_ns = arrival_ns - ts_us * 1000ULL;
	s->rate_ppm = rate;
}

void swirl_slew_stop(struct swirl_slew *s)
{
	memset(s, 0, offsetof(struct swirl_slew, scratch));
}

int64_t swirl_slew_correction(const struct swirl_slew *s, uint64_t ts_us)
{
	if (!s->running)
		return 0;
	return (int64_t)llround(corr_at(s, x_of(s, ts_us)));
}

double swirl_slew_rate(const struct swirl_slew *s)
{
	return s->running ? s->rate_ppm : 0.0;
}

/* Theil-Sen over the accepted minima: the median of the pairwise slopes,
 * then the median of y - slope * x. */
static void fit_line(struct swirl_slew *s)
{
	int m = 0;
	for (int i = 0; i < s->n; i++) {
		for (int j = i + 1; j < s->n; j++) {
			double dx = s->pts[j].x_s - s->pts[i].x_s;
			if (dx > 0.0)
				s->scratch[m++] = (s->pts[j].y_ns - s->pts[i].y_ns) / dx;
		}
	}
	if (m == 0)
		return;
	double slope = median(s->scratch, m); /* ns per s */
	for (int i = 0; i < s->n; i++)
		s->scratch[i] = s->pts[i].y_ns - slope * s->pts[i].x_s;
	s->icpt_ns = median(s->scratch, s->n);
	s->slope_ppm = slope / 1000.0;
	s->fit = true;
}

static double line_at(const struct swirl_slew *s, double x_s)
{
	return s->icpt_ns + s->slope_ppm * 1000.0 * x_s;
}

static void add_point(struct swirl_slew *s, struct swirl_slew_point p)
{
	int drop = 0;
	while (drop < s->n && (s->n - drop >= SWIRL_SLEW_FIT_MAX || s->pts[drop].x_s < p.x_s - SWIRL_SLEW_MAX_AGE_S))
		drop++;
	if (drop) {
		memmove(s->pts, s->pts + drop, (size_t)(s->n - drop) * sizeof s->pts[0]);
		s->n -= drop;
	}
	s->pts[s->n++] = p;
}

/* A bucket is over: use its minimum, then set the rate from x_now on. */
static void close_bucket(struct swirl_slew *s, double x_now)
{
	struct swirl_slew_point b = s->b_min;
	s->buckets++;
	bool accept;
	if (s->n == 0) {
		accept = true;
	} else {
		double pred = s->fit ? line_at(s, b.x_s) : s->pts[s->n - 1].y_ns;
		accept = fabs(b.y_ns - pred) <= (double)SWIRL_SLEW_REJECT_NS;
	}
	if (accept) {
		s->rejected_run = 0;
		add_point(s, b);
	} else {
		s->rejected++;
		if (++s->rejected_run >= SWIRL_SLEW_REBASE_BUCKETS) {
			/* A new level for good: the history starts again here; the
			 * rate is held until the next fit. The reference stays: the
			 * target follows the floor to its new level. */
			s->rejected_run = 0;
			s->rebases++;
			s->n = 0;
			s->fit = false;
			add_point(s, b);
		}
	}
	if (accept && s->n >= SWIRL_SLEW_FIT_MIN) {
		fit_line(s);
		if (s->fit && !s->have_ref) {
			/* The slack at the anchor is kept: target(0) = 0. */
			s->ref_ns = line_at(s, 0.0);
			s->have_ref = true;
		}
	}

	double corr_now = corr_at(s, x_now);
	double rate = s->rate_ppm;
	if (s->fit && s->have_ref) {
		double err = line_at(s, x_now) - s->ref_ns - corr_now;
		double a = fabs(err);
		double extra = a / SWIRL_SLEW_TC_S;                               /* ns/s */
		double brake = sqrt(2.0 * SWIRL_SLEW_DECEL_PPM_S * 1000.0 * a); /* ns/s */
		if (brake < extra)
			extra = brake;
		double cmd = clamp_d(clamp_d(s->slope_ppm, SWIRL_SLEW_MAX_PPM) + (err < 0 ? -extra : extra) / 1000.0,
				     SWIRL_SLEW_MAX_PPM);
		double dt = x_now - s->x_base_s;
		if (dt < 0.0)
			dt = 0.0;
		if (dt > 2.0 * (double)SWIRL_SLEW_BUCKET_NS / 1e9)
			dt = 2.0 * (double)SWIRL_SLEW_BUCKET_NS / 1e9;
		double step = SWIRL_SLEW_ACCEL_PPM_S * dt;
		rate += clamp_d(cmd - rate, step);
		s->err_ns = err;
	}
	s->corr_base_ns = corr_now;
	s->x_base_s = x_now;
	s->rate_ppm = clamp_d(rate, SWIRL_SLEW_MAX_PPM);
}

void swirl_slew_observe(struct swirl_slew *s, uint64_t ts_us, uint64_t arrival_ns)
{
	if (!s->running || arrival_ns < s->t0_ns + (uint64_t)SWIRL_SLEW_SKIP_NS)
		return;
	/* r - r0, wrapping like the clocks (unrelated epochs). */
	struct swirl_slew_point p = {x_of(s, ts_us), (double)(int64_t)(arrival_ns - ts_us * 1000ULL - s->r0_ns)};
	s->x_last_s = p.x_s;
	if (s->b_open && arrival_ns >= s->b_end_ns) {
		close_bucket(s, p.x_s);
		s->b_open = false;
	}
	if (!s->b_open) {
		s->b_open = true;
		s->b_end_ns = arrival_ns + (uint64_t)SWIRL_SLEW_BUCKET_NS;
		s->b_min = p;
	} else if (p.y_ns < s->b_min.y_ns) {
		s->b_min = p;
	}
}
