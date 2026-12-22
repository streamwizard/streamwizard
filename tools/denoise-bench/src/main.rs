//! SWIRL-301: CPU time per 10 ms block of 48 kHz mono, nnnoiseless vs
//! DeepFilterNet3 (tract, default model). `cargo run --release`.

use std::time::Instant;

use df::tract::{DfParams, DfTract, RuntimeParams};
use ndarray::Array2;
use nnnoiseless::DenoiseState;

const SR: usize = 48_000;
const HOP: usize = 480;
const SECONDS: usize = 20;

/// Voice-like harmonics plus white noise, in -1..1.
fn signal() -> Vec<f32> {
    let mut x: u32 = 0x1234_5678;
    (0..SR * SECONDS)
        .map(|i| {
            let t = i as f32 / SR as f32;
            let v: f32 = (1..=10).map(|h| (std::f32::consts::TAU * 180.0 * h as f32 * t).sin() / h as f32).sum();
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            let n = (x as f32 / u32::MAX as f32) * 2.0 - 1.0;
            0.2 * v * (0.5 + 0.5 * (std::f32::consts::TAU * 2.0 * t).sin()) + 0.03 * n
        })
        .collect()
}

fn report(name: &str, per_block_us: &[f64], delay_frames: usize) {
    let mut s = per_block_us.to_vec();
    s.sort_by(f64::total_cmp);
    let mean = s.iter().sum::<f64>() / s.len() as f64;
    let p99 = s[s.len() * 99 / 100];
    println!(
        "{name}: mean {mean:.1} us / 10 ms block, p99 {p99:.1} us, real-time factor {:.4}, delay {delay_frames} frames ({:.1} ms)",
        mean / 10_000.0,
        delay_frames as f64 * 1000.0 / SR as f64
    );
}

fn main() {
    let input = signal();

    let mut rn = DenoiseState::new();
    let mut out = [0f32; HOP];
    let mut times = Vec::new();
    for block in input.chunks_exact(HOP) {
        let scaled: Vec<f32> = block.iter().map(|v| v * 32767.0).collect();
        let t = Instant::now();
        rn.process_frame(&mut out, &scaled);
        times.push(t.elapsed().as_secs_f64() * 1e6);
    }
    report("nnnoiseless", &times, HOP);

    let t = Instant::now();
    let mut df = DfTract::new(DfParams::default(), &RuntimeParams::default_with_ch(1)).expect("model");
    println!("deep_filter: model load {:.0} ms", t.elapsed().as_secs_f64() * 1e3);
    assert_eq!((df.sr, df.hop_size), (SR, HOP));
    let mut noisy = Array2::<f32>::zeros((1, HOP));
    let mut enh = Array2::<f32>::zeros((1, HOP));
    let mut times = Vec::new();
    for block in input.chunks_exact(HOP) {
        noisy.row_mut(0).iter_mut().zip(block).for_each(|(d, s)| *d = *s);
        let t = Instant::now();
        df.process(noisy.view(), enh.view_mut()).expect("process");
        times.push(t.elapsed().as_secs_f64() * 1e6);
    }
    // STFT window overlap plus the model's lookahead frames.
    report("deep_filter", &times, df.fft_size - df.hop_size + df.lookahead * df.hop_size);
}
