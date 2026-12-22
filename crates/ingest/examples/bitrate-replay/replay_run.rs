use super::*;
use std::fmt::Write as _;

fn pct(p: Option<Percentiles>, decimals: usize) -> String {
    match p {
        Some(p) => format!(
            "p50 {:.d$}  p90 {:.d$}  p99 {:.d$}  max {:.d$}",
            p.p50,
            p.p90,
            p.p99,
            p.max,
            d = decimals
        ),
        None => "-".to_owned(),
    }
}

fn opt<T: std::fmt::Display>(v: Option<T>) -> String {
    v.map_or_else(|| "-".to_owned(), |v| v.to_string())
}

/// One table row.
struct Row {
    name: String,
    summary: Summary,
    exact: String,
}

fn row_line(r: &Row) -> String {
    let q = |f: fn(&Percentiles) -> f64| {
        r.summary
            .queue_ms
            .as_ref()
            .map_or_else(|| "-".to_owned(), |p| format!("{:.0}", f(p)))
    };
    format!(
        "{:<20}{:>6}{:>10.1}{:>7}{:>7}{:>7}{:>9.1}{:>7}{:>7}{:>7}{:>7}  {}",
        r.name,
        r.summary.cuts,
        r.summary.cuts_per_min,
        opt(r.summary.target_min),
        opt(r.summary.target_mean.map(|m| m.round() as u64)),
        opt(r.summary.target_max),
        r.summary.below_s,
        q(|p| p.p50),
        q(|p| p.p90),
        q(|p| p.p99),
        q(|p| p.max),
        r.exact
    )
}

fn header_line(below: u32) -> String {
    format!(
        "{:<20}{:>6}{:>10}{:>7}{:>7}{:>7}{:>9}{:>7}{:>7}{:>7}{:>7}  {}",
        "set",
        "cuts",
        "cuts/min",
        "min",
        "mean",
        "max",
        format!("<{below} s"),
        "q p50",
        "q p90",
        "q p99",
        "q max",
        "exact"
    )
}

fn cut_list(out: &mut String, name: &str, cuts: &[ingest::bitrate::Cut]) {
    let _ = writeln!(out, "  cuts ({name}): {}", cuts.len());
    if cuts.is_empty() {
        return;
    }
    let _ = writeln!(
        out,
        "  {:>9} {:>8} {:>8} {:>11} {:>11} {:>11} {:>6}  from -> to",
        "t s", "q ms", "raw q ms", "anchor kb/s", "200ms kb/s", "500ms kb/s", "factor"
    );
    for c in cuts {
        let mut flags = String::new();
        if c.recut {
            flags.push_str(" recut");
        }
        if c.loss {
            flags.push_str(" loss");
        }
        if c.rise {
            flags.push_str(" rise");
        }
        let _ = writeln!(
            out,
            "  {:>9.3} {:>8.1} {:>8.1} {:>11.0} {:>11.0} {:>11.0} {:>6.3}  {} -> {}{}",
            c.at_us as f64 / 1e6,
            c.queue_us as f64 / 1000.0,
            c.raw_queue_us as f64 / 1000.0,
            c.anchor_bps / 1000.0,
            c.rate_short_bps / 1000.0,
            c.rate_long_bps / 1000.0,
            c.factor,
            c.from_kbps,
            c.to_kbps,
            flags
        );
    }
}

fn write_csv(path: &Path, result: &ReplayResult) -> std::io::Result<()> {
    let mut s = String::from(
        "t_s,queue_ms,recv200_kbps,recv500_kbps,target_recorded_kbps,target_replayed_kbps\n",
    );
    for x in &result.samples {
        let _ = writeln!(
            s,
            "{:.1},{},{:.0},{:.0},{},{}",
            x.t_us as f64 / 1e6,
            x.queue_us
                .map_or_else(String::new, |q| format!("{:.1}", q as f64 / 1000.0)),
            x.recv200_bps / 1000.0,
            x.recv500_bps / 1000.0,
            x.recorded_kbps,
            x.replayed_kbps
        );
    }
    std::fs::write(path, s)
}

fn describe(trace: &TraceFile) -> String {
    let h = &trace.header;
    let c = &h.config;
    let mode = if !c.enabled {
        "control OFF (no decisions recorded; the replay steps every 10 ms)".to_owned()
    } else if let Some(k) = c.fixed_kbps {
        format!("FIXED target {k} kbit/s (cuts recorded but not applied)")
    } else {
        "control on".to_owned()
    };
    let preset = h
        .tuning_preset
        .as_deref()
        .map_or_else(String::new, |p| format!(" (preset {p})"));
    let tuned = if c.tuning == Tuning::default() {
        format!("default tuning{preset}")
    } else {
        format!("NON-DEFAULT recorded tuning{preset}")
    };
    format!(
        "session {}, started {}; {mode}; floor {} / ceiling {} ({}) / start {} kbit/s; {tuned}",
        h.session,
        h.started,
        c.limits.floor_kbps,
        c.limits.ceiling_kbps,
        h.max_source,
        c.limits.start_kbps
    )
}

pub(super) fn run(args: &Args) -> Result<(), String> {
    println!("{OPEN_LOOP}\n");
    for s in &args.sets {
        println!("set {}: {}", s.name, s.changes.join(", "));
    }
    if !args.sets.is_empty() {
        println!();
    }
    let mut all: Vec<(String, Vec<Row>)> = Vec::new();
    for file in &args.files {
        let trace = bitrate_trace::read(file).map_err(|e| format!("{}: {e}", file.display()))?;
        let mut out = String::new();
        let _ = writeln!(out, "== {}", file.display());
        let _ = writeln!(out, "{}", describe(&trace));
        let complete = match trace.dropped() {
            Some(0) if !trace.truncated() => "complete, 0 events dropped".to_owned(),
            Some(n) => format!(
                "WARNING: {n} events dropped{}; a replay is not exact",
                if trace.truncated() {
                    ", truncated at the size cap"
                } else {
                    ""
                }
            ),
            None => "WARNING: no end line (copied while the session ran?); the tail may be missing"
                .to_owned(),
        };
        let bad = if trace.bad_lines > 0 {
            format!(", {} unreadable lines skipped", trace.bad_lines)
        } else {
            String::new()
        };
        let _ = writeln!(out, "recording: {complete}{bad}");
        let span = span(&trace);
        let default = replay(&trace, Tuning::default());
        let sig = signals(&trace, &default.samples);
        let _ = writeln!(
            out,
            "input: {:.1} s, {} DATA packets\n  arrival gaps ms: {}; gaps >= {}/{}/{} ms: {}/{}/{}\n  recv 200 ms kbit/s: {}\n  recv 500 ms kbit/s: {}",
            sig.duration_s,
            sig.packets,
            pct(sig.gap_ms, 1),
            GAP_THRESHOLDS_US[0] / 1000,
            GAP_THRESHOLDS_US[1] / 1000,
            GAP_THRESHOLDS_US[2] / 1000,
            sig.gaps_ge[0],
            sig.gaps_ge[1],
            sig.gaps_ge[2],
            pct(sig.recv200_kbps, 0),
            pct(sig.recv500_kbps, 0),
        );
        let mut rows = Vec::new();
        let rec_cuts = recorded_cuts(&trace);
        rows.push(Row {
            name: "recorded".to_owned(),
            summary: summarize(
                &recorded_emits(&trace),
                rec_cuts.len(),
                None,
                span,
                args.below_kbps,
            ),
            exact: String::new(),
        });
        let mut results = vec![("default".to_owned(), default)];
        for s in &args.sets {
            results.push((s.name.clone(), replay(&trace, s.tuning)));
        }
        for (name, r) in &results {
            let exact = if bitrate_replay::synthetic_steps(&trace) {
                "- (control off: steps every 10 ms)".to_owned()
            } else if r.tuning == trace.header.config.tuning {
                let e = exactness(&trace, r);
                match (e.emits, e.cuts) {
                    (Some(true), Some(true)) => "yes".to_owned(),
                    (None, Some(true)) => "yes (cuts; fixed target)".to_owned(),
                    _ => "NO (dropped events or truncated?)".to_owned(),
                }
            } else {
                "-".to_owned()
            };
            rows.push(Row {
                name: name.clone(),
                summary: summarize(
                    &r.emits,
                    r.cuts.len(),
                    Some(&r.samples),
                    span,
                    args.below_kbps,
                ),
                exact,
            });
        }
        let _ = writeln!(out, "\n{}", header_line(args.below_kbps));
        for r in &rows {
            let _ = writeln!(out, "{}", row_line(r));
        }
        let _ = writeln!(
            out,
            "(targets in kbit/s, time-weighted over the time with a target; q = queue estimate in ms, every 100 ms)"
        );
        if args.cuts {
            let _ = writeln!(out);
            cut_list(&mut out, "recorded", &rec_cuts);
            for (name, r) in &results {
                cut_list(&mut out, name, &r.cuts);
            }
        }
        if let Some(dir) = &args.csv_dir {
            std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            let stem = file
                .file_stem()
                .map_or_else(|| "trace".into(), |s| s.to_string_lossy().into_owned());
            for (name, r) in &results {
                let path = dir.join(format!("{stem}.{name}.csv"));
                write_csv(&path, r).map_err(|e| format!("{}: {e}", path.display()))?;
                let _ = writeln!(out, "csv: {}", path.display());
            }
        }
        println!("{out}");
        all.push((
            file.file_name()
                .map_or_else(String::new, |n| n.to_string_lossy().into_owned()),
            rows,
        ));
    }
    if all.len() > 1 {
        println!("== comparison ({OPEN_LOOP_SHORT})");
        println!("{:<40}{}", "file", header_line(args.below_kbps));
        for (file, rows) in &all {
            for r in rows {
                println!("{file:<40}{}", row_line(r));
            }
        }
    }
    Ok(())
}
