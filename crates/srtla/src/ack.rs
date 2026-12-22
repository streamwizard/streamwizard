//! Per-link SRTLA ACK batching (SWIRL-468, wire notes B3, design §4.5).
//!
//! The receiver sends one SRTLA ACK per 10 SRT data packets received on a
//! link, on that same link, right after the 10th. It lists the 10 sequence
//! numbers in arrival order. Retransmitted data counts like any other.
//! There is no timer flush: a link with fewer than 10 packets sends none.
//! The count follows arrival, not release from the reorder buffer, and
//! includes packets the buffer later drops as duplicates.

use crate::srt;

/// Sequence numbers per SRTLA ACK.
pub const ACK_BATCH: usize = 10;

/// ACK state of one link. Keep one per link, next to the link itself.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AckBatch {
    seqs: [u32; ACK_BATCH],
    len: usize,
}

impl AckBatch {
    /// A packet arrived on this link. Returns the 10 numbers for an SRTLA
    /// ACK on the 10th data packet; `None` for control packets and until
    /// then.
    pub fn on_arrival(&mut self, pkt: &[u8]) -> Option<[u32; ACK_BATCH]> {
        // The wire notes take the first 32 bits; bit 0 is 0 for data.
        self.seqs[self.len] = srt::data_seq(pkt)?;
        self.len += 1;
        (self.len == ACK_BATCH).then(|| {
            self.len = 0;
            self.seqs
        })
    }
}

#[cfg(test)]
mod tests;
