#### 4.7 continued: rise rule, limits, sources

*Hard drops: the rise rule (SWIRL-159 follow-up, 2026-11-23).* With A5
the real-socket acceptance test (20 → 3 Mbit/s, 500 ms drop-tail queue,
2 s budget) froze: 2 of 3 runs passed, freezes of 0.80–0.87 s and once
1.87 s. Timeline of one run, from the throttle (bitrate trace, a log of
the throttle's queue and the phone's targets; the GOP phase as the test
runs it):

| t after the throttle | |
|---|---|
| 0–0.1 s | the throttle's queue grows about 1.2 s per s of send time (R/C − 1: the 6 Mbit/s stream on 3 Mbit/s) |
| 0.165 s | a keyframe of the 6 Mbit/s stream (about 107 kB, 0.29 s at 3 Mbit/s) enters the queue; at 0.175 s the queue is at its 500 ms limit and drops start. No rule can prevent these: the same for every tuning |
| 0.21 s | `q` (minimum over 100 ms, so about 100 ms behind the real queue) passes 60 ms. SWIRL-38 cuts here (phone 0.23 s, encoder 0.43 s): 107 queue drops, the last at 1.2 s, all repaired |
| 0.28–0.38 s | the keyframe's allowance (72 ms) arrives; the floor holds the corrected `q` at 97 ms while the raw `q` goes 97 → 140 ms, so the area grows slowly |
| 0.389 s | the area reaches 5 ms × s: cut 6000 → 2114 kbit/s, `FEEDBACK` at once (phone 0.406 s, encoder 0.626 s); recut to 1892 at 0.54 s (encoder 0.77 s) |
| 0.1–2.6 s | the queue stays at its limit: 376 drops (0.175–2.5 s). 2.1 Mbit/s of video plus about 1.5 Mbit/s of retransmits (356 arrive 1.1–3.4 s) still overload the link, so retransmits are dropped again |
| 2.35, 2.38 s | two delta frames captured at 0.35 and 0.38 s miss their release time (their last fragments arrive at 2.58–2.60 s): video gap, keyframe request at 2.35 s |
| 3.15 s | the next regular keyframe (1 s GOP) ends the freeze: 0.83 s. The requested one would only show at 4.39 s (2 s budget). 1.87 s when that keyframe is late too |

The outcome depends on where the throttle falls in the GOP. Throttle
0.25 / 0.5 / 0.75 s later (the keyframe 0.92 / 0.67 / 0.42 s after it):
A5 had 0 / 46 / 304–484 queue drops and at 0.75 s a freeze of 0.90 and
1.03 s (fails); SWIRL-38 had 0 / 0 / 128–131 drops and no freeze in any
phase. Pacing is not the cause (0 pacer and 0 local drops; the request
comes from the ingest). So A5's cost is about 0.17 s of detection on a
steep rise, and a keyframe that lands meanwhile turns that into a full
queue for 2 s.

A cellular excursion and a hard overload look alike for the first
100 ms (B at 58.6 s: `q` 17 → 104 ms in 100 ms, then gone), but the
cellular one stops rising: a grant gap rises for about 100 ms and
drains, a delay step is one jump. An overload keeps rising for as long
as it lasts, at `1 − C/R` s per s of arrival time (link rate `C`, sent
rate `R`; in the test about 0.45 s per s). The
rule added beside the area: **`q` above 60 ms after a rise of at least
35 ms in each 100 ms half of the last 200 ms** (350 ms/s held for
200 ms, i.e. sending about 1.5× the link rate or more) counts as
congested at once. A step lies in one half; a mild overload (1.4×, 6a)
rises under 350 ms/s and is left to the area as before. Such a cut drains
the queue **projected 600 ms ahead** at that rise (`q` + 3 × the rise over
200 ms) instead of `q` now: the stream keeps arriving at the old rate for
the queue window, the `FEEDBACK` path and the encoder lag. New `Tuning`
fields `q_rise_ms_s` (350), `q_rise_window_us` (200 ms) and
`cut_lookahead_us` (600 ms); replay flags `--q-rise`,
`--q-rise-window-ms`, `--cut-lookahead-ms`; cuts carry `rise` (trace,
`bitrate cut` logs, the replay's cut list). Recorded tunings without the
fields read as off.

Candidates (`rN wM` = the rise rule at N ms/s over M ms on top of A5;
`la` = lookahead). (a) the real-socket acceptance test, at the phase it
runs at (0) and with the throttle 0.75 s later (750), the two phases with
drops: fit = the phone has a target that fits 3 Mbit/s; (b) open-loop
replay of the recordings (cuts; D, N4 = first cut after the overload
starts at 56.80 / 3.80 s; acc = first cut after the throttle on 8
acceptance traces, phases 0 / 250 / 500 / 750); (c) the cellular
scenarios, target ÷ capacity; (d) the hard spike rows, frozen ms (fit ms),
5 seeds:

| Candidate | (a) phase 0: fit s, queue drops, video gaps, longest freeze, passed | (a) phase 750: same | (b) B / C cuts/min; A, N1, N2, N3 cuts; D, N4, acc ms | (c) cell 5M / poor / 5-2.5-5 / stall | (d) 2 s: steps q0.5 / q3s / 6a | (d) 0.8 s: same |
|---|---|---|---|---|---|---|
| SWIRL-38 | 0.23, 106–107, 0, 35 ms, 3/3 | 0.25, 128–131, 0, 35 ms, 2/2 | 2.8 / 8.7; 46, 42, 8, 1; 44, 225, 211–267 | 0.76 / 0.58 / 0.76 / 0.71 | 1757 (457) / 0 (482) / 337 (477) | 2003 (487) / 1020 (480) / 1570 (477) |
| A5 | 0.40–0.41, 330–376, 1–3, 0.80–1.87 s, 5/6 | 0.38–0.39, 304–484, 1, 0.90–1.03 s, 1/2 | 0 / 1.0; 6, 13, 0, 0; 175, 138, 367–396 | 0.83 / 0.70 / 0.82 / 0.78 | 2304 (570) / 0 (573) / 677 (597) | 2767 (545) / 2494 (577) / 2037 (620) |
| r500w150 | 0.28, 148–166, 0, 35 ms, 3/3 | 0.30–0.31, 217–291, 0, 35 ms, 2/2 | 0 / 1.0; 8, 13, 0, 0; 175, 138, 260–394 (does not fire at 500: that queue grows 0.42 s/s) | 0.83 / 0.71 / 0.82 / 0.78 | 1747 (540) / 0 (540) / 663 (587) | 2653 (535) / 2377 (545) / 1977 (587) |
| r400w150 | 0.27–0.28, 149–156, 0, 35 ms, 3/3 | 0.26–0.27, 166–173, 0, 35 ms, 3/3 | 0 / 1.3; 9, 16, 1, 0; 175, 138, 222–289 | 0.82 / 0.69 / 0.80 / 0.78 | 1737 (527) / 0 (505) / 633 (557) | 2070 (497) / 2194 (520) / 1807 (557) |
| r300w200 | – | – | 0 / 1.0; 10, 15, 1, 0; 175, 138, 247–312 | 0.81 / 0.69 / 0.80 / 0.79 | 2134 (540) / 0 (533) / 337 (580) | 2067 (510) / 2084 (533) / 2040 (580) |
| r350w200 | 0.27–0.28, 147–160, 0, 35 ms, 3/3 | 0.29–0.30, 197–211, 0, 35 ms, 3/3 | 0 / 1.0; 8, 14, 0, 0; 175, 138, 260–312 | 0.83 / 0.70 / 0.81 / 0.78 | 2090 (530) / 0 (547) / 347 (583) | 2020 (527) / 2477 (548) / 2040 (587) |
| r350w200 la300 | 0.27–0.31, 127–144, 0, 35 ms, 3/3 ¹ | 0.30–0.31, 181–188, 0, 35 ms, 3/3 ¹ | as r350w200 (deeper cuts only) | 0.83 / 0.69 / 0.81 / 0.78 | 2320 (545) / 0 (542) / 337 (583) | 2220 (550) / 2294 (560) / 1840 (587) |
| **r350w200 la600 (chosen)** | **0.275–0.314, 109–130, 0, 35 ms, 20/20** | **0.29–0.30, 159–161, 0, 35 ms, 3/3** | **0 / 1.0; 8, 14, 0, 0; 175, 138, 260–312** | **0.82 / 0.68 / 0.81 / 0.78** | **1827 (553) / 0 (533) / 327 (583)** | **1820 (538) / 1600 (543) / 1443 (587)** |
| r350w200 la900 | – | – | as r350w200 | 0.83 / 0.68 / 0.80 / 0.77 | 1430 (548) / 0 (543) / 337 (583) | 1820 (537) / 1457 (540) / 1040 (587) |

¹ Lookahead on every cut in that build, not only rise cuts. The phase-0
rows of A5 include the three runs measured before this work (0.80, 0.83
and 1.87 s). With the chosen rule the throttle 0.25 and 0.5 s later gave
0 drops, a fit after 0.31–0.33 s and no freeze (3 runs each), and three
more phase-0 runs 117–127 drops. Also tried: `q` > 120 ms at once next to
the area: no help on the acceptance test (the keyframe floor holds `q`
under 120 ms until after the area fires) and 1.5× the triggers on the
gappy N1. No candidate cut on 2 % or 5 % loss or on the delay spikes;
standing q3s and the walk are free of freezes in all (fit 560 and
1340 ms for the chosen one, A5 580 and 1327). In the sim acceptance
test (`sim_throttle_…`) the target now fits 0.53 s after the drop (A5
0.60, SWIRL-38 0.77).

Chosen: r350w200 with 600 ms lookahead, now `Tuning::default()`. On the
recordings it makes the same cuts as A5 on B, C, N2, N3 and N4 and on D's
onset (D's queue jumped 14 → 94 ms behind a 78 ms gap and stayed flat:
a step, so the area decides at 175 ms as before); on the hard drop it
fits 0.28 s after the throttle against 0.23 s with SWIRL-38 and 0.40 s
with A5, with about the pre-tuning number of queue drops and no freeze
in any phase tried. The window and rate are a balance: 150 ms windows
fire earlier on the test but add cuts on the gappy recordings (r400w150:
C 1.3/min, N1 16) and are fragile (r500w150 never fires at phase 500,
r500 with a 180 ms window not at phase 0); 300 ms/s adds cuts on A.

What got worse: on the gappy recordings A and N1 the rise rule adds 2
and 1 cuts (A at 27.2 and 73.2 s, N1 at 48.9 s; the rest are the same
events caught 20–120 ms earlier), and its cuts go deeper (factor
0.52–0.67 instead of about 0.8), so the open-loop mean target falls from
4491 to 3987 kbit/s on A and 4033 to 3983 on N1 (time below 2000 kbit/s
23 → 35 s and 56 → 63 s); most of that is the extra cuts, the lookahead
adds about 1 %. Cellular sim rows 0.01–0.02 lower (seed noise level).
On the acceptance test the first cut is deeper: lowest target
1263–1332 kbit/s against 1554–1562 with A5 and 1607–1618 with SWIRL-38;
the mean encoder rate during the 20 s throttle stays at 2315–2351 kbit/s
(A5 2316–2353, SWIRL-38 2367–2398).

With the deeper first cut a later drain cut can land a fraction of a
kbit/s under the target it already has (`bitrate_trace` test: 708 →
708 kbit/s). Such a cut, and one at the floor, now counts as none (no
cut, no new anchor): a cut lowers the video target. None of the
recordings had one, so they still replay exactly.

Still to confirm on the phone: a shaped link at home (`tc`, 3 Mbit/s,
500 ms queue, as the S24 run above) for the hard drop, and a few
cellular runs at the same place as A5 for the cellular side (cuts per
minute, how many `rise` cuts and how deep, mean target).

Known limits:

- **Encoder reaction time decides the rest.** At a 3→1 Mbit/s drop with a
  0.5 s queue one freeze of about 1.8 s remains with a 200 ms encoder lag;
  with 0 ms it is 0.35 s (one seed in five), with 500 ms 3.6 s, with 1 s
  5.3 s. MediaCodec's real lag on the phone is not measured yet.
- **A 0.8 s budget** has less room: 2.0 s frozen on the same steps, 1.0 s
  with the 3 s queue (A5: 2.8 s and 2.5 s; the queue area costs about
  0.1 s of detection, which a shallow queue and a short budget feel most;
  with the rise rule 1.8 s and 1.6 s).
- **Pacing (SWIRL-135)** changes burst dispersion: a paced frame shows the
  pacer's rate, not the link's. Without the dispersion hint the return to
  the ceiling takes about 24 s instead of 9–10 s (simulation). The queue
  signal is not affected. Decided when the two met: the controller sets
  **no pacing rate**, the pacer stays automatic. It drains a frame within
  8 ms (top speed 4 datagrams per ms, about 38 Mbit/s) and sends the
  first 4 datagrams back to back (bucket depth), so at 30 fps a frame
  leaves at about 4× the video rate or more (33 ms of media in 8 ms).
  That is above what the hint uses (dispersion is capped at 3× the
  receive rate), so the spacing at the ingest still shows capacity above
  the target, up to the link's rate or the pacer's, whichever is lower.
  A pacing rate near the target would hide that capacity and slow
  recovery to the 24 s above. A future explicit rate
  (`Sender::set_pacing_rate`, set from the sender's one bitrate call
  point) must stay well above the target. The hint stays on;
  `SWL_BITRATE_DISPERSION_RAMP=0` turns it off. Not measured yet:
  dispersion on a real cellular uplink with the pacer on; the phone
  confirmation follows. The real-socket tests use the paced sender on
  loopback (recovery unchanged, see "Tests" above), so dispersion there
  shows the throttle and the pacer, not a radio link.
- Keyframe requests go out at a frame's release time, so a freeze lasts up
  to a GOP. Asking when the frame is given up is no earlier: the
  receiver gives a missing seq up at its deadline − SRTT/2 and drops an
  incomplete frame at its release time (`crates/protocol`, gaps and
  playout), and a keyframe asked for then shows a full budget later
  (2.35 s → 4.39 s in the timeline above), after the next regular
  keyframe with a GOP up to the budget. A request that helps would have
  to go out when a video seq is still missing at its last NACK (one repair
  RTO before the deadline) or earlier, which needs a signal from the
  protocol receiver and sends a 6× frame into a congested link
  (follow-up, not done here) Since SWIRL-144 the ingest skips a request
  whose keyframe would come after the regular one (§5.3 *Keyframe
  requests*).
- Not in the simulation: a real encoder's over- and undershoot,
  competing traffic, policers with tiny buffers (only the 15 % loss rule
  sees those), bonding, phone clock drift, delivery gaps that grow at low
  rates. Grant-based delivery, service stalls and a wobbling capacity are
  modelled since SWIRL-159 (fitted to one phone at one place). These need
  the phone and cellular tests.

Sources (papers and RFCs): LEDBAT, RFC 6817 (min-filtered one-way delay); Google Congestion
Control, draft-ietf-rmcat-gcc-02 and Carlucci et al., MMSys 2016 (decrease
to a share of the receive rate, 8 %/s increase, the gradient detector of
candidate A); BBR, Cardwell et al., ACM Queue 2016 (delivery rate, drain,
candidate C); Keshav, SIGCOMM 1991 (packet-pair dispersion).

