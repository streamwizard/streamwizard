#### 4.7 continued: cellular tuning

**Cellular tuning (SWIRL-159, 2026-11-22).** Input: four bitrate traces of
about 3 minutes, S24 indoors on 5G straight to the test ingest, 2 s
budget, one location, same evening: **A** control on (SWIRL-38 tuning),
**B** fixed 2500 kbit/s, **C** fixed 4000, **D** fixed 6000. Ground truth: C
carried 4000 kbit/s cleanly (0 lost, 0 NACK; 3.99 Mbit/s on the wire: the
encoder undershoots its target by about 9 %); D did not (5.4–6.0 Mbit/s
offered, 4.3–5.5 received, the queue grew to 8 s within 45 s, 3175 frames
lost). Analysed with the replay tool and 10 ms queue series.

What the recordings show:

| | B (2500) | C (4000) | A (control) |
|---|---|---|---|
| raw `q` (100 ms minimum) above 60 ms | 10.9/min | 33.7/min | 32.7/min |
| … lasting p50 / p90 / max | 40 / 160 / 380 ms | 200 / 530 / 2830 ms | 50 / 300 / 730 ms |
| … peak p50 / max | 75 / 160 ms | 113 / 256 ms | 84 / 351 ms |
| … a keyframe in the 300 ms before | 27 of 33 | 85 of 102 | 36 of 99 |
| … an arrival gap ≥ 40 ms in the 300 ms before | 5 | 4 | 56 |
| corrected `q` (keyframe, stall) p50 / p90 / p99 / max | 16 / 26 / 42 / 66 ms | 15 / 30 / 80 / 127 ms | 18 / 34 / 82 / 167 ms |
| SWIRL-38 cuts (B, C: would-be, not applied) | 2.8/min | 8.7/min | 14.9/min, mean target 2036 kbit/s |

- On the clean runs the excursions are mostly keyframes (30 fps, 2 s GOP:
  a keyframe is 6.5 deltas, about 0.2 s worth of the rate, twice what the
  simulation's 60 fps video had) and brief delivery gaps; after the
  keyframe allowance most last 10–50 ms.
- A's radio was worse at the same rate (gaps ≥ 40 / 80 ms at 2–3 Mbit/s:
  82 / 4.5 per minute against B's 37 / 0.4) and gaps grow as the rate falls
  (below 1 Mbit/s: 178 / 48 per minute), so each false cut made the next
  one likelier. The cuts went deep because the anchor `min(200 ms, 500 ms
  receive rate)` read the 200 ms rate right after a delivery gap (6.24 s:
  target 3361, 200 ms rate 1740 against 3114 over 500 ms, cut to 1191);
  11 of the 46 cuts went to the 500 kbit/s floor.
- D, real overload: at 56.80 s the capacity fell from about 5.5 to
  2.8 Mbit/s. `q` went 14 → 105 ms at once (behind a 78 ms gap), then grew
  about 430 ms/s (180 ms after 0.35 s, 605 after 1.2 s); the 500 ms
  receive rate fell to 2.7 Mbit/s against 5.8 offered. At 70.45 s `q` went
  65 → 146 ms in 150 ms; then a keyframe's allowance (232 ms, which decays
  only to 197 ms in 1.2 s: its drain term clamps at 5 % when the offered
  rate exceeds the capacity) took the corrected `q` to 0 for 0.2 s while the
  raw `q` grew 131 → 438 ms.
- One clean-run event looks like that at first: C at 18.6 s, a keyframe on
  a link whose capacity was briefly the send rate (3.8 Mbit/s received =
  offered): 130–170 ms standing for 1.2 s, flat, then drained. For
  100–200 ms it cannot be told from D's onset; 0.5 s later D is at 270 ms
  and growing, C flat at 130.

So what separates is how long and how far `q` stays above the threshold,
not its level at one moment. On the corrected 10 ms series:

| Rule | Triggers B / C / A per 3 min | D: after the 56.80 / 70.45 s onsets |
|---|---|---|
| `q` > 60 ms (SWIRL-38) | 11 / 42 / 58 | 44 ms / already above |
| above 60 ms for 200 ms | 0 / 3 / 6 | 246 / 681 ms |
| above 60 ms for 300 ms | 0 / 2 / 1 | 346 / 781 ms |
| area above 60 ms ≥ 5 ms × s | 0 / 3 / 6 | 186 / 41 ms |
| area above 60 ms ≥ 10 ms × s | 0 / 1 / 2 | 270 / 116 ms |
| `q` > 120 ms for 200 ms | 0 / 0 / 0 | 438 / 745 ms |

The area (ms above 60 ms × seconds) is a persistence requirement that
scales with how fast the queue grows: a real overload gets there in
0.1–0.2 s, a short or shallow excursion never.

*Cellular model* (generic parts in `crates/protocol/tests/harness`:
`Grants`, `Bottleneck::stalls`, `random_windows`, `modulate_capacity`;
parameters in `bitrate_spike/scenarios.rs`, `cellular()`): packets wait
after the bottleneck for the next grant (every 1–8 ms; about 4 gaps of
15–40 ms per second) and go on as a burst; service pauses (0.3/s of
40–65 ms, 0.003/s of 80–200 ms: the queue builds and drains at the capacity
after them); slow delay steps (0–22 ms, a new one every 0.3–3 s); the
capacity wobbles ×0.85–1.15 in segments of 0.5–3 s, with a 1.5 % chance
per segment of a dip to ×0.65–0.85; 35 ± 5 ms one way; 30 fps video with a
2 s GOP and 6× keyframes; 2 s drop-tail queue. `cellular_poor()` has A's
gaps (1.3/s of 40–75 ms, 0.1/s of 80–140 ms, 0.015/s of 150–330 ms).
Fit (`cargo test --release -p ingest --test bitrate_spike -- --ignored
--nocapture cellular_fit`, 5 seeds, at the recordings' wire rates, SWIRL-38
tuning):

| | gaps p50 / p90 / p99 | gaps ≥ 40 / 80 / 150 ms per min | `q` p50 / p90 / p99 / max | would-be cuts |
|---|---|---|---|---|
| B recorded (2.68 Mbit/s) | 1.0 / 9.2 / 30 ms | 36 / 0.3 / 0.3 | 16 / 26 / 42 / 66 ms | 2.8/min |
| model | 0.7 / 8.0 / 23–24 ms | 34–43 / 0.3–2 / 0–0.7 | 11–12 / 22–23 / 29–31 / 61–97 ms | 0.7–2.0/min |
| C recorded (3.99 Mbit/s) | 1.0 / 5.3 / 21 ms | 14 / 0.3 / 0.3 | 15 / 30 / 80 / 127 ms | 8.7/min |
| model | 0.5 / 6.5 / 16 ms | 22–27 / 0–1.3 / 0–0.7 | 10–12 / 24–31 / 63–385 / 118–450 ms | 5.0–9.7/min |

In closed loop with the SWIRL-38 tuning the model reproduces the problem:
5 Mbit/s cellular 10–14 cuts/min, mean target about 3.4 Mbit/s (0.76 of what
the capacity carries); with A's gaps 12–16 cuts/min, mean 2.6 Mbit/s
(0.58), cuts to the floor (A recorded: 14.9/min, 2036 kbit/s). Known
differences: the model's C rate sits closer to its dips (deeper standing
queues, `q` p99 up to 385 ms against 80), and its gaps do not grow at low
rates.

*Candidates* (spike scenarios `9 cell 5M`, `9 cell poor 5M`, `9 cell
5-2.5-5`, `9 cell stall 4s` added to the table; `cargo test --release -p
ingest --test bitrate_spike -- --ignored --nocapture tuning_candidates`,
5 seeds; open loop with the replay tool). `A n` = area `n` ms × s with the
keyframe floor. Frozen = mean ms per run; tgt/cap = mean target ÷ what the
capacity carries:

| Candidate | Would-be cuts/min B / C; A cuts | D first cut after 56.80 s | Cell 5M / poor / steps / stall: tgt/cap (frozen) | Steps q0.5 / q3s / 6a frozen (2 s) | Same, 0.8 s budget |
|---|---|---|---|---|---|
| SWIRL-38 | 2.8 / 8.7; 46 | 44 ms | 0.76 / 0.58 / 0.76 / 0.71 (0 / 0 / 0 / 5651) | 1757 / 0 / 337 | 2003 / 1020 / 1570 |
| above 60 ms for 300 ms | 0 / 1.0; 1 | 346 ms | 0.84 / – / 0.83 / 0.80 | 2757 / 250 / 1707 | 3670 / 3601 / 1807 |
| A3 | 0 / 1.6; 10 | 120 ms | 0.82 / 0.69 / 0.81 / 0.78 | 2221 / 0 / 673 | 2947 / 1334 / 2010 |
| **A5 (chosen)** | **0 / 1.0; 6** | **175 ms** | **0.83 / 0.70 / 0.82 / 0.78 (0 / 0 / 0 / 6051)** | **2304 / 0 / 677** | **2767 / 2494 / 2037** |
| A10 | 0 / 0.3; 3 | 257 ms | 0.83 / 0.72 / 0.82 / 0.80 | 2361 / 0 / 1613 | 3610 / 1533 / 2037 |
| A5, cut factor 0.9 | 0 / 1.0; 6 | 175 ms | 0.84 / 0.71 / 0.82 / 0.79 | 1984 / 0 / 1560 | 3457 / 2294 / 1843 |
| A5, near ramp 5 %/s | 0 / 1.0; 6 | 175 ms | 0.83 / 0.72 / 0.82 / 0.79 | 1824 / 0 / 677 | 2773 / 2637 / 2037 |
| A10, anchor 500 ms only | 0 / 0.3; 3 | 257 ms | 0.84 / 0.73 / 0.83 / 0.81 | 2711 / 0 / 1743 | 3717 / 2210 / 1840 |

(The persistence row is from an earlier run of the model, before the poor
variant was fitted.) No candidate cut on 2 % or 5 % loss, on the delay
spikes or on the random walk; the outage, start-up and dead-return-path
rows are the same for all. Cut factor, near ramp, hold (400 ms), near
window (5 s) and anchor change the cellular rows by 0.01–0.03 (seed noise)
and the hard rows both ways, so they stay; the stall rule stays as it is
(a shorter stall gap would subtract D's onset step, which came behind a
78 ms gap).

*Result (A5):* `Tuning::default()` = the SWIRL-38 values plus
`q_area_ms_s` = 5 and `keyframe_floor` (`Tuning::swirl38()` keeps the old
ones; both new fields read as off from traces recorded before them, so
those still replay exactly). The follow-up below added the rise rule to
it. Changed rows of the spike table (5 seeds, mean / worst):

| Scenario | Fit ms | Freezes > 1 s | Frozen ms | Video drops | Cuts false / total | Mean target (÷ capacity) |
|---|---|---|---|---|---|---|
| 1 steps q0.5s | 457 → 570 | 1.0 → 1.2 / 2 | 1757 → 2304 | 9 → 21 | 4.6/9.8 → 3.6/8.6 | 0.90 → 0.89 |
| 1 steps q3s | 482 → 573 | 0 → 0 | 0 → 0 | 0 → 0 | 4.0/9.6 → 4.4/9.4 | 0.89 → 0.89 |
| 2 standing q3s | 483 → 580 | 0 → 0 | 0 → 0 | 0 → 0 | 3.4/9.0 → 3.2/8.2 | 0.93 → 0.92 |
| 6a down 30% | 477 → 597 | 0.2 → 0.4 / 1 | 337 → 677 | 0 → 2 | 2.6/4.6 → 2.2/4.2 | 0.93 → 0.93 |
| 7 walk 2-7M | 1003 → 1327 | 0 → 0 | 0 → 0 | 0 → 0 | 3.2/13.6 → 4.4/13.6 | 0.90 → 0.91 |
| 9 cell 5M | 893 → 1003 | 0 → 0 | 0 → 0 | 0 → 0 | 17.6/31.0 → 9.0/24.6 | 3441 (0.76) → 3723 (0.83) |
| 9 cell poor 5M | 322 → 930 | 0 → 0 | 0 → 0 | 0 → 0 | 38.2/41.4 → 17.2/24.2 | 2622 (0.58) → 3206 (0.70) |
| 9 cell 5-2.5-5 | 787 → 898 | 0 → 0 | 0 → 0 | 0 → 0 | 19.4/31.8 → 9.6/24.0 | 2875 (0.76) → 3073 (0.82) |
| 9 cell stall 4s | 652 → 949 | 1 → 1 (the stall) | 5651 → 6051 | 126 → 132 | 12.2/21.0 → 5.6/15.4 | 3274 (0.71) → 3590 (0.78) |
| 0.8 s: 1 steps q0.5s | 487 → 545 | 0.8 → 1.2 | 2003 → 2767 | 25 → 35 | | |
| 0.8 s: 1 steps q3s | 480 → 577 | 0.4 → 0.8 | 1020 → 2494 | 39 → 112 | | |
| 0.8 s: 6a down 30% | 477 → 620 | 0.8 → 1.0 | 1570 → 2037 | 13 → 26 | | |

Loss 2 % / 5 %, delay spikes, outage, dead return path and start on
2 Mbit/s are unchanged (no cuts on loss or spikes). Detection delay on a
real overload: in the simulation about 0.1 s more than before (fit
0.57–0.60 s after an 8 → 3 Mbit/s drop with the 200 ms encoder lag,
against 0.46–0.48 s); on the recording 0.16–0.18 s after D's capacity drop
(SWIRL-38: 0.04 s). The cost shows where the queue is shallow and the drop
hard (500 ms queue, 0.8 s budget); the 3 s-queue rows at 2 s stay free of
freezes. On the recordings (open loop) the would-be cuts fall from 2.8 to
0/min (B) and 8.7 to 1.0/min (C); C's three left are two queues of about
100 ms for 0.4–0.7 s (60.6 s, after a keyframe, and 75.6 s) and the 1.2 s
standing queue at 18.6 s. Of A's 46 cuts 6 are left, one still to the floor (68.4 s, in A's
run of 150–330 ms stalls, where the 200 ms anchor read 288 kbit/s).
Regression test: `tests/bitrate_cellular.rs` runs four excerpts of the
recordings (`tests/fixtures/cellular-excerpts.csv`, 95 kB, no session id):
no cut on the noise of A and C, a cut on D within 350 ms of its overload.
Real sockets (ignored acceptance test): a target that fits 3 Mbit/s
0.40 s after the throttle (0.23 s before). The note made here at the time,
"0 video frames lost, longest gap 35 ms" in two runs, was wrong for the
test as it runs: A5 freezes there in most runs (below).

Confirmed on the phone with A5 (2026-11-22, same S24, same place, 5G
straight to the test ingest, 2 s budget, control on, 3 minutes each; the
rise rule below is not on the phone yet):

| Run | Lost / late frames | Mean target | Cuts | Received |
|---|---|---|---|---|
| 1 | 0 / 0 | 4033 kbit/s | 13, all in the first 125 s, while the radio was gappy (129 arrival gaps ≥ 80 ms; queue 86–345 ms at the cuts) | 3.4 Mbit/s |
| 2 | 0 / 0 | 5976 kbit/s | 0 | about 5.1 Mbit/s |
| 3 | 0 / 0 | 5975 kbit/s | 0 | about 5.1 Mbit/s |
| Fixed 4000 kbit/s, right after | 2727 lost, 5 keyframe requests, RTT up to 3.7 s | 4000 | (6 would-be) | 3.75 Mbit/s |

Before the tuning the same setup gave a mean target of 2036 kbit/s with 46
cuts. The link changes from minute to minute: a fixed 4000 kbit/s ran clean
for 3 minutes earlier that evening and lost 2727 frames here, while the
controlled runs around it lost none. Still seen: a cut after a delivery gap
can go too deep, because the 200 ms receive rate reads low right after the
gap (run 1 at 122 s: 6000 → 500 kbit/s on an anchor of 200 kbit/s); the
anchor is the next thing to look at.

Confirmed again on the phone with the final code (2026-11-23, after the
pacing merge and the rise rule; same S24, same place, 2 s budget):

| Run | Lost / late frames | Mean target | Cuts | Note |
|---|---|---|---|---|
| Wi-Fi, path shaped to 3 Mbit/s twice for 20 s (`tc` tbf, 500 ms queue) | 0 / 0 | 2.0–2.5 Mbit/s while shaped | 11, 6 of them rise cuts; first cut 6000 → 1531 | 6000 kbit/s again within 10 s of each lift |
| 5G, run 1, 3 min | 0 / 0 | 4031 kbit/s | 10 | 13 NACKs, all repaired |
| 5G, run 2, 3 min | 0 / 0 | 5724 kbit/s | 3 | |
| 5G, run 3, 3 min | 0 / 0 | 5531 kbit/s | 8 | |

Limits: one phone, one carrier, one indoor location, one evening, four
3-minute recordings; the tuning was chosen on open-loop replay (the phone
followed other targets) and on a model fitted to those same recordings.
The 4000 kbit/s ground truth is what the encoder sent at that target
(3.6 Mbit/s of video). Phone confirmation: 3 runs of
3 minutes with control on at the same place; per run the mean target
(trace `stats`/replay) against 3200 kbit/s, the longest frozen stretch,
cuts per minute and how deep (`bitrate cut` lines, the trace's `cut`
events), and `min_target_kbps`.

