use super::*;
use protocol::{Receiver, ReceiverEvent};
use std::collections::BTreeSet;

fn uplink(config: ReliabilityConfig) -> Uplink {
    Uplink::new(0x1122_3344_5566_7788, &[7u8; 32], 3, LinkKind::Wifi, config).unwrap()
}

/// Everything `poll_send` hands out at `now_us`.
fn drain_now(up: &mut Uplink, now_us: u64) -> Vec<Outgoing> {
    std::iter::from_fn(|| up.poll_send(now_us).unwrap()).collect()
}

/// Sends until nothing waits, waking at each token time; returns
/// `(time, datagram)`.
fn drain_paced(up: &mut Uplink, start: u64) -> Vec<(u64, Outgoing)> {
    let mut t = start;
    let mut out = Vec::new();
    loop {
        while let Some(o) = up.poll_send(t).unwrap() {
            out.push((t, o));
        }
        match up.next_send_us() {
            Some(next) => t = next.max(t + 1),
            None => return out,
        }
    }
}

fn open(secret: &[u8; 32], sid: u64, o: &mut Outgoing) -> (MediaHeader, Vec<u8>, u64) {
    let mut opener = SessionKeys::derive(secret, sid, Role::Server).opener;
    let p = opener.open(&mut o.bytes).unwrap();
    match p.body {
        Body::Data(m) => (m.header, m.payload.to_vec(), p.tx_counter),
        other => panic!("{other:?}"),
    }
}

/// Seals a body with the server keys.
fn server_datagram(sealer: &Sealer, sid: u64, body: Body<'_>) -> Vec<u8> {
    let packet = Packet {
        link_id: 3,
        session_id: sid,
        tx_counter: 0,
        body,
    };
    let mut buf = vec![0u8; MAX_DATAGRAM];
    let n = sealer.seal(&packet, &mut buf).unwrap().len;
    buf.truncate(n);
    buf
}

/// Opens any datagram with the server keys: `(link_id, tx_counter, body
/// kind, seq, probe)`.
fn peek(
    opener: &mut protocol::Opener,
    o: &mut Outgoing,
) -> (u8, u64, PacketType, Option<u32>, Option<Probe>) {
    let p = opener.open(&mut o.bytes).unwrap();
    let (seq, probe) = match &p.body {
        Body::Data(m) => (Some(m.header.seq), None),
        Body::Probe(pr) => (None, Some(*pr)),
        _ => (None, None),
    };
    (p.link_id, p.tx_counter, p.body.packet_type(), seq, probe)
}

// -- SWIRL-208 stall reactions ---------------------------------------

/// The server end of [`uplink`]'s session: a receiver that ACKs.
struct TestIngest {
    rx: Receiver,
    opener: protocol::Opener,
    sealer: Sealer,
}

impl TestIngest {
    fn new() -> Self {
        Self::with_config(ReliabilityConfig::default())
    }

    fn with_config(config: ReliabilityConfig) -> Self {
        let keys = SessionKeys::derive(&[7u8; 32], 0x1122_3344_5566_7788, Role::Server);
        Self {
            rx: Receiver::new(config).unwrap(),
            opener: keys.opener,
            sealer: keys.sealer,
        }
    }

    fn take(&mut self, out: Vec<Outgoing>, now_us: u64) {
        for mut o in out {
            let p = self.opener.open(&mut o.bytes).unwrap();
            match p.body {
                Body::Data(m) => self.rx.on_data(&m, p.tx_counter, now_us),
                Body::LinkHello(h) => self.rx.on_link_hello(&h, now_us),
                _ => {}
            }
        }
    }

    fn seal(&self, body: Body<'_>) -> Vec<u8> {
        let packet = Packet {
            link_id: 3,
            session_id: 0x1122_3344_5566_7788,
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let n = self.sealer.seal(&packet, &mut buf).unwrap().len;
        buf.truncate(n);
        buf
    }

    /// Polls the receiver and hands everything it sends to `up`.
    fn answer(&mut self, up: &mut Uplink, now_us: u64) {
        self.rx.poll(now_us);
        while let Some(b) = self.rx.poll_transmit() {
            let mut d = self.seal(b);
            up.on_datagram(&mut d, now_us).unwrap();
        }
    }
}

fn unpaced(stall: StallConfig) -> Uplink {
    let mut up = uplink(ReliabilityConfig::default());
    up.set_pacing(PacingConfig::off());
    up.set_stall_config(stall);
    up
}

/// Frame types of the frames that started in `out`.
fn types(out: &[Outgoing]) -> Vec<FrameType> {
    out.iter()
        .filter_map(|o| o.frame.filter(|m| m.first).map(|m| m.frame_type))
        .collect()
}

fn dropped(up: &mut Uplink) -> Vec<(FrameType, DropReason, bool)> {
    std::iter::from_fn(|| up.poll_dropped())
        .map(|d| (d.frame_type, d.reason, d.needs_keyframe))
        .collect()
}

mod basic;
mod blocked;
mod frames;
mod multilink;
mod power;
mod stall;
mod standby;
