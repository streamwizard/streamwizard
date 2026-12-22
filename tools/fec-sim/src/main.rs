//! SWIRL-45 spike tool. Not product code.
//!
//! ```sh
//! nice -n 19 cargo run --release -- sim [--quick] [--only E1,E2]   # loss simulation, markdown to stdout
//! nice -n 19 cargo run --release -- sim --models m.csv             # the same with measured models (loss-stats.py --models)
//! nice -n 19 cargo run --release -- bench                          # codec throughput, 3 repetitions
//! nice -n 19 cargo run --release -- verify                         # real codecs agree with the sim's decode rules
//! ```

mod bench;
mod loss;
mod sim;
mod verify;

use loss::LossModel;
use sim::{Adaptive, Cfg, LinkCfg, Nack, Policy, Protect, Res, Scheme};
use std::sync::{Mutex, OnceLock};
use std::sync::atomic::{AtomicUsize, Ordering};

const THREADS: usize = 4;

/// `sim --models FILE.csv` (SWIRL-279): these replace [`builtin`] in E1, E2,
/// E3, E5, E6 and E7. E4 (two links) keeps the built-in models. Rows named
/// `"<name> return"` are only return paths (E3), never forward models.
static FILE_MODELS: OnceLock<Vec<LossModel>> = OnceLock::new();

/// The forward models: the file's (without return rows) or the built-in ones.
fn models() -> Vec<LossModel> {
    match FILE_MODELS.get() {
        Some(f) => f.iter().filter(|m| !m.name.ends_with(" return")).cloned().collect(),
        None => builtin(),
    }
}

/// An experiment's `(model, rtt, budget)` cases; with `--models`, every
/// forward file model with each distinct `(rtt, budget)` of the cases.
fn cases_of(cases: &[(&str, f64, f64)]) -> Vec<(LossModel, f64, f64)> {
    if FILE_MODELS.get().is_none() {
        return cases.iter().map(|&(m, r, b)| (model(m), r, b)).collect();
    }
    let file = models();
    let mut rb: Vec<(f64, f64)> = Vec::new();
    for &(_, r, b) in cases {
        if !rb.contains(&(r, b)) {
            rb.push((r, b));
        }
    }
    file.into_iter().flat_map(|m| rb.iter().map(move |&(r, b)| (m.clone(), r, b))).collect()
}

fn builtin() -> Vec<LossModel> {
    vec![
        LossModel::uniform("U1 uniform 1%", 0.01),
        LossModel::uniform("U5 uniform 5%", 0.05),
        LossModel::ge("GE-short 5ms bursts", 495.0, 5.0, 0.0, 1.0),
        LossModel::ge("GE-med 20ms bursts", 980.0, 20.0, 0.001, 1.0),
        LossModel::ge("GE-long 60ms bursts", 1940.0, 60.0, 0.001, 0.8),
        LossModel::ge("GE-heavy 30ms/300ms", 300.0, 30.0, 0.005, 0.7),
        LossModel::drop("Drop200 /10s", 0.002, 200.0, 10_000.0),
        LossModel::drop("Drop500 /10s", 0.002, 500.0, 10_000.0),
        LossModel::drop("Drop1000 /10s", 0.002, 1000.0, 10_000.0),
    ]
}

fn model(name: &str) -> LossModel {
    builtin().into_iter().find(|m| m.name.starts_with(name)).expect(name)
}

fn rs(k: usize, ratio: f64) -> Scheme {
    Scheme::Rs { k, ratio }
}

fn schemes() -> Vec<Policy> {
    vec![
        Policy::simple("none (NACK only)", Scheme::None),
        Policy::simple("XOR row k=10 (10%)", Scheme::XorRow { k: 10 }),
        Policy::simple("XOR row k=5 (20%)", Scheme::XorRow { k: 5 }),
        Policy::simple("XOR col 10x10 (10%)", Scheme::Xor2D { l: 10, d: 10, rows: false, flush_ms: 200.0 }),
        Policy::simple("XOR 2D 10x10 (20%)", Scheme::Xor2D { l: 10, d: 10, rows: true, flush_ms: 200.0 }),
        Policy::simple("RS k<=20 10%", rs(20, 0.10)),
        Policy::simple("RS k<=20 20%", rs(20, 0.20)),
        Policy::simple("RS k<=64 10%", rs(64, 0.10)),
        Policy::simple("RS k<=64 20%", rs(64, 0.20)),
    ]
}

fn adaptive() -> Policy {
    Policy { name: "adaptive RS".into(), adaptive: Some(Adaptive::DEFAULT), ..Policy::simple("", Scheme::None) }
}

fn single(m: &LossModel, rev: &LossModel, owd: f64, budget: f64, rate: f64, nack: Nack, dur: f64) -> Cfg {
    Cfg {
        dur_ms: dur,
        rate_kbps: rate,
        headroom: 1.25,
        budget_ms: budget,
        links: vec![LinkCfg { owd_ms: owd, fwd: m.clone(), rev: rev.clone(), share: 1.0 }],
        nack,
        detect_dead_ms: 300.0,
        seed: 0,
    }
}

struct Job {
    key: usize,
    cfg: Cfg,
    pol: Policy,
}

/// Runs every job for `seeds` seeds on THREADS threads; returns (mean, worst) per key.
fn run_all(jobs: Vec<Job>, seeds: u64) -> Vec<(Res, Res)> {
    let nkeys = jobs.iter().map(|j| j.key).max().map_or(0, |k| k + 1);
    let tasks: Vec<(usize, u64)> = (0..jobs.len()).flat_map(|j| (0..seeds).map(move |s| (j, s))).collect();
    let out: Mutex<Vec<Vec<Res>>> = Mutex::new(vec![Vec::new(); nkeys]);
    let next = AtomicUsize::new(0);
    std::thread::scope(|sc| {
        for _ in 0..THREADS {
            sc.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= tasks.len() {
                        break;
                    }
                    let (j, s) = tasks[i];
                    let mut cfg = jobs[j].cfg.clone();
                    cfg.seed = 1000 * s + 17;
                    let r = sim::run(&cfg, &jobs[j].pol);
                    out.lock().unwrap()[jobs[j].key].push(r);
                }
            });
        }
    });
    out.into_inner().unwrap().iter().map(|v| sim::mean(v)).collect()
}

fn pct(x: f64) -> String {
    if x == 0.0 { "0".into() } else if x < 0.001 { format!("{x:.4}") } else if x < 0.1 { format!("{x:.3}") } else { format!("{x:.2}") }
}

struct Opts {
    seeds: u64,
    dur: f64,
    only: Option<Vec<String>>,
}

impl Opts {
    fn want(&self, e: &str) -> bool {
        self.only.as_ref().is_none_or(|v| v.iter().any(|x| x == e))
    }
}

/// E1: single link, RTT 60 ms, 2 s budget, 6 Mbit/s: every scheme x every
/// loss model x NACK off / one round / full.
fn e1(o: &Opts) {
    println!("\n## E1: schemes x loss models (single link, RTT 60 ms, budget 2 s, 6 Mbit/s, {} seeds x {} s)\n", o.seeds, o.dur / 1000.0);
    let ms = models();
    let ps = schemes();
    let modes = [Nack::Off, Nack::One, Nack::Full];
    let mut jobs = Vec::new();
    for (mi, m) in ms.iter().enumerate() {
        for (pi, p) in ps.iter().enumerate() {
            for (ni, &n) in modes.iter().enumerate() {
                let key = (mi * ps.len() + pi) * 3 + ni;
                jobs.push(Job { key, cfg: single(m, m, 30.0, 2000.0, 6000.0, n, o.dur), pol: p.clone() });
            }
        }
    }
    let r = run_all(jobs, o.seeds);
    println!("Residual = data packets not delivered by their release time, % of data packets. Frames lost and freeze with full NACK.");
    println!("Overhead = parity (and with NACK: retransmit) bytes as % of media bytes. Delays = recovery time minus the time the packet would have arrived.\n");
    println!("| Loss model | Scheme | Lost before repair % | Residual: FEC only | FEC + 1 NACK round | FEC + full NACK | Video frames lost /min | Freeze s/min | Parity % | Total overhead % (full) | FEC repair delay mean / p95 ms | NACK repair delay mean ms |");
    println!("|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (mi, m) in ms.iter().enumerate() {
        for (pi, p) in ps.iter().enumerate() {
            let k = (mi * ps.len() + pi) * 3;
            let (off, one, full) = (&r[k].0, &r[k + 1].0, &r[k + 2].0);
            println!(
                "| {} | {} | {} | {} | {} | {} | {:.2} | {:.2} | {:.1} | {:.1} | {:.0} / {:.0} | {:.0} |",
                m.name,
                p.name,
                pct(off.lost_pct()),
                pct(off.residual_pct()),
                pct(one.residual_pct()),
                pct(full.residual_pct()),
                full.video_lost_per_min(),
                full.freeze_s_per_min(),
                100.0 * full.overhead_parity(),
                100.0 * full.overhead_total(),
                off.fec_delay_mean,
                off.fec_delay_p95,
                full.nack_delay_mean
            );
        }
    }
}

fn row_common(name: &str, p: &str, r: &(Res, Res)) -> String {
    format!(
        "| {name} | {p} | {} | {} | {:.2} | {:.2} (worst {:.2}) | {:.2} | {:.1} | {:.1} | {:.0} |",
        pct(r.0.lost_pct()),
        pct(r.0.residual_pct()),
        r.0.video_lost_per_min(),
        r.0.freeze_s_per_min(),
        r.1.freeze_s_per_min(),
        r.0.audio_lost_per_min(),
        100.0 * r.0.overhead_parity(),
        100.0 * r.0.overhead_total(),
        r.0.max_queue_ms
    )
}

const COMMON_HDR: &str = "| Case | Policy | Lost before repair % | Residual % | Video frames lost /min | Freeze s/min | Audio frames lost /min | Parity % | Total overhead % | Max queue ms |\n|---|---|---|---|---|---|---|---|---|---|";

/// E2: RTT x budget sensitivity, full NACK.
fn e2(o: &Opts) {
    println!("\n## E2: RTT x latency budget (single link, 6 Mbit/s, full NACK, {} seeds)\n", o.seeds);
    let ms = if FILE_MODELS.get().is_some() { models() } else { vec![model("U5"), model("GE-med"), model("GE-heavy"), model("Drop500")] };
    let rtts = [60.0, 150.0, 300.0, 600.0];
    let budgets = [800.0, 2000.0, 4000.0];
    let ps = vec![
        Policy::simple("none (NACK only)", Scheme::None),
        Policy::simple("RS k<=20 20%", rs(20, 0.20)),
        Policy::simple("RS k<=64 20%", rs(64, 0.20)),
        adaptive(),
    ];
    let mut jobs = Vec::new();
    let mut names = Vec::new();
    for m in &ms {
        for &rtt in &rtts {
            for &b in &budgets {
                for p in &ps {
                    let key = names.len();
                    names.push((format!("{} / RTT {rtt:.0} / budget {:.1} s", m.name, b / 1000.0), p.name.clone()));
                    jobs.push(Job { key, cfg: single(m, m, rtt / 2.0, b, 6000.0, Nack::Full, o.dur), pol: p.clone() });
                }
            }
        }
    }
    let r = run_all(jobs, o.seeds);
    println!("{COMMON_HDR}");
    for (i, (c, p)) in names.iter().enumerate() {
        println!("{}", row_common(c, p, &r[i]));
    }
}

/// E3: return path loss (NACKs and FEEDBACK lost).
fn e3(o: &Opts) {
    // (case name, forward, return)
    let runs: Vec<(String, LossModel, LossModel)> = match FILE_MODELS.get() {
        None => {
            println!("\n## E3: return-path loss (single link, forward GE-med, full NACK, {} seeds)\n", o.seeds);
            let fwd = model("GE-med");
            [
                ("return = forward model", model("GE-med")),
                ("return 20% uniform", LossModel::uniform("U20", 0.20)),
                ("return GE-heavy", model("GE-heavy")),
            ]
            .into_iter()
            .map(|(rn, rev)| (rn.to_string(), fwd.clone(), rev))
            .collect()
        }
        // Each forward row with itself as the return path, and with the
        // row named "<name> return" (loss-stats.py --phone) when there is one.
        Some(file) => {
            println!("\n## E3: return-path loss (single link, forward and return from the --models file, full NACK, {} seeds)\n", o.seeds);
            let mut v = Vec::new();
            for f in &models() {
                v.push((format!("{} / return = forward", f.name), f.clone(), f.clone()));
                let rn = format!("{} return", f.name);
                if let Some(r) = file.iter().find(|m| m.name == rn) {
                    v.push((format!("{} / {}", f.name, r.name), f.clone(), r.clone()));
                }
            }
            v
        }
    };
    let cases = [(150.0, 2000.0), (300.0, 800.0)];
    let ps = vec![Policy::simple("none (NACK only)", Scheme::None), Policy::simple("RS k<=64 20%", rs(64, 0.20)), adaptive()];
    let mut jobs = Vec::new();
    let mut names = Vec::new();
    for (rn, fwd, rev) in &runs {
        for &(rtt, b) in &cases {
            for p in &ps {
                let key = names.len();
                names.push((format!("{rn} / RTT {rtt:.0} / budget {:.1} s", b / 1000.0), p.name.clone()));
                jobs.push(Job { key, cfg: single(fwd, rev, rtt / 2.0, b, 6000.0, Nack::Full, o.dur), pol: p.clone() });
            }
        }
    }
    let r = run_all(jobs, o.seeds);
    println!("{COMMON_HDR}");
    for (i, (c, p)) in names.iter().enumerate() {
        println!("{}", row_common(c, p, &r[i]));
    }
}

/// E4: two bonded links.
fn e4(o: &Opts) {
    println!("\n## E4: two bonded links (equal shares; one-way 30/45 ms and 2 s budget unless stated; h = capacity / wire rate; full NACK; dead link noticed after 300 ms; {} seeds)\n", o.seeds);
    let clean = LossModel::uniform("U0.2", 0.002);
    // Headroom 2.0 in the drop cases: B alone can carry the stream, as the
    // sim has no bitrate controller to cut when a link goes away.
    let cases: Vec<(&str, LossModel, LossModel, f64, f64, f64, f64)> = vec![
        ("both GE-med, h 1.25", model("GE-med"), model("GE-med"), 1.25, 30.0, 45.0, 2000.0),
        ("both GE-heavy, h 1.25", model("GE-heavy"), model("GE-heavy"), 1.25, 30.0, 45.0, 2000.0),
        ("A GE-heavy, B 0.2%, h 1.25", model("GE-heavy"), clean.clone(), 1.25, 30.0, 45.0, 2000.0),
        ("A Drop200, B 0.2%, h 2.0", model("Drop200"), clean.clone(), 2.0, 30.0, 45.0, 2000.0),
        ("A Drop1000, B 0.2%, h 2.0", model("Drop1000"), clean.clone(), 2.0, 30.0, 45.0, 2000.0),
        ("both GE-heavy, h 1.25, owd 150/200, 0.8 s", model("GE-heavy"), model("GE-heavy"), 1.25, 150.0, 200.0, 800.0),
        ("A Drop1000, B 0.2%, h 2.0, owd 150/200, 0.8 s", model("Drop1000"), clean.clone(), 2.0, 150.0, 200.0, 800.0),
    ];
    let mut dup = Policy::simple("dup key + audio (§4.6)", Scheme::None);
    dup.key_dup = true;
    dup.audio_dup_ms = Some(0.0);
    let mut rsdup = Policy::simple("RS k<=64 20% + audio dup", rs(64, 0.20));
    rsdup.audio_dup_ms = Some(0.0);
    let mut rs50 = Policy::simple("RS k<=64 50% + audio dup", rs(64, 0.50));
    rs50.audio_dup_ms = Some(0.0);
    let ps = vec![Policy::simple("none (NACK only)", Scheme::None), dup, Policy::simple("RS k<=64 20%", rs(64, 0.20)), rsdup, rs50];
    let mut jobs = Vec::new();
    let mut names = Vec::new();
    for (cn, a, b, h, oa, ob, bud) in &cases {
        for p in &ps {
            let key = names.len();
            names.push((cn.to_string(), p.name.clone()));
            let cfg = Cfg {
                dur_ms: o.dur,
                rate_kbps: 6000.0,
                headroom: *h,
                budget_ms: *bud,
                links: vec![
                    LinkCfg { owd_ms: *oa, fwd: a.clone(), rev: a.clone(), share: 0.5 },
                    LinkCfg { owd_ms: *ob, fwd: b.clone(), rev: b.clone(), share: 0.5 },
                ],
                nack: Nack::Full,
                detect_dead_ms: 300.0,
                seed: 0,
            };
            jobs.push(Job { key, cfg, pol: p.clone() });
        }
    }
    let r = run_all(jobs, o.seeds);
    println!("{COMMON_HDR}");
    for (i, (c, p)) in names.iter().enumerate() {
        println!("{}", row_common(c, p, &r[i]));
    }
}

/// E5: per class, where FEC matters (few NACK rounds).
fn e5(o: &Opts) {
    println!("\n## E5: per class (single link, full NACK, {} seeds)\n", o.seeds);
    let cases = [
        ("GE-long", 300.0, 800.0),
        ("GE-heavy", 300.0, 800.0),
        ("GE-heavy", 60.0, 2000.0),
        ("U5", 600.0, 2000.0),
    ];
    let mk = |name: &str, scheme: Scheme, protect: Protect, adup: Option<f64>| Policy {
        name: name.into(),
        scheme,
        protect,
        audio_dup_ms: adup,
        key_dup: false,
        adaptive: None,
    };
    let ps = vec![
        mk("none (NACK only)", Scheme::None, Protect::AllVideo, None),
        mk("audio dup +30 ms only", Scheme::None, Protect::AllVideo, Some(30.0)),
        mk("RS 30% keyframes only", rs(64, 0.30), Protect::KeyOnly, None),
        mk("RS 20% all video", rs(64, 0.20), Protect::AllVideo, None),
        mk("RS 20% all video + audio dup", rs(64, 0.20), Protect::AllVideo, Some(30.0)),
        adaptive(),
    ];
    let mut jobs = Vec::new();
    let mut names = Vec::new();
    for (lm, rtt, b) in cases_of(&cases) {
        for p in &ps {
            let key = names.len();
            names.push((format!("{} / RTT {rtt:.0} / budget {:.1} s", lm.name, b / 1000.0), p.name.clone()));
            jobs.push(Job { key, cfg: single(&lm, &lm, rtt / 2.0, b, 6000.0, Nack::Full, o.dur), pol: p.clone() });
        }
    }
    let r = run_all(jobs, o.seeds);
    println!("{COMMON_HDR}");
    for (i, (c, p)) in names.iter().enumerate() {
        println!("{}", row_common(c, p, &r[i]));
    }
}

/// E7: block span vs burst length: per-frame RS against RS over time windows.
fn e7(o: &Opts) {
    println!("\n## E7: FEC block span vs burst length (single link, 6 Mbit/s, full NACK, {} seeds)\n", o.seeds);
    let cases = [("GE-med", 300.0, 800.0), ("GE-long", 300.0, 800.0), ("GE-long", 600.0, 2000.0), ("GE-heavy", 300.0, 800.0)];
    let mut ps = vec![Policy::simple("none (NACK only)", Scheme::None), Policy::simple("RS per frame k<=64 20%", rs(64, 0.20))];
    for span in [100.0, 200.0, 400.0] {
        for ratio in [0.2, 0.4] {
            ps.push(Policy::simple(&format!("RS span {span:.0} ms {:.0}%", ratio * 100.0), Scheme::RsSpan { span_ms: span, ratio }));
        }
    }
    let mut jobs = Vec::new();
    let mut names = Vec::new();
    for (lm, rtt, b) in cases_of(&cases) {
        for p in &ps {
            let key = names.len();
            names.push((format!("{} / RTT {rtt:.0} / budget {:.1} s", lm.name, b / 1000.0), p.name.clone()));
            jobs.push(Job { key, cfg: single(&lm, &lm, rtt / 2.0, b, 6000.0, Nack::Full, o.dur), pol: p.clone() });
        }
    }
    let r = run_all(jobs, o.seeds);
    println!("{COMMON_HDR}");
    for (i, (c, p)) in names.iter().enumerate() {
        println!("{}", row_common(c, p, &r[i]));
    }
}

/// E6: 2.5 Mbit/s (fewer packets per burst).
fn e6(o: &Opts) {
    println!("\n## E6: 2.5 Mbit/s (single link, full NACK, {} seeds)\n", o.seeds);
    let cases = [("GE-med", 60.0, 2000.0), ("GE-heavy", 60.0, 2000.0), ("GE-heavy", 300.0, 800.0), ("U5", 300.0, 800.0)];
    let ps = vec![
        Policy::simple("none (NACK only)", Scheme::None),
        Policy::simple("XOR row k=5 (20%)", Scheme::XorRow { k: 5 }),
        Policy::simple("RS k<=20 20%", rs(20, 0.20)),
        Policy::simple("RS k<=64 20%", rs(64, 0.20)),
        adaptive(),
    ];
    let mut jobs = Vec::new();
    let mut names = Vec::new();
    for (lm, rtt, b) in cases_of(&cases) {
        for p in &ps {
            let key = names.len();
            names.push((format!("{} / RTT {rtt:.0} / budget {:.1} s", lm.name, b / 1000.0), p.name.clone()));
            jobs.push(Job { key, cfg: single(&lm, &lm, rtt / 2.0, b, 2500.0, Nack::Full, o.dur), pol: p.clone() });
        }
    }
    let r = run_all(jobs, o.seeds);
    println!("{COMMON_HDR}");
    for (i, (c, p)) in names.iter().enumerate() {
        println!("{}", row_common(c, p, &r[i]));
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = args.first().map(String::as_str).unwrap_or("sim");
    match cmd {
        "sim" => {
            let quick = args.iter().any(|a| a == "--quick");
            let only = args.iter().position(|a| a == "--only").and_then(|i| args.get(i + 1)).map(|s| s.split(',').map(String::from).collect());
            let o = Opts { seeds: if quick { 2 } else { 10 }, dur: if quick { 30_000.0 } else { 120_000.0 }, only };
            if let Some(i) = args.iter().position(|a| a == "--models") {
                let Some(path) = args.get(i + 1) else {
                    eprintln!("--models needs a CSV file");
                    std::process::exit(2);
                };
                match std::fs::read_to_string(path).map_err(|e| e.to_string()).and_then(|t| loss::parse_models(&t)) {
                    Ok(m) if m.iter().all(|m| m.name.ends_with(" return")) => {
                        eprintln!("--models {path}: only return rows");
                        std::process::exit(2);
                    }
                    Ok(m) => FILE_MODELS.set(m).expect("set once"),
                    Err(e) => {
                        eprintln!("--models {path}: {e}");
                        std::process::exit(2);
                    }
                }
            }
            println!("# fec-sim results\n");
            if FILE_MODELS.get().is_some() {
                println!("Loss models from the --models file (E1-E3, E5-E7; E4 keeps the built-in models).\n");
            }
            println!("Loss models (time-based; mean loss of the GE part, share of time in drops):\n");
            println!("| Model | Mean good ms | Mean bad ms | p good | p bad | Mean loss | Drops |\n|---|---|---|---|---|---|---|");
            for m in FILE_MODELS.get().cloned().unwrap_or_else(builtin) {
                println!(
                    "| {} | {} | {} | {} | {} | {:.2} % | {} |",
                    m.name,
                    m.mean_good_ms,
                    m.mean_bad_ms,
                    m.p_good,
                    m.p_bad,
                    100.0 * m.mean_loss(),
                    if m.drop_ms > 0.0 { format!("{} ms every ~{} s ({:.0} % of time)", m.drop_ms, m.drop_every_ms / 1000.0, 100.0 * m.drop_share()) } else { "-".into() }
                );
            }
            let t0 = std::time::Instant::now();
            if o.want("E1") {
                e1(&o);
            }
            if o.want("E2") {
                e2(&o);
            }
            if o.want("E3") {
                e3(&o);
            }
            if o.want("E4") {
                e4(&o);
            }
            if o.want("E5") {
                e5(&o);
            }
            if o.want("E6") {
                e6(&o);
            }
            if o.want("E7") {
                e7(&o);
            }
            eprintln!("sim done in {:.1} s", t0.elapsed().as_secs_f64());
        }
        "bench" => bench::run(),
        "bench-rs" => bench::run_rs(),
        "pace" => {
            let n = |i: usize, d: f64| args.get(i).and_then(|v| v.parse().ok()).unwrap_or(d);
            bench::pace(n(1, 600.0), n(2, 64.0) as usize, n(3, 13.0) as usize);
        }
        "verify" => verify::run(),
        _ => eprintln!("usage: fec-sim sim [--quick] [--only E1,E2,...] [--models FILE.csv] | bench | bench-rs | pace [secs] [k] [m] | verify"),
    }
}
