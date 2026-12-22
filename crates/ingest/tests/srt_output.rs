//! SWIRL-20: phone frames muxed into MPEG-TS and pulled over SRT, like an
//! OBS Media Source does: wiremock rest-api, a real ingest, the fake phone
//! over localhost UDP and SRT callers through the real libsrt.

mod common;

use std::collections::BTreeSet;
use std::net::SocketAddr;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use common::*;
use ingest::fake_phone::{self, MediaFrame};
use ingest::srt_out::{VideoOutageConfig, VideoOutageMode};
use ingest::ts::demux::{Demuxed, demux};
use ingest::ts::{
    PID_AUDIO, PID_VIDEO, PTS_OFFSET, STREAM_TYPE_AAC_ADTS, STREAM_TYPE_H264, TsMuxer, us_to_90k,
};
use protocol::FrameType;
use srt::{ErrorKind, Options, SrtSocket};
use wiremock::MockServer;
#[path = "srt_output/audio_holes.rs"]
mod audio_holes;
#[path = "srt_output/basics.rs"]
mod basics;
#[path = "srt_output/keys.rs"]
mod keys;
#[path = "srt_output/video_gap.rs"]
mod video_gap;

const H264_AUD: &[u8] = &[0, 0, 0, 1, 0x09, 0xf0];

fn caller_options(stream_id: Option<&str>) -> Options {
    Options {
        latency: Some(Duration::from_millis(120)),
        stream_id: stream_id.map(str::to_owned),
        connect_timeout: Some(Duration::from_secs(1)),
        recv_timeout: Some(Duration::from_millis(100)),
        ..Options::default()
    }
}

/// An SRT caller like OBS: connects (retrying while rejected), records
/// every message until the ingest closes the connection or `stop`.
struct Recorder {
    messages: Arc<AtomicU64>,
    connected: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    handle: JoinHandle<Vec<u8>>,
}

impl Recorder {
    fn start(addr: SocketAddr, stream_id: &str, give_up: Duration) -> Self {
        let messages = Arc::new(AtomicU64::new(0));
        let connected = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let (m, c, s) = (messages.clone(), connected.clone(), stop.clone());
        let sid = stream_id.to_owned();
        let handle = std::thread::spawn(move || {
            let end = Instant::now() + give_up;
            let sock = loop {
                match SrtSocket::connect(addr, &caller_options(Some(&sid))) {
                    Ok(sock) => break sock,
                    Err(e) if e.kind() == ErrorKind::Rejected && Instant::now() < end => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(e) => panic!("SRT caller could not connect: {e}"),
                }
            };
            c.store(true, Ordering::SeqCst);
            let mut out = Vec::new();
            let mut buf = [0u8; 1500];
            while !s.load(Ordering::SeqCst) {
                match sock.recv(&mut buf) {
                    Ok(n) => {
                        assert!(n <= 1316 && n.is_multiple_of(188), "message of {n} bytes");
                        out.extend_from_slice(&buf[..n]);
                        m.fetch_add(1, Ordering::SeqCst);
                    }
                    Err(e) if e.kind() == ErrorKind::Timeout => {}
                    Err(_) => break, // closed by the ingest
                }
            }
            out
        });
        Self {
            messages,
            connected,
            stop,
            handle,
        }
    }

    fn messages(&self) -> u64 {
        self.messages.load(Ordering::SeqCst)
    }

    /// The ingest closed the connection (or the caller gave up).
    fn closed(&self) -> bool {
        self.handle.is_finished()
    }

    /// Waits up to `timeout` for the ingest to close the connection.
    async fn closed_within(&self, timeout: Duration) -> bool {
        wait_for(timeout, || self.closed()).await
    }

    async fn wait_connected(&self, timeout: Duration) -> bool {
        let c = self.connected.clone();
        wait_for(timeout, || c.load(Ordering::SeqCst)).await
    }

    async fn finish(self) -> Vec<u8> {
        self.stop.store(true, Ordering::SeqCst);
        tokio::task::spawn_blocking(move || self.handle.join().expect("recorder thread"))
            .await
            .unwrap()
    }

    /// Waits until the recording ends (the ingest closed the connection).
    async fn join(self) -> Vec<u8> {
        tokio::task::spawn_blocking(move || self.handle.join().expect("recorder thread"))
            .await
            .unwrap()
    }
}

fn fixture_video(frames: &[MediaFrame]) -> Vec<&MediaFrame> {
    frames
        .iter()
        .filter(|f| matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta))
        .collect()
}

fn fixture_audio(frames: &[MediaFrame]) -> Vec<&MediaFrame> {
    frames
        .iter()
        .filter(|f| f.frame_type == FrameType::Audio)
        .collect()
}

/// Timing of a recorded TS against the fixture, in 90 kHz ticks.
#[derive(Debug)]
struct Timing {
    /// First audio PTS minus first video PTS, minus the same offset in the
    /// fixture.
    first_offset: i64,
    /// Largest deviation of any PTS from the fixture's timestamps (scaled
    /// by the phone speed), per stream.
    video_max_dev: i64,
    audio_max_dev: i64,
    /// (last audio - first audio) - (last video - first video), minus the
    /// same in the fixture: A/V drift over the clip.
    drift: i64,
}

/// A caller of the SRT output gets audio from this long after the keyframe
/// it starts at (SWIRL-185, `srt_out::START_AUDIO_AFTER`), in capture time
/// (the shared test ingest stamps capture times).
fn caller_audio_after_us() -> u64 {
    ingest::srt_out::START_AUDIO_AFTER.as_micros() as u64
}

/// The fixture's audio frames a caller that starts at the first keyframe
/// gets, from a phone at `speed` (its capture times, and so the PTS, run
/// `speed` times faster than the fixture's timestamps).
fn caller_audio(frames: &[MediaFrame], speed: f64) -> usize {
    let start = scaled(fixture_video(frames)[0].ts_us, speed) + caller_audio_after_us();
    fixture_audio(frames)
        .iter()
        .filter(|f| scaled(f.ts_us, speed) >= start)
        .count()
}

/// A fixture timestamp as a phone at `speed` stamps it.
fn scaled(us: u64, speed: f64) -> u64 {
    (us as f64 / speed) as u64
}

/// Checks the program and the ES payloads, returns the timing. `skip_video`
/// fixture video frames (a whole number of GOPs) are expected missing at
/// the start; audio from `audio_after_us` after the first video frame (an
/// SRT caller's start) on.
fn check_ts(
    d: &Demuxed,
    frames: &[MediaFrame],
    speed: f64,
    skip_video: usize,
    audio_after_us: u64,
) -> Timing {
    assert_eq!(d.cc_errors, 0, "continuity counters");
    assert_eq!(d.pat_packets.first(), Some(&0), "starts with the PAT");
    assert_eq!(
        d.streams,
        [
            (PID_VIDEO, STREAM_TYPE_H264),
            (PID_AUDIO, STREAM_TYPE_AAC_ADTS)
        ]
    );
    assert_eq!(d.pcr_pid, Some(PID_VIDEO));
    let fv = fixture_video(frames);
    let fa = fixture_audio(frames);
    let video: Vec<_> = d.stream_pes(PID_VIDEO).collect();
    let audio: Vec<_> = d.stream_pes(PID_AUDIO).collect();
    assert_eq!(video.len(), fv.len() - skip_video, "video frame count");
    let first_video_ts = fv[skip_video].ts_us;
    // Audio from the first audio frame at or after the entry keyframe (an
    // SRT caller: 100 ms of the phone's capture clock after it).
    let skip_audio = fa
        .iter()
        .position(|f| scaled(f.ts_us, speed) >= scaled(first_video_ts, speed) + audio_after_us)
        .expect("audio after the keyframe");
    assert_eq!(audio.len(), fa.len() - skip_audio, "audio frame count");
    assert!(video[0].random_access, "first video frame is a keyframe");
    assert!(
        d.pes[0].pid == PID_VIDEO && d.pes[0].random_access,
        "the keyframe comes first"
    );
    let scaled = |us: u64| (us as f64 / speed) as u64;
    let v0 = video[0].pts.expect("PTS");
    let a0 = audio[0].pts.expect("PTS");
    if skip_video == 0 {
        assert_eq!(v0, PTS_OFFSET, "PTS starts at the offset");
    }
    let mut video_max_dev = 0i64;
    for (i, (p, f)) in video.iter().zip(&fv[skip_video..]).enumerate() {
        assert!(p.data.starts_with(H264_AUD), "AUD first");
        assert_eq!(&p.data[H264_AUD.len()..], f.data, "video access unit {i}");
        assert_eq!(p.dts, None, "DTS = PTS");
        assert_eq!(
            p.random_access,
            f.frame_type == FrameType::VideoKey,
            "random access flag of frame {i}"
        );
        let want = v0 + us_to_90k(scaled(f.ts_us) - scaled(first_video_ts));
        video_max_dev = video_max_dev.max((p.pts.unwrap() as i64 - want as i64).abs());
        if i > 0 {
            assert!(p.pts > video[i - 1].pts, "video PTS increases");
        }
    }
    let fa_first = fa[skip_audio].ts_us;
    let mut audio_max_dev = 0i64;
    for (i, (p, f)) in audio.iter().zip(&fa[skip_audio..]).enumerate() {
        let adts = ingest::media::adts_frames(&p.data).expect("ADTS");
        assert_eq!(adts.len(), 1);
        assert_eq!(adts[0].payload, f.data, "audio access unit {i}");
        let want = a0 + us_to_90k(scaled(f.ts_us) - scaled(fa_first));
        audio_max_dev = audio_max_dev.max((p.pts.unwrap() as i64 - want as i64).abs());
        if i > 0 {
            assert!(p.pts > audio[i - 1].pts, "audio PTS increases");
        }
    }
    let fixture_offset =
        us_to_90k(scaled(fa_first)) as i64 - us_to_90k(scaled(first_video_ts)) as i64;
    let first_offset = (a0 as i64 - v0 as i64) - fixture_offset;
    let span = |first: u64, last: u64| last as i64 - first as i64;
    let ts_drift =
        span(a0, audio.last().unwrap().pts.unwrap()) - span(v0, video.last().unwrap().pts.unwrap());
    let fixture_drift = span(
        us_to_90k(scaled(fa_first)),
        us_to_90k(scaled(fa.last().unwrap().ts_us)),
    ) - span(
        us_to_90k(scaled(first_video_ts)),
        us_to_90k(scaled(fv.last().unwrap().ts_us)),
    );
    // PCR on video, monotonic, at most 40 ms apart in media time (the
    // phone's speed compresses it, so check in PCR units).
    let mut prev = None;
    for &(_, pcr) in &d.pcrs {
        if let Some(p) = prev {
            assert!(pcr >= p, "PCR monotonic");
            assert!(
                pcr - p <= ingest::ts::PCR_MAX_INTERVAL,
                "PCR gap {} ticks",
                pcr - p
            );
        }
        prev = Some(pcr);
    }
    Timing {
        first_offset,
        video_max_dev,
        audio_max_dev,
        drift: ts_drift - fixture_drift,
    }
}

fn assert_in_sync(t: &Timing, speed: f64) {
    // One video frame at 30 fps, in 90 kHz ticks of the (scaled) stream.
    let frame = (3000.0 / speed) as i64;
    eprintln!(
        "A/V timing: first-PTS offset {} ticks, drift {} ticks, max PTS deviation video {} / audio {} ticks (1 frame = {frame} ticks)",
        t.first_offset, t.drift, t.video_max_dev, t.audio_max_dev
    );
    assert!(t.first_offset.abs() < frame, "{t:?}");
    assert!(t.drift.abs() < frame, "{t:?}");
    assert!(t.video_max_dev <= 2 && t.audio_max_dev <= 2, "{t:?}");
}

/// `codec_name,nb_read_frames` per stream of a TS file, or `None` without
/// ffprobe.
fn ffprobe_streams(file: &Path) -> Option<Vec<String>> {
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-count_frames",
            "-show_entries",
            "stream=codec_name,nb_read_frames",
            "-of",
            "csv=p=0",
        ])
        .arg(file)
        .output()
        .ok()?;
    assert!(
        out.status.success(),
        "ffprobe failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    // ffprobe lists the streams once under the program and once on their
    // own.
    let mut streams: Vec<String> = Vec::new();
    for l in String::from_utf8_lossy(&out.stdout).lines().map(str::trim) {
        if !l.is_empty() && !streams.iter().any(|s| s == l) {
            streams.push(l.to_owned());
        }
    }
    Some(streams)
}

fn ffprobe_check(file: &Path, video: usize, audio: usize) {
    match ffprobe_streams(file) {
        Some(streams) => {
            eprintln!("ffprobe {}: {streams:?}", file.display());
            assert_eq!(
                streams,
                [format!("h264,{video}"), format!("aac,{audio}")],
                "ffprobe codecs and frame counts"
            );
        }
        None => eprintln!("ffprobe not on PATH; skipping the decode check"),
    }
}

// ---------------------------------------------------------------------------
// SWIRL-97: lost audio frames become silent frames, so the audio timeline
// stays continuous for OBS.

/// One AAC frame at 48 kHz in 90 kHz ticks.
const AAC_FRAME_TICKS: u64 = 1920;

/// Audio PES of a TS: (PTS, raw access unit).
fn ts_audio(d: &Demuxed) -> Vec<(u64, Vec<u8>)> {
    d.stream_pes(PID_AUDIO)
        .map(|p| {
            let f = ingest::media::adts_frames(&p.data).expect("ADTS");
            assert_eq!(f.len(), 1);
            (p.pts.expect("PTS"), f[0].payload.to_vec())
        })
        .collect()
}

fn assert_audio_continuous(audio: &[(u64, Vec<u8>)]) {
    for (i, w) in audio.windows(2).enumerate() {
        assert_eq!(
            w[1].0 - w[0].0,
            AAC_FRAME_TICKS,
            "audio PTS step after PES {i}"
        );
    }
}

/// The fixture's audio payloads (in order) with the withheld ones replaced
/// by the silent stereo frame.
fn expected_audio(frames: &[MediaFrame], withheld: &BTreeSet<usize>) -> Vec<Vec<u8>> {
    frames
        .iter()
        .enumerate()
        .filter(|(_, f)| f.frame_type == FrameType::Audio)
        .map(|(i, f)| {
            if withheld.contains(&i) {
                ingest::silence::SILENT_LC_STEREO.to_vec()
            } else {
                f.data.clone()
            }
        })
        .collect()
}

/// [`expected_audio`] as a caller that starts at the first keyframe gets it
/// (from 100 ms after it on).
fn caller_expected_audio(frames: &[MediaFrame], withheld: &BTreeSet<usize>) -> Vec<Vec<u8>> {
    let start = fixture_video(frames)[0].ts_us + caller_audio_after_us();
    let skip = fixture_audio(frames)
        .iter()
        .filter(|f| f.ts_us < start)
        .count();
    expected_audio(frames, withheld).split_off(skip)
}

/// Audio frame indexes (into `frames`) by their position among the audio
/// frames.
fn audio_indexes(frames: &[MediaFrame], picks: impl Fn(usize) -> bool) -> BTreeSet<usize> {
    frames
        .iter()
        .enumerate()
        .filter(|(_, f)| f.frame_type == FrameType::Audio)
        .enumerate()
        .filter(|(n, _)| picks(*n))
        .map(|(_, (i, _))| i)
        .collect()
}

/// Decodes every stream of `file` with ffmpeg and fails on any decode
/// error. `false` without ffmpeg.
fn ffmpeg_decodes_cleanly(file: &Path) -> bool {
    let Ok(out) = Command::new("ffmpeg")
        .args(["-v", "error", "-xerror", "-i"])
        .arg(file)
        .args(["-f", "null", "-"])
        .output()
    else {
        eprintln!("ffmpeg not on PATH; skipping the decode check");
        return false;
    };
    assert!(
        out.status.success() && out.stderr.is_empty(),
        "ffmpeg decode of {}: {}",
        file.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    true
}
