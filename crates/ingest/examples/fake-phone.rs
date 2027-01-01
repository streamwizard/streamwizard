//! Fake phone: streams an H.264 + AAC fixture to the ingest like the app
//! would (SWIRL-19, local testing without the phone).
//!
//! ```text
//! SWL_REST_API_URL=http://localhost:8080 SWL_ACCESS_TOKEN=… SWL_STREAM_KEY=… \
//!   cargo run -p ingest --example fake-phone -- --to 127.0.0.1:7000
//! ```
//!
//! The session comes from `POST {SWL_REST_API_URL}/api/live/sessions` with
//! the access token as Bearer and the stream key in the body, both read
//! from the environment only and never printed. When the ingest stops
//! answering (e.g. it restarted), the fake phone requests a new session the
//! same way, as the app does (architecture §6); `--no-recover` turns that
//! off. Each session's latency budget is the session's `latency_ms` (the
//! one the ingest gets too, SWIRL-133), 2000 ms when the response has none;
//! `--latency-ms` asks for one in the create request (SWIRL-374).

use std::net::{SocketAddr, ToSocketAddrs};
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use ingest::error_chain;
use ingest::fake_phone::{self, FakePhoneConfig, SessionRequest, StreamClaim};
use secrecy::SecretString;
use zeroize::Zeroizing;

const USAGE: &str = "usage: fake-phone [options]
  --to <host:port>     ingest address (default: the session's ingest[0])
  --video <file>       H.264 Annex B (default: crates/ingest/tests/fixtures/av.h264)
  --audio <file>       AAC ADTS (default: crates/ingest/tests/fixtures/av.aac)
  --no-audio           send video only
  --fps <n>            video frame rate (default 30); a camera off OBS's
                       30 fps, e.g. 30.014 like the S24, needs a fixture made
                       at that rate (make-sync-fixture.sh --fps)
  --video-ts-jitter-us <n>  add seeded jitter in [-n, +n] us to the video
                       timestamps (camera timestamp noise; content stays on
                       the --fps grid; default 0)
  --speed <x>          media time runs x times faster than real time (default 1)
  --fast               same as --speed 10
  --clock-ppm <n>      the phone clock runs n ppm fast (negative: slow) against
                       real time: capture timestamps, the sender's clock and
                       the pacing, like an off crystal (default 0, at most
                       +-100000)
  --loss <pct>         drop this percentage of outgoing datagrams (default 0)
  --drop-first-data <n>  also drop the first n DATA packets (default 0)
  --seed <n>           seed for --loss and --video-ts-jitter-us (default 1)
  --drop-audio-every <n>  never deliver every n-th audio frame (lost at the
                       ingest; tests silent-frame gap filling; default 0 = off)
  --loop <n>           play the clip n times back to back (default 1)
  --no-recover         never request a new session when the ingest stops
                       answering (default: request one after 3 s without an
                       answer, backing off 3, 6, 12, 24, 30 s)
  --no-renew           never renew the session before it expires (default:
                       renew it in place, SWIRL-140; needs recovery on)
  --outage <s>+<len>   simulate a network outage: from <s> seconds after the
                       stream start, drop every datagram both ways for <len>
                       seconds (repeatable; recovery sees no network then)
  --video-gap <s>+<len>  take the camera away: no video frames from <s> to
                       <s>+<len> seconds of media time (the clip's timeline
                       from the stream start; real time at --speed 1) while
                       audio keeps flowing; then the video restarts with a
                       new CONFIG at the clip's next keyframe, timestamps
                       unchanged (repeatable)
  --link <spec>        send over one more shaped link (SWIRL-201, repeatable;
                       link ids 0, 1, ... in order): kind[,delay=ms]
                       [,jitter=ms][,loss=%][,rate=kbit/s][,outage=s+len]...
                       kind wifi|cell|eth|relay|other; delay, jitter, loss and
                       rate apply on the way to the ingest, an outage (from
                       the stream start) drops both ways; seeded by --seed.
                       E.g. --link wifi,delay=20,jitter=5,loss=1,rate=8000
                       --link cell,delay=80,loss=2,outage=30+15. Without it:
                       one unshaped link, as before
  --mute <s>+<len>     replace the audio frames from <s> to <s>+<len> seconds
                       of media time by silent AAC frames (delay marker;
                       repeatable)
  --no-pacing         send every frame's datagrams at once (default: paced,
                       at most 8 DATA datagrams per ms, architecture 4.5)
  --pacing-rate <kbps> top DATA wire speed in kbit/s (default 0 = automatic)
  --latency-ms <ms>    ask the rest-api for this latency budget (SWIRL-374,
                       800..=10000; it may answer lower); default: ask none
  --privacy-scene <uuid>  the privacy button (SWIRL-441): the OBS scene uuid
                       sent at --privacy-at <s> seconds after the stream start
                       (default 0); --privacy-off-at <s> sends the off. The
                       clip must still play then (--loop); an --outage right
                       after it is the phone going offline
  --trace-dir <dir>    write the sender's per-frame timing trace there, one
                       file per session (SWIRL-194; join it with the ingest's
                       SWL_TRACE_DIR trace: scripts/trace/join-frames.py)
env: SWL_REST_API_URL, SWL_ACCESS_TOKEN, SWL_STREAM_KEY, RUST_LOG";

struct Args {
    to: Option<SocketAddr>,
    video: PathBuf,
    audio: Option<PathBuf>,
    fps: f64,
    jitter_us: u64,
    speed: f64,
    clock_ppm: i64,
    loss_pct: f64,
    drop_first_data: u64,
    drop_audio_every: usize,
    seed: u64,
    repeat: usize,
    recover: bool,
    renew: bool,
    outages: Vec<(Duration, Duration)>,
    links: Vec<fake_phone::LinkShape>,
    video_gaps: Vec<(Duration, Duration)>,
    mutes: Vec<(Duration, Duration)>,
    pacing: bool,
    pacing_rate_kbps: u32,
    trace_dir: Option<PathBuf>,
    latency_ms: Option<u32>,
    privacy_scene: Option<[u8; 16]>,
    privacy_at: Duration,
    privacy_off_at: Option<Duration>,
}

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn parse_args() -> Result<Args, String> {
    let mut a = Args {
        to: None,
        video: fixture("av.h264"),
        audio: Some(fixture("av.aac")),
        fps: 30.0,
        jitter_us: 0,
        speed: 1.0,
        clock_ppm: 0,
        loss_pct: 0.0,
        drop_first_data: 0,
        drop_audio_every: 0,
        seed: 1,
        repeat: 1,
        recover: true,
        renew: true,
        outages: Vec::new(),
        links: Vec::new(),
        video_gaps: Vec::new(),
        mutes: Vec::new(),
        pacing: true,
        pacing_rate_kbps: 0,
        latency_ms: None,
        trace_dir: None,
        privacy_scene: None,
        privacy_at: Duration::ZERO,
        privacy_off_at: None,
    };
    let mut it = std::env::args().skip(1);
    while let Some(arg) = it.next() {
        let mut value = |name: &str| it.next().ok_or_else(|| format!("{name} needs a value"));
        match arg.as_str() {
            "--to" => {
                let v = value("--to")?;
                a.to = Some(
                    v.to_socket_addrs()
                        .ok()
                        .and_then(|mut i| i.next())
                        .ok_or("--to: expected host:port")?,
                );
            }
            "--video" => a.video = value("--video")?.into(),
            "--audio" => a.audio = Some(value("--audio")?.into()),
            "--no-audio" => a.audio = None,
            "--fps" => a.fps = value("--fps")?.parse().map_err(|_| "--fps: number")?,
            "--video-ts-jitter-us" => {
                a.jitter_us = value("--video-ts-jitter-us")?
                    .parse()
                    .map_err(|_| "--video-ts-jitter-us: integer")?;
            }
            "--speed" => a.speed = value("--speed")?.parse().map_err(|_| "--speed: number")?,
            "--fast" => a.speed = 10.0,
            "--clock-ppm" => {
                a.clock_ppm = value("--clock-ppm")?
                    .parse()
                    .map_err(|_| "--clock-ppm: integer")?;
                if a.clock_ppm.abs() > fake_phone::MAX_CLOCK_PPM {
                    return Err("--clock-ppm must be within +-100000".into());
                }
            }
            "--loss" => a.loss_pct = value("--loss")?.parse().map_err(|_| "--loss: number")?,
            "--drop-first-data" => {
                a.drop_first_data = value("--drop-first-data")?
                    .parse()
                    .map_err(|_| "--drop-first-data: integer")?;
            }
            "--drop-audio-every" => {
                a.drop_audio_every = value("--drop-audio-every")?
                    .parse()
                    .map_err(|_| "--drop-audio-every: integer")?;
            }
            "--seed" => a.seed = value("--seed")?.parse().map_err(|_| "--seed: integer")?,
            "--latency-ms" => {
                a.latency_ms = Some(
                    value("--latency-ms")?
                        .parse()
                        .map_err(|_| "--latency-ms: integer")?,
                );
            }
            "--loop" => {
                a.repeat = value("--loop")?
                    .parse()
                    .map_err(|_| "--loop: positive integer")?;
                if a.repeat == 0 {
                    return Err("--loop: positive integer".into());
                }
            }
            "--no-recover" => a.recover = false,
            "--no-renew" => a.renew = false,
            "--outage" => a.outages.push(window("--outage", &value("--outage")?)?),
            "--link" => a.links.push(value("--link")?.parse()?),
            "--video-gap" => a
                .video_gaps
                .push(window("--video-gap", &value("--video-gap")?)?),
            "--mute" => a.mutes.push(window("--mute", &value("--mute")?)?),
            "--no-pacing" => a.pacing = false,
            "--pacing-rate" => {
                a.pacing_rate_kbps = value("--pacing-rate")?
                    .parse()
                    .map_err(|_| "--pacing-rate: kbit/s as an integer")?;
            }
            "--trace-dir" => a.trace_dir = Some(value("--trace-dir")?.into()),
            "--privacy-scene" => {
                a.privacy_scene = Some(
                    protocol::PrivacyCmd::parse_scene(&value("--privacy-scene")?)
                        .ok_or("--privacy-scene: a uuid, 8-4-4-4-12 hex")?,
                );
            }
            "--privacy-at" => a.privacy_at = seconds("--privacy-at", &value("--privacy-at")?)?,
            "--privacy-off-at" => {
                a.privacy_off_at = Some(seconds("--privacy-off-at", &value("--privacy-off-at")?)?);
            }
            "-h" | "--help" => return Err(String::new()),
            other => return Err(format!("unknown argument {other:?}")),
        }
    }
    if !(0.0..=100.0).contains(&a.loss_pct) {
        return Err("--loss must be 0..=100".into());
    }
    if a.fps.is_finite() && a.fps > 0.0 && a.jitter_us as f64 * 2.0 >= 1_000_000.0 / a.fps {
        return Err("--video-ts-jitter-us must be below half the frame interval".into());
    }
    if a.privacy_scene.is_none() && a.privacy_off_at.is_some() {
        return Err("--privacy-off-at needs --privacy-scene".into());
    }
    Ok(a)
}

/// Seconds (`--privacy-at`, `--privacy-off-at`).
fn seconds(flag: &str, v: &str) -> Result<Duration, String> {
    v.trim()
        .parse::<f64>()
        .ok()
        .filter(|x| x.is_finite() && *x >= 0.0)
        .map(Duration::from_secs_f64)
        .ok_or_else(|| format!("{flag}: seconds, e.g. 12.5"))
}

/// `<start seconds>+<length seconds>` of `--outage`, `--video-gap` and
/// `--mute`.
fn window(flag: &str, v: &str) -> Result<(Duration, Duration), String> {
    let err = || format!("{flag}: <start seconds>+<length seconds>, e.g. 30+10");
    let (start, len) = v.split_once('+').ok_or_else(err)?;
    let secs = |t: &str| {
        t.trim()
            .parse::<f64>()
            .ok()
            .filter(|x| x.is_finite() && *x >= 0.0)
            .map(Duration::from_secs_f64)
            .ok_or_else(err)
    };
    Ok((secs(start)?, secs(len)?))
}

fn secret_env(var: &str) -> Result<SecretString, String> {
    let v = Zeroizing::new(std::env::var(var).map_err(|_| format!("{var} is not set"))?);
    let t = v.trim();
    if t.is_empty() {
        return Err(format!("{var} is empty"));
    }
    Ok(SecretString::from(t))
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let args = match parse_args() {
        Ok(a) => a,
        Err(msg) => {
            if !msg.is_empty() {
                eprintln!("error: {msg}");
            }
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match run(args).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("error: {msg}");
            ExitCode::FAILURE
        }
    }
}

async fn run(args: Args) -> Result<(), String> {
    let video = std::fs::read(&args.video).map_err(|e| format!("{}: {e}", args.video.display()))?;
    let audio = match &args.audio {
        Some(p) => std::fs::read(p).map_err(|e| format!("{}: {e}", p.display()))?,
        None => Vec::new(),
    };
    let frames = fake_phone::load_av(&video, args.fps, &audio).map_err(|e| e.to_string())?;
    let mut frames = fake_phone::repeat_av(&frames, args.fps, args.repeat);
    fake_phone::jitter_video_ts(&mut frames, args.jitter_us, args.seed);

    let base = std::env::var("SWL_REST_API_URL").map_err(|_| "SWL_REST_API_URL is not set")?;
    let token = secret_env("SWL_ACCESS_TOKEN")?;
    let key = secret_env("SWL_STREAM_KEY")?;
    let stream_id = fake_phone::random_stream_id().ok_or("no random source for the stream id")?;
    let go_live = StreamClaim {
        stream_id: &stream_id,
        recovering: false,
    };
    let session = fake_phone::create_session(&base, &token, &key, args.latency_ms, Some(go_live))
        .await
        .map_err(|e| format!("session: {}", error_chain(&e)))?;
    let latency = match session.latency_ms {
        Some(ms) => format!("{ms} ms"),
        None => format!(
            "{} ms (fallback: the response has no latency_ms, older rest-api?)",
            session.latency_us() / 1000
        ),
    };
    println!(
        "session {} (protocol v{}, expires {}, latency budget {latency}), ingest {:?}",
        session.id, session.protocol_version, session.expires_at, session.ingest
    );

    let to = match args.to {
        Some(a) => a,
        None => {
            let (host, port) = session
                .ingest
                .first()
                .ok_or("session lists no ingest endpoint")?;
            (host.as_str(), *port)
                .to_socket_addrs()
                .ok()
                .and_then(|mut i| i.next())
                .ok_or("cannot resolve the session's ingest endpoint")?
        }
    };
    let mut config = FakePhoneConfig::for_session(to, session, frames);
    config.speed = args.speed;
    config.clock_ppm = args.clock_ppm;
    config.loss = args.loss_pct / 100.0;
    config.drop_first_data = args.drop_first_data;
    config.withhold_frames = fake_phone::every_nth_audio(&config.frames, args.drop_audio_every);
    config.seed = args.seed;
    config.outages = args.outages;
    config.links = args.links;
    if let Some(scene) = args.privacy_scene {
        config.privacy.push((args.privacy_at, Some(scene)));
        if let Some(off) = args.privacy_off_at {
            config.privacy.push((off, None));
            config.privacy.sort_by_key(|&(at, _)| at);
        }
    }
    config.video_gaps = args.video_gaps;
    config.mutes = args.mutes;
    if !args.pacing {
        config.pacing = sender::PacingConfig::off();
    }
    config.pacing_rate_kbps = args.pacing_rate_kbps;
    config.frame_trace = args.trace_dir.clone().map(sender::FrameTraceConfig::new);
    // Token and key stay in memory (zeroized on drop) for new sessions.
    config.recovery = args.recover.then(|| SessionRequest {
        base_url: base.clone(),
        access_token: token,
        stream_key: key,
        to_override: args.to,
        latency_ms: args.latency_ms,
        stream_id: Some(stream_id),
    });
    config.renew = args.renew;
    let n = config.frames.len();
    println!(
        "streaming {n} frames to {to} (speed {}x, loss {} %, first {} DATA dropped)",
        args.speed, args.loss_pct, args.drop_first_data
    );
    let report = fake_phone::run(config).await.map_err(|e| error_chain(&e))?;
    println!(
        "done: handshake {} ms, frames {} (withheld {}, dropped by the pacer {}), datagrams {} \
         (dropped {}), retransmits {} (tail probes {}), ACKs {}, NACKs {}, probes {}, keyframe \
         requests {}, unacked {}, srtt {} us",
        report.handshake.as_millis(),
        report.frames_sent,
        report.frames_withheld,
        report.frames_dropped_pacer,
        report.datagrams_sent,
        report.datagrams_dropped,
        report.retransmits,
        report.tail_probes,
        report.acks,
        report.nacks,
        report.probes,
        report.keyframe_requests,
        report.unacked_at_end,
        report.srtt_us,
    );
    for l in &report.links {
        let sh = &l.shaper;
        let (sent, srtt, share, nacked) = l.stats.map_or((0, 0, 0, 0), |s| {
            (
                s.datagrams_sent,
                s.srtt_us,
                s.video_share_permille,
                s.nacked,
            )
        });
        println!(
            "link {} ({:?}): sent {sent}, lost by the shaper {} (loss {}, rate cap {}, outage {} up / {} down),              srtt {:.1} ms, video share {:.1} %, NACKed originals {nacked}",
            l.link_id,
            l.kind,
            sh.lost + sh.queue_dropped + sh.outage_up,
            sh.lost,
            sh.queue_dropped,
            sh.outage_up,
            sh.outage_down,
            srtt as f64 / 1000.0,
            f64::from(share) / 10.0,
        );
    }
    for s in &report.sessions {
        if let Some(p) = &s.frame_trace {
            println!("frame trace (session {}): {}", s.id, p.display());
        }
    }
    if report.video_gap_frames > 0 || report.video_restarts > 0 || report.audio_frames_muted > 0 {
        println!(
            "video gaps: {} video frames withheld, {} restarts; audio frames muted {}",
            report.video_gap_frames, report.video_restarts, report.audio_frames_muted,
        );
    }
    if args.recover {
        println!(
            "renewals: {} of {} requests ({} failed), session switches {}, current session {}",
            report.renewals,
            report.renew_requests,
            report.renew_failures,
            report.session_switches,
            report
                .current_session
                .map_or_else(|| "-".to_string(), |id| id.to_string()),
        );
        println!(
            "sessions: {} (requests {}, failed {}), frames dropped while switching {}",
            report.sessions.len(),
            report.session_requests,
            report.session_request_failures,
            report.frames_dropped,
        );
        if report.live_elsewhere {
            println!("recovery ended: another phone is live with this stream key");
        }
        for s in &report.sessions {
            println!(
                "  session {}: latency {} ms, handshake {} ms, frames {}, received {}, NACKs {}, \
                 retransmits {}",
                s.id,
                s.latency_us / 1000,
                s.stats.handshake_us / 1000,
                s.stats.frames_sent,
                s.stats.received,
                s.stats.nacks,
                s.stats.retransmits,
            );
        }
    }
    Ok(())
}
