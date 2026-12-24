//! The debug "bad connection" test (SWIRL-493): [`Sender::set_net_test`].
//!
//! It limits the datagrams on their way out of the phone, below the pacer
//! and the bitrate control, so they meet a real bottleneck: one FIFO for
//! all links together, drained at the test rate, at most [`QUEUE_BYTES`]
//! queued and tail drop beyond, every datagram counted with
//! [`HEADER_BYTES`] of IP and UDP headers (the S24 case: a ~100 kB queue in
//! front of the radio). The sender counts a datagram the shaper takes (or
//! drops) as sent, as it would one the kernel took: what happens behind it
//! is the network's. Drops also count in `datagrams_filtered`, `send_to`
//! errors behind the shaper in `send_errors`. No signal drops everything,
//! both ways.
//!
//! No signal cuts only the stream: Android still calls the network usable,
//! so the app's session recovery asks for new sessions. It tests the
//! switcher and the recovery path; airplane mode is a real "network gone".
//!
//! Off (`None`, the normal case) there is no shaper at all: the send path is
//! the plain one, with no extra queue, copy, lock or wake.
//!
//! The model is the fake phone's link shaper (`crates/ingest`
//! `fake_phone/shaper.rs`), written again here sans-IO: the sender does not
//! depend on the ingest.

use std::collections::VecDeque;
use std::num::NonZeroU32;

use super::*;

/// Most bytes the shaper queues, headers counted.
pub(super) const QUEUE_BYTES: u64 = 100_000;
/// IPv4 and UDP headers, counted per datagram in the rate and the queue.
pub(super) const HEADER_BYTES: u64 = 28;

/// A bad connection to simulate ([`Sender::set_net_test`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetTest {
    /// At most this many kbit/s leave the phone, all links together.
    Rate(NonZeroU32),
    /// Nothing leaves and nothing arrives.
    NoSignal,
}

/// The bottleneck while a test runs. Times in µs of the sender's clock.
#[derive(Debug)]
pub(super) struct NetShaper {
    test: NetTest,
    /// `(link_id, datagram)`, oldest first.
    queue: VecDeque<(u8, Vec<u8>)>,
    /// Bytes in `queue`, headers counted.
    queued: u64,
    /// When the head has left (its last bit on the wire); valid while
    /// `queue` is not empty.
    head_out_us: u64,
    /// When the last datagram that left had left.
    free_us: u64,
    /// Datagrams dropped: queue full, no signal, or queued when the signal
    /// went.
    pub(super) dropped: u64,
}

fn wire(len: usize) -> u64 {
    len as u64 + HEADER_BYTES
}

impl NetShaper {
    pub(super) fn new(test: NetTest) -> Self {
        Self {
            test,
            queue: VecDeque::new(),
            queued: 0,
            head_out_us: 0,
            free_us: 0,
            dropped: 0,
        }
    }

    pub(super) fn no_signal(&self) -> bool {
        self.test == NetTest::NoSignal
    }

    /// How long a datagram of `len` bytes takes at the test rate.
    fn tx_us(&self, len: usize) -> u64 {
        match self.test {
            NetTest::Rate(kbps) => (wire(len) * 8_000).div_ceil(u64::from(kbps.get())),
            NetTest::NoSignal => 0,
        }
    }

    /// Another test at `now`. No signal drops the queue; a new rate starts
    /// the head over at that rate, the rest follows it.
    pub(super) fn set(&mut self, test: NetTest, now: u64) {
        if test == self.test {
            return;
        }
        self.test = test;
        if self.no_signal() {
            self.dropped += self.queue.len() as u64;
            self.queue.clear();
            self.queued = 0;
        } else if let Some((_, b)) = self.queue.front() {
            self.head_out_us = now + self.tx_us(b.len());
        }
    }

    /// Takes a datagram for link `link_id` at `now`; false: dropped (no
    /// signal, or no room in the queue).
    pub(super) fn push(&mut self, now: u64, link_id: u8, bytes: &[u8]) -> bool {
        let w = wire(bytes.len());
        if self.no_signal() || self.queued + w > QUEUE_BYTES {
            self.dropped += 1;
            return false;
        }
        if self.queue.is_empty() {
            self.head_out_us = self.free_us.max(now) + self.tx_us(bytes.len());
        }
        self.queued += w;
        self.queue.push_back((link_id, bytes.to_vec()));
        true
    }

    /// The head, if it has left by `now`. The next one leaves one
    /// transmission time after it, however late this call is, so a late
    /// wake keeps the rate.
    pub(super) fn pop_due(&mut self, now: u64) -> Option<(u8, Vec<u8>)> {
        if self.head_out_us > now {
            return None;
        }
        let (id, b) = self.queue.pop_front()?;
        self.queued -= wire(b.len());
        self.free_us = self.head_out_us;
        if let Some((_, next)) = self.queue.front() {
            self.head_out_us = self.free_us + self.tx_us(next.len());
        }
        Some((id, b))
    }

    /// When the head leaves; `None` with nothing queued (no timer).
    pub(super) fn next_due_us(&self) -> Option<u64> {
        (!self.queue.is_empty()).then_some(self.head_out_us)
    }

    /// What is still queued, in order: back to normal, it leaves at once.
    pub(super) fn into_queue(self) -> VecDeque<(u8, Vec<u8>)> {
        self.queue
    }
}

impl Core {
    /// [`Sender::set_net_test`] on the sender thread.
    pub(super) fn set_net_test(&mut self, test: Option<NetTest>) {
        let now = self.now();
        match (test, &mut self.net) {
            (Some(t), Some(n)) => {
                // No signal drops the queue.
                let before = n.dropped;
                n.set(t, now);
                self.c.datagrams_filtered += n.dropped - before;
            }
            (Some(t), None) => self.net = Some(NetShaper::new(t)),
            (None, _) => {
                if let Some(n) = self.net.take() {
                    for (id, b) in n.into_queue() {
                        self.send_past_shaper(id, &b);
                    }
                }
            }
        }
    }

    /// Sends what the shaper lets out by `now`.
    pub(super) fn net_release(&mut self, now: u64) {
        while let Some((id, b)) = self.net.as_mut().and_then(|n| n.pop_due(now)) {
            self.send_past_shaper(id, &b);
        }
    }

    /// One datagram out of the shaper, on link `id` if it is still there.
    /// It counted as sent when the shaper took it; a `send_to` error now
    /// counts as a send error too.
    fn send_past_shaper(&mut self, id: u8, b: &[u8]) {
        if let Some(l) = self.links.iter_mut().find(|l| l.id == id) {
            if batch_io::send_one(&l.socket, l.remote, b).is_err() {
                l.send_errors += 1;
                self.c.send_errors += 1;
            }
            l.send_syscalls += 1;
            self.c.send_syscalls += 1;
        }
    }
}

#[cfg(test)]
mod tests;
