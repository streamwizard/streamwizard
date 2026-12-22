//! Dev tool: pull the ingest's SRT output as an OBS caller would and write the
//! raw MPEG-TS bytes, unmodified, to a file (ffmpeg would remux them).
//!
//! `cargo run -p ingest --example srt-dump -- <host:port> <seconds> <out.ts>`
//! with the output key in `SWL_OUTPUT_KEY` (kept out of argv and logs).
//! `SWL_DUMP_TIMES=<file>` also writes each message's arrival time.

use std::fs::File;
use std::io::Write;
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [addr, secs, out] = args.as_slice() else {
        eprintln!("usage: srt-dump <host:port> <seconds> <out.ts>  (env SWL_OUTPUT_KEY)");
        std::process::exit(2);
    };
    let addr = addr.parse().expect("host:port");
    let secs: u64 = secs.parse().expect("seconds");
    let key = std::env::var("SWL_OUTPUT_KEY").expect("SWL_OUTPUT_KEY");
    let options = srt::Options {
        latency: Some(Duration::from_millis(300)),
        stream_id: Some(key),
        recv_timeout: Some(Duration::from_secs(2)),
        ..Default::default()
    };
    let socket = srt::SrtSocket::connect(addr, &options).expect("connect");
    let mut file = File::create(out).expect("create output");
    // Optional: one line per message, "<arrival µs since start> <byte offset>".
    let mut times = std::env::var("SWL_DUMP_TIMES")
        .ok()
        .map(|p| File::create(p).expect("create times file"));
    let (start, mut bytes, mut messages) = (Instant::now(), 0usize, 0usize);
    let mut buf = [0u8; 1500];
    while start.elapsed() < Duration::from_secs(secs) {
        match socket.recv(&mut buf) {
            Ok(n) => {
                if let Some(t) = times.as_mut() {
                    writeln!(t, "{} {}", start.elapsed().as_micros(), bytes).expect("write times");
                }
                file.write_all(&buf[..n]).expect("write");
                bytes += n;
                messages += 1;
            }
            Err(e) => {
                eprintln!("recv: {e}");
                break;
            }
        }
    }
    eprintln!(
        "{messages} messages, {bytes} bytes in {:.1} s",
        start.elapsed().as_secs_f64()
    );
}
