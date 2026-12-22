// SPDX-License-Identifier: MIT
//! Reliability within a fixed latency budget (§4.5): NACK retransmits,
//! cumulative ACKs, a receiver jitter buffer and RTT probes.
//!
//! Everything here is sans-IO: no sockets, threads, timers or clocks.
//! Every call takes `now_us`, a monotonic microsecond clock of the calling
//! side, and returns what to send or release plus the next wake-up time.
//! The caller (ingest server, phone through FFI) does the I/O and seals
//! and opens packets with the [`Sealer`](crate::Sealer) and
//! [`Opener`](crate::Opener).
//!
//! - [`Sender`]: [`RetransmitBuffer`] + [`Prober`] + [`RttEstimator`] +
//!   [`ClockSync`].
//! - [`Receiver`]: [`GapTracker`] (NACK/ACK, [`ReorderWindow`]) + [`Reassembler`](crate::Reassembler)
//!   + [`PlayoutClock`] + [`Playout`] + [`Prober`] + [`RttEstimator`]
//!   + [`ClockSync`].
//!
//! Both ends probe, so each has its own RTT estimate: the sender needs it
//! for expiry and NACK suppression, the receiver for NACK timing. Each end
//! also estimates the other's clock from its probe replies
//! ([`ClockSync`], §4.8); that only measures and changes no timing.

mod clock;
mod clock_sync;
mod config;
pub mod fec_control;
mod fec_rx;
mod gaps;
mod playout;
mod receiver;
mod reorder;
mod retransmit;
mod rtt;
mod sender;
mod seq;

pub use clock::{CLOCK_ERROR_WARN_US, ClockHealth, ClockQueueing, PlayoutClock};
pub use clock_sync::{ClockEstimate, ClockSync, ClockSyncStats};
pub use config::{
    DEFAULT_LATENCY_US, MAX_LATENCY_US, MIN_LATENCY_US, PLUGIN_DEFAULT_LATENCY_US,
    PLUGIN_MAX_LATENCY_US, PLUGIN_MIN_LATENCY_US, Profile, ReliabilityConfig,
};
pub use fec_control::{FecControl, few_rounds, parity_pct};
pub use fec_rx::FecRxStats;
pub use gaps::{GapDeadline, GapStats, GapTracker, SeqStatus};
pub use playout::{Playout, PlayoutStats, ReceiverEvent};
pub use receiver::{Receiver, ReceiverStats};
pub use reorder::{ReorderStats, ReorderWindow};
pub use retransmit::{ENTRY_OVERHEAD, RetransmitBuffer, RetransmitStats};
pub use rtt::{ProbeSample, Prober, ProberStats, RttEstimator, probe_reply};
pub use sender::{Sender, SenderStats};
