// SPDX-License-Identifier: MIT
//! Watches feeds on an ingest through a plugin connection, like the OBS
//! plugin would (manual checks, SWIRL-26 stage 4):
//!
//! ```text
//! cargo run -p feed-client --example watch -- \
//!     --ingest 127.0.0.1:7001 --dev-session plugin-sessions.json --index 0 \
//!     --slot 0=@out-key.txt --slot 1=bogus-key [--latency-ms 300] [--seconds 60]
//! ```
//!
//! `--dev-session` is the `SWL_PLUGIN_DEV_SESSIONS` file the ingest reads;
//! `--index` picks the entry. A slot's key is given inline or as `@file`
//! (first line), so real keys stay out of the shell history. Prints state
//! changes and, every second, frames and bytes per slot and the latest
//! frame's capture age (time since the phone captured it). Never prints the
//! secret; keys only as a 4-character hint.
//!
//! The secret is one-shot (§4.3): restarting this with the same entry
//! reuses nonces. Write a fresh session for every run.

use std::collections::BTreeMap;
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use feed_client::{
    Callbacks, Client, ClientConfig, Connection, DownlinkConfig, Frame, FrameTiming, FrameType,
    OutputKey, ReliabilityConfig, SlotState, Subscription,
};
use zeroize::Zeroizing;

#[derive(Default, Clone, Copy)]
struct SlotCount {
    frames: u64,
    bytes: u64,
    keyframes: u64,
    /// The latest frame's capture age (SWIRL-101).
    age_us: Option<i64>,
}

struct Print {
    counts: Arc<Mutex<BTreeMap<u8, SlotCount>>>,
    hints: BTreeMap<u8, String>,
    start: Instant,
}

impl Callbacks for Print {
    fn on_connection(&mut self, c: Connection) {
        println!(
            "{:>7.2}s connection {c:?}",
            self.start.elapsed().as_secs_f64()
        );
    }
    fn on_feed_state(&mut self, slot: u8, state: SlotState) {
        let hint = self.hints.get(&slot).map_or("?", String::as_str);
        println!(
            "{:>7.2}s slot {slot} ({hint}): {state:?}",
            self.start.elapsed().as_secs_f64()
        );
    }
    fn on_frame(&mut self, f: &Frame, timing: &FrameTiming) {
        let mut c = self.counts.lock().unwrap();
        let e = c.entry(f.feed_id).or_default();
        e.frames += 1;
        e.age_us = timing.capture_age_us;
        e.bytes += f.data.len() as u64;
        if f.frame_type == FrameType::VideoKey {
            e.keyframes += 1;
        }
    }
}

struct Args {
    ingest: String,
    dev_session: String,
    index: usize,
    slots: Vec<(u8, String)>,
    latency_ms: Option<u64>,
    seconds: Option<u64>,
}

fn usage() -> ExitCode {
    eprintln!(
        "usage: watch --ingest HOST:PORT --dev-session FILE [--index N] --slot N=KEY|N=@FILE ... \
         [--latency-ms MS] [--seconds S]"
    );
    ExitCode::from(2)
}

fn parse() -> Result<Args, String> {
    let mut a = Args {
        ingest: String::new(),
        dev_session: String::new(),
        index: 0,
        slots: Vec::new(),
        latency_ms: None,
        seconds: None,
    };
    let mut it = std::env::args().skip(1);
    while let Some(flag) = it.next() {
        let mut val = || it.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--ingest" => a.ingest = val()?,
            "--dev-session" => a.dev_session = val()?,
            "--index" => a.index = val()?.parse().map_err(|_| "bad --index")?,
            "--latency-ms" => a.latency_ms = Some(val()?.parse().map_err(|_| "bad --latency-ms")?),
            "--seconds" => a.seconds = Some(val()?.parse().map_err(|_| "bad --seconds")?),
            "--slot" => {
                let v = val()?;
                let (slot, key) = v.split_once('=').ok_or("--slot wants N=KEY or N=@FILE")?;
                let slot: u8 = slot.parse().map_err(|_| "slot must be 0..=255")?;
                let key = match key.strip_prefix('@') {
                    Some(path) => std::fs::read_to_string(path)
                        .map_err(|e| format!("cannot read key file {path}: {e}"))?
                        .lines()
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_owned(),
                    None => key.to_owned(),
                };
                a.slots.push((slot, key));
            }
            _ => return Err(format!("unknown argument {flag}")),
        }
    }
    if a.ingest.is_empty() || a.dev_session.is_empty() || a.slots.is_empty() {
        return Err("--ingest, --dev-session and at least one --slot are required".into());
    }
    Ok(a)
}

/// `(session_id, secret)` of entry `index`. Errors never quote the file.
fn load_session(path: &str, index: usize) -> Result<(u64, Zeroizing<[u8; 32]>), String> {
    let text = Zeroizing::new(
        std::fs::read_to_string(path).map_err(|e| format!("cannot read {path}: {e}"))?,
    );
    let json: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| format!("{path} is not valid JSON"))?;
    let entry = json
        .get(index)
        .ok_or_else(|| format!("{path} has no entry {index}"))?;
    let id = entry
        .get("session_id")
        .and_then(|v| v.as_str())
        .filter(|s| s.len() == 16)
        .and_then(|s| u64::from_str_radix(s, 16).ok())
        .filter(|&v| v != 0)
        .ok_or("session_id must be 16 hex characters")?;
    let secret_b64 = entry
        .get("secret")
        .and_then(|v| v.as_str())
        .ok_or("no secret")?;
    let mut secret = Zeroizing::new([0u8; 32]);
    match URL_SAFE_NO_PAD.decode_slice(secret_b64, &mut secret[..]) {
        Ok(32) => Ok((id, secret)),
        _ => Err("secret must be 32 bytes as base64url without padding".into()),
    }
}

fn main() -> ExitCode {
    let args = match parse() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("error: {e}");
            return usage();
        }
    };
    let (session_id, secret) = match load_session(&args.dev_session, args.index) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("error: {e}");
            return ExitCode::from(2);
        }
    };
    let Some((host, port)) = args.ingest.rsplit_once(':') else {
        eprintln!("error: --ingest wants HOST:PORT");
        return usage();
    };
    let Ok(port) = port.parse::<u16>() else {
        eprintln!("error: bad port in --ingest");
        return usage();
    };
    let remote = match feed_client::resolve(host.trim_matches(['[', ']']), port) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("error: cannot resolve {host}: {e}");
            return ExitCode::FAILURE;
        }
    };
    let mut entries = Vec::new();
    let mut hints = BTreeMap::new();
    for (slot, key) in &args.slots {
        let Ok(key) = OutputKey::new(key.as_str()) else {
            eprintln!("error: slot {slot}: invalid output key");
            return ExitCode::from(2);
        };
        hints.insert(*slot, key.hint());
        entries.push(Subscription { slot: *slot, key });
    }
    let mut config = ClientConfig::new(session_id, secret, remote);
    if let Some(ms) = args.latency_ms {
        config.downlink = DownlinkConfig {
            reliability: ReliabilityConfig::plugin_with_latency(ms * 1000),
            ..DownlinkConfig::default()
        };
    }
    let counts = Arc::new(Mutex::new(BTreeMap::new()));
    let start = Instant::now();
    let client = match Client::start(
        config,
        Box::new(Print {
            counts: counts.clone(),
            hints: hints.clone(),
            start,
        }),
    ) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("error: {e}");
            return ExitCode::FAILURE;
        }
    };
    if let Err(e) = client.set_subscriptions(entries) {
        eprintln!("error: {e}");
        return ExitCode::from(2);
    }
    println!(
        "plugin session {session_id:016x} -> {remote}, slots {:?}",
        hints
            .iter()
            .map(|(s, h)| format!("{s}={h}"))
            .collect::<Vec<_>>()
    );
    let mut last: BTreeMap<u8, SlotCount> = BTreeMap::new();
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let now = counts.lock().unwrap().clone();
        let s = client.stats();
        let mut line = format!(
            "{:>7.2}s {:?} in {} out {} srtt {:.1} ms lost {} |",
            start.elapsed().as_secs_f64(),
            s.connection,
            s.downlink.datagrams_in,
            s.downlink.datagrams_out,
            s.srtt_us as f64 / 1000.0,
            s.downlink.frames_lost,
        );
        for slot in hints.keys() {
            let c = now.get(slot).copied().unwrap_or_default();
            let p = last.get(slot).copied().unwrap_or_default();
            line.push_str(&format!(
                " slot {slot}: {} frames/s {} kbit/s ({} total, {} keyframes, age {})",
                c.frames - p.frames,
                (c.bytes - p.bytes) * 8 / 1000,
                c.frames,
                c.keyframes,
                c.age_us
                    .map_or("-".into(), |a| format!("{:.1} ms", a as f64 / 1000.0))
            ));
        }
        println!("{line}");
        last = now;
        if args
            .seconds
            .is_some_and(|max| start.elapsed().as_secs() >= max)
            || !client.is_running()
        {
            break;
        }
    }
    let s = client.stop();
    println!("stopped: {:?}, {:?}", s.run, s.downlink);
    ExitCode::SUCCESS
}
