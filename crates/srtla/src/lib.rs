//! SRTLA receiver protocol logic, without I/O (SWIRL-88).
//!
//! SRTLA bonds several UDP links from one sender into one SRT connection.
//! This crate holds the receiver side as pure state machines; the sockets
//! live in the ingest (`crates/ingest`). Where a comment here says "design"
//! or "wire notes" it means the research notes `srtla-receiver` and
//! `srtla-wire-notes`.
//!
//! Credit: SRTLA is BELABOX's protocol (<https://github.com/BELABOX/srtla>).
//! Thanks to the BELABOX project for designing it and keeping it open;
//! this crate is our own receiver for it.
//!
//! - [`srt`]: the few SRT header fields the receiver reads.
//! - [`packet`]: SRTLA message parsing and building (SWIRL-467).
//! - [`registry`]: registration, groups, links, timeouts, limits (SWIRL-467).
//! - [`reorder`]: reorder buffer with adaptive hold (SWIRL-468).
//! - [`ack`]: per-link SRTLA ACK batching (SWIRL-468).
//! - [`route`]: which link(s) SRT's packets go back on (SWIRL-468).

pub mod ack;
pub mod packet;
pub mod registry;
pub mod reorder;
pub mod route;
pub mod srt;

/// One link of a group, as the [`registry`] numbers it. Shared by the
/// registry (which assigns it) and [`reorder`], [`ack`] and [`route`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct LinkId(pub u32);
