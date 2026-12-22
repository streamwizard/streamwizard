use super::*;

// ----- relayed TS (SWIRL-87) -----

/// A subscriber without a sender thread: the test holds the queue.
fn subscriber(queue: usize) -> (Subscriber, std::sync::mpsc::Receiver<Arc<[u8]>>) {
    let (tx, rx) = sync_channel(queue);
    let s = Subscriber {
        tx,
        peer: None,
        key: CallerKey(Zeroizing::new("k".into())),
        started: false,
        waiting_since: Instant::now(),
        dropped: 0,
        counters: Arc::default(),
        audio_from: None,
        audio_dropping: false,
    };
    (s, rx)
}

/// Collects the log lines of the test that installs it.
#[derive(Clone, Default)]
struct LogSink(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for LogSink {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        lock(&self.0).extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogSink {
    type Writer = LogSink;
    fn make_writer(&'a self) -> LogSink {
        self.clone()
    }
}

fn drain(rx: &std::sync::mpsc::Receiver<Arc<[u8]>>) -> Vec<u8> {
    rx.try_iter().flat_map(|m| m.to_vec()).collect()
}

// ----- sessions sharing an output key (SWIRL-129) -----

const K: &str = "key-one";

fn sid(n: u64) -> SessionId {
    SessionId::new(0x5129_0000_0000_0000 | n).unwrap()
}

fn keys(k: &[&str]) -> Vec<String> {
    k.iter().map(|k| (*k).to_owned()).collect()
}

/// A listener on an ephemeral loopback port, no caller lead.
fn output() -> SrtOutput {
    output_with_lead(Duration::ZERO, 16)
}

fn output_with_lead(lead: Duration, queue: usize) -> SrtOutput {
    output_with(lead, queue, CallerCaps::default())
}

fn output_with(lead: Duration, queue: usize, caps: CallerCaps) -> SrtOutput {
    SrtOutput::start(
        "127.0.0.1:0".parse().unwrap(),
        Duration::from_millis(120),
        queue,
        lead,
        caps,
        Arc::new(ServerStats::default()),
    )
    .expect("SRT output starts")
}

/// An OBS-like caller with `key` as `streamid`.
fn connect(out: &SrtOutput, key: &str) -> srt::Result<SrtSocket> {
    let options = Options {
        latency: Some(Duration::from_millis(120)),
        stream_id: Some(key.to_owned()),
        connect_timeout: Some(Duration::from_secs(1)),
        recv_timeout: Some(Duration::from_millis(50)),
        ..Options::default()
    };
    SrtSocket::connect(out.local_addr(), &options)
}

/// The next caller the accept thread hands to a session.
fn handed(rx: &mut mpsc::Receiver<Incoming>) -> Option<NewCaller> {
    let end = Instant::now() + Duration::from_secs(2);
    loop {
        match rx.try_recv() {
            Ok(Incoming::Caller(c)) => return Some(c),
            Ok(Incoming::Handover(_)) => panic!("a handover, not a caller"),
            Err(_) => {}
        }
        if Instant::now() >= end {
            return None;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn was_notified(n: &Notify) -> bool {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    rt.block_on(async {
        tokio::time::timeout(Duration::from_millis(20), n.notified())
            .await
            .is_ok()
    })
}

// ----- output keys changed by a re-check (SWIRL-143) -----

/// Held by the timing test `caller_lead_holds_then_bursts` and the SRT
/// tests below, so their SRT sockets do not run next to its real-time
/// measurement. Other tests still can; the test judges the steady
/// state by a percentile for that (SWIRL-262).
static TIMING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn timing() -> std::sync::MutexGuard<'static, ()> {
    TIMING.lock().unwrap_or_else(|e| e.into_inner())
}

fn change(added: usize, removed: usize) -> KeyChange {
    KeyChange { added, removed }
}

// ----- video outage (SWIRL-161) -----

use crate::ts::tests::stream;
use crate::ts::{PID_PAT, PID_PMT, PID_VIDEO};

/// A release time for `f`: a constant offset from its capture time, as
/// the playout clock gives a phone whose clock runs at the ingest's
/// rate. With it the release-clock TS is the capture-time TS byte for
/// byte (the tests below compare with a bare capture-time muxer).
fn release(f: &Frame) -> Option<u64> {
    Some(f.capture_ts.wrapping_add(3_456_789))
}

fn pids(ts: &[u8]) -> Vec<u16> {
    ts.chunks(188)
        .map(|p| (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2]))
        .collect()
}

// ----- video outage of relayed TS (SWIRL-164) -----

use crate::ts::{PID_AUDIO, TS_PACKET_LEN};
use crate::ts_gate::tests::{fixture_media, timed_messages};

fn concat(msgs: &[(Duration, Vec<u8>)]) -> Vec<u8> {
    msgs.iter().flat_map(|(_, m)| m.iter().copied()).collect()
}

// ----- filler, start invariant, hand-over (SWIRL-185) -----

use crate::fake_phone::MediaFrame;
use crate::frame_grid::HandoverGrid;
use crate::media::VideoCodec;

/// `seconds` of real media: the H.264 fixture (av.h264, av.aac, 5 s,
/// a keyframe every second) or the HEVC one (hevc-nobf.ts from x265,
/// 2 s, a keyframe every second), repeated.
fn real_media(codec: VideoCodec, seconds: u64) -> Vec<MediaFrame> {
    let (one, period) = match codec {
        VideoCodec::H264 => (fixture_media(), 5),
        VideoCodec::Hevc => {
            use crate::ts_demux::{DemuxEvent, TsDemuxer};
            let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
            let ts = std::fs::read(dir.join("hevc-nobf.ts")).unwrap();
            let mut d = TsDemuxer::new();
            let mut events = Vec::new();
            d.push(&ts, 0, &mut events);
            d.flush(&mut events);
            let frames: Vec<Frame> = events
                .into_iter()
                .filter_map(|e| match e {
                    DemuxEvent::Frame { frame, .. } => Some(frame),
                    _ => None,
                })
                .collect();
            let t0 = frames.iter().map(|f| f.capture_ts).min().unwrap();
            let mut m: Vec<MediaFrame> = frames
                .into_iter()
                .map(|f| MediaFrame {
                    frame_type: f.frame_type,
                    ts_us: f.capture_ts - t0,
                    data: f.data,
                })
                .collect();
            m.sort_by_key(|f| f.ts_us);
            (m, 2)
        }
    };
    crate::fake_phone::repeat_av(&one, 30.0, seconds.div_ceil(period) as usize)
        .into_iter()
        .filter(|f| f.ts_us < seconds * 1_000_000)
        .collect()
}

/// The phone's frames of `media` (capture clock from `epoch`) with
/// their release times on the session clock (capture time + `delay`),
/// without video in `[hole.0, hole.1)` (media time).
fn released(media: &[MediaFrame], epoch: u64, delay: u64, hole: (u64, u64)) -> Vec<(Frame, u64)> {
    let video = [
        FrameType::VideoConfig,
        FrameType::VideoKey,
        FrameType::VideoDelta,
    ];
    media
        .iter()
        .filter(|m| !(video.contains(&m.frame_type) && (hole.0..hole.1).contains(&m.ts_us)))
        .enumerate()
        .map(|(i, m)| {
            let f = Frame {
                pts_offset: 0,
                feed_id: 0,
                frame_seq: i as u32,
                capture_ts: epoch + m.ts_us,
                frame_type: m.frame_type,
                priority: 0,
                data: m.data.clone(),
            };
            (f, m.ts_us + delay)
        })
        .collect()
}

/// As the session task does: each frame at its release time, then the
/// output's timer at the same time. Returns whether a keyframe was
/// asked for.
fn feed(out: &mut SessionOutput, frames: &[(Frame, u64)]) -> bool {
    let mut wanted = false;
    for (f, r) in frames {
        wanted |= out.on_frame(f, Some(*r));
        wanted |= out.tick(*r);
    }
    wanted
}

/// What the continuity checks found in a caller's TS.
#[derive(Debug)]
struct Continuity {
    /// Video PES: (PTS, random access).
    video: Vec<(u64, bool)>,
    audio: Vec<u64>,
    max_video_gap: u64,
    max_audio_gap: u64,
}

/// The bytes a caller got are one clean timeline: whole packets,
/// continuity counters without a break, PCR never decreasing and at
/// most 40 ms apart, PTS of each stream increasing; starts at PAT, PMT
/// and a random access video PES.
fn continuity(ts: &[u8]) -> Continuity {
    let d = crate::ts::demux::demux(ts).unwrap();
    assert_eq!(d.cc_errors, 0, "continuity counters");
    assert_eq!(pids(ts)[..3], [PID_PAT, PID_PMT, PID_VIDEO]);
    assert!(d.pes[0].random_access);
    for w in d.pcrs.windows(2) {
        let step = w[1].1.wrapping_sub(w[0].1) & PTS_MASK;
        assert!(
            step <= crate::ts::PCR_MAX_INTERVAL + 1,
            "PCR step {step} at packet {}",
            w[1].0
        );
    }
    let video: Vec<(u64, bool)> = d
        .stream_pes(PID_VIDEO)
        .map(|p| (p.pts.unwrap(), p.random_access))
        .collect();
    let audio: Vec<u64> = d.stream_pes(PID_AUDIO).map(|p| p.pts.unwrap()).collect();
    let gaps = |v: &[u64]| {
        v.windows(2)
            .map(|w| {
                assert!(w[1] > w[0], "PTS increase: {} then {}", w[0], w[1]);
                w[1] - w[0]
            })
            .max()
            .unwrap_or(0)
    };
    let vp: Vec<u64> = video.iter().map(|v| v.0).collect();
    Continuity {
        max_video_gap: gaps(&vp),
        max_audio_gap: gaps(&audio),
        video,
        audio,
    }
}

fn fill_output() -> SessionOutput {
    SessionOutput::new(sid(185), 16, Arc::default()).with_clock(Instant::now())
}

/// The knobs of a [`handover_case`].
#[derive(Debug, Clone, Copy)]
struct HandoverCase {
    gap_us: u64,
    /// Both sessions' `SWL_SRT_HANDOVER_GRID`.
    grid: HandoverGrid,
    /// The old session's video frames come up to twice this late
    /// (uniform, µs): jitter of ± this around a grid.
    jitter_us: u64,
    /// The new session registers this long before its first frame
    /// (`None`: halfway through the gap).
    handover_before_us: Option<u64>,
    /// The new session's audio is captured this much later against its
    /// video (µs): another phase between its two cadences, as each app
    /// start has.
    audio_offset_us: u64,
    /// `SWL_SRT_HANDOVER_EARLY_MS` of both sessions (default 0).
    early_ms: u64,
}

impl HandoverCase {
    fn new(gap_us: u64) -> Self {
        Self {
            gap_us,
            grid: HandoverGrid::default(),
            jitter_us: 0,
            handover_before_us: None,
            audio_offset_us: 0,
            early_ms: 0,
        }
    }
}

/// What a [`handover_case`] gives.
struct HandoverRun {
    /// The connected caller's TS.
    ts: Vec<u8>,
    /// The TS of a caller that came at the hand-over and waited for the
    /// new session's first keyframe.
    joined: Vec<u8>,
    a: SessionOutputStats,
    b: SessionOutputStats,
    /// PTS distance from the old session's first keyframe to the new
    /// one's, before any shift of the new source.
    expected: u64,
    fa: Released,
    fb: Released,
    alignment: Option<crate::ts::Alignment>,
    /// Bytes of `ts` before the new session's first frame.
    before_new: usize,
}

/// The video frames of `frames` later by 0 to 2 × `jitter_us`
/// (pseudo-random), in release order again.
fn jitter_video(frames: &mut Released, jitter_us: u64) {
    let mut x = 0x0512_9185u64;
    for (f, r) in frames.iter_mut() {
        if matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta) {
            x = x
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            let off = (x >> 33) % (2 * jitter_us + 1);
            f.capture_ts += off;
            *r += off;
        }
    }
    frames.sort_by_key(|(_, r)| *r);
}

/// (c) The phone comes back with a new session on the same output key
/// after `gap_us` without anything: the old session fills (skip frames
/// and silence from 250 ms on), hands its output and caller to the new
/// session when that registers the key (halfway through the gap, or
/// `handover_before_us` before its first frame), the new one fills the
/// rest and goes on at its first keyframe.
fn handover_case(case: HandoverCase) -> HandoverRun {
    let HandoverCase {
        gap_us,
        grid,
        jitter_us,
        handover_before_us,
        audio_offset_us,
        early_ms,
    } = case;
    let handover = HandoverConfig {
        grid,
        max_early: Duration::from_millis(early_ms),
        ..HandoverConfig::default()
    };
    let srt = output();
    let t0 = Instant::now();
    let (reg_a, _rx_a) = srt.register(sid(1), &keys(&[K]));
    let mut a = SessionOutput::new(sid(1), 16, Arc::default())
        .with_clock(t0)
        .with_handover(handover);
    let (s, rx) = subscriber(1 << 22);
    a.subscribers.push(s);
    let media = real_media(VideoCodec::H264, 4);
    let mut frames_a = released(&media, 5 << 40, 400_000, (u64::MAX, u64::MAX));
    if jitter_us > 0 {
        jitter_video(&mut frames_a, jitter_us);
    }
    feed(&mut a, &frames_a);
    let end = frames_a.last().unwrap().1;
    // The old session's timer until the hand-over.
    let at = handover_before_us.map_or(gap_us / 2, |b| gap_us.saturating_sub(b));
    let mut t = end;
    while t < end + at {
        t += 20_000;
        a.tick(t);
    }
    // The new session starts and registers the key.
    let tb = t0 + Duration::from_micros(t);
    let (reg_b, mut rx_b) = srt.register(sid(2), &keys(&[K]));
    assert!(was_notified(&reg_a.key_moved()), "A hears of it");
    assert_eq!(a.key_moved(&reg_a), 1);
    assert_eq!(a.callers(), 0, "handed over");
    let mut b = SessionOutput::new(sid(2), 16, Arc::default())
        .with_clock(tb)
        .with_handover(handover);
    let h = rx_b.try_recv().expect("the output reaches B");
    assert!(b.incoming(h, &reg_b), "B wants a keyframe");
    assert_eq!(b.callers(), 1);
    // A caller that comes now waits for B's first keyframe.
    let (s, rx_joined) = subscriber(1 << 22);
    b.subscribers.push(s);
    // B's timer until its phone's first frame, at end + gap on A's
    // clock.
    let first = end + gap_us - t;
    let mut tb_us = 0;
    while tb_us + 20_000 < first {
        tb_us += 20_000;
        b.tick(tb_us);
    }
    // A new phone session: another capture clock, frames from 0.
    let media = real_media(VideoCodec::H264, 3);
    let mut frames_b = released(&media, 11 << 40, first, (u64::MAX, u64::MAX));
    if audio_offset_us > 0 {
        for (f, r) in frames_b.iter_mut() {
            if f.frame_type == FrameType::Audio {
                f.capture_ts += audio_offset_us;
                *r += audio_offset_us;
            }
        }
        frames_b.sort_by_key(|(_, r)| *r);
    }
    let mut ts = drain(&rx);
    let before_new = ts.len();
    feed(&mut b, &frames_b);
    ts.extend(drain(&rx));
    let alignment = match &b.source {
        Source::Mux(m) => m.handover_alignment(),
        Source::Passthrough(_) => None,
    };
    drop((reg_a, reg_b));
    // The old keyframe at release 400 ms, the new one at end + gap.
    let expected = us_to_90k(end + gap_us - 400_000);
    HandoverRun {
        ts,
        joined: drain(&rx_joined),
        a: a.stats(),
        b: b.stats(),
        expected,
        fa: frames_a,
        fb: frames_b,
        alignment,
        before_new,
    }
}

/// Frames with their release times, as a session task hands them in.
type Released = Vec<(Frame, u64)>;

/// (capture time µs, PTS) of matched frames.
type Stamps = Vec<(u64, u64)>;

/// (capture time µs, PTS) of every real frame of `frames` that made it
/// into `ts`, video and audio: matched in order by payload, within
/// half a second of where the first match puts it.
fn real_pts(ts: &[u8], frames: &[(Frame, u64)]) -> (Stamps, Stamps) {
    real_pts_from(ts, frames, 0)
}

/// [`real_pts`] among the PES at or after `from_pts`.
fn real_pts_from(ts: &[u8], frames: &[(Frame, u64)], from_pts: u64) -> (Stamps, Stamps) {
    let d = crate::ts::demux::demux(ts).unwrap();
    let pick = |pid: u16, kinds: &[FrameType], mut off: Option<i64>| {
        let pes: Vec<&crate::ts::demux::Pes> = d
            .stream_pes(pid)
            .filter(|p| p.pts.unwrap() >= from_pts)
            .collect();
        let mut out = Vec::new();
        let mut at = 0;
        for (f, _) in frames.iter().filter(|(f, _)| kinds.contains(&f.frame_type)) {
            let c = us_to_90k(f.capture_ts) as i64;
            let found = pes[at..].iter().position(|p| {
                let pts = p.pts.unwrap() as i64;
                p.data.ends_with(&f.data) && off.is_none_or(|o| (pts - c - o).abs() < 45_000)
            });
            if let Some(i) = found {
                let p = pes[at + i];
                off.get_or_insert(p.pts.unwrap() as i64 - c);
                out.push((f.capture_ts, p.pts.unwrap()));
                at += i + 1;
            }
        }
        (out, off)
    };
    let (video, off) = pick(
        PID_VIDEO,
        &[FrameType::VideoKey, FrameType::VideoDelta],
        None,
    );
    let (audio, _) = pick(PID_AUDIO, &[FrameType::Audio], off);
    (video, audio)
}

/// Mean (audio PTS - capture time) minus mean (video PTS - capture
/// time) of the matched real frames captured in `range` (µs since
/// `epoch`), in 90 kHz ticks, and how many of each were matched.
fn av_relation(
    v: &[(u64, u64)],
    a: &[(u64, u64)],
    epoch: u64,
    range: std::ops::Range<u64>,
) -> (f64, usize, usize) {
    let mean = |x: &[(u64, u64)]| {
        let o: Vec<i64> = x
            .iter()
            .filter(|(c, _)| range.contains(&(c - epoch)))
            .map(|(c, p)| *p as i64 - us_to_90k(*c) as i64)
            .collect();
        (
            o.iter().sum::<i64>() as f64 / o.len().max(1) as f64,
            o.len(),
        )
    };
    let ((ma, na), (mv, nv)) = (mean(a), mean(v));
    (ma - mv, nv, na)
}

/// 2 ms in 90 kHz ticks.
const AV_TOLERANCE: f64 = 180.0;

mod av_gaps;
mod caller_cap;
mod fill;
mod handover_av;
mod key_routes;
mod lead;
mod obs_pull;
mod relay;
mod relayed_outage;
mod video_outage;
mod wrong_keys;
