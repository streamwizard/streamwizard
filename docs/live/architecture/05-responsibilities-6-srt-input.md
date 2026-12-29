#### 5.3 continued: SRT input from senders

- **SRT input** (SWIRL-87, `srt_in.rs`, `ts_gate.rs`; ingest-media's
  behaviour and the differences in §5.4). Existing SRT senders (IRL Pro,
  Moblin, Larix, OBS, BELABOX through `srtla_rec`) stream to the Rust
  ingest; OBS pulls them from the SRT output (§5.2) by output key, as
  before.

  | Setting | Default | |
  |---|---|---|
  | `SWL_SRT_INPUT` | unset (off) | listener for SRT senders, protocol `srt` (ingest-media: UDP 8888). Public by design, like the phone listener: every sender is authorized by stream key |
  | `SWL_SRTLA_INPUT` | unset (off) | listener fed by `srtla_rec` over local UDP, protocol `srtla` (ingest-media: 8889, on the Docker network only); rollback only since SWIRL-473 (the built-in front `SWL_SRTLA_LISTEN` replaced srtla_rec) |
  | `SWL_SRTLA_LISTEN` | unset (off) | public UDP address of the built-in SRTLA front (SWIRL-469), `0.0.0.0:5000` in both compose files since SWIRL-473: bonded senders register their links here; the front reorders and feeds an internal SRT listener on 127.0.0.1 (protocol `srtla`) |
  | `SWL_SRTLA_REORDER` | `1` | the front's reorder buffer; the internal listener then runs with `SRTO_LOSSMAXTTL` 0. `0` forwards in arrival order, and the internal listener takes `SWL_SRTLA_LOSSMAXTTL` |
  | `SWL_SRT_INGRESS_LATENCY_MS` | `4000` | SRT receive latency of both, 20..=20000 (ingest-media's `INGEST_SRT_INGRESS_LATENCY_MS`, legacy `INGEST_SRT_LATENCY_MS`); the larger of both sides wins. The delay map (§6.2) recommends revisiting it: the end-to-end delay follows it one to one |
  | `SWL_SRT_LOSSMAXTTL` / `SWL_SRTLA_LOSSMAXTTL` | `0` / `40` | `SRTO_LOSSMAXTTL` (maximum reorder tolerance) per listener, 0..=1000 packets. Plain SRT 0 as ingest-media; the SRTLA value applies behind `srtla_rec` and to the front with `SWL_SRTLA_REORDER=0` (with reorder on the front's listener uses 0): 40 as the srtla README asks (SWIRL-154, SWIRL-193; ingest-media never set it), `0` turns it off, empty means the default. libsrt 1.5.3 holds a gap's immediate loss report until that many more packets arrived (a connection starts at the maximum, lowers it by one after 50 in-order packets and raises it again on an out-of-order original); the periodic NAK report is not held back (below) |
  | `SWL_SRT_INPUT_MAX_SESSIONS` | `64` | SRT input sessions at most, both listeners, authorizations in flight included |
  | `SWL_SRT_INPUT_MAX_PENDING` | `16` | senders waiting for their authorize at most |
  | `SWL_SRT_INPUT_MAX_PENDING_PER_SOURCE` | `4` | of those, from one source at most (IPv4 address, IPv6 /64; SWIRL-508, *Pending cap per source* below); more → 1402, counter `srt_in_rejected_pending_source`. Above `SWL_SRT_INPUT_MAX_PENDING` it has no effect |
  | `SWL_SRT_INPUT_MAX_PER_ACCOUNT` | `2` | authorized sessions of one account at most, both listeners (SWIRL-456); one more is closed after its authorize and its ingest session ended. 2 allows one abrupt reconnect while the old socket times out; an SRTLA sender is one session |
  | `SWL_SRT_KEYFRAME_GATE` | `1` | OBS callers of these sessions start at a keyframe (below); `0`: from the next message, as ingest-media |
  | `SWL_SRT_PLUGIN_FEED` | `1` | each session is also a plugin feed under its output keys (SWIRL-165, below), when the plugin listener is on; `0`: SRT output only |
  | `SWL_SRT_PLUGIN_HOLD_MS` | `100` | 0..=2000: margin of a session's release scheduler (its plugin feed and its remuxed SRT output): release at PTS + largest arrival − PTS of the start window (at least 1 s, until that delay is stable, at most SRT latency + 3 s) + this; the offset then slews and steps (below) |
  | `SWL_SRT_RELAY` | `remux` | SWIRL-186: `remux`: the SRT output is muxed from the demuxed, released frames (*Remuxed SRT output* below); `passthrough`: the sender's TS unchanged (before) |

  Not from the environment: peer idle timeout 5 s (libsrt's default, which
  ends a silent sender as in ingest-media), the gate's wait bound 3 s, the
  refused-key budget per address (burst 20, 1/s).

  *Control plane* (SWIRL-413, SWIRL-421): one path, no ingest-control
  (its `SWL_INGEST_CONTROL_*` settings and `/internal/*` calls are gone).
  Every session, SRT inputs and phone sessions alike,
  goes to rest-api through the node's `SessionClient` (`SWL_REST_API_URL`,
  `SWL_NODE_API_KEY`): open `POST /api/ingest-nodes/sessions` (SRT: stream
  key; phone: `protocol: "swl"` and the wire id; 201; 403 and 429 are a
  wrong key: refused and charged to the source's budget), end
  `POST /api/ingest-nodes/sessions/:id/end`, and stats rows (the
  `ingest_session_stats` columns) batched per node to
  `POST /api/ingest-nodes/session-stats` every 30 s (at most 5000 rows a
  batch, oldest dropped; a failed batch is dropped; the last batch goes out
  at shutdown; rest-api keeps rows that land after the end). The 1 s
  samples also go to ws-server as `ingest_stats` frames on the node's
  `role=ingest-node` socket, dialed with a 60 s token from
  `POST /api/ingest-nodes/me/ws-token` (auto switcher and live status card;
  §5.4 has the frame and the backoff), and ws-server writes the
  `ingest_stream` InfluxDB points from them. Once per start the node also
  reports its build's version (`PATCH /api/ingest-nodes/me`). Timeouts
  are the `SessionClient`'s (5 s, connect 3 s).
  - *Reorder tolerance behind `srtla_rec`* (SWIRL-193): a bonded sender's
    links reorder its packets; with `SRTO_LOSSMAXTTL` 0 every overtaken
    packet is reported lost at once and retransmitted on the uplink. 40
    holds back that immediate report, but libsrt's periodic NAK report
    (`SRTO_NAKREPORT`, on in live mode, every max((SRTT + 4·RTTVar)/2,
    20 ms)) still lists every open gap, those inside the tolerance too. In
    the in-process test (`srt_input.rs`, a relay alternating packets over
    a 20 ms and an 80 ms link, 400 packets/s, 2000 packets, 5 runs): loss
    reports 943–949 with 0 against 262–286 with 40, retransmitted packets
    1339–1387 against 1201–1211; with the periodic report off as well
    (one experiment, not in the code) 1364 against 16. Upstream
    libsrt, which we link, always sends the periodic report. Not fixed in this chain (decided 2026-11-25); the
    notes for our own receiver are in §15.
  - *Listener:* live mode, payload 1316, too-late drop on, the latency and
    `SRTO_LOSSMAXTTL` above, read back from libsrt and logged at start
    (`SRT input listening`). Accepts are non-blocking after the epoll wake
    (a caller gone again before `srt_accept` used to block the accepting
    thread, which also hung the SRT output's shutdown; fixed in `crates/srt`
    for both).
  - *Handshake* (libsrt's listen callback, cheap checks only): no stream
    key in the `streamid` → reject 1400; at the session cap or the cap of
    authorizations in flight → 1402; a source address with too many
    refused keys (plain SRT only: behind `srtla_rec` every sender has its
    address) → 1402; a source with too many authorizations in flight
    (below) → 1402. Everything else becomes a socket.
  - *Pending cap per source* (SWIRL-507, SWIRL-508,
    `srt_in/pending_source.rs`): at most 4
    authorizations in flight per source key (IPv4 address, IPv6 /64, as
    the refused-key budget), setting
    `SWL_SRT_INPUT_MAX_PENDING_PER_SOURCE` (default 4). The source is the
    address the refused-key budget counts: the plain SRT peer, or behind
    the built-in SRTLA front the group's REG1 creator. The slot is taken in the handshake (over
    the cap → 1402, counter `srt_in_rejected_pending_source`) and given
    back when the authorize answers or the socket goes, which also closes
    the race between the handshake check and the accept. A slot whose
    socket libsrt drops after the handshake (no accept, for example a
    wrong passphrase) comes back after 10 s. 4, not 2: users
    behind carrier NAT share one address (SWIRL-409). Rejected: charging
    timeouts to the refused-key budget (slows real users when rest-api is
    slow), a cache of refused keys, authorizing
    inside the listen callback (blocks every handshake).
  - *Places of the SRTLA front* (SWIRL-469, SW-806, `crates/srtla`
    `registry/register.rs`): at most 128 groups, 96 of them not authorized
    yet, 2 of those per source. When it is full, a new sender takes the
    place of a group that has registered but not sent an SRT packet yet:
    the oldest one of the source that holds most of them (counter
    `srtla_pending_replaced`). A group whose SRT handshake is on its way is
    never replaced. A group without an SRT packet goes after 15 s; the
    longest wait seen in a real sender is 6 s.
  - *Authorize:* one thread per sender; the stream key (the `streamid`, or
    `r=` of `#!::r=<key>,...`) goes into rest-api's open (above) with
    `{protocol, stream_key, remote_ip}`; `remote_ip` is the SRT peer
    (`srtla_rec`'s address behind SRTLA). Any error closes the sender:
    refused (400, 401, 403, bad answer; a 403 or 429 charges the source's
    budget: rest-api answers 429 only to a key it does not know, once it
    saw too many of those from the node, SW-806)
    or rest-api does not answer: it is unreachable, slow (the session
    client's 5 s) or failing, or a proxy answers in its place. That fails
    closed for a new sender. A running session goes on: its 60 s re-check
    ends it only on rest-api's own `revoked`.
  - *Reconnects during a rest-api outage* (SW-829, `srt_in/approvals.rs`):
    a sender that rest-api approved a short time ago gets in when rest-api
    does not answer (counter `srt_in_remembered`). The ingest remembers per
    stream key (SHA-256, never the key) the account, the output keys and
    the passphrase of rest-api's last yes: an open, or a re-check. In
    memory only, 4,096 keys at most, gone when the ingest restarts.
    **The window:** 10 minutes after that yes, or after the last re-check
    without an answer while a stream ran on the key; never more than 2
    hours after the yes. A refusal (an open, a passphrase lookup, a
    re-check's `revoked`) ends it at once. Turning a key off
    takes effect with rest-api's next answer, or when the window ends. The
    ingest asks for the open again (1 s doubling to 30 s,
    `srt_in/late_open.rs`); a refusal then ends the stream, a yes is
    followed by a re-check at once. Until that yes the stream has no
    `ingest_sessions` row: no stats, no live status, and the auto switcher
    does not see it. OBS gets it as usual.
  - *Passphrase* (SWIRL-502): optional per stream key
    (`ingest_stream_keys.srt_passphrase`, 10–79 printable ASCII, libsrt's
    limit; set in the web app: generated 32 characters, or own with at
    least 16). Use a long random passphrase. It encrypts the payload, not the
    stream id; with a passphrase set, the key alone does not publish. The listen callback sets `SRTO_PASSPHRASE` on the
    new socket from a cache (SHA-256 of the key → passphrase or none,
    capped, oldest out); libsrt's `SRTO_ENFORCEDENCRYPTION` (default on)
    then refuses a wrong passphrase (`SRT_REJ_BADSECRET`) and any mismatch
    of passphrase / none (`SRT_REJ_UNSECURE`). A cache miss never blocks:
    the handshake goes on without a passphrase (a key without one behaves
    exactly as before) and a background lookup
    (`POST /api/ingest-nodes/srt-passphrase {stream_key}`, de-duplicated,
    capped in flight; a 403 or 429 charges the source's refused-key budget)
    fills the cache, so an encoder with a passphrase is refused once and
    gets in on its retry. An entry older than 60 s is still used and
    refreshed in the background. The passphrase each handshake used is
    kept per socket id (pruned after ~30 s) and compared with the open's
    `srt_passphrase`: any difference closes the sender before it publishes
    (`srt_in_rejected_passphrase`). The 60 s re-check compares again, so a
    passphrase turned on, off or changed ends a running session as
    `revoked`. Works the same through the SRTLA front and `srtla_rec`
    (both forward SRT packets unchanged). Senders: Larix and IRL Pro have
    a passphrase field, OBS takes `&passphrase=` in the URL, Moblin puts it
    in the URL; upstream BELABOX belacoder unclear (a fork adds `-p`).
    Never logged; `SecretString` in the ingest. The SRT output (to OBS)
    stays plain on loopback or a private network.
  - *Relay:* the same thread reads the sender's messages (1316 B). Under
    the authorized `output_keys` in the SRT output's route table: route
    stacks with newest-wins (SWIRL-129), per-caller queues, 500 ms send
    timeout and slow-caller drops are the ones of our own sessions. With
    `SWL_SRT_RELAY=passthrough` it hands each message unchanged to
    `SessionOutput::passthrough`; callers that arrive while it waits get
    the next message. With `remux` (default since SWIRL-186) the release
    thread below muxes the output and serves its callers (*Remuxed SRT
    output*). No output keys or no SRT output: authorized and reported,
    relayed to nobody (as ingest-media).
  - *Plugin feed* (SWIRL-165, `ts_demux.rs`, `srt_feed.rs`): after a
    passthrough output (which gets the message first, unchanged) the same
    bytes go through a streaming TS demuxer into protocol frames under the
    §4.4 payload rules, handed to a `PluginFeed` registered with the
    session's output keys (and, since SWIRL-186, to the remuxed SRT
    output: the release thread runs when the session has either) (keyframe-request timeout from the SRT latency;
    newest wins as for the SRT output; offline at the session end). First
    program; H.264/HEVC video, one Annex B access unit per PES, keyframes
    from the NAL types, `VIDEO_CONFIG` (in-band parameter sets, else the
    last ones) and `AUDIO_CONFIG` before each; AAC ADTS audio stripped to
    raw access units (other audio types: no audio, logged once); audio
    before the first keyframe's PTS skipped. Loss on the video PID
    (continuity counter, transport error, broken or oversized PES, 3+ SRT
    messages missing from `pktseq`) is a video gap until the next keyframe.
    PTS unwrapped; a jump over 5 s or the PCR PID's discontinuity indicator
    re-anchors. A video PES is completed when a message without video
    arrives 100 ms after the last video packet (arrival times, so a stall
    of a thread cannot cut a PES), and at the sender's end: the frame
    before a video hole does not wait for its end. SWIRL-335 (a sender's
    close in the middle of a PES wrote a cut frame): SRT messages missing
    since its last packet make it a gap; at the sender's end it is whole
    only if a payload packet on another PID than video and null came after
    it (CBR muxers pad inside a PES run), else dropped without a gap.
    *Release scheduler* (`srt_feed.rs`). Frames must reach the plugin at
    a constant arrival − `capture_ts`: its playout releases each frame a
    fixed budget (300 ms) after the earliest one, and a sender's TS
    spreads more (ffmpeg: a 0.5 s start burst and audio PES of up to ~16
    AAC frames, audio up to ~330 ms behind video relative to the PTS; with
    frames handed over as demuxed, 157 of 442 arrived). So the relay only
    copies each message into a bounded channel (`try_send`; full: dropped
    for the feed, counted, seen as lost input) and a release thread per
    session demuxes, queues and releases each frame at `PTS + offset`
    (sleeping on the channel until the next release; measured jitter
    ≤ 0.5 ms on loopback). `d = arrival − PTS`. A start window from the first keyframe releases
    nothing until `d` is stable: at least 1 s of arrival time and 1 s
    since `max(d)` last grew by more than hold/2, at most the SRT latency +
    3 s (logged). With a 4 s SRT latency ffmpeg's `d` grows by 3.2 s over
    4 s (the sender works off its start-up backlog within the latency); a
    fixed 1 s window made every frame late (real run 2026-11-24: 6125 of
    6125). Measured after the fix (20 s, ffmpeg `-re`): latency 4000 ms:
    start 5.4 s, spread 3.7 s, 0 late; 120 ms: start 1.1 s, spread 0.6 s,
    0 late. Then
    `offset = max(d) + hold` (`SWL_SRT_PLUGIN_HOLD_MS`, 100 ms), and frames
    of the window already due are skipped (released late they would set
    the plugin's one-offset presentation clock late for good; its start
    gate waits for the next keyframe). With ffmpeg: start spread 563 ms,
    0 late frames, also with hold 0 on loopback (100 ms stays as the
    margin for later variation of the sender's muxing). Steady state (the
    plugin's clock is one fixed offset): a frame with `d > offset` is late,
    released at once and counted (`srt_in_plugin_late_frames`), never
    dropped; `d` within hold/2 of the offset, and late by at most 50 ms,
    raises the target to `d + hold`; a 10 s window without late frames
    whose largest `d` + hold stayed more than hold/2 below the offset lowers
    it to that + hold. The offset moves at most 1 ms/s (1000 ppm), so
    release times stay monotonic. Clock drift is followed this way.
    *Steps* (SWIRL-186): before, very late frames raised the target too,
    so the offset followed congestion as if it were drift. Unit test (2 s
    standing queue for 2 min, built up and drained at 0.5 s/s, 30 fps +
    48 kHz): every one of the queue's 9787 frames was late and the offset
    went on slewing up at ~0.93 ms/s for 35 min after the queue had
    drained (+2 s at ~2200 s), then down the same way: back at its start
    value after ~4400 s; and the lowering rule (only from 2 × hold below,
    and only once the offset had reached a raised target) let the offset
    stay up to 2 × hold too high for good (the audit saw `hold` grow
    100 → 265 ms in 60 min with Larix, and the plugin latency of an IRL
    Pro stream 4404 → 5038 ms in 30 min). Now very late frames (late by
    more than 50 ms) do not raise the target; when they keep coming (none
    missing for 0.5 s) for 1 s, the offset steps up to their largest `d` +
    hold (a standing queue, the sender's timestamps jumping back); when
    every frame waits more than hold + 250 ms for 2 s (longer than an
    audio PES interval: only a PES's first frame has the largest `d`), or
    more than hold + 1 s for 0.5 s, it steps down to their largest `d` +
    hold (the queue drained, the timestamps jumped forward), and what is
    then already due is left out (a catch-up, `release_step_skipped`) with
    a video gap before the rest. Same test now: 239 late frames, all while
    the queue built up (4 steps up, offset +2.0 s at 28 s, flat through
    the queue), back to the start value 2 s after it drained (2 steps
    down, 135 frames left out). A sudden extra 300 ms: 30 late frames, one
    step; 120 ms: slewed as before. Timestamp jumps of ±3 s (under the
    demuxer's 5 s discontinuity): one step of 3.000 s. Clock drift of
    ±200 and ±300 ppm for 30 min: no step, no late frame, followed by
    slew. Release times stay monotonic through steps (late frames go out
    at once with their release time, as before); the plugin sees a pause
    at a step up, a skip in content at a step down, and its audio
    timeline restarts. Log lines "SRT input: frames kept arriving late
    ...; the release offset steps up" and "... early ...; the release
    offset steps down, what is due is left out". Frames go out in PTS order (configs
    before the keyframe of the same PTS); a video gap is a barrier.
    Discontinuity: what is queued goes out at once, a gap, a new start
    window; the plugin's `capture_ts` is the release time on the ingest
    clock, so it sees a pause, not a step (its "clock jump" re-anchor is
    for steps over 1 s). Queue bound 10 s of PTS, 4096 frames, 32 MiB
    (overflow: dropped, a gap, `srt_in_plugin_overflow`). At the session
    end the queue is released on schedule (at most the SRT latency + 3 s;
    at once on shutdown), then the feed goes offline.
    *Stamps:* the plugin's `capture_ts` is the stamp handed to the
    `PluginFeed`. Video: the slewed release time. Audio: sample-continuous
    as in §5.2 `release` (`silence::AudioTimeline`): an anchor (the first
    audio frame's release time after a start, a new start window, a video
    gap or a new audio config) plus 1024 samples per frame, each real
    frame held to its own release time with whole AAC frames: more than
    0.75 frame ahead left out (`srt_in_plugin_audio_drift_dropped`), more
    than 0.75 frame behind silent frames inserted before it
    (`srt_in_plugin_audio_drift_inserted`; a lost audio frame lands here
    too), more than 2 s off re-anchored (`srt_in_plugin_audio_resyncs`);
    no silent frame for the config (not AAC-LC 1–2 ch): each frame's own
    release time, logged once. Why: OBS replaces audio timestamps within
    70 ms of the expected one, so it keeps audio sample-continuous while
    video follows the slew; with audio on the release time frame by frame
    a +54 ms slew in 120 s put the plugin's audio 66 ms behind its video
    (real OBS, 2026-11-24; the SRT Media Source stayed at +13 ms), and at
    70 ms OBS would re-anchor with a jump. Now A/V stays within ±0.75
    frame (16 ms at 48 kHz). The wall-clock release and its jitter
    accounting stay on the scheduled time; an audio frame's PTS and
    capture time move with its stamp, so the connection's `CLOCK_MAP`
    (original − re-stamped `capture_ts`, original − capture time) stays
    the video's instead of changing on every frame.
    The capture time for `CLOCK_MAP` is the sender's origin time
    (`srctime` − latency) mapped linearly from the PTS with the smallest
    origin − PTS of the last 10 to 20 s, on the ingest clock through one
    `srt_time_now()`/`Instant` sample per session (independent of the
    release). Keyframe requests from plugins are counted only
    (`srt_in_plugin_keyframe_requests`). *B-frames* (SWIRL-174): the
    demuxer gives video `capture_ts` = DTS and `pts_offset` = PTS − DTS
    (§4.4; configs at the keyframe's DTS, audio-before-the-keyframe by its
    PTS; a PTS before the DTS or over 1 s after it is a broken access unit,
    a gap). The scheduler releases by `capture_ts`, so video goes in decode
    order at DTS + offset and is presented at PTS + offset, on the audio's
    timeline (audio is released at its PTS + offset): A/V unchanged. The
    start window's delay is arrival − DTS for video. The plugin connection
    sends the `pts_offset` only to a plugin whose set has `CAP_PTS_OFFSET`;
    an older plugin gets the same frames on decode-time stamps (they all
    arrive and decode, but it stutters on them: below). `CLOCK_MAP`
    stays one shift of the time axis (DTS and its release move together),
    so the plugin applies it to the presentation time; its capture times
    come from DTS samples (`srctime` − latency − DTS), which only changes
    which frames set the windowed minimum. Logged once per session. The
    SRT output carries them in passthrough. Tests
    (`tests/srt_plugin/ffmpeg_sender.rs`): ffmpeg `-c copy` of libx264
    with 2 B-frames and with x264's veryfast defaults (3 B-frames,
    B-pyramid: OBS's x264 defaults), every frame at the plugin in decode
    order with the source's offsets and spacing, none lost; an older
    plugin's set gets no offset.
    *Measured in OBS* (2026-11-24, `windows-av-sync-test.sh --srt-sender`:
    ffmpeg `-re -c copy` of the coded sync video, 1080p30 H.264 without
    B-frames + AAC 48 kHz, SRT latency 4000 ms, WSL ingest, the portable
    test OBS with the plugin source and an SRT Media Source (latency
    300 ms) side by side, 120 s each; A/V = audio − video, + = audio late):

    | Run | Plugin A/V mean / stdev | Media Source A/V mean / stdev | Ingest |
    |---|---|---|---|
    | No hole | −0.16 / 0.07 ms | −15.5 / 5.0 ms | 0 late, no slew |
    | 10 s video hole at 40 s | −0.16 / 0.08 ms | −30.0 / 3.9 ms | 0 late, no slew |
    | Two 400 ms sender stalls (`SIGSTOP`) | −2.5 / 8.4 ms (−24…+10) | −40.8 / 24.7 ms (−66…+1) | 7 late, slew +65 ms, 3 silent frames inserted |
    | Before the audio stamps, slew +54 ms | −26.5 / 26.9 ms (0…−66) | +13.5 / 7.7 ms | 0 late |

    Delay: the plugin logs 4.83–4.86 s capture-to-tick (SRT latency 4 s +
    start spread); it shows the picture **+634 ms after the Media Source**
    (median, 53 pairs, stdev 32 ms). Most of that is `max(d)` of the start
    window: ffmpeg's audio PES of up to ~16 AAC frames (~330 ms) plus the
    hold (100 ms) and the plugin's 80 ms margin. Video hole: the plugin
    froze 10.9 s and its audio went on throughout; the Media Source froze
    10.0 s, its audio stopped for 10.1 s, and it froze another 1.8 s (with
    1.9 s of silence) right after. Release jitter ≤ 0.83 ms. Harness
    lessons: the sender clip is Matroska, not TS (ffmpeg's TS demuxer
    hands out a PES only when the next one on its PID starts, so the last
    frame before a hole left 10 s late, a 9.5 s PTS step back), and the
    sender uses `-max_interleave_delta 100 ms` (the 10 s default held the
    hole's audio back and sent it in a burst: 419 late frames, audio silent
    in both paths). Real app (2026-11-26, Larix on a Samsung S21 over
    Wi-Fi filming the sync video, SRT latency 4000 ms, remuxed output):
    3 min plugin A/V +9.8 ms mean (SD 19.9), SRT Media Source +24.4 ms;
    12 min plugin −0.3 ms (SD 31.5, per-minute means −22…+31 ms), Media
    Source −30.9 ms; no freezes, plugin latency flat at 4.56–4.66 s,
    slack 58–78 ms, 0 early or late pictures. Single pairs 130–430 ms off
    came at the same moments in both paths (camera or flash detection,
    not the feed). Larix's maxbw left blank ("relative to input rate")
    did not ramp the delay on the S21, unlike the S24 on 2026-11-24. The
    Larix ramp rebuilt as a network delay on the SRT input (4.5 ms/s for
    110 s, then 0, 12 min, ffmpeg sender) no longer raises the plugin's
    slack: the scheduler steps up once (SWIRL-186) and holds; plugin A/V
    −0.3 ms (SD 11.9), no freezes, slack 32–78 ms.
  - *Remuxed SRT output* (SWIRL-186, `SWL_SRT_RELAY=remux`, the default;
    `srt_feed.rs`, `srt_in.rs`, `srt_out.rs`). Why: the AV sync audit of
    2026-11-24 (IRL Pro on a Samsung S21 → SRT input → SRT output → OBS
    Media Source; uplink squeezed to 400 kbit/s for 30 s, 2 min and 5 min;
    SRT latency 4000 ms, too-late drop on) found the relayed bytes break
    OBS after a bad connection: A/V −55 ms before, −208 ms (audio early,
    steady) after the 30 s squeeze, 65 % of the test beeps found and 10 %
    usable after the 2 min one, broken audio for all of the 11 clean
    minutes after the 5 min one. OBS pushed the source's audio buffering
    to its 960 ms maximum at the first squeeze (it never lowers it),
    logged "audio is lagging … Restarting source audio" 13+ times and
    hundreds of audio timestamp jumps, and the source kept reconnecting.
    Under loss the SRT receiver drops too-late messages, so TS packets go
    missing in the middle of PES packets, and the sender's timestamps have
    holes. The plugin feed of the same stream (demuxed, released on a
    schedule, audio sample-continuous) recovered each time to within
    15–25 ms. So relayed streams now get the protection of phone sessions'
    output:
    - *One set of frames:* the session's release thread (the plugin feed's,
      above) owns the session's `SessionOutput`, a `TsMuxer` on the
      release clock as for a phone session, its route registration and its
      callers. Every released frame goes to the plugin feed and to the
      muxer with its release time (µs on the thread's clock, which is the
      output's session clock). So the output's timestamps follow the
      release clock: video PTS = PTS + the slewed offset (the muxer's
      correction follows the scheduler's offset, which moves at the same
      1000 ppm), audio sample-continuous and held within 0.75 frame of it
      (§5.2 `release`; `SWL_SRT_TIMESTAMPS` does not apply), silent AAC
      frames in holes (by capture time up to 2 s, and by release time),
      skip frames from 100 ms without video until a real keyframe, the
      timer fill (silence and skip frames after 250 ms without anything
      released), PAT/PMT and PCR as for phone sessions, new callers at a
      keyframe with audio from 100 ms after it, one muxer state for the
      whole session (SWIRL-185).
    - *Late:* a frame released more than 50 ms after its release time is
      left out of the muxed output (`remux_late_dropped`; a video gap for
      video, audio is filled): its PTS would be behind the time it reaches
      OBS, whose audio buffering then grows for good. Frames that keep
      coming late step the offset (above), and the muxer takes its
      correction afresh at every step; the hole of a step up is filled,
      the content a step down leaves out does not show as a hole.
    - *Discontinuity* (a PTS jump over 5 s, a discontinuity indicator):
      the scheduler's new start window continues the output as a
      hand-over does (correction afresh, video at the next keyframe, audio
      joining its timeline); the start window is filled.
    - *Sender restart:* a reconnect of the sender registers the same keys
      on top; the old output with its callers is handed over (SWIRL-185)
      and the new session's frames continue its timeline. A sender that
      closed has its output wait, filling, until the drain ends (SRT
      latency + 3 s; it has callers), so a restart within that is a
      hand-over too; after it the callers are closed as before. The plugin
      feed goes offline as soon as its queue is out. A phone session that
      takes all keys of a remuxed SRT session takes its output over too,
      and the other way round (a codec change closes the callers).
    - *Fallback to passthrough* (once per session, the rest of it in
      passthrough, warning "SRT input: the remuxed SRT output cannot carry
      this stream; it falls back to passthrough (the sender's TS unchanged)
      for the rest of the session" with `reason`, `stream_type` and
      `callers_closed`; `srt_in_relay_fallbacks`): more than one program;
      video other than H.264/HEVC, or none; audio other than AAC ADTS; any
      other elementary stream in the PMT (a second video or audio stream,
      SCTE-35, timed metadata, subtitles); an audio config other than
      AAC-LC with 1–2 channels (no silent frame); B-frames. B-frames are
      not remuxed: the muxer writes no DTS. Since SWIRL-174 the scheduler
      releases by decode time and frames carry their `pts_offset`, so a
      muxer that writes PTS = release + `pts_offset` and DTS = release
      could carry them; not done.
      From the fallback on, every message goes unchanged to a passthrough
      output (keyframe gate, `SWL_SRT_VIDEO_OUTAGE` close as before),
      before the demuxer; callers that already got muxed TS are closed
      (OBS reconnects to the passthrough), waiting ones join it. Senders
      that only start a layout we cannot carry mid-session (a new PMT)
      fall back then.
    - *Delay:* a remuxed frame leaves the ingest at its release time,
      PTS + `max(d)` of the start window + hold, instead of on arrival: by
      hold (100 ms) + `max(d) − d` of that frame later. With our own
      muxer's TS (one AAC frame per PES) the loopback test measured the
      median video frame 160–197 ms later at the caller than passed
      through (two runs). A sender whose audio PES hold many frames adds
      that spread (ffmpeg: up to ~330 ms, so about 0.4–0.5 s). The first
      output comes after the start window (≥ 1 s, until `d` is stable).
    - *Log lines:* the session-start line has `relay=remux|passthrough`;
      the session-end line `relay`, `relay_fallback`, `callers`, the
      muxer's `ts_video_frames`, `ts_audio_frames`,
      `ts_audio_silence_frames`, `ts_audio_gaps_unfilled`,
      `ts_audio_resyncs` (re-anchors), `ts_audio_drift_dropped`,
      `ts_audio_drift_inserted`, `ts_audio_fill_frames`, `ts_video_fills`,
      `ts_video_fill_frames` (skip frames), `ts_handovers_in`,
      `ts_handovers_out`, `remux_late_dropped`, `release_steps_up`,
      `release_steps_down`, `release_step_skipped`. A periodic
      "SRT input: session stats" line (every `SWL_STATS_INTERVAL_MS`,
      10 s) has `relay`, `callers`, `hold_now_ms`, `late_frames`, the
      steps, `remux_late_dropped`, the `ts_*` audio and fill counters and
      `lost_messages`. The output's own lines ("SRT output: video missing,
      filling with skip frames", "... no media, filling with silence and
      skip frames", "... took over the output of the session before")
      are the phone sessions'. `ServerStats`: `srt_in_remux_sessions`,
      `srt_in_relay_fallbacks`, `srt_in_remux_late_dropped`,
      `srt_in_release_steps_up`, `srt_in_release_steps_down`; the
      muxer's counters go into `ts_frames`, `audio_silence_frames` and
      `audio_drift_*` with the phone sessions'.
    - *Verified* (2026-11-25, `tests/srt_remux.rs`, real libsrt on
      loopback, SRT latency 120 ms; the sender's TS built from the
      fixtures with PTS 5 s before the 33-bit wrap, every frame with an id
      the output keeps, so each output frame is matched to its input
      frame): steady H.264 + AAC 48 kHz stereo and HEVC + AAC 44.1 kHz
      mono: A/V relation of the output = the input's (max error 0.0 ms),
      every video frame in order, PCR ≤ 33.3 ms apart, no continuity
      error, decodes with ffmpeg (`-xerror`, a picture per video PES).
      Loss of the whole stream for 200 ms, 1 s and 3 s, of audio only and
      of video only for 3 s, and of every 7th packet inside PES for 2 s:
      no continuity error, PCR ≤ 40 ms apart, video PTS steps ≤ 33.3 ms
      (skip frames through every video hole, back only at a keyframe),
      audio PTS exactly one frame apart throughout (silence in every
      hole), the relation after = before (within 0.01 ms). Timestamp jumps
      of +3 s and −3 s: one step each, relation after within 4.8–13.4 ms
      (under 0.75 frame: the audio timeline stays sample-continuous across
      the step). Sender restart (closed and back after 1 s; stalled and a
      new connection 1 s later): one connection, one clean timeline,
      relation after within 0.6–15.3 ms. Fallbacks (MPEG-2 video, MP2
      audio, an SCTE-35 PID, a second AAC stream, B-frames, AAC 5.1): the
      caller gets the sender's bytes from a keyframe on. ffmpeg as a real
      sender (HEVC + AAC 44.1 kHz mono, its own interleaving and PCR,
      timestamps across the wrap, `-copyts`): clean, sample-continuous,
      decodes. OBS with Larix on a phone: measured on 2026-11-26 (SWIRL-165
      "Plugin feed" above: Media Source A/V +24 / −31 ms, no freezes);
      IRL Pro: SWIRL-192.
  - *Keyframe gate* (`ts_gate.rs`; passthrough only, the remuxed output
    joins callers at its own keyframes): a new OBS caller starts at the next
    TS packet on the video PID (first video stream of the PMT) that starts a
    PES and has `random_access_indicator` set, with the newest PAT and PMT
    put in front (unchanged copies, so their continuity counters run on).
    The PAT/PMT are cached as the stream passes (one-packet sections with a
    valid CRC). Without such a point within the bound (3 s, or the sender's
    keyframe interval + 0.5 s when longer, at most 10 s) the caller gets
    plain passthrough, logged once per session, and later callers start at
    once until an indicator shows up; the same for a program without video
    or messages that are not whole TS packets. A caller whose queue was
    full waits for the next point again.
  - *End:* the sender closes, or libsrt's peer idle timeout (5 s) breaks a
    silent connection; shutdown too. First what libsrt still holds of the
    sender's last SRT latency is read, each message at its play time, until
    the receive buffer is empty (`SRTO_RCVDATA`, at most the latency +
    0.5 s): SWIRL-335, stopping at the break lost that latency of the
    stream. The relay receives non-blocking and waits in libsrt's epoll
    (`srt::SrtReceiver`): libsrt 1.5.3's blocking receive drops the message
    it read when the connection breaks during its wait. Limit: the tail
    ends at its first hole. At the peer's shutdown libsrt 1.5.3 stops its
    TSBPD thread, so a hole is never skipped, a broken connection hands
    out only in-order packets and `SRTO_RCVDATA` counts up to the hole: on
    a lossy link (cellular, SRTLA) a packet still awaiting its
    retransmission at the close ends the tail there. Then its routes go
    (only its own), its OBS callers are closed, and `session-end` is posted
    with the average bitrate. A sender that reconnects before its old connection timed out
    takes the output keys at once; the old session's OBS callers are closed
    so OBS reconnects to the new one.
  - *Reporting:* `StatsBridge::authorized` after the authorize; every 1 s
    `srt_bstats` (cleared each sample, as ingest-media) mapped by
    `stats_bridge::srt_stats` plus `kbps` from the bytes relayed and
    `latency_ms` (the negotiated receive latency); never blocks the relay.
  - *Counters* (`ServerStats`): `srt_in_accepted`,
    `srt_in_rejected_streamid`, `srt_in_rejected_busy`,
    `srt_in_rejected_rate_limited`, `srt_in_rejected_pending_source`,
    `srt_in_auth_refused`,
    `srt_in_rejected_passphrase`,
    `srt_in_rejected_per_key`,
    `srt_in_auth_failed`, `srt_in_remembered`, `srt_in_sessions`, `srt_in_sessions_ended`,
    `srt_in_messages`, `srt_in_bytes`, `srt_in_gate_starts`,
    `srt_in_gate_fallbacks`; SWIRL-186: `srt_in_remux_sessions`,
    `srt_in_relay_fallbacks`, `srt_in_remux_late_dropped`,
    `srt_in_release_steps_up`, `srt_in_release_steps_down`. Logs never show a stream key, not even a prefix;
    the key is never in an error, trace or metric.
  - *Separate from our protocol:* own threads, own caps; the only shared
    state is the SRT output's route table (a phone session and an SRT
    sender of the same account share output keys; newest wins).
  - *Measured* (`crates/ingest/tests/srt_input.rs`, loopback, real libsrt,
    the fixture's 1 s GOP): relay delay with both SRT hops at 20 ms, test
    alone: p50 40.47–40.52 ms, p99 40.61–40.66 ms; a minimal recv→send
    relay over the same two hops 40.41–40.43 ms, so the ingest adds
    0.04–0.10 ms at the median. End to end the delay is the configured SRT
    latencies (4000 + 300 ms by default) and nothing else. Join, 5 callers
    mid-stream: gate on, offset of the first audio to the first keyframe
    −11..0 ms (first data 0.1–0.85 s after attach: the wait for the next
    keyframe); gate off, 0–891 ms (mean 412 ms), which OBS keeps as delay
    (delay map 5d). ffmpeg `-c copy` as sender: 165 ms left, its muxer's
    audio interleave ahead of the keyframe (trimming audio to the keyframe
    is not done). Abrupt reconnect: OBS's caller on the old session closed
    9–46 ms after the new one started, old session ended 5.1 s after its
    network died, the key routed throughout. Shutdown with a live sender
    0.13–0.14 s.
  - *Checked against the old ingest-control* (run locally as in §16 against a rest-api stand-in; `ingest serve`;
    ffmpeg `-re -c copy` as the sender, ffmpeg pulling): authorize answered
    in 3–6 ms for `srt` and `srtla` (`#!::r=` form), the stats reached
    ingest-control's 30 s batch to rest-api with real values, `session-end`
    arrived with `last_bitrate_kbps`, a wrong key got 403 and the sender
    was closed, the pull decoded (ffprobe: 117 H.264 and 188 AAC frames in
    4 s), and no stream key appeared in any of the three logs.
  - *A/V offset of the sender apps (SWIRL-192, decided 2026-11-26):
    reported, not corrected.* Each SRT app stamps its audio against its
    video with its own level and a small spread per stream start, measured
    on an S21 with 10 starts each (research note `swirl-192-third-party-av-offset`):
    IRL Pro 3.5.23 audio about 35 ms early (per-start SD 13-16 ms), Larix
    about 10 ms early (SD 11-15 ms), no trend within a stream. The ingest
    does not correct it: it only has the sender's timestamps, which already
    hold the app's offset, and a per-app constant would break with other
    app versions and phones. Help note for streamers (to go into the user
    help when it exists): *IRL Pro sends its audio about 35 ms early; in
    OBS set the source's Sync Offset (Advanced Audio Properties) to about
    35 ms. Larix needs no change.* The old stack's `av_skew_ms` (a
    per-second sample of the sender's timestamps) is reported again since
    SWIRL-90.
  - *After a bad connection (SWIRL-186, accepted 2026-11-26):* with
    the remux, IRL Pro's stream in the SRT Media Source shifted 13 ms after
    a 30 s squeeze to 400 kbit/s and 1 ms after a 2 min squeeze (S21,
    against −30 ms before), without a restart; before SWIRL-186 it was
    208 ms off and then broken. About 13 ms after a bad connection is
    accepted. Readable beeps 97.2 % and 98.5 % against the 98 % bar, with
    this rig reading 95-96 % before any squeeze. Not run: the 5 min
    squeeze. Unexplained: the raw SRT output (second caller) read fewer
    beeps after the squeezes, the OBS paths did not.
