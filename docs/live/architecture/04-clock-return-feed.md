### 4.8 Clock and timing

Goals: timed overlays.
Implemented in SWIRL-101, with no wire change.

- **Samples.** `PROBE` replies give NTP-style samples: t1 local send, t3
  the peer's `send_ts`, t4 local receive. t2 is taken as t3: replies are
  stamped when handled and sent on the next loop tick. rtt = t4 − t1,
  offset = t3 − (t1 + t4) / 2, so peer ≈ local + offset. The true offset
  lies within ± rtt/2; the error is half the path asymmetry and cannot be
  removed by a two-way method.
- **`ClockSync`** (sans-IO, `crates/protocol`, in both `Receiver` and
  `Sender`). Window 60 s (at most 512 samples). A sample is trusted when
  its RTT ≤ the minimum RTT of the last 10 s + max(500 µs, min RTT / 4),
  with weight (1 − q)². The fit is a weighted least-squares line
  offset(t) = a + drift·t with a slope prior (25 s² per unit weight)
  toward the previous fit, drift capped at ±1000 ppm. A sample that misses
  the fit by more than rtt/2 + uncertainty + 1 ms is held back; 8 in a row
  restart the window (a clock step, followed within ~2 s, counted as
  `resets`). Uncertainty = half the largest trusted RTT. Established after
  4 samples (~1 s at 250 ms probes). Without replies the last fit is
  extrapolated. Clocks are u64 µs with unrelated epochs; offsets are taken
  modulo 2^64.
- **Drift out of range** (SWIRL-334). The ±1000 ppm cap is right: crystals
  stay under 100 ppm, the kernel slews a clock by at most 500 ppm, and the
  playout clock follows at most 500 ppm (§4.5), so a clock at or beyond
  1000 ppm is broken (or a fake phone's forced fault). It is not
  followed: the capped line falls behind the samples, the sync restarts
  again and again (every ~30 s at 2000 ppm, every 2 s at 20 000 ppm), and
  each restart drops the playout clock's baseline, so `clock_drift_ppm`
  has no value. Once the fit has been at the cap for 10 s (restarts
  included), `ClockEstimate::drift_out_of_range` is set and the ingest
  logs `clock_drift_ppm=out_of_range` instead of `-` (`clock_error_ms`
  shows the clock falling behind meanwhile). Measured: out of range after
  15 s at ±2000 ppm (5–8 ms each way), 18–21 s at ±20 000 ppm; a fake
  phone 2 % fast on loopback after ~19 s. Limit: from a cold start on a
  sub-ms path the slope prior moves the slope only a little per restart,
  so at 2000 ppm the cap (and the flag) can take ~2 min there. A working
  clock on a harsh path (20–50 ms each way) touched the cap for under 1 s
  at +500 ppm and is never flagged.
- **Several links** (SWIRL-202). Only the probe samples of the ingest's
  reply link (§5.3) feed the clock sync and the receiver's RTT (NACK
  timing), so two paths of different delay are never mixed. When the fast
  link dies, the slower one's samples look like a standing queue and the
  sync holds its line (below).
- **Standing queues** (SWIRL-195). The ingest's probe requests go down to
  the phone and the replies come up, so a queue of q on the uplink delays
  only the replies: rtt + q and the offset q/2 too low; a downlink queue
  makes it q/2 too high; a queue on both directions leaves the offset
  alone but widens the RTT. (The phone's own `ClockSync` sees the same
  with the directions swapped.) Before SWIRL-195, once a queue outlasted
  the 10 s minimum-RTT window its samples were trusted and half the queue
  was taken for offset (real-socket squeeze, 1 s uplink queue:
  `capture_latency_ms` 2016 → 1700 ms, drift −407 ppm; simulation: offset
  off by 0.2–1.0 s, drift at the ±1000 ppm cap). The rule now, with only
  what the probes already give (no wire change, no coupling to the
  playout clock or the bitrate controller, so the phone's `Sender` and the
  plugin's downlink get it too):
  - The 10 s minimum is checked against an **RTT floor**, the minimum RTT
    of the last 10 min (60 buckets of 10 s, like the playout clock's
    baseline, §4.5). When the 10 s minimum is more than the trust margin
    above the floor, the floor is the reference instead, so queued samples
    are not trusted. On a clear path nothing changes (the 10 s minimum is
    within the margin of the floor).
  - Once synced only trusted samples enter the window, so while none are
    trusted the fit is **held**: the line from before the queue (offset
    and drift) stays in use, extrapolated with its drift, as through an
    outage. A gap of more than 5 s between trusted samples does not age
    the 60 s window, so after a hold or an outage the samples from before
    it stay in the fit until 60 s of new ones are in (otherwise the slope
    was refitted to the first seconds after the gap: 50 ppm off after a
    120 s hold). Nothing older than 11 min stays.
  - While held, the uncertainty, and the consistency bound with it, grows
    by 250 µs per s beyond the first 5 s (the held slope's error: a slope
    fitted over 60 s of the simulation's random-walk delays, 5–45 ms each
    way, was ~140 ppm off). Without it the held line drifted out of the
    bound and was taken for a clock step, which also drops the playout
    clock's baseline (SWIRL-189 simulation, 1 % loss: the playout offset
    ended 29 ms off).
  - A reset (clock step) restarts the RTT floor too.
  - Why not the playout clock's queueing state or the bitrate controller's
    queue estimate: both see only the uplink media, not the probe path in
    both directions, and the phone side and the plugin have neither; the
    RTT already shows every queue the probes cross.
- **Limits of the clock sync.** A path change that raises the minimum RTT
  (Wi-Fi → LTE, the fast link of a bond gone) looks the same to the
  probes as a standing queue: the line is held until the old minimum
  leaves the RTT floor, 10 min (+ one 10 s bucket), then the estimate
  ramps over 60 s to the new path's asymmetry error (before SWIRL-195:
  after 10 s). Meanwhile the error is the held drift's error times the
  hold (simulation, 100 ppm drift: 0.2 ms after 10 min) but the reported
  uncertainty grows to ~150 ms. A queue that builds up slower than the
  trust margin per 10 s (min RTT / 4: 8 ms per 10 s on a 32 ms path) is
  trusted as it goes until the 10 s minimum is the margin above the floor:
  it moves the offset by up to about the margin (0.5 ms/s: ≤ 7.1 ms,
  drift off by ≤ 60 ppm while it builds; before: without bound). A clock
  step during a standing queue that stays within the queued samples'
  rtt/2 (+200 ms against an uplink queue's −q/2) is seen within 8 replies
  after the queue drains; a larger one at once. A session that starts
  inside a queue is q/2 off until the queue drains, then right at once (a
  lower minimum RTT is used at once).
- **Timestamps stay on the phone clock on the wire.** The server converts;
  it does not re-stamp phone media on the phone link. Its outputs run on
  its own release clock: the plugin path re-stamps `capture_ts` (§5.3
  `CLOCK_MAP`), and the SRT output's MPEG-TS follows the release clock by
  default (SWIRL-145, §5.3 MPEG-TS), so a phone clock that runs fast or
  slow does not reach OBS.
- **Measured** (unit tests and simulation): constant delay ≤ 1 µs;
  asymmetric 30/10 ms exactly 10 ms (half the asymmetry); ±100 and
  ±500 ppm drift over 5 min ≤ ~270 µs; Wi-Fi-like jitter ≤ 450 µs; harsh
  jitter (20 ms + 0–30 ms each way) 1.6–2.9 ms (SWIRL-195: 1.7–3.5 ms,
  fewer samples are refitted); 50 % reply loss plus a 60 s outage ≤ 1 ms.
  SWIRL-195 (`clock_sync/tests/queue.rs`, 15 ms ± 1 ms each way): a 1 s
  or 2 s queue up, down or both ways for 25 s or 120 s moves the offset
  ≤ 0.41 ms and the drift ≤ 3.5 ppm (before: 40–1019 ms and up to the
  1000 ppm cap); +80, +500 and −300 ppm drift are followed within 0.15 ms
  without a squeeze and 0.40 ms with a 120 s one (before: 0.15 ms and
  513–529 ms); clock steps of ±200 ms and ±2 s restart the sync after
  1.78 s as before. Real-socket squeeze (1 s uplink queue for 25 s):
  `capture_latency_ms` 2015.9 ms before, 2015.9–2016.1 ms during, 2016.1
  ms after; `clock_sync_drift_ppm` +5 throughout.
- **Two hops.** The ingest estimates the phone's clock (phone session);
  the plugin estimates the ingest's connection clock (plugin connection).
  End-to-end latency = the capture age handed to the plugin + the plugin's
  own presentation delay (§11.3). The ingest hands the plugin the original
  capture time through `CLOCK_MAP` (§4.4, §5.3).

### 4.9 Return feed

Not built. The protocol is two-way, so the server could send a small version
of the cloud OBS output back (~360p, ~300 kbps) over the same links. Planned
user setting: off / live (snapshots dropped, SWIRL-54).

