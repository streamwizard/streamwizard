#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Deterministic model of the OBS plugin's presentation + OBS async A/V
(SWIRL-165 diagnosis): what A/V offset does OBS render for given ingest
stamps and plugin arrival times?

Faithful re-implementation (no OBS, no FFmpeg) of:

- the ingest's audio stamps (crates/ingest/src/silence.rs AudioTimeline:
  anchor + 1024 samples per frame, a real frame more than 0.75 frame ahead
  of its reference time is left out, more than 0.75 frame behind gets
  silent frames before it, `hold` lines 310-330);
- the plugin (plugins/obs/src/swirl-decode.c): one clock offset
  anchored on the first frame (clock_map, 120-135; PRESENT_MARGIN_NS 80 ms),
  pick_tick (906-949: tick nearest mapped + audio phase, half a frame
  before it, slip band, late), the pending-picture queue with its cap
  (MAX_PENDING 8, 68; `if (p->pend_n == MAX_PENDING) deliver_first(p)`,
  1077-1078), audio phase from the first on-time picture (1044-1053,
  1290-1308), audio out_ts = mapped + phase (1308, 1322);
- OBS (libobs/obs-source.c): unbuffered async video shows the newest
  delivered frame at the next render tick (ready_async_frame 4095-4104);
  direct audio timestamps (|ts - now| < 2 s: timing_adjust 0, 1584-1588),
  smoothing to the sample-continuous chain within 70 ms (1599-1603), push
  back vs place (1618-1660).

A/V is measured like the flash/beep test: an event at sender time c (the
start of a video frame); audio render time = OBS time of the audio sample
with sender PTS c, video render time = the render tick that first shows
the picture with PTS c. A/V = audio - video (+ = audio late).

Inputs per scenario: the ingest video offset(t) (stamps = PTS + offset),
the audio stamping (sample-continuous or per frame) and the plugin's
picture slack (mapped - decode done) over time, which is set by when the
frames reach the plugin (feed-client playout, clock drift).

SWIRL-177: the plugin now applies back-pressure instead of the cap: with
MAX_PENDING (8) decoded pictures waiting, the next video frame stays
encoded in the queue until the oldest picture has gone to OBS, then it is
decoded (DECODE_MS later) and scheduled as before; audio is not held
(here it never was: audio output only depends on the stamps). The model
runs every scenario both ways ("before" = the cap, "after" =
back-pressure) and prints them side by side.

Run: python3 plugins/obs/tools/plugin-presentation-model.py [--detail]
"""

import math

# --- constants (ms) --------------------------------------------------------
VIDEO_FPS = 30.0
T_V = 1000.0 / VIDEO_FPS  # sender frame interval
OBS_FPS = 30.0  # the test OBS (S24 30.014 fps slips one frame per ~70 s)
I = 1000.0 / OBS_FPS  # OBS render interval
TICK0 = 7.3  # OBS tick grid origin (arbitrary)
AUDIO_HZ = 44100
F = 1024 * 1000.0 / AUDIO_HZ  # AAC frame, 23.22 ms
PRESENT_MARGIN = 80.0
TICK_GUARD = 2.0
SLIP_BAND = 4.0
MAX_PENDING = 8
PEND_CAP = 16  # SWIRL-177: MAX_PENDING + SWIRL_PEND_BURST (only a decoder burst fills it)
TS_SMOOTHING = 70.0
DECODE_MS = 3.0  # arrival -> picture out of the decoder
DURATION_S = 180.0
BASE = 4000.0  # ingest offset base (any constant)


# --- ingest ---------------------------------------------------------------
def offset_steady(_t):
    return 0.0


def offset_ramp(t):
    """Video offset rising 1 ms/s for 110 s, then easing down at 1 ms/s."""
    if t < 110.0:
        return 1.0 * t
    return max(0.0, 110.0 - 1.0 * (t - 110.0))


def ingest_video(offset, duration_s):
    """[(pts, stamp)] per video frame; stamp = PTS + offset (srt_feed.rs)."""
    n = int(duration_s * VIDEO_FPS)
    out = []
    for k in range(n):
        p = k * T_V
        out.append((p, p + BASE + offset(p / 1000.0)))
    return out


def ingest_audio(offset, duration_s, continuous=True):
    """[(stamp, pts or None for silence)] in emission order.

    continuous: AudioTimeline (silence.rs hold): stamp = anchor + n * F;
    real frame j has reference target_j = q_j + offset; ahead > 0.75 F:
    dropped; behind > 0.75 F: silent frames inserted before it.
    Otherwise each frame's own target (the old per-frame stamping)."""
    n = int(duration_s * 1000.0 / F)
    out = []
    anchor = None
    samples = 0  # frames on the timeline
    ins = drop = 0
    for j in range(n):
        q = j * F
        target = q + BASE + offset(q / 1000.0)
        if not continuous:
            out.append((target, q))
            continue
        if anchor is None:
            anchor = target
        e = anchor + samples * F - target
        if e > 0.75 * F:
            drop += 1
            continue
        while -(anchor + samples * F - target) > 0.75 * F:
            out.append((anchor + samples * F, None))
            samples += 1
            ins += 1
        out.append((anchor + samples * F, q))
        samples += 1
    return out, ins, drop


# --- plugin + OBS ----------------------------------------------------------
def floor_div(a, b):
    return math.floor(a / b)


class Plugin:
    def __init__(self, backpressure=False):
        self.backpressure = backpressure
        self.thread_t = -math.inf  # the decode thread's clock (back-pressure)
        self.held = 0
        self.pending_max = 0
        self.off = None
        self.have_phase = False
        self.phase = 0.0
        self.audio_phase = None
        self.band_valid = False
        self.band_upper = False
        self.band_slipped = False
        self.band_target = 0.0
        self.pend = []  # [deliver_ns, pts]
        self.delivered = []  # (deliver time, pts)
        self.late = 0
        self.forced = 0
        self.slack_min = math.inf

    def last_tick(self, now):
        return TICK0 + floor_div(now - TICK0, I) * I

    def pick_tick(self, target, now):
        """swirl-decode.c 906-949."""
        last = self.last_tick(now)
        below = last + floor_div(target - last, I) * I
        into = target - below
        upper = into >= I / 2
        from_mid = into - I / 2
        if -SLIP_BAND < from_mid < SLIP_BAND:
            same_pass = self.band_valid and target - self.band_target < 2 * I
            if not same_pass:
                self.band_slipped = False
            elif self.band_slipped:
                upper = self.band_upper
            elif upper != self.band_upper:
                self.band_slipped = True
            self.band_valid = True
            self.band_upper = upper
            self.band_target = target
        else:
            self.band_valid = False
        tick = below + I if upper else below
        late = False
        if tick - I / 2 > now:
            deliver = tick - I / 2
        elif tick - TICK_GUARD > now:
            deliver = now
        else:
            late = True
            tick = last + (floor_div(now + TICK_GUARD - last, I) + 1) * I
            deliver = now
        return tick, deliver, late

    def deliver_due(self, now):
        while self.pend and self.pend[0][0] <= now:
            d, pts = self.pend.pop(0)
            self.delivered.append((d, pts))

    def video(self, pts, stamp, decoded):
        """output_video (975-1098) for a picture decoded at `decoded`
        (without back-pressure; with it, the frame may wait for a slot)."""
        arrived = decoded  # the slack is measured from here either way
        if self.backpressure:
            # SWIRL-177 decode_thread: video stays queued while MAX_PENDING
            # pictures wait and the oldest is not due.
            now = max(decoded, self.thread_t)
            self.deliver_due(now)
            if len(self.pend) >= MAX_PENDING and self.pend[0][0] > now:
                now = self.pend[0][0] + DECODE_MS
                self.held += 1
            self.thread_t = now
            decoded = now
        self.deliver_due(decoded)
        if self.off is None:  # clock_map anchor
            raise RuntimeError("anchor first")
        mapped = stamp + self.off
        target = mapped + (self.audio_phase if self.audio_phase is not None else 0.0)
        tick, deliver, late = self.pick_tick(target, decoded)
        if not late:
            self.phase = tick - mapped
            self.have_phase = True
        self.late += late
        self.slack_min = min(self.slack_min, mapped - arrived)
        cap = PEND_CAP if self.backpressure else MAX_PENDING
        if len(self.pend) == cap:  # before: 1077-1078 (forced out, early)
            d, p = self.pend.pop(0)
            self.delivered.append((decoded, p))
            self.forced += d > decoded
        self.pend.append([deliver, pts])
        self.pending_max = max(self.pending_max, len(self.pend))
        self.deliver_due(decoded)

    def flush(self):
        for d, p in self.pend:
            self.delivered.append((d, p))
        self.pend = []


def obs_video_display(delivered):
    """Unbuffered async video: at each render tick the newest frame
    delivered before it is shown (older ones dropped). pts -> first tick."""
    shown = {}
    delivered = sorted(delivered)
    i = 0
    tick = TICK0 + math.ceil((delivered[0][0] - TICK0) / I) * I
    end = delivered[-1][0] + 2 * I
    while tick <= end:
        newest = None
        while i < len(delivered) and delivered[i][0] <= tick:
            newest = delivered[i][1]
            i += 1
        if newest is not None and newest not in shown:
            shown[newest] = tick
        tick += I
    return shown


def obs_audio(frames):
    """source_output_audio_data with direct timestamps: [(out_ts, pts)] ->
    [(play_start, pts)] (pts None = silence)."""
    out = []
    next_min = None
    next_sys = None
    placed = 0
    for ts, pts in frames:
        if next_min is not None and abs(next_min - ts) < TS_SMOOTHING:
            ts = next_min  # 1599-1603
        new_next = ts + F
        push_back = next_sys is not None and abs(next_sys - ts) < TS_SMOOTHING
        if not push_back and next_sys is not None:
            placed += 1
        start = next_sys if push_back else ts
        out.append((start, pts))
        next_min = new_next
        next_sys = new_next
    return out, max(0, placed)


def run(name, offset, continuous, slack0, slack_rate_ms_per_s, duration_s=DURATION_S, phase=-10.7, step_s=15,
        backpressure=False, quiet=False):
    """phase: the audio tick phase the run gets (the OBS tick grid is
    placed so that the first picture's tick - mapped is this; the
    observed run logged -10.7 ms)."""
    global TICK0
    vid = ingest_video(offset, duration_s)
    aud, ins, drop = ingest_audio(offset, duration_s, continuous)
    pl = Plugin(backpressure)

    # Plugin arrival: decode-done time of a frame with stamp x at sender
    # time t is x + K - (slack(t) - slack0) ... chosen so that the picture
    # slack (mapped - decoded) is slack0 + rate * t.
    def slack(t_s):
        return slack0 + slack_rate_ms_per_s * t_s

    # Anchor: mapped(stamp0) = decoded0 + slack0 (PRESENT_MARGIN plus any
    # initial excess). Local clock = stamp domain + 1000 (arbitrary).
    LOCAL = 1000.0

    def decoded_at(stamp, t_s):
        return stamp + LOCAL - (slack(t_s) - slack0)

    p0, s0 = vid[0]
    d0 = decoded_at(s0, 0.0)
    pl.off = d0 + slack0 - s0
    TICK0 = (s0 + pl.off + phase) % I

    # Interleave: video pictures in decode order; audio placed once the
    # first picture gave the phase (audio before it is dropped, 1294-1299).
    for pts, stamp in vid:
        pl.video(pts, stamp, decoded_at(stamp, pts / 1000.0))
        if pl.audio_phase is None and pl.have_phase:
            pl.audio_phase = pl.phase
    pl.flush()
    shown = obs_video_display(pl.delivered)

    a_out = [(st + pl.off + pl.audio_phase, q) for st, q in aud]
    played, placed = obs_audio(a_out)
    real = [(start, q) for start, q in played if q is not None]
    # audio frame lookup by sender pts
    real_q = [q for _, q in real]

    import bisect

    def audio_time(c):
        j = bisect.bisect_right(real_q, c) - 1
        if j < 0:
            return None
        start, q = real[j]
        if c - q >= F:  # frame dropped: the beep starts with the next kept
            if j + 1 < len(real):
                start, q = real[j + 1]
                return start
            return None
        return start + (c - q)

    rows = []
    for k, (pts, stamp) in enumerate(vid):
        if k % 15:  # an event every 0.5 s
            continue
        if pts not in shown:
            continue
        a = audio_time(pts)
        if a is None:
            continue
        rows.append((pts / 1000.0, a - shown[pts], slack(pts / 1000.0)))

    run.last = pl
    if not quiet:
        print(f"\n=== {name} ({'after: back-pressure' if backpressure else 'before: 8-picture cap'}) ===")
        print(
            f"ingest: audio inserts {ins}, drops {drop}; plugin: late pictures {pl.late}, "
            f"pictures forced out by the {MAX_PENDING}-picture cap {pl.forced}, "
            f"audio phase {pl.audio_phase:+.1f} ms, slack min {pl.slack_min:.1f} ms; "
            f"OBS audio re-placements {placed}"
        )
        print("  t(s)   A/V mean   min     max   (ms, + = audio late)   slack")
        for w in range(0, int(duration_s), step_s):
            sel = [r for r in rows if w <= r[0] < w + step_s]
            if not sel:
                continue
            av = [r[1] for r in sel]
            print(
                f"  {w:4d}  {sum(av) / len(av):+7.1f}  {min(av):+7.1f} {max(av):+7.1f}"
                f"                          {sel[0][2]:6.1f}"
            )
    return rows


def compare(name, offset, continuous, slack0, slack_rate_ms_per_s, duration_s=DURATION_S, step_s=15):
    """Before (the cap) and after (back-pressure, SWIRL-177) side by side."""
    res = {}
    for bp in (False, True):
        rows = run(name, offset, continuous, slack0, slack_rate_ms_per_s, duration_s, step_s=step_s,
                   backpressure=bp, quiet=True)
        res[bp] = (rows, run.last)
    b, a = res[False][1], res[True][1]
    print(f"\n=== {name} ===")
    print(
        f"before: early (forced out by the cap) {b.forced}, late {b.late}, pending max {b.pending_max}; "
        f"after: early {a.forced}, held {a.held}, late {a.late}, pending max {a.pending_max}; "
        f"slack min {a.slack_min:.1f} ms"
    )
    print("  t(s)   slack |  before A/V mean  min..max  |  after A/V mean  min..max   (ms, + = audio late)")
    allb, alla = [], []
    for w in range(0, int(duration_s), step_s):
        sb = [r for r in res[False][0] if w <= r[0] < w + step_s]
        sa = [r for r in res[True][0] if w <= r[0] < w + step_s]
        if not sb or not sa:
            continue
        vb, va = [r[1] for r in sb], [r[1] for r in sa]
        allb += vb
        alla += va
        print(
            f"  {w:4d}  {sb[0][2]:6.1f} |  {sum(vb) / len(vb):+7.1f}  {min(vb):+7.1f}..{max(vb):+6.1f}"
            f"  |  {sum(va) / len(va):+7.1f}  {min(va):+7.1f}..{max(va):+6.1f}"
        )
    print(
        f"  all          |  {sum(allb) / len(allb):+7.1f}  {min(allb):+7.1f}..{max(allb):+6.1f}"
        f"  |  {sum(alla) / len(alla):+7.1f}  {min(alla):+7.1f}..{max(alla):+6.1f}"
    )
    return res


def main():
    import sys

    detail = "--detail" in sys.argv[1:]
    print(
        f"video {VIDEO_FPS} fps, OBS {OBS_FPS} fps, AAC {AUDIO_HZ} Hz "
        f"(frame {F:.2f} ms), cap threshold ~ {MAX_PENDING} * {T_V:.1f} + {I / 2:.1f} - phase ms"
    )
    normal = PRESENT_MARGIN - DECODE_MS
    scenarios = [
        ("1 steady stamps, normal slack (80 ms margin - decode)", offset_steady, True, normal, 0.0, {}),
        ("2 ramp stamps (+1 ms/s 110 s, then -1 ms/s), normal slack", offset_ramp, True, normal, 0.0, {}),
        ("3 ramp stamps, slack 302 ms rising 0.4 ms/s (cap engaged)", offset_ramp, True, 302.0, 0.4, {}),
        ("4 steady stamps, same slack as 3", offset_steady, True, 302.0, 0.4, {}),
        ("5 ramp stamps, slack constant 421 ms (the final stats' slack min)", offset_ramp, True, 421.0, 0.0, {}),
        (
            "6 steady stamps, slack rising 0.5 ms/s for 11 min (playout slew limit, e.g. clock drift)",
            offset_steady, True, normal, 0.5, {"duration_s": 660.0, "step_s": 60},
        ),
        ("7 reference: ramp, audio stamped per frame (pre-SWIRL-145), normal slack", offset_ramp, False, normal, 0.0,
         {}),
        # SWIRL-177 cases (as swirl-decode-test's slack cases)
        ("8 steady stamps, slack constant 300 ms", offset_steady, True, 300.0, 0.0, {"duration_s": 60.0}),
        ("9 steady stamps, slack constant 500 ms", offset_steady, True, 500.0, 0.0, {"duration_s": 60.0}),
        ("10 steady stamps, slack constant 700 ms", offset_steady, True, 700.0, 0.0, {"duration_s": 60.0}),
        (
            "11 steady stamps, slack 1050 ms (just under the 1.08 s re-anchor window)",
            offset_steady, True, 1050.0, 0.0, {"duration_s": 60.0},
        ),
    ]
    for name, offset, continuous, slack0, rate, kw in scenarios:
        compare(name, offset, continuous, slack0, rate, **kw)
        if detail:
            for bp in (False, True):
                run(name, offset, continuous, slack0, rate, backpressure=bp, **kw)

if __name__ == "__main__":
    main()
