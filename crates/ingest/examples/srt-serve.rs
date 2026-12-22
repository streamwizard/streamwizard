//! Dev tool: replay a captured TS to one SRT caller with the original timing.
//!
//! `cargo run -p ingest --example srt-serve -- <listen host:port> <in.ts> <in.times>`
//!
//! `in.times` has one line per message, "<send µs since start> <byte offset>"
//! (as `srt-dump` writes with `SWL_DUMP_TIMES`). Each message is the bytes
//! from its offset to the next line's. Used to bisect how players react to
//! changes in a stream's bytes or message boundaries with identical pacing.

use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [addr, ts, times] = args.as_slice() else {
        eprintln!("usage: srt-serve <host:port> <in.ts> <in.times>");
        std::process::exit(2);
    };
    let data = std::fs::read(ts).expect("read ts");
    let mut marks: Vec<(u64, usize)> = std::fs::read_to_string(times)
        .expect("read times")
        .lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            Some((it.next()?.parse().ok()?, it.next()?.parse().ok()?))
        })
        .collect();
    marks.push((marks.last().map_or(0, |m| m.0), data.len()));
    let options = srt::Options {
        latency: Some(Duration::from_millis(300)),
        payload_size: Some(1456),
        ..Default::default()
    };
    let listener =
        srt::SrtListener::bind(addr.parse().expect("host:port"), &options, 1, None).expect("bind");
    eprintln!("waiting for a caller on {addr}");
    let (socket, _) = listener.accept().expect("accept");
    let start = Instant::now();
    for w in marks.windows(2) {
        let (at, from) = w[0];
        let to = w[1].1;
        let due = start + Duration::from_micros(at);
        if let Some(wait) = due.checked_duration_since(Instant::now()) {
            std::thread::sleep(wait);
        }
        if let Err(e) = socket.send(&data[from..to]) {
            eprintln!("send: {e}");
            break;
        }
    }
    eprintln!("done after {:.1} s", start.elapsed().as_secs_f64());
}
