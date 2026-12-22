#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Model of the StreamWizard plugin's presentation clock (SWIRL-101).

  presentation-model.py [--fps 30.014] [--jitter-us 500] [--seconds 600]
                        [--starts 40] [--audio-ppm 0] [--band-ms 4] [--csv out.csv]
  presentation-model.py --self-test

Simulates what reaches OBS when a phone delivers video at --fps (true
capture times on a perfect --fps grid, timestamps with uniform jitter of
+-jitter-us) and sample-continuous 48 kHz audio, presented by the
plugin's rules (plugins/obs/src/swirl-decode.c) on an OBS render tick
grid of exactly 30 fps (33 333 333 ns, as libobs computes it):

  * capture_ts maps to OBS time with one offset (the anchor);
  * each picture is shown on one render tick (unbuffered async video);
  * the audio is placed once at mapped + audio phase, then OBS keeps it
    sample-continuous (obs-source.c source_output_audio_data: a direct
    timestamp within 70 ms of the expected one is replaced by the
    expected one, TS_SMOOTHING_THRESHOLD). --audio-ppm makes the phone's
    audio timestamps advance that much faster than its samples, so the
    smoothed audio drifts away from its timestamps; at 70 ms OBS places
    it again (a gap or an overlap: an audible glitch, counted).

Per start (random anchor and tick phase) and per option it reports the
A/V error of every picture shown: tick it is shown on minus the OBS time
at which the audio of its TRUE capture time plays (+ = picture late),
plus the cadence: pictures never shown (two on one tick) and ticks
without a new picture (repeats). Options:

  a  current (SWIRL-27): nearest tick to the mapped time; audio phase =
     tick - mapped time of the picture before the first audio frame.
  b  ideal tracking: audio phase follows each picture's phase. Not
     possible in OBS: phase changes under 70 ms are smoothed away (no
     effect), and following the sawtooth needs a ~33 ms audio jump per
     frame slip plus 467 ppm stretching between slips (resampling).
     Shown as if OBS honoured every audio timestamp.
  c  lower bound with fixed audio: uniform quantisation, +-I/2.
  e  nearest tick to the audio time of the picture's capture time
     (mapped + audio phase); same audio as (a).
  d  (e) + slip hysteresis: within +-band of the rounding boundary a
     picture keeps the previous picture's choice once it changed, so
     timestamp jitter cannot dither the choice (one slip per boundary
     crossing, no added error outside the band).

Stdlib only; run with python3 -I.
"""

import argparse
import random
import statistics
import sys

TICK = 1_000_000_000 * 1 // 30  # libobs: util_mul_div64(1e9, den, num)
AUDIO_FRAME_NS = 1024 * 1_000_000_000 / 48000
SMOOTH_NS = 70_000_000


def round_tick(t, phase):
    """Nearest grid tick (ties up), and the fraction of t past the floor tick."""
    rel = t - phase
    floor = rel // TICK
    frac = (rel - floor * TICK) / TICK
    n = floor + (1 if frac >= 0.5 else 0)
    return phase + n * TICK, frac, phase + floor * TICK


class Presenter:
    """One option's tick choice (decode-thread state of one source)."""

    def __init__(self, option, band_ns):
        self.option = option
        self.band = band_ns / TICK
        self.in_band_prev = None  # choice (True = upper tick) of the previous in-band picture
        self.slipped = False

    def tick(self, mapped, audio_phase, phase):
        target = mapped if self.option == "a" or audio_phase is None else mapped + audio_phase
        nearest, frac, floor = round_tick(target, phase)
        if self.option != "d":
            return nearest
        if abs(frac - 0.5) >= self.band:
            self.in_band_prev = None
            self.slipped = False
            return nearest
        upper = frac >= 0.5
        if self.in_band_prev is not None:
            if self.slipped:
                upper = self.in_band_prev
            elif upper != self.in_band_prev:
                self.slipped = True
        self.in_band_prev = upper
        return floor + TICK if upper else floor


def run_start(option, fps, jitter_ns, seconds, audio_ppm, band_ns, rng):
    """One start: returns (errors_ns of shown pictures, dropped, repeats, audio glitches)."""
    tick_phase = rng.randrange(TICK)
    anchor = rng.randrange(10**12, 2 * 10**12)  # OBS time of capture time 0 (+ slack)
    period = 1e9 / fps
    n_pics = int(seconds * fps)
    pres = Presenter(option, band_ns)

    # Audio: timestamps of frame k (phone clock) are k * frame * (1 + ppm);
    # OBS plays frame k at placed0 + k * frame while within 70 ms.
    def audio_time(t_capture, audio_phase):
        """OBS time at which the audio of capture time t plays, with OBS's smoothing."""
        stamped = anchor + t_capture + audio_phase
        if not audio_ppm:
            return stamped, 0
        # Sample-continuous playout runs slower/faster than the stamps; OBS
        # re-places when the gap reaches 70 ms (then it is on time again).
        drift = t_capture * audio_ppm * 1e-6
        glitches = int(abs(drift) // SMOOTH_NS)
        residual = drift - (SMOOTH_NS * glitches if drift >= 0 else -SMOOTH_NS * glitches)
        return stamped - residual, glitches

    audio_phase = None
    ticks = []
    errs = []
    glitches = 0
    for j in range(n_pics):
        true_c = j * period
        stamp = round((true_c + rng.uniform(-jitter_ns, jitter_ns)) / 1000) * 1000  # us on the wire
        mapped = anchor + stamp
        if option == "b":
            t, _, _ = round_tick(mapped, tick_phase)
            ph = t - mapped
            play = anchor + true_c + ph
            ticks.append(t)
            errs.append((t, t - play))
            continue
        t = pres.tick(mapped, audio_phase, tick_phase)
        if audio_phase is None:
            # The first audio frame after the first picture takes its phase.
            audio_phase = t - mapped
        play, glitches = audio_time(true_c, audio_phase)
        ticks.append(t)
        errs.append((t, t - play))
    # Shown pictures: the last one handed over for each tick.
    shown = {}
    for t, e in errs:
        shown[t] = e
    dropped = len(errs) - len(shown)
    ts = sorted(shown)
    repeats = sum((b - a) // TICK - 1 for a, b in zip(ts, ts[1:]))
    return list(shown.values()), dropped, repeats, glitches


def summarize(option, fps, jitter_us, seconds, starts, audio_ppm, band_ms, seed=1):
    rng = random.Random(seed)
    means, sds, pooled, worst = [], [], [], 0.0
    drops = reps = glitches = 0
    for _ in range(starts):
        e, d, r, g = run_start(option, fps, jitter_us * 1000, seconds, audio_ppm, band_ms * 1e6, rng)
        e_ms = [x / 1e6 for x in e]
        means.append(statistics.fmean(e_ms))
        sds.append(statistics.pstdev(e_ms))
        pooled.extend(e_ms)
        worst = max(worst, max(abs(x) for x in e_ms))
        drops += d
        reps += r
        glitches += g
    minutes = seconds * starts / 60
    return {
        "option": option,
        "mean_ms": statistics.fmean(pooled),
        "mean_min_ms": min(means),
        "mean_max_ms": max(means),
        "stdev_ms": statistics.fmean(sds),  # within one run (one recording)
        "stdev_pooled_ms": statistics.pstdev(pooled),  # across restarts
        "max_abs_ms": worst,
        "dropped_per_min": drops / minutes,
        "repeats_per_min": reps / minutes,
        "audio_glitches_per_min": glitches / minutes,
    }


def table(args):
    rows = []
    for opt in "abed":
        rows.append(summarize(opt, args.fps, args.jitter_us, args.seconds, args.starts, args.audio_ppm,
                              args.band_ms))
    print(f"fps {args.fps}, jitter +-{args.jitter_us} us, {args.seconds} s x {args.starts} starts, "
          f"audio {args.audio_ppm:+g} ppm, band {args.band_ms} ms")
    print("opt   mean   per-start mean        stdev  (pooled)  max|e|  dropped/min repeats/min glitches/min")
    for r in rows:
        print(f" {r['option']}  {r['mean_ms']:+6.2f}  [{r['mean_min_ms']:+6.2f}, {r['mean_max_ms']:+6.2f}]"
              f"   {r['stdev_ms']:6.2f}  ({r['stdev_pooled_ms']:5.2f})  {r['max_abs_ms']:6.2f}  {r['dropped_per_min']:10.2f}"
              f"  {r['repeats_per_min']:10.2f}  {r['audio_glitches_per_min']:10.3f}")
    print(f" c  +0.00  [ +0.00,  +0.00]   {TICK / 1e6 / 12 ** 0.5:6.2f}  ({TICK / 1e6 / 12 ** 0.5:5.2f})  {TICK / 2e6:6.2f}"
          "   (bound: uniform quantisation, audio fixed)")
    if args.csv:
        with open(args.csv, "w") as f:
            f.write(",".join(rows[0].keys()) + "\n")
            for r in rows:
                f.write(",".join(str(v) for v in r.values()) + "\n")


def self_test():
    # Exact 30 fps (the fake phone): every option has zero error, no drops.
    for opt in "aed":
        r = summarize(opt, 30.0, 0, 20, 5, 0, 4)
        assert abs(r["max_abs_ms"]) < 0.01, r
        assert r["dropped_per_min"] == 0 and r["repeats_per_min"] == 0, r
    # 30.014 fps: (a) and (e) have the same spread, (e) is centred.
    a = summarize("a", 30.014, 0, 300, 20, 0, 4)
    e = summarize("e", 30.014, 0, 300, 20, 0, 4)
    assert abs(e["mean_ms"]) < 1.0 and e["max_abs_ms"] <= TICK / 2e6 + 0.01, e
    assert a["mean_max_ms"] - a["mean_min_ms"] > 15, a
    assert abs(a["stdev_ms"] - e["stdev_ms"]) < 1.5, (a, e)
    # Jitter: (d) has one drop per slip (0.84/min at 30.014), (e) dithers.
    e = summarize("e", 30.014, 500, 300, 10, 0, 4)
    d = summarize("d", 30.014, 500, 300, 10, 0, 4)
    assert d["dropped_per_min"] < 0.9 and d["repeats_per_min"] < 0.05, d
    assert e["dropped_per_min"] > 2 * d["dropped_per_min"], (e, d)
    print("presentation-model self-test: ok")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fps", type=float, default=30.014)
    ap.add_argument("--jitter-us", type=float, default=0.0)
    ap.add_argument("--seconds", type=float, default=600)
    ap.add_argument("--starts", type=int, default=40)
    ap.add_argument("--audio-ppm", type=float, default=0.0)
    ap.add_argument("--band-ms", type=float, default=4.0)
    ap.add_argument("--csv")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        self_test()
        return 0
    table(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
