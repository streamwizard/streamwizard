#### 5.3 continued: bitrate, recording, MPEG-TS

- **Bitrate control** (SWIRL-38, §4.7, `bitrate.rs`): each session has its
  own estimator and controller, fed with every authentic `DATA` packet (its
  arrival time, `seq`, `tx_counter`, `capture_ts`, frame and fragment
  fields, datagram size). The task sends a `FEEDBACK` with the video target
  every 100 ms and at once on a cut of 3 % or more; target 0 for the
  session's first second. The 100 ms timer is part of the task's wake-up
  deadline only once the session has a link to send on, so a session
  without a phone link does not wake for it. Ceiling: the lookup's
  `max_bitrate_kbps`, else `SWL_BITRATE_MAX_KBPS`. `SWL_BITRATE_CONTROL=0`
  turns it off.
- **Lost frames of unknown type** (SWIRL-97, `continuity.rs`): a frame
  number of which nothing arrived is reported lost without a type, and in
  a feed with audio and video it is usually audio. The session decides at
  the next released video frame (`frame_seq` is capture order, so a lost
  video frame lies between two released ones): if its capture time is at
  most 1.5 video frame intervals (median of the last 15) after the last
  video frame's, no video was lost, so nothing is skipped and the
  keyframe request is dropped (unless a real video loss since the last
  keyframe needs it). Otherwise, or while fewer than 3 intervals are
  measured (stream start), it counts as a video loss: delta frames are
  skipped until the next keyframe in the recording and the TS, and the
  keyframe request goes out, at most one video frame later than before.
  Typed video losses (lost or late) are handled at once, as before.
- **Recording** (`SWL_RECORD`, default **off** since SWIRL-134, `1` turns it
  on; next to the SRT output): per session
  `<SWL_OUTPUT_DIR>/<session_id>-<start UTC>/` with, per feed,
  `feed<N>.h264` or `feed<N>.hevc` (Annex B) and `feed<N>.aac` (ADTS built
  from the AudioSpecificConfig). Parameter sets from `VIDEO_CONFIG` are
  written before the first keyframe and before the first keyframe after
  they change, unless that keyframe carries them in-band. Nothing is
  written before the first keyframe, and after a lost or late video frame
  (or a lost frame of unknown type judged to be video, see above) delta
  frames are skipped until the next keyframe. Files are flushed every second and on session end; on shutdown
  the complete frames still in the jitter buffer are written too.
  - *Off the session task* (SWIRL-134, `recorder.rs`): each recording has
    its own writer thread behind a bounded queue (512 frames, about 6 s
    and 5 MB at 6 Mbit/s). The session only queues; it never waits for the
    disk. A full queue drops the frame from the recording only, counts it
    (`recording_frames_dropped`, `rec_dropped` in the session-end log) and
    warns once per session; a dropped video frame makes the recording skip
    deltas until the next keyframe, a dropped audio frame is filled with
    silence like any audio hole. The writer flushes every second; at the
    session end (shutdown included) the session waits up to 10 s for it
    to drain the queue and close the files (flush and `fsync`).
  - *Caps* (about 2.7 GB per stream hour at 6 Mbit/s):
    `SWL_RECORD_MAX_SESSION_MIB` (default 4096: about 1.5 h at 6 Mbit/s,
    enough for any test or debug stream, bounded for a 12 h IRL stream)
    and `SWL_RECORD_MAX_TOTAL_MIB` for the whole `SWL_OUTPUT_DIR` (default
    20480: five full sessions, about 7.5 stream hours, still small next to
    a typical node disk). The writer checks both before each frame (with
    4 KiB headroom for parameter sets, ADTS headers and silence). A frame
    that could pass the session cap stops that recording with one warning;
    the stream continues. Over the total cap the recording stops the same
    way (one warning that says how to free space: delete old recordings by
    hand, raise the cap, or turn clean-up on); the ingest deletes nothing
    by default (SWIRL-158). With `SWL_RECORD_CLEANUP=1` (default off) the
    oldest finished recordings are deleted first instead, down to 90 % of
    the cap: only directories directly in `SWL_OUTPUT_DIR` with this layout's name
    (`<16 hex>-<YYYYMMDDTHHMMSSZ>[-<n>]`), that are real directories (no
    symlinks followed), hold only `feed<N>.h264|hevc|aac` regular files
    and are not being written by this process. Anything else is never
    deleted but counts towards the total (scanned at start, and again
    before a recording is stopped or deleted at the cap, so recordings
    deleted by hand make room at once). If clean-up
    frees too little, the recording stops with one warning. The start log
    line says whether clean-up is on. One ingest per
    output directory.
  - *Write errors* stop that session's recording with one warning; the
    session goes on. Stops are counted in `recordings_stopped` and the
    session-end log (`rec_stopped`: `session_cap`, `total_cap`,
    `write_error`).
- **MPEG-TS** (SWIRL-20, `ts.rs`): released frames of feed 0 are muxed
  into one program (other feeds are not output yet): PAT, PMT `0x1000`,
  video `0x100` (stream type `0x1B` H.264 / `0x24` HEVC), audio `0x101`
  (`0x0F` AAC ADTS), PCR on the video PID. A small hand-written muxer, no
  dependency: the `mpeg2ts` crate's writer works on single TS packets, so
  PES splitting, stuffing and PCR placement would be ours anyway. The same
  file has a small demuxer the tests use to check the output.
  - Output starts at the first keyframe with known parameter sets; audio
    before it is skipped (an audio-only feed gives no output).
  - PCR = DTS − 0.7 s, never decreasing (ffmpeg's mpegts defaults). No
    B-frames (§4.4), so DTS = PTS and only the PTS is written. The timeline
    is per session and continuous, also across the 33-bit wrap of PTS and
    PCR 26 h 30 min after the first keyframe (a renewed session runs
    longer, SWIRL-140): the muxer works on unwrapped 64-bit ticks and takes
    them modulo 2^33 only when it writes them (SWIRL-187). PTS start at
    1.4 s at the first keyframe and follow one of two clocks
    (`SWL_SRT_TIMESTAMPS`):
  - **`release`** (default, SWIRL-145): the ingest's **release clock**,
    the scheduled release times of the playout clock that the plugin path
    presents on too. Why: OBS's Media Source plays PTS at the OBS clock's
    rate, so PTS on the phone's clock make it fall behind for good when
    the phone's clock is fast (0.07–0.36 s per hour at typical crystal
    tolerances, until a reconnect) and run dry when it is slow. Release
    times advance at the ingest's rate, because the playout clock follows
    the drift (§4.5).
    - *Video:* the muxer keeps a correction `corr` ≈ release time −
      `capture_ts`. The first value is taken as it is. After that it moves
      toward each new value by at most 1000 ppm of the capture time
      elapsed, so the playout clock's warm-up steps (first second) and
      budget changes come in as a small rate change, never as a jump. A
      20 ms warm-up step takes about 20 s to work in. Video PTS =
      `capture_ts + corr` and never decrease. Frames released together get
      the same `corr`.
    - *Audio* stays **sample-continuous**, because OBS keeps a
      sample-continuous audio timeline anyway (it replaces audio
      timestamps within 70 ms of the expected one, §11 "Tick rule"). An
      audio clock in the phone that runs fast or slow against the ingest
      would otherwise drift against the video in OBS by up to 70 ms and
      then jump back. Audio PTS = an anchor + the samples muxed since.
      Each real frame is held to its own release-clock time with whole AAC
      frames:
      - counter more than 0.75 frame ahead: the frame is left out
        (`audio_drift_dropped`), or one silent frame fewer goes into a
        hole;
      - more than 0.75 frame behind: silent frames go in before it
        (`audio_drift_inserted`).
      - More than 2 s off, after an unfilled hole or on a new audio
        config, the counter starts again at the frame's release-clock time
        (`audio_resyncs`).

      So audio stays within ±16 ms (0.75 frame at 48 kHz) of the video,
      whatever the phone's capture and audio clocks do. The cost: one
      21 ms skip or silent frame per 21 ms of drift, about every 213 s at
      100 ppm and every ~10 min at the S24's 37 ppm. Configs without a
      silent frame (not AAC-LC 1–2 ch) get the release-clock time per
      frame instead (logged once). The counters are in `ServerStats`, the
      session-end log (`ts_audio_drift_dropped`, `_inserted`,
      `ts_audio_resyncs`) and the trace stats.
    - *Measured* (unit tests, 2 h of simulated time at ±100 ppm with
      ±20 ms warm-up steps): video PTS against release time slope 0.000
      ppm, back on the release times within 11 µs. A/V at most 16 ms, 34
      frames dropped (+100 ppm) or inserted (−100 ppm), PCR rules held.
      With 0 ppm: no drops or inserts, A/V within one tick.
      - Real sockets (`tests/srt_release_clock.rs`): fake phone at
        +100 ppm (`clock_ppm`, `--clock-ppm`), an SRT caller on loopback,
        60 s. The PTS against arrival slope was +0.5 to +5.6 ppm and the
        delay stayed at 290 ms. In `capture` mode it was +97 to +102 ppm,
        and the delay fell 4.5 ms in 60 s.
      - The 2 h run of the same test (`long_run_summary`, 2026-11-24)
        streamed the whole 7200 s: 33 audio frames dropped (34
        expected), 0 inserted, 0 resyncs. Its summary was lost: the final
        check did not allow for the 27 frames the ingest lost under load
        (fixed since).
    - *Run in OBS* (2026-11-24, `scripts/obs/srt-clock-drift.sh`):
      fake phone at +100 ppm with the 160 s sync fixture, ingest in WSL,
      the test OBS's Media Source on the SRT output, 3-min recordings. The
      delay is each flash's time in OBS minus the time the fake phone sent
      it, compared between the recordings:

      | Mode | Run | Delay change | A/V (beep − flash) |
      |---|---|---|---|
      | `capture` | 22 min | +156 ms (+118 ppm) | −62.1 ms, stdev 0.1, flat |
      | `release` | 2 h (recordings at 1, 60, 120 min) | +22.7 ms, then +4.7 ms (+0.7 ppm over 7140 s) | means −38, −43, −52 ms; range −58..−21 ms |

      - The extra ~18 ppm in `capture` and the ±20 ms wander in `release`
        are the WSL clock against OBS's Windows clock (chrony on the PHC,
        a few ppm). Over the 2 h no delay grew; with capture times it
        would have been about +0.84 s.
      - A/V in `release` moves in steps but does not drift. The flash
        interval is 999.9 ms of the ingest clock, so a flash moves one OBS
        render tick (33 ms) about every 5.5 min, the same frame
        quantization a camera off 30 fps has (the S24's 30.014 fps, §11
        "Tick rule"). The audio drift correction steps 21 ms about every
        3.5 min. In `capture` both were hidden: OBS played the phone's
        clock at its own rate, so the content rate was exactly 30 fps
        there, and the delay grew instead.
      - The absolute A/V level differs per OBS start (−47 and −62 ms in
        two `capture` runs), so the levels of different runs cannot be
        compared to the ms.
      - Ingest during the 2 h: 0 frames lost, 36 audio frames dropped by
        the drift correction, 0 inserted, 0 resyncs.
    - The video outage close (SWIRL-161) still measures capture time.
      Neither the keyframe gate, recordings nor relayed SRT input
      (passthrough) are affected.
  - **`capture`** (the behaviour before): PTS = `capture_ts` relative to
    the first keyframe, so A/V sync is exactly the phone's capture
    timestamps and the phone's clock rate reaches the player. Kept for
    comparisons and as a fallback. The shared integration-test ingest
    uses it, because its phones run at 10× speed and the tests check
    capture-exact PTS.
  - Video PES: one access unit with an access unit delimiter in front
    (unless it has one), and before every keyframe the latest
    `VIDEO_CONFIG` parameter sets (unless in-band), so every keyframe is a
    clean entry point. Keyframes set `random_access_indicator`. Audio PES:
    one ADTS frame (header from the AudioSpecificConfig).
  - PAT/PMT before every keyframe, at least every 100 ms of media time and
    when the PMT changes (version bump). PCR at most 40 ms apart: in every
    video PES and, when needed, in a PCR-only packet before an audio PES.
  - After a lost or late video frame, delta frames are skipped until the
    next keyframe, as in the recording; in `fill` mode skip frames (the
    last picture) fill that hole from 100 ms on (SWIRL-185, "Video outage
    filler" below).
- **Audio holes** (SWIRL-97, `silence.rs`): a missing audio frame (lost or
  late in the jitter buffer, never sent, or skipped) would leave a hole of
  one AAC frame, and players that close small holes (OBS) then play audio
  early until they resync. The TS output and the recorded `.aac` fill holes
  with silent AAC-LC frames (constant 4-byte mono / 6-byte stereo raw
  access units, `max_sfb` 0, verified with ffmpeg to decode to 1024 zero
  samples per channel). Detection uses capture timestamps, not the
  receiver's `Lost`/`Late` events, which can't say whether a frame number
  of which nothing arrived was audio: when the next audio frame is at least
  1.5 frame durations after the last one, the delta rounded to whole frames
  minus one is filled, one frame duration apart from the last frame, and
  goes out with the next frame. Smaller irregularities are left alone (the
  phone's timestamps are sample-continuous). Holes over **2 s** are not
  filled (an outage, §6), nor are configs other than AAC-LC with 1–2
  channels (logged once). Counted as `audio_silence_frames` (TS) and
  `recording_audio_silence_frames` and in the session-end log. The plugin
  feed of a phone session fills holes the same way since SWIRL-183
  (`plugin_audio_silence_frames`, §5.3 "Audio stamps"). Known limit:
  silence for an audio-only hole longer than the PCR delay (0.7 s) while
  video keeps flowing goes out behind the PCR.
