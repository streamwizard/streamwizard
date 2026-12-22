//! Microphone noise reduction (SWIRL-301): RNNoise ([`nnnoiseless`]) on
//! interleaved 16-bit PCM at 48 kHz, in place, any chunk size.
//!
//! RNNoise works on fixed blocks of [`BLOCK`] frames. Each channel has an
//! input block that fills while the output block (the previous input block,
//! denoised) is read out at the same position; a full input block is
//! denoised into the output block. That FIFO delays every sample by exactly
//! one block, and RNNoise's overlap-add adds one more: [`DELAY_FRAMES`] in
//! all. No allocation after [`Denoiser::new`], except nnnoiseless's FFT plan, set up once per thread on its first block.

use nnnoiseless::DenoiseState;

/// Frames per RNNoise block (10 ms at 48 kHz).
pub const BLOCK: usize = DenoiseState::FRAME_SIZE;

/// The only sample rate RNNoise is trained for.
pub const SAMPLE_RATE: u32 = 48_000;

/// Fixed delay from input to output, frames: the block FIFO plus RNNoise's
/// own one-block overlap-add (measured in the tests below). 20 ms.
pub const DELAY_FRAMES: usize = 2 * BLOCK;

/// Most channels a [`Denoiser`] takes (mono and stereo capture).
pub const MAX_CHANNELS: usize = 2;

pub struct Denoiser {
    states: Vec<Box<DenoiseState<'static>>>,
    /// Per channel: the block being filled, then the denoised block read out.
    input: Vec<[f32; BLOCK]>,
    output: Vec<[f32; BLOCK]>,
    /// Frames in the input blocks (= read position in the output blocks).
    fill: usize,
}

impl Denoiser {
    /// `None` for 0 or more than [`MAX_CHANNELS`] channels.
    pub fn new(channels: usize) -> Option<Self> {
        if channels == 0 || channels > MAX_CHANNELS {
            return None;
        }
        Some(Self {
            states: (0..channels).map(|_| DenoiseState::new()).collect(),
            input: vec![[0.0; BLOCK]; channels],
            output: vec![[0.0; BLOCK]; channels],
            fill: 0,
        })
    }

    pub fn channels(&self) -> usize {
        self.states.len()
    }

    /// Denoises interleaved frames in place; each output sample is the input
    /// from [`DELAY_FRAMES`] frames earlier (silence at the start). A
    /// trailing partial frame is left untouched.
    pub fn process(&mut self, pcm: &mut [i16]) {
        let ch = self.channels();
        for frame in pcm.chunks_exact_mut(ch) {
            for (c, s) in frame.iter_mut().enumerate() {
                // RNNoise takes floats in the 16-bit range, not -1..1.
                self.input[c][self.fill] = f32::from(*s);
                *s = self.output[c][self.fill]
                    .round()
                    .clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16;
            }
            self.fill += 1;
            if self.fill == BLOCK {
                self.fill = 0;
                for ((st, out), inp) in self
                    .states
                    .iter_mut()
                    .zip(&mut self.output)
                    .zip(&self.input)
                {
                    st.process_frame(out, inp);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lag (frames) at which `out` best matches `inp` (normalised cross-correlation).
    fn best_lag(inp: &[i16], out: &[i16], max_lag: usize) -> usize {
        (0..=max_lag)
            .max_by(|&a, &b| corr(inp, out, a).total_cmp(&corr(inp, out, b)))
            .unwrap()
    }

    fn corr(inp: &[i16], out: &[i16], lag: usize) -> f64 {
        let n = out.len() - lag;
        let (mut xy, mut xx, mut yy) = (0.0, 0.0, 0.0);
        for i in 0..n {
            let (x, y) = (f64::from(inp[i]), f64::from(out[i + lag]));
            xy += x * y;
            xx += x * x;
            yy += y * y;
        }
        xy / (xx * yy).sqrt().max(1.0)
    }

    /// A voiced-speech-like signal: 400 Hz harmonics with a slow envelope. Well above
    /// RNNoise's input high-pass, whose phase shift would move the peak by a sample.
    fn voice(frames: usize) -> Vec<i16> {
        (0..frames)
            .map(|i| {
                let t = i as f64 / f64::from(SAMPLE_RATE);
                let env = 0.5 + 0.5 * (2.0 * std::f64::consts::PI * 3.0 * t).sin();
                let v: f64 = (1..=12)
                    .map(|h| (2.0 * std::f64::consts::PI * 400.0 * h as f64 * t).sin() / h as f64)
                    .sum();
                (env * v * 6000.0) as i16
            })
            .collect()
    }

    #[test]
    fn delay_is_two_blocks() {
        let inp = voice(SAMPLE_RATE as usize);
        let mut out = inp.clone();
        let mut d = Denoiser::new(1).unwrap();
        // Odd chunk sizes: the FIFO, not the caller, sets the block edges.
        for chunk in out.chunks_mut(317) {
            d.process(chunk);
        }
        assert!(
            out[..DELAY_FRAMES - BLOCK].iter().all(|&s| s == 0),
            "FIFO starts silent"
        );
        // Skip the fade-in of the first blocks.
        let lag = best_lag(&inp[4800..], &out[4800..], 3 * BLOCK);
        assert_eq!(lag, DELAY_FRAMES);
    }

    #[test]
    fn stereo_channels_stay_apart_and_aligned() {
        let left = voice(SAMPLE_RATE as usize / 2);
        let mut pcm: Vec<i16> = left.iter().flat_map(|&s| [s, 0]).collect();
        let mut d = Denoiser::new(2).unwrap();
        for chunk in pcm.chunks_mut(2 * 1024) {
            d.process(chunk);
        }
        let l: Vec<i16> = pcm.iter().step_by(2).copied().collect();
        let r_peak = pcm
            .iter()
            .skip(1)
            .step_by(2)
            .map(|s| s.unsigned_abs())
            .max()
            .unwrap();
        assert!(
            r_peak < 50,
            "silent right channel stays near silent, peak {r_peak}"
        );
        assert_eq!(best_lag(&left[4800..], &l[4800..], 3 * BLOCK), DELAY_FRAMES);
    }

    #[test]
    fn steady_noise_is_reduced() {
        // Deterministic white noise (xorshift), about -30 dBFS.
        let mut x: u32 = 0x1234_5678;
        let mut pcm: Vec<i16> = (0..SAMPLE_RATE as usize)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                ((x as i32 >> 16) / 32) as i16
            })
            .collect();
        let rms = |s: &[i16]| {
            (s.iter().map(|&v| f64::from(v).powi(2)).sum::<f64>() / s.len() as f64).sqrt()
        };
        let before = rms(&pcm[24_000..]);
        let mut d = Denoiser::new(1).unwrap();
        d.process(&mut pcm);
        let after = rms(&pcm[24_000..]);
        assert!(after < before / 4.0, "noise {before:.0} -> {after:.0}");
    }

    #[test]
    fn channel_limits() {
        assert!(Denoiser::new(0).is_none());
        assert!(Denoiser::new(3).is_none());
        assert_eq!(Denoiser::new(2).unwrap().channels(), 2);
    }
}
