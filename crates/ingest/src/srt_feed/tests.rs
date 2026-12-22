use super::*;
use crate::plugin::audio::tests::{LC_48K, Stamping, THREE_QUARTERS_US, audio_pts};

fn clock() -> SrtClock {
    SrtClock {
        srt_us: 1_000_000_000,
        at: Instant::now(),
    }
}

// ----- scheduler, on a fake clock -----

const HOLD: Duration = Duration::from_millis(100);
const LATENCY: Duration = Duration::from_millis(4000);
const MS: u64 = 1000;

fn frame(t: FrameType, pts_us: u64, n: u32) -> Frame {
    Frame {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: n,
        capture_ts: pts_us,
        frame_type: t,
        priority: 0,
        data: vec![n as u8; 10],
    }
}

/// A fake clock run: frames `(type, pts µs, arrival µs)` in arrival
/// order (times from `base`), `advance` at every arrival and at every
/// wake. Returns the releases with their (release time, actual time)
/// in µs from `base`.
struct Sim {
    base: Instant,
    s: Scheduler,
    now_us: u64,
    out: Vec<(Release, u64)>,
}

impl Sim {
    fn new() -> Self {
        let base = Instant::now();
        Self {
            base,
            s: Scheduler::new(HOLD, LATENCY, base),
            now_us: 0,
            out: Vec::new(),
        }
    }

    fn at(&self, us: u64) -> Instant {
        self.base + Duration::from_micros(us)
    }

    fn us(&self, t: Instant) -> u64 {
        t.saturating_duration_since(self.base).as_micros() as u64
    }

    /// Runs the clock to `us`, waking at every due time.
    fn run_to(&mut self, us: u64) {
        loop {
            let next = self.s.next_wake().map(|t| self.us(t).max(self.now_us));
            match next {
                Some(n) if n <= us => {
                    self.now_us = n;
                    self.tick();
                }
                _ => break,
            }
        }
        self.now_us = us;
        self.tick();
    }

    fn tick(&mut self) {
        let mut v = Vec::new();
        self.s.advance(self.at(self.now_us), &mut v);
        let now = self.now_us;
        self.out.extend(v.into_iter().map(|r| (r, now)));
    }

    fn push(&mut self, f: Frame, arrival_us: u64) -> bool {
        self.run_to(arrival_us);
        let late = self.s.push_frame(f, None, self.at(arrival_us));
        self.tick();
        late
    }

    fn frames(&self) -> Vec<(FrameType, u64, u64, u64)> {
        self.out
            .iter()
            .filter_map(|(r, now)| match r {
                Release::Frame {
                    frame, release_at, ..
                } => Some((
                    frame.frame_type,
                    frame.capture_ts,
                    self.us(*release_at),
                    *now,
                )),
                Release::Gap => None,
            })
            .collect()
    }
}

mod queue_steps;
mod start_window;
