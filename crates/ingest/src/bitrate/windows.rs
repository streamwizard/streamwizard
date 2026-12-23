use super::*;

impl SlidingMin {
    pub fn new(window_us: u64) -> Self {
        Self {
            window_us,
            q: VecDeque::new(),
        }
    }

    pub fn push(&mut self, t: u64, v: i64) {
        while self.q.back().is_some_and(|&(_, b)| b >= v) {
            self.q.pop_back();
        }
        self.q.push_back((t, v));
        self.evict(t);
    }

    pub(super) fn evict(&mut self, now: u64) {
        while self
            .q
            .front()
            .is_some_and(|&(t, _)| t + self.window_us < now)
        {
            self.q.pop_front();
        }
    }

    /// Minimum over `[now − window, now]`; `None` without samples.
    pub fn get(&mut self, now: u64) -> Option<i64> {
        self.evict(now);
        self.q.front().map(|&(_, v)| v)
    }
}

impl WindowSum {
    pub fn new(window_us: u64) -> Self {
        Self {
            window_us,
            q: VecDeque::new(),
            sum: 0,
        }
    }

    pub fn push(&mut self, t: u64, v: u64) {
        self.q.push_back((t, v));
        self.sum += v;
        self.evict(t);
    }

    pub(super) fn evict(&mut self, now: u64) {
        while self
            .q
            .front()
            .is_some_and(|&(t, _)| t + self.window_us <= now)
        {
            let (_, v) = self.q.pop_front().expect("front");
            self.sum -= v;
        }
    }

    pub(super) fn len(&self) -> usize {
        self.q.len()
    }

    pub(super) fn clear(&mut self) {
        self.q.clear();
        self.sum = 0;
    }

    pub fn sum(&mut self, now: u64) -> u64 {
        self.evict(now);
        self.sum
    }

    /// Sum as a rate per second (bytes → bit/s with `* 8`).
    pub fn per_s(&mut self, now: u64) -> f64 {
        self.sum(now) as f64 * 1e6 / self.window_us as f64
    }
}
