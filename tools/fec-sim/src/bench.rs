//! Encode/decode throughput of XOR, two RS crates and RaptorQ on this PC.
//! Single thread. The phone is NOT measured here.

use crate::loss::Rng;
use std::time::Instant;

/// 2-byte length + 23 B media header + 1127 B fragment (see sim.rs).
pub const SHARD: usize = 1152;
const REPS: usize = 3;
const MIN_SECS: f64 = 0.4;

fn shards(k: usize, rng: &mut Rng) -> Vec<Vec<u8>> {
    (0..k).map(|_| (0..SHARD).map(|_| rng.u64() as u8).collect()).collect()
}

pub fn xor_into(acc: &mut [u8], x: &[u8]) {
    // Chunked so the compiler vectorizes it.
    for (a, b) in acc.chunks_exact_mut(32).zip(x.chunks_exact(32)) {
        for i in 0..32 {
            a[i] ^= b[i];
        }
    }
    let r = acc.len() / 32 * 32;
    for i in r..acc.len() {
        acc[i] ^= x[i];
    }
}

/// Runs `f` (one block) until MIN_SECS passed; returns MB/s of source data.
fn time_it(k: usize, mut f: impl FnMut()) -> f64 {
    for _ in 0..3 {
        f();
    }
    let t0 = Instant::now();
    let mut n = 0u64;
    while t0.elapsed().as_secs_f64() < MIN_SECS {
        for _ in 0..16 {
            f();
        }
        n += 16;
    }
    let secs = t0.elapsed().as_secs_f64();
    (n as f64 * (k * SHARD) as f64) / secs / 1e6
}

fn report(name: &str, k: usize, m: usize, what: &str, v: &mut [f64]) {
    v.sort_by(f64::total_cmp);
    let med = v[v.len() / 2];
    // Media at 6 Mbit/s = 0.75 MB/s.
    println!(
        "| {name} | {k} | {m} | {what} | {} | {:.0} | {:.3} % |",
        v.iter().map(|x| format!("{x:.0}")).collect::<Vec<_>>().join(" / "),
        med,
        100.0 * 0.75 / med
    );
}

pub fn run() {
    let mut rng = Rng::new(7);
    println!("# fec-sim bench (this PC, single thread, shard {SHARD} B, {REPS} repetitions, machine shared with other sessions)\n");
    println!("Throughput in MB/s of source (media) data. CPU share = one core's share needed for 6 Mbit/s (0.75 MB/s) at the median.\n");
    println!("| Codec | k | m | Op | MB/s (3 runs) | Median MB/s | Core share at 6 Mbit/s |");
    println!("|---|---|---|---|---|---|---|");
    // XOR (m = 1).
    for &k in &[5usize, 10, 20] {
        let data = shards(k, &mut rng);
        let mut enc = Vec::new();
        let mut dec = Vec::new();
        for _ in 0..REPS {
            enc.push(time_it(k, || {
                let mut p = vec![0u8; SHARD];
                for s in &data {
                    xor_into(&mut p, s);
                }
                std::hint::black_box(&p);
            }));
            let mut parity = vec![0u8; SHARD];
            for s in &data {
                xor_into(&mut parity, s);
            }
            dec.push(time_it(k, || {
                let mut r = parity.clone();
                for s in &data[1..] {
                    xor_into(&mut r, s);
                }
                std::hint::black_box(&r);
            }));
        }
        report("XOR", k, 1, "encode", &mut enc);
        report("XOR", k, 1, "decode 1 lost", &mut dec);
    }
    let rs_cfgs = [(10usize, 2usize), (20, 2), (20, 4), (64, 7), (64, 13), (128, 26)];
    // reed-solomon-simd
    for &(k, m) in &rs_cfgs {
        let data = shards(k, &mut rng);
        let mut enc = Vec::new();
        let mut dec = Vec::new();
        let recovery = reed_solomon_simd::encode(k, m, &data).unwrap();
        let mut e = reed_solomon_simd::ReedSolomonEncoder::new(k, m, SHARD).unwrap();
        let mut d = reed_solomon_simd::ReedSolomonDecoder::new(k, m, SHARD).unwrap();
        for _ in 0..REPS {
            enc.push(time_it(k, || {
                e.reset(k, m, SHARD).unwrap();
                for s in &data {
                    e.add_original_shard(s).unwrap();
                }
                let r = e.encode().unwrap();
                std::hint::black_box(r.recovery(0));
            }));
            // Worst case: m data shards lost, all m recovery shards used.
            dec.push(time_it(k, || {
                d.reset(k, m, SHARD).unwrap();
                for (i, s) in data.iter().enumerate().skip(m) {
                    d.add_original_shard(i, s).unwrap();
                }
                for (i, r) in recovery.iter().enumerate() {
                    d.add_recovery_shard(i, r).unwrap();
                }
                let r = d.decode().unwrap();
                std::hint::black_box(r.restored_original(0));
            }));
        }
        report("reed-solomon-simd 3.1", k, m, "encode", &mut enc);
        report("reed-solomon-simd 3.1", k, m, &format!("decode {m} lost"), &mut dec);
    }
    // reed-solomon-erasure (GF(2^8), pure Rust default features)
    for &(k, m) in &rs_cfgs {
        let rs = reed_solomon_erasure::galois_8::ReedSolomon::new(k, m).unwrap();
        let data = shards(k, &mut rng);
        let mut full: Vec<Vec<u8>> = data.clone();
        full.extend((0..m).map(|_| vec![0u8; SHARD]));
        rs.encode(&mut full).unwrap();
        let mut enc = Vec::new();
        let mut dec = Vec::new();
        for _ in 0..REPS {
            let mut work = full.clone();
            enc.push(time_it(k, || {
                rs.encode(&mut work).unwrap();
                std::hint::black_box(&work[k]);
            }));
            dec.push(time_it(k, || {
                let mut opt: Vec<Option<Vec<u8>>> = full.iter().cloned().map(Some).collect();
                for o in opt.iter_mut().take(m) {
                    *o = None;
                }
                rs.reconstruct_data(&mut opt).unwrap();
                std::hint::black_box(&opt[0]);
            }));
        }
        report("reed-solomon-erasure 6.0", k, m, "encode", &mut enc);
        report("reed-solomon-erasure 6.0", k, m, &format!("decode {m} lost (incl. clone)"), &mut dec);
    }
    // RaptorQ (object API; includes per-call setup, so a pessimistic number)
    for &(k, m) in &[(20usize, 4usize), (64, 13), (128, 26)] {
        let obj: Vec<u8> = (0..k * SHARD).map(|_| rng.u64() as u8).collect();
        let mtu = SHARD as u16;
        let mut enc = Vec::new();
        let mut dec = Vec::new();
        let encoder = raptorq::Encoder::with_defaults(&obj, mtu);
        let pkts = encoder.get_encoded_packets(m as u32);
        let cfg = encoder.get_config();
        for _ in 0..REPS {
            enc.push(time_it(k, || {
                let e = raptorq::Encoder::with_defaults(&obj, mtu);
                std::hint::black_box(e.get_encoded_packets(m as u32));
            }));
            dec.push(time_it(k, || {
                let mut d = raptorq::Decoder::new(cfg);
                let mut out = None;
                for p in pkts.iter().skip(m) {
                    if let Some(o) = d.decode(p.clone()) {
                        out = Some(o);
                        break;
                    }
                }
                std::hint::black_box(out.expect("raptorq decode"));
            }));
        }
        report("raptorq 2.0", k, m, "encode", &mut enc);
        report("raptorq 2.0", k, m, &format!("decode {m} lost"), &mut dec);
    }
}

/// SWIRL-280: reed-solomon-simd encode only, the phone configs (run via adb, pinned with taskset).
pub fn run_rs() {
    let mut rng = Rng::new(7);
    println!("| Codec | k | m | Op | MB/s (3 runs) | Median MB/s | Core share at 6 Mbit/s |");
    println!("|---|---|---|---|---|---|---|");
    for &(k, m) in &[(20usize, 4usize), (64, 13), (128, 26)] {
        let data = shards(k, &mut rng);
        let mut e = reed_solomon_simd::ReedSolomonEncoder::new(k, m, SHARD).unwrap();
        let mut enc: Vec<f64> = (0..REPS).map(|_| time_it(k, || rs_encode(&mut e, k, m, &data))).collect();
        report("reed-solomon-simd 3.1", k, m, "encode", &mut enc);
    }
}

fn rs_encode(e: &mut reed_solomon_simd::ReedSolomonEncoder, k: usize, m: usize, data: &[Vec<u8>]) {
    e.reset(k, m, SHARD).unwrap();
    for s in data {
        e.add_original_shard(s).unwrap();
    }
    let r = e.encode().unwrap();
    std::hint::black_box(r.recovery(0));
}

/// SWIRL-280: encode k/m blocks at 6 Mbit/s for `secs`, as the sender would; prints busy share.
pub fn pace(secs: f64, k: usize, m: usize) {
    let mut rng = Rng::new(7);
    let data = shards(k, &mut rng);
    let mut e = reed_solomon_simd::ReedSolomonEncoder::new(k, m, SHARD).unwrap();
    let period = std::time::Duration::from_secs_f64((k * SHARD) as f64 / 0.75e6);
    let t0 = Instant::now();
    let (mut busy, mut n) = (0f64, 0u64);
    while t0.elapsed().as_secs_f64() < secs {
        let t = Instant::now();
        rs_encode(&mut e, k, m, &data);
        busy += t.elapsed().as_secs_f64();
        n += 1;
        std::thread::sleep(period.saturating_sub(t.elapsed()));
    }
    let wall = t0.elapsed().as_secs_f64();
    println!(
        "pace k={k} m={m}: {n} blocks in {wall:.1} s ({:.2} MB/s), encode busy {:.4} % of one core",
        n as f64 * (k * SHARD) as f64 / wall / 1e6,
        100.0 * busy / wall
    );
}
