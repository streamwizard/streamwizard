#### 5.3 continued: SRT routing and fan-out

- **SRT routing and fan-out** (SWIRL-20, `srt_out.rs`, see §5.2 for the
  listener). Each session registers its output keys when it starts and
  unregisters them when it ends. One accept thread hands accepted callers
  to their session task. Any number of OBS callers per session; they
  connect and disconnect independently of the phone. A new caller gets
  nothing until the next keyframe (which starts with PAT/PMT), and the
  session asks for a keyframe (the `FEEDBACK` path, within the key's join
  budget and the limits of §5.3 *Keyframe requests*, SWIRL-144). On the muxed output of a phone session the caller
  gets audio only from the first audio PES at or after the keyframe's PTS
  + 100 ms (`START_AUDIO_AFTER`, whole PES left out before it; SWIRL-185,
  *Start* below), so every caller starts the same way. When the session
  ends (expired, revoked, idle, shutdown), its callers are closed, as
  ingest-media closes the session's `OutputChannel`; OBS retries and is
  rejected until the next session. Through video outages and whole-stream
  gaps within the session, and across a new session of the same phone,
  the OBS input stays up (SWIRL-185, *Video outage filler* below; §6).
  - *Sessions sharing a key* (SWIRL-129): each key has a stack of
    registrations, oldest first; the top one gets new callers. A session
    that ends removes only its own entries, so it never removes a route
    that belongs to another session. When the top
    ends before its first released frame, the one below is current again
    (callers are not moved back; new ones go to the older session). Once
    the top has released a frame it **supersedes** the older ones for its
    keys (SWIRL-137): they leave those stacks for good, so after a session
    switch a Stop on the new session ends the stream instead of routing
    OBS back to the old one idling out. A key added later by a re-check
    goes into the stack in registration order (it never displaces a newer
    registration or its callers); for a live session it supersedes the
    older ones the same way. A key leaves the table only
    when its stack is empty.
  - *Caller move:* a registration that takes the top of a key's stack
    wakes the session it displaced (a `Notify`; stored as a permit if that
    task is busy, so the wake is never lost, even when the old session
    gets no more packets). When the new registration took **all** of the
    old session's keys, the old output is muxed on the release clock and
    the new session has no caller of its own yet (the phone came back with
    a new session, §6 "Session recovery"), the old session **hands its
    output over** (SWIRL-185, `Handover` through the new route's channel):
    the muxer with its state (continuity counters, PCR, PTS timeline on the
    old session's clock, audio timeline, skip-frame state) and its
    connected callers. The new session converts its release times to the
    old clock (the difference of the two session epochs), takes the
    release-clock correction afresh from its first frame (a new capture
    clock), goes on with video at its first keyframe and joins the audio
    timeline without a resync; both sessions' timers fill the gap (*Video
    outage filler*). The new session's audio cadence and video frame
    phase fall anywhere against the running stream, so the muxer shifts
    the whole new source (audio and video alike, for the rest of it, so
    its A/V relation stays the phone's) by `s` (`SWL_SRT_HANDOVER_GRID`,
    SWIRL-185 follow-ups):
    - `av` (default): `s` puts its first audio frame exactly on the
      running audio timeline (the audio grid goes on; candidates one AAC
      frame apart) and, of those candidates, the smallest one within 1 ms
      of the old source's **video frame grid** (else the closest). The
      grid is a least-squares fit of the old source's last 64 real video
      PTS to whole frame indexes (dropped frames leave index gaps); a
      spread over a quarter frame (variable frame rate, heavy jitter) is
      no grid and `audio` applies. Bounds: 0 to 280 ms later, never
      earlier by default, and never into what was already sent (first
      video frame half a frame after the last video frame out, first audio
      frame at or after the timeline's next frame, so no real audio is
      dropped; the gap is filled up to the new source: skip frames on the
      grid up to half a frame before the new keyframe, silent frames up to
      its first audio frame). Cost: up to 280 ms more SRT output latency
      after a reconnect, nothing of the caller lead. Later only, 13
      candidates fit: at 30 fps and 48 kHz they reach 13 of the 25 grid
      residues (1.33 ms apart), so the video lands within 2 ms of the grid
      (measured worst 1.99 ms; 25 fps 2.65 ms, 60 fps 1.00 ms; 300 ms
      instead of 280 would give 1.33 ms at 30 fps). `SWL_SRT_HANDOVER_EARLY_MS`
      (0..=280, at most half the caller lead; default 0) also allows
      shifts earlier: every residue is reached (within 1 ms), but it takes
      that much of the caller's lead margin for good, and the timer filler
      runs that far behind real time while the new source is awaited so
      the gap is still free for it. OBS slipped a frame after a phone
      blackout with a 400 ms lead and not with 800 ms, so less margin than
      800 ms is untested and the default keeps all of it; with 0 the
      filler's timing while the new source is awaited is the one of
      before. The new source's frames wait until one audio and one video
      frame of it came (at most 150 ms; a delta frame gives the phase as
      well as the keyframe), so the shift is known before any of it is
      muxed. Its phase comes from that one frame, so its jitter (a few ms
      on a phone) adds to the error. The `frame_grid` tests measure the
      error and shift for 25/30/50/60/29.97 fps × 48 / 44.1 kHz, both
      ways. Measured before (2026-11-25, fake phone at 30 fps, reconnect
      after 8 s, 4 runs): the raw TS kept the A/V relation (+0.0 / −0.1 /
      +0.9 ms), but OBS's Media Source showed −6.1 / +5.0 / +24.0 /
      +26.9 ms after the reconnect, the new source's video grid shift
      (26.9 ≡ −6.4, 5.26, 23.98 ms) in every run: OBS presents video on
      its own frame ticks.
    - `audio` (the behaviour before): at its first audio frame, the
      remainder to the timeline's nearest frame boundary, at most half an
      AAC frame (10.7 ms at 48 kHz) either way: its A/V relation stays the
      phone's (before this, up to 0.75 frame, 16 ms, stayed for good, the
      hold's dead band; OBS measured +14 ms), and its latency moves by the
      shift. Frames of the new source muxed before that first audio frame
      (normally only its first keyframe) keep their time, so the video
      PTS step after them is off by the shift once.

    OBS sees one stream and never reconnects. Logged
    ("output keys moved to a newer session; output and callers handed
    over", "took over the output of the session before") and counted
    (`ts_handovers_out`, `ts_handovers_in` in the session-end line). In
    every other case that session closes the callers whose key it no
    longer routes; callers of its other keys stay. OBS's Media Source
    reconnects after 2 s and joins the new session through the keyframe
    gate and keyframe request above. Measured on loopback: the old caller
    is closed about 11 ms after the new phone starts (session lookup
    included), instead of after the old session's 60 s idle timeout (SWIRL-39).
    Limits of the hand-over: only while the old session still runs (its
    60 s idle timeout; after that the callers are closed as before), not in
    `capture` timestamp mode (two phone sessions have no common capture
    clock), not for relayed SRT input in passthrough (remuxed SRT input, SWIRL-186, hands over like a phone session). A new session that sends another
    video codec than the output carried (the app restarted with another
    setting) closes the inherited callers at its first `VIDEO_CONFIG`
    ("the video codec changed after a hand-over"), since OBS's decoder
    cannot switch under a running stream; OBS reconnects and gets the new
    codec.
  - *Video outage filler* (SWIRL-185, `SWL_SRT_VIDEO_OUTAGE=fill`, the
    default since 2026-11-25; replaces the close below as the default).
    The AV sync audit of 2026-11-24 (S24 → Rust ingest → SRT output →
    OBS Media Source) found the Media Source's A/V offset different after
    every start, reconnect and outage: start levels −6, −15, −40, −50 ms;
    three phone reconnects −40 → −46 → −55 → −33; an 8 s outage −63 → −25;
    three uplink squeezes (each closed the caller) −50 → −28 → −31 → −2;
    OBS logged "audio is lagging ... Restarting source audio" and
    "Disconnected. Reconnecting..." at each. Within one connection the
    offset was flat (fake phone −16.1 ms, stdev 0.1); the plugin path
    recovers to within 15 ms. What OBS does (obs-studio 32.2.1):
    - The Media Source's media thread starts both streams at the oldest
      first timestamp (`mp_media_reset`, `shared/media-playback/media-playback/media.c:574-587`)
      and gives libobs timestamps `pts − start_ts + play_sys_ts` for both
      (`media.c:366-367, 453-454`), so the PTS relation reaches libobs
      unchanged. But it needs a decoded frame of **both** streams before it
      goes on (`mp_media_ready_to_start`, `media.c:195-202`, the loop in
      `mp_media_prepare_frames`, `media.c:268-294`): while video is
      missing, audio stops too and comes out in a burst later. Its ffmpeg
      decoder runs with `thread_count` 0 (`decode.c:88-90`), so with frame
      threads (up to 16) a picture comes some 15 packets after its packet,
      and ffmpeg's mpegts demuxer hands an unbounded video PES over only
      when the next one starts: a video frame is needed about 16 frame
      intervals after the TS carried it.
    - libobs places a source's audio once and then appends it
      (`source_output_audio_data`, `libobs/obs-source.c:1572-1660`): the
      first audio after a timing reset is placed by its **arrival time**
      (`reset_audio_timing`, `obs-source.c:1454-1458, 1590-1591`) unless a
      video frame was shown before, which sets the timing from that frame
      (`obs_source_update_async_video`, `obs-source.c:2523-2525`); after
      that each packet is appended as long as it lands within 70 ms of
      where the last one ended (`TS_SMOOTHING_THRESHOLD`,
      `obs-source.c:1452, 1599-1602, 1617-1625`), between 70 ms and 2 s it
      is placed anew, beyond 2 s timing is reset to the arrival again
      (`handle_ts_jump`, `obs-source.c:1472-1483, 1597-1598`). The
      video's timing is set by the render tick that shows its first frame
      (`get_closest_frame`, `obs-source.c:4175-4191`), up to one OBS frame
      after it arrived. So the A/V offset of a connection is fixed in its
      first moments by where the first audio lands against the first
      shown frame, and any error under 70 ms stays for the whole
      connection. Arrival-placed audio is early by the video's render
      delay: all 13 levels measured lie in −70..−2 ms.
    - At a disconnect the source's audio runs dry; the mixer logs "audio
      is lagging (over by …) at max audio buffering. Restarting source
      audio" and resets the timing (`libobs/obs-audio.c:167-178`), and
      the next audio is placed by arrival again. A reconnect
      (`ffmpeg_source_tick`, `plugins/obs-ffmpeg/obs-ffmpeg-source.c:353-387`)
      builds a new media thread with a new `play_sys_ts`, a jump of more
      than 2 s for libobs. So every close, reconnect and outage draws a
      new offset, which is what the audit measured. A video timestamp jump
      over 2 s (`MAX_TS_VAR`, `media.c:337-344, 498-518`;
      `libobs/obs-internal.h:1060-1067`) is the "breaks for good" of
      SWIRL-171.

    The fix keeps OBS's connection and timeline continuous, so none of
    this runs again after the start:
    - **Video outage, audio flowing:** from 100 ms without video
      (`FILL_VIDEO_AFTER`, or 3 frame intervals if longer, by the time of
      the audio frames; also while deltas are skipped after a lost frame)
      the muxer sends **skip
      frames** (`skip_frame.rs`): tiny P pictures that decode bit for bit
      to the last picture, at the stream's frame interval (from the last
      two real frames, 10 to 100 fps; 30 fps before), continuing the PTS
      grid of the real frames, with PAT/PMT and PCR as for real frames.
      H.264: our own PPS (an id the stream does not use) with CAVLC, the
      slice `mb_skip_run` = all macroblocks, a reference picture with
      `frame_num` and POC continuing the stream's. HEVC: our own PPS, a
      `TRAIL_R` with the short-term RPS {−1}, every CU `cu_skip_flag` 1
      with one merge candidate (CABAC coded here), SAO, TMVP and
      deblocking off. 18–51 bytes per frame (126 with 16×16 CTUs; measured on the
      fixtures, ffmpeg-encoded 1080p and the S24's HEVC 1080p). Not a repeated keyframe at 1–2 per
      second, as first planned: with OBS's frame-threaded decoder a filler
      frame every 0.5 s would hold the Media Source's audio back for some
      15 × 0.5 s; a repeated keyframe at the frame rate would cost its size
      30 times a second. Video comes back only at a real keyframe (deltas
      after skip frames would reference the wrong pictures; the session
      asks the phone for one when the fill starts and for every delta in
      it), with an end-of-sequence NAL unit in front (an HEVC CRA after the
      skip frames then starts a new coded video sequence). The picture
      freezes, audio goes on, no timestamp jumps.
    - **No media at all** (network outage, the phone gone, a session
      change): the session task's timer (`SessionOutput::tick`, at most
      every 20 ms while a fill runs) fills after 250 ms of nothing
      (`FILL_IDLE_AFTER`) up to now: skip frames, and silent AAC frames
      continuing the sample-continuous audio timeline. The next real audio
      frame joins that timeline without a resync (its capture-time hole is
      already filled). Release clock only (`capture` mode has no clock to
      run the timer on). Bounded by the session: at its end (60 s idle
      timeout, expiry, revocation) the callers are closed as before, unless
      the phone's new session took the output (hand-over above).
    - **Start** (deterministic join): a new caller starts at a keyframe's
      PAT/PMT and gets audio from the first audio PES at or after the
      keyframe's PTS + 100 ms, never older audio: the relation of the first
      audio to the first video is the same at every join within one AAC
      frame (100–121 ms). The Media Source then starts at the keyframe, and
      the picture has been shown (3 OBS frames at 30 fps) before the first
      audio arrives, so libobs places the audio by the shown video frame,
      not by its arrival. Unit-tested on the bytes a caller gets, for
      callers attaching every 100 ms across two GOPs. What it does to the
      measured offset in OBS is not measured yet.
    - Fallbacks: a stream no skip frame can be made for (interlaced H.264,
      separate colour planes, H.264 POC type 1 with per-picture deltas,
      no reference frames, HEVC past RExt, HEVC larger than 4K: an HEVC
      skip frame codes every block of the picture) logs once "no skip frames for
      this video stream; video outages close the callers instead" and
      behaves as `close`. Remuxed SRT input (SWIRL-186) fills like a phone
      session. Relayed SRT input (passthrough) has no filler and
      keeps the close in `fill` mode (SWIRL-164). Callers that attach while
      skip frames go out wait for the next real keyframe (none comes while
      the camera is off), as does a slow caller whose queue overflowed.
    - Settings: `SWL_SRT_VIDEO_OUTAGE=fill|close|off` (default `fill`);
      `SWL_SRT_VIDEO_OUTAGE_MS` (default 1.5 s) is now the threshold at
      which an outage is counted and logged in all modes, and closes in
      `close` mode; the filler starts at 100 ms regardless.
    - Log lines (info, target `ingest::srt_out`): "SRT output: video
      missing, filling with skip frames (the last picture)" (`missing_ms`,
      `callers`) and "SRT output: video back at a keyframe; skip frames
      end" (`skip_frames`, `fill_ms`); "SRT output: no media, filling with
      silence and skip frames" and "SRT output: audio back; silence fill
      ends" (`silent_frames`) for the timer fill; the outage lines below
      keep coming at the threshold with `mode="fill"`. Counters:
      `obs_video_fills`, `obs_video_fill_frames`, `obs_audio_fill_frames`
      in the `session stats` line; `ts_video_fills` (holes bridged),
      `ts_video_fill_frames`, `ts_audio_fill_frames`, `ts_handovers_in`,
      `ts_handovers_out` in the `session ended` line and the trace.
    - Verified (2026-11-25, `cargo test -p ingest`): skip frames decode
      with ffmpeg 6.1 bit for bit to the last picture (`-xerror`, 1 and 16
      threads) for the fixtures, x264 1080p High (CABAC streams get our
      CAVLC PPS), x264 with 3 references, x265 1080p with CTU 64, 32 and
      16, and an S24 recording (HEVC 1080p, CTB 32, two tiles, SAO, TMVP;
      `SWL_TEST_PHONE_HEVC`); a filled TS of a 3 s and a 10 s outage
      decodes without an error, one picture per video PES; video outages of
      3, 10 and 60 s (H.264 and HEVC) keep the caller with no PTS hole
      (video PES every 33.3 ms, audio every 21.3 ms), PCR at most 40 ms
      apart and continuity counters unbroken; a session change with a 1, 5
      and 20 s gap gives one timeline whose PTS follow real time across the
      gap. Not verified without OBS: the offset levels, that OBS logs no
      "audio is lagging" through a fill, and how the frozen picture and the
      start look in OBS (SWIRL-185 OBS check).
    - The A/V relation in the TS across gaps (SWIRL-185 follow-up,
      2026-11-25): audio PTS minus video PTS of frames captured at the
      same instant is the same before and after a gap, measured 0.0 ms
      (unit test `av_relation_survives_gaps`: both streams, video only,
      audio only; 1, 6 and 20 s; with and without what the phone still had
      inside the budget arriving after a phone-side blackout; three
      phases; H.264 and HEVC), and 0.03 → 0.01 ms end to end through a real
      ingest with the fake phone's own 8 s blackout
      (`tests/srt_outage_av.rs`, `#[ignore]`d, real time). Real frames keep
      their own release-clock PTS; the skip frames continue the grid of the
      last real frame and real video comes back at its keyframe's own time,
      the silence continues the audio timeline in its own cadence, so the
      phase of both is unchanged within one session.
    - OBS's own video steps: the first OBS run of the filler (2026-11-25)
      saw the SRT Media Source's offset move by whole video frames with
      the TS relation unchanged: −67 ms (2 frames) after the fake phone's
      blackout (`outage-fake`), −34 ms (1 frame) in `loss-jitter`, which
      has no fill at all (no frame lost or late, so the same TS bytes as a
      clean run), and none in `outage-8s` and `squeeze-400k`. libobs: the
      video tick sets `last_sys_timestamp` every tick (`async_tick`,
      `libobs/obs-source.c:1328-1345`), but `get_closest_frame`
      (`obs-source.c:4176-4191`) returns at once when the source's async
      queue is empty, so `last_frame_ts`, the source's video clock, does
      not advance by that tick (`ready_async_frame`,
      `obs-source.c:4087-4125`): every OBS video tick that finds no frame
      of the Media Source waiting moves its video one OBS frame later for
      good, while its audio keeps its place (appended by timestamp). The
      media thread delivers each frame when its PTS is due, so a frame
      that comes later than the next tick (decode or thread stall: the
      keyframe after the skip frames, CPU load) costs a frame. Not in the
      ingest's control through the TS; answered by the caller lead below
      (§15).
    - The lead margin (SWIRL-185 follow-up 2, 2026-11-25). A second
      caller recording the TS through the same disturbances saw the A/V
      offset unchanged (Larix through a 400 kbit/s squeeze: −4 / +3 / +1
      ms, audio PTS continuous), while the Media Source moved +8 → −45 →
      −50 ms, the fake phone −34 ms after ingress jitter without any loss
      and −67 ms after a blackout. Cause in `media-playback/media.c`:
      frame timestamps are `base_ts + frame_pts - start_ts + play_sys_ts -
      base_sys_ts`, a fixed PTS-to-clock mapping set when the first frames
      are decoded (`mp_media_reset`), and the media thread paces by PTS
      from there (`mp_media_sleep`, `mp_media_calc_next_ns`; a late read
      only blocks `mp_media_prepare_frames`, the mapping stays). So OBS
      wants every later frame no later than the first one's arrival +
      its PTS distance: a lead margin of zero. Any frame later than that
      phase (ingress jitter passed through, the 100–260 ms before a fill
      starts, a stall and burst) misses OBS video ticks, and each tick
      that finds no frame moves video one frame later for good (above).
    - *Caller lead* (`SWL_SRT_CALLER_LEAD_MS`, default 800, 0..=3000, 0 =
      off, the behaviour before): each caller's sender thread holds its
      stream from the entry point on (the keyframe start, entry point and
      audio start of SWIRL-185 unchanged, same bytes) for the lead, then
      sends it at 4× real time until it has caught up (a 400 ms lead after
      533 ms) and goes on live with no added delay. The receiver then
      holds the lead of stream ahead of its pacing clock, and later
      deliveries up to the lead late still come before they are due. Only
      the first lead of a connection is delayed; a caller handed over to a
      newer session keeps its sender thread, so it gets no second lead.
      Works the same for phone sessions, remuxed SRT input and passthrough
      (it is in the per-caller sender). Cost: the Media Source's latency
      grows by the lead (on top of the SRT latency), and a caller's picture
      starts the lead later. The held data is capped at the lead at
      20 Mbit/s (at least 512 KiB, 1 MB at 400 ms); a fuller hold goes out
      at once with a warning. Why 4× and not at once: libsrt's default
      `SRTO_MAXBW` is unlimited (1 Gbit/s), so a held stream sent at once
      leaves in about one ms; on loopback that lost a packet to the UDP
      receive buffer, and in-order delivery then held the rest back for
      ~100 ms. At 4× no burst is larger than the stream's own (a keyframe
      comes from the muxer at once anyway); a 1 MB burst at once (the cap)
      still arrived whole, no sender drops. One info line per caller when
      the lead has caught up ("caller lead sent, live from here": lead,
      peak bytes held, messages), the value in the "SRT output listening"
      line. Measured with a real caller (unit test
      `caller_lead_holds_then_bursts`, H.264 fixture in real time, libsrt
      play times): lead 400 → first message played 520 ms after it was
      queued (lead + 120 ms SRT latency), held frames at exactly 4×, steady
      lead margin 400.2 ms (min 400.2, max 400.3, 68 frames); lead 0 →
      0.1 ms (min −7.8). The TS is byte for byte the same with and without
      the lead. Not yet verified in OBS: that the Media Source offset now
      stays put through jitter, fills and a blackout (SWIRL-185 OBS
      check).
  - *Video outage close* (SWIRL-161; the default until SWIRL-185, now
    `SWL_SRT_VIDEO_OUTAGE=close`): when a session's video has been missing
    for 1.5 s of capture time while its audio goes on (camera taken by
    another app, encoder restart; `SWL_SRT_VIDEO_OUTAGE_MS`, 200..=10000),
    the session closes its SRT callers. They reconnect (OBS's Media Source
    after its reconnect delay) and wait at the keyframe gate, so they start
    clean at the first keyframe after the video is back; with a delta
    frame first, the session asks the phone for a keyframe.
    `SWL_SRT_VIDEO_OUTAGE=off` keeps the callers and sends the audio-only
    TS, as before. Plugin feeds and recordings keep everything; relayed SRT
    input sessions are covered below.
    Why: OBS's Media Source does not survive a hole in the video
    timestamps. Measured with the fake phone (`--video-gap`, `--mute`
    markers) and the test OBS on 2026-11-23, normal delay about 4 s on the
    1 s meter:

    | Video hole | Output | Delay in OBS afterwards |
    |---|---|---|
    | 1.0 s | audio-only TS (old) | about 4 s (harmless, as a camera flip) |
    | 2.0 s, 4 s | audio-only TS (old) | 15 s, then 23–25 s, growing |
    | 10 s | audio-only TS (old) | 26, 43, 59, 76 s over 2 minutes |
    | 10 s | nothing sent in the outage, callers kept | 13 s, then 21 s, growing |
    | 1, 2, 5, 10, 15 s | callers closed (now) | about 4 s every time |

    The ingest was clean in every run (per-caller queue 0, libsrt send
    buffer at most 6 ms, no drops), so the backlog is inside OBS: it stops
    playing when the video stops, logs "audio is lagging ... Restarting
    source audio" when it returns and from then on plays at about 0.65×.
    Sending nothing during the outage does not help, so the trigger is the
    jump in the video timestamps, and only a new SRT connection cures it.
    Cost: OBS shows nothing from 1.5 s into the outage until it has
    reconnected and the video is back (sound was back about 2 s after the
    video with a 2 s reconnect delay; OBS's default of 10 s makes short
    outages longer in OBS), and a 1 s stall after packet loss closes the
    callers too. The filler above replaced this as the default (SWIRL-185). Each
    caller's sender logs a stats line per second at debug level (target
    `ingest::srt_out::caller_stats`: queue depth, sent, dropped, libsrt
    send buffer). Repeat the measurement with
    `scripts/obs/video-gap-delay.sh`.
    On the S24 (2026-11-23, Docker ingest, test OBS, mute taps against
    the meter): Samsung camera app for 8 s gave a 10.4 s outage; the
    caller was closed 1.0 s into it, OBS was connected again 2 s later and
    the delay was the same before and 0.5, 1.7 and 3 minutes after (mute
    seen within 5 s, unmute within 3.9 s on the 1 s meter, no "audio is
    lagging" line). 10 flips (670–750 ms each) closed nobody.
    The same broken state is what crackles (SWIRL-162, 2026-11-23): with
    the old output and a 3 s video hole, a 440 Hz tone on the Media Source
    came back distorted for the rest of the run (residue 12 dB below the
    tone instead of 57–61 dB, heard on OBS's monitor), while the ingest's
    recording, the same SRT output decoded by ffmpeg and the plugin source
    stayed clean. With the close: 30 events with the fake phone (network
    outages of 1–10 s, video outages of 2–10 s, forced restarts) and three
    camera outages on the S24 were clean. A network outage (audio and
    video both gone) only makes OBS log one "audio is lagging" line and
    recovers. Check a recording with `scripts/av-sync/tone-check.py`.
    Relayed SRT input sessions get the same close (SWIRL-164). Before it
    they broke the Media Source too (SWIRL-163, 2026-11-23): ffmpeg as SRT
    sender with a 3 s video hole and audio going on left the tone
    distorted for the rest of the run (residue 15 dB below the tone, 56 dB
    before the hole; "audio is lagging (over by 1305.90 ms)"). On that
    path the hole is measured by arrival time: the video PID carries no
    payload for the threshold while another elementary stream of the
    program does (PSI, null packets and PCR-only packets count for
    neither). Callers that connect during the outage get nothing, also
    not through the keyframe gate's fallbacks, until the video is back;
    then the gate's rules apply, with the wait counted from that moment.
    Programs without video never trigger it. Same run with the close: the
    caller was closed 1.1 s into the hole, OBS was connected again when
    the video came back and the tone was clean (residue 57 dB below it).
    Not handled: a relayed stream with less than about one video frame
    per second while audio flows counts as an outage at the default
    (raise `SWL_SRT_VIDEO_OUTAGE_MS` or set `off`); a sender that never
    brings its video back keeps the callers waiting, as on the muxed
    path. Real sender apps were not tested.
    The threshold was 1 s at first (the runs above) and is 1.5 s since
    SWIRL-171, after measuring where the Media Source breaks (fake phone
    with a keyframe every 0.2 s, one hole per run, old output, 440 Hz
    tone; residue below the tone, about 57 dB when clean):

    | Video hole | Media Source afterwards |
    |---|---|
    | 1.03 s | clean |
    | 1.63 s | clean, one bad second (27 dB) about 3 s later |
    | 1.83 s | clean, one bad second (26 dB) about 4 s later |
    | 2.03 s | broken: 12 to 13 dB for the rest of the run |
    | 2.23 s | broken: 15 dB for the rest of the run |

    It breaks at about 2.0 s. This matters for packet loss: the app sends
    a keyframe every 2 s and the ingest gives a lost frame the 2 s latency
    budget, so one video frame lost for good while audio arrives leaves a
    video hole of 0 to 2 s (until the next periodic keyframe; the keyframe
    request comes too late to shorten it). At 1 s about half of those
    holes closed the callers, at 1.5 s about a quarter, with 0.5 s left to
    the breaking point. With the new default: a 1.4 s hole closed nobody
    and OBS was clean after; 1.83 s and 3.03 s holes closed the caller
    1.52 s in and OBS was clean after the reconnect. A full network outage
    (audio and video both gone) never triggers the close: the sender
    resumes at a keyframe (8 outages of 1 to 8 s, no close). How often a
    video frame is lost for good while audio gets through on cellular is
    not known. A keyframe every 1 s in the app would keep such holes near
    1 s, at the cost of bitrate; not decided.
    The old chain shows the same (SWIRL-166, 2026-11-23): the same sender
    and stream through the local ingest-media left the Media
    Source distorted after the hole (residue 15 dB below the tone, 57 dB
    before it). ingest-media relays unchanged and has no such close.
  - *Races:* the route table is one mutex, held only for map updates and
    lookups (never across an await or a libsrt call); wakes are sent after
    it is released. A caller accepted for the old session while its key
    moves is checked when the session attaches it: if the key is no longer
    the session's, the caller is handed on to the current session's queue
    instead. It is not closed there, because a libsrt caller does not see
    a close that comes within a few ms of its connect until its peer idle
    timeout (about 5 s).
- **Slow OBS callers never block the session.** TS packets go out in
  messages of up to 1316 bytes (one frame's packets per batch, so a
  keyframe starts a message). Each caller has a sender thread (libsrt
  calls block) with a bounded queue (4096 messages, about 4 s at
  10 Mbit/s). When it is full, the message is dropped and counted
  (`srt_messages_dropped`) and the caller waits for the next keyframe
  again, so it never decodes a broken GOP. Sends block at most 500 ms.
- Output keys are read at session start; a re-check that changes them
  does not re-route yet.
