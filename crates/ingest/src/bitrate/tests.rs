use super::*;

fn pkt(seq: u32, counter: u64, t: u64) -> DataPacket {
    DataPacket {
        arrival_us: t,
        tx_counter: counter,
        seq,
        capture_ts: t,
        frame_seq: seq,
        frame_type: FrameType::VideoDelta,
        frag_index: 0,
        frag_count: 1,
        wire_len: 1200,
    }
}

mod controller;
mod cut_rules;
mod link_estimates;
mod multi_link_loss;
mod queue;
mod swirl209;
