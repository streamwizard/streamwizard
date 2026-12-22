// SPDX-License-Identifier: MIT
//! Property tests ("fuzz tests"): round trips for every packet type,
//! arbitrary and mutated input never panics, truncation is detected,
//! fragment/reassemble survives shuffled, duplicated and junk fragments,
//! and sealed datagrams open exactly once and never after any bit flip.

use proptest::collection::vec;
use proptest::prelude::*;
use proptest::sample::select;
use protocol::*;

mod fuzz_strategies;
use fuzz_strategies::*;

// ---------- owned packet specs (Body borrows its payloads) ----------

#[derive(Debug, Clone)]
enum Spec {
    LinkHello(LinkHello),
    Data(MediaHeader, Vec<u8>),
    Ack(Ack),
    Nack(Nack),
    Probe(Probe),
    Feedback(Feedback),
    Metadata(u8, u64, u8, Vec<u8>),
    Control(u16, Vec<u8>),
    ReturnData(MediaHeader, Vec<u8>),
}

impl Spec {
    fn body(&self) -> Body<'_> {
        match self {
            Spec::LinkHello(h) => Body::LinkHello(*h),
            Spec::Data(h, p) => Body::Data(MediaPacket {
                header: *h,
                payload: p,
            }),
            Spec::Ack(a) => Body::Ack(a.clone()),
            Spec::Nack(n) => Body::Nack(n.clone()),
            Spec::Probe(p) => Body::Probe(*p),
            Spec::Feedback(f) => Body::Feedback(f.clone()),
            Spec::Metadata(feed_id, capture_ts, kind, p) => Body::Metadata(Metadata {
                feed_id: *feed_id,
                capture_ts: *capture_ts,
                kind: *kind,
                payload: p,
            }),
            Spec::Control(command, p) => Body::Control(Control {
                command: *command,
                payload: p,
            }),
            Spec::ReturnData(h, p) => Body::ReturnData(MediaPacket {
                header: *h,
                payload: p,
            }),
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Hdr {
    link_id: u8,
    session_id: u64,
    tx_counter: u64,
}

impl Hdr {
    fn packet<'a>(&self, body: Body<'a>) -> Packet<'a> {
        Packet {
            link_id: self.link_id,
            session_id: self.session_id,
            tx_counter: self.tx_counter,
            body,
        }
    }
}

// ---------- helpers ----------

fn encode(hdr: &Hdr, spec: &Spec) -> Vec<u8> {
    let packet = hdr.packet(spec.body());
    let mut buf = vec![0u8; MAX_DATAGRAM];
    let enc = packet.encode(&mut buf).expect("valid spec encodes");
    assert_eq!(enc.len, packet.encoded_len());
    assert_eq!(enc.body, CLEAR_HEADER_LEN..enc.len);
    assert!(enc.len + TAG_LEN <= MAX_DATAGRAM);
    assert_eq!(buf[..CLEAR_HEADER_LEN], packet.header().to_bytes());
    buf.truncate(enc.len);
    buf
}

fn check_round_trip(hdr: &Hdr, spec: &Spec) -> Result<(), TestCaseError> {
    let bytes = encode(hdr, spec);
    let decoded = Packet::decode(&bytes);
    prop_assert_eq!(decoded, Ok(hdr.packet(spec.body())));
    // The lower-level path the opener uses gives the same result.
    let header = ClearHeader::decode(&bytes).unwrap();
    let body = Body::decode(header.packet_type, &bytes[CLEAR_HEADER_LEN..]).unwrap();
    prop_assert_eq!(Packet::from_parts(header, body), hdr.packet(spec.body()));
    Ok(())
}

/// Whatever decodes must re-encode and decode to the same packet.
fn check_idempotent(bytes: &[u8]) -> Result<(), TestCaseError> {
    if let Ok(p) = Packet::decode(bytes) {
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let enc = p.encode(&mut buf);
        prop_assert!(enc.is_ok(), "decoded packet failed to encode: {:?}", enc);
        let enc = enc.unwrap();
        prop_assert_eq!(Packet::decode(&buf[..enc.len]), Ok(p));
    }
    Ok(())
}

/// Shortest valid body for a type, or None if the type has no trailing
/// payload (then every strict prefix must fail).
/// `None` for fixed-layout bodies. A media header's length depends on its
/// `pts_offset` (SWIRL-174), so it is taken from the decoded body.
fn min_body_len(b: &Body<'_>) -> Option<usize> {
    match b.packet_type() {
        PacketType::LinkHello => None,
        PacketType::Data | PacketType::ReturnData => {
            let (Body::Data(m) | Body::ReturnData(m)) = b else {
                unreachable!()
            };
            Some(m.header.encoded_len() + 1)
        }
        PacketType::Ack | PacketType::Nack | PacketType::Probe | PacketType::Feedback => None,
        PacketType::Metadata => Some(10),
        PacketType::Control => Some(2),
        PacketType::FecRepair => None,
    }
}

fn shuffle<T>(items: &mut [T], seed: u64) {
    let mut s = seed | 1;
    for i in (1..items.len()).rev() {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        items.swap(i, (s % (i as u64 + 1)) as usize);
    }
}

// ---------- round trips, one per packet type ----------

proptest! {
    #[test]
    fn round_trip_link_hello(h in hdr(), s in link_hello()) { check_round_trip(&h, &s)?; }

    #[test]
    fn round_trip_data(h in hdr(), s in data()) { check_round_trip(&h, &s)?; }

    #[test]
    fn round_trip_ack(h in hdr(), s in ack()) { check_round_trip(&h, &s)?; }

    #[test]
    fn round_trip_nack(h in hdr(), s in nack()) { check_round_trip(&h, &s)?; }

    #[test]
    fn round_trip_probe(h in hdr(), s in probe()) { check_round_trip(&h, &s)?; }

    #[test]
    fn round_trip_feedback(h in hdr(), s in feedback()) { check_round_trip(&h, &s)?; }

    #[test]
    fn round_trip_metadata(h in hdr(), s in metadata()) { check_round_trip(&h, &s)?; }

    #[test]
    fn round_trip_control(h in hdr(), s in control()) { check_round_trip(&h, &s)?; }

    #[test]
    fn round_trip_return_data(h in hdr(), s in return_data()) { check_round_trip(&h, &s)?; }

    #[test]
    fn round_trip_privacy(change in any::<u32>(), scene in proptest::option::of(any::<[u8; 16]>())) {
        let cmd = PrivacyCmd { change, scene };
        prop_assert_eq!(PrivacyCmd::from_payload(&cmd.payload()), Some(cmd));
    }

    #[test]
    fn privacy_payload_never_panics(p in vec(any::<u8>(), 0..=40)) {
        // Only the two exact shapes decode.
        if let Some(cmd) = PrivacyCmd::from_payload(&p) {
            prop_assert_eq!(cmd.payload(), p);
        }
    }
}

// ---------- decode robustness ----------

proptest! {
    #[test]
    fn arbitrary_bytes_never_panic(bytes in vec(any::<u8>(), 0..=MAX_DATAGRAM + 100)) {
        let _ = ClearHeader::decode(&bytes);
        for t in PacketType::ALL {
            let _ = Body::decode(t, &bytes);
        }
        check_idempotent(&bytes)?;
    }

    #[test]
    fn arbitrary_body_behind_valid_header(
        h in hdr(),
        t in select(PacketType::ALL.to_vec()),
        body in vec(any::<u8>(), 0..=MAX_BODY_LEN + 10),
    ) {
        let header = ClearHeader {
            packet_type: t,
            link_id: h.link_id,
            session_id: h.session_id,
            tx_counter: h.tx_counter,
        };
        let mut bytes = header.to_bytes().to_vec();
        bytes.extend_from_slice(&body);
        check_idempotent(&bytes)?;
    }

    #[test]
    fn mutated_packets_never_panic(
        h in hdr(),
        s in any_spec(),
        flips in vec((any::<prop::sample::Index>(), 1..=u8::MAX), 1..8),
    ) {
        let mut bytes = encode(&h, &s);
        for (i, x) in flips {
            let i = i.index(bytes.len());
            bytes[i] ^= x;
        }
        check_idempotent(&bytes)?;
    }

    #[test]
    fn truncation_is_detected(h in hdr(), s in any_spec()) {
        let bytes = encode(&h, &s);
        let full = Packet::decode(&bytes).unwrap();
        let t = full.body.packet_type();
        for len in 0..bytes.len() {
            let result = Packet::decode(&bytes[..len]);
            let body_len = len.saturating_sub(CLEAR_HEADER_LEN);
            match min_body_len(&full.body) {
                Some(min) if len >= CLEAR_HEADER_LEN && body_len >= min => {
                    // Trailing-payload types: a cut inside the payload is a
                    // shorter valid packet (the AEAD tag catches this).
                    let p = result.unwrap();
                    prop_assert_eq!(p.body.packet_type(), t);
                }
                _ => prop_assert!(result.is_err(), "prefix of {} bytes decoded", len),
            }
        }
        // One byte too many: fixed-size bodies reject it.
        let mut longer = bytes.clone();
        longer.push(0);
        if min_body_len(&full.body).is_none() {
            prop_assert_eq!(Packet::decode(&longer), Err(DecodeError::TrailingBytes(1)));
        } else {
            let _ = Packet::decode(&longer);
        }
    }
}

// ---------- fragmentation and reassembly ----------

proptest! {
    #[test]
    fn fragment_reassemble_shuffled_with_duplicates(
        info in frame_info(),
        frame in vec(any::<u8>(), 1..20_000),
        size in 16..=MAX_FRAGMENT_PAYLOAD,
        start_seq in any::<u32>(),
        dups in vec(any::<prop::sample::Index>(), 0..20),
        seed in any::<u64>(),
        h in hdr(),
    ) {
        let mut seq = start_seq;
        // A pts_offset takes 4 bytes of the fragment (SWIRL-174).
        let size = size.min(info.max_payload());
        let frags: Vec<_> = fragment_with_size(info, &frame, &mut seq, size).unwrap().collect();
        prop_assert_eq!(seq, start_seq.wrapping_add(frags.len() as u32));

        // Every fragment goes through the wire codec.
        let mut datagrams: Vec<Vec<u8>> = frags
            .iter()
            .map(|f| encode(&h, &Spec::Data(f.header, f.payload.to_vec())))
            .collect();
        for d in &dups {
            datagrams.push(datagrams[d.index(frags.len())].clone());
        }
        shuffle(&mut datagrams, seed);

        let mut r = Reassembler::default();
        let mut completed = Vec::new();
        for (now, d) in datagrams.iter().enumerate() {
            let Body::Data(m) = Packet::decode(d).unwrap().body else {
                panic!("not DATA");
            };
            match r.push(&m.header, m.payload, now as u64) {
                PushOutcome::Complete(f) => completed.push(f),
                PushOutcome::Pending | PushOutcome::Duplicate | PushOutcome::AlreadyFinished => {}
                PushOutcome::Dropped(reason) => panic!("dropped: {reason:?}"),
            }
        }
        prop_assert_eq!(completed.len(), 1);
        let f = &completed[0];
        prop_assert_eq!(&f.data, &frame);
        prop_assert_eq!(
            (f.feed_id, f.frame_seq, f.capture_ts, f.frame_type, f.priority, f.pts_offset),
            (info.feed_id, info.frame_seq, info.capture_ts, info.frame_type, info.priority, info.pts_offset)
        );
        prop_assert_eq!(r.frames_in_flight(), 0);
        prop_assert_eq!(r.buffered_bytes(), 0);
    }

    #[test]
    fn interleaved_frames_with_junk(
        frames in vec((frame_type(), vec(any::<u8>(), 1..6_000)), 1..6),
        junk in vec((media_header(), vec(any::<u8>(), 1..200)), 0..40),
        seed in any::<u64>(),
    ) {
        // Real frames use frame_seq 0..6 on feed 0; junk never collides.
        let mut seq = 0;
        let mut pushes: Vec<(MediaHeader, Vec<u8>)> = Vec::new();
        for (n, (frame_type, data)) in frames.iter().enumerate() {
            let info = FrameInfo {
                feed_id: 0,
                frame_seq: n as u32,
                capture_ts: n as u64 * 33_333,
                frame_type: *frame_type,
                priority: 0,
                pts_offset: 0,
            };
            for f in fragment_with_size(info, data, &mut seq, 500).unwrap() {
                pushes.push((f.header, f.payload.to_vec()));
            }
        }
        for (mut h, p) in junk {
            h.frame_seq = h.frame_seq.max(1000);
            pushes.push((h, p));
        }
        shuffle(&mut pushes, seed);

        let mut r = Reassembler::default();
        let mut got = vec![0usize; frames.len()];
        for (h, p) in &pushes {
            let outcome = r.push(h, p, 0);
            prop_assert!(r.frames_in_flight() <= r.config().max_frames_in_flight);
            prop_assert!(r.buffered_bytes() <= r.config().max_buffered_bytes);
            if let PushOutcome::Complete(f) = outcome
                && f.feed_id == 0
                && (f.frame_seq as usize) < frames.len()
            {
                let n = f.frame_seq as usize;
                got[n] += 1;
                prop_assert_eq!(&f.data, &frames[n].1);
                prop_assert_eq!(f.frame_type, frames[n].0);
            }
        }
        prop_assert!(got.iter().all(|&c| c == 1), "completions per frame: {:?}", got);
    }

    #[test]
    fn memory_bounds_hold_under_random_fragments(
        pushes in vec(
            (0u8..2, 0u32..20, 1u16..60, 0u16..60, 0usize..1200, 0u64..2_000, frame_type()),
            1..400,
        ),
    ) {
        let config = ReassemblerConfig {
            max_frames_in_flight: 4,
            max_frame_size: 10_000,
            max_frag_count: 50,
            max_buffered_bytes: 20_000,
            max_frame_age_us: 50_000,
            finished_history: 16,
        };
        let mut r = Reassembler::new(config);
        let mut now = 0u64;
        let payload = vec![0xA5u8; 1200];
        for (feed_id, frame_seq, frag_count, frag_index, len, dt, frame_type) in pushes {
            now += dt;
            let h = MediaHeader {
                pts_offset: 0,
                seq: 0,
                feed_id,
                capture_ts: 0,
                frame_type,
                priority: 0,
                frame_seq,
                frag_index,
                frag_count,
            };
            if let PushOutcome::Complete(f) = r.push(&h, &payload[..len], now) {
                prop_assert!(!f.data.is_empty());
                prop_assert!(f.data.len() <= config.max_frame_size);
            }
            prop_assert!(r.frames_in_flight() <= config.max_frames_in_flight);
            prop_assert!(r.buffered_bytes() <= config.max_buffered_bytes);
        }
    }
}

// ---------- AEAD: seal and open ----------

fn check_seal_open(secret: &[u8; 32], hdr: &Hdr, spec: &Spec) -> Result<(), TestCaseError> {
    let (phone, server) = keys(secret, hdr.session_id);
    let mut server_opener = server.opener;
    let mut phone_opener = phone.opener;
    // The sealer assigns the counter; the packet's own is ignored.
    let expected = |tx_counter| Packet {
        tx_counter,
        ..hdr.packet(spec.body())
    };
    for n in 0..2u64 {
        let mut up = seal(&phone.sealer, hdr, spec);
        prop_assert_eq!(server_opener.open(&mut up), Ok(expected(n)));
        let mut down = seal(&server.sealer, hdr, spec);
        prop_assert_eq!(phone_opener.open(&mut down), Ok(expected(n)));
    }
    Ok(())
}

proptest! {
    #[test]
    fn seal_open_link_hello(k in any::<[u8; 32]>(), h in hdr(), s in link_hello()) { check_seal_open(&k, &h, &s)?; }

    #[test]
    fn seal_open_data(k in any::<[u8; 32]>(), h in hdr(), s in data()) { check_seal_open(&k, &h, &s)?; }

    #[test]
    fn seal_open_ack(k in any::<[u8; 32]>(), h in hdr(), s in ack()) { check_seal_open(&k, &h, &s)?; }

    #[test]
    fn seal_open_nack(k in any::<[u8; 32]>(), h in hdr(), s in nack()) { check_seal_open(&k, &h, &s)?; }

    #[test]
    fn seal_open_probe(k in any::<[u8; 32]>(), h in hdr(), s in probe()) { check_seal_open(&k, &h, &s)?; }

    #[test]
    fn seal_open_feedback(k in any::<[u8; 32]>(), h in hdr(), s in feedback()) { check_seal_open(&k, &h, &s)?; }

    #[test]
    fn seal_open_metadata(k in any::<[u8; 32]>(), h in hdr(), s in metadata()) { check_seal_open(&k, &h, &s)?; }

    #[test]
    fn seal_open_control(k in any::<[u8; 32]>(), h in hdr(), s in control()) { check_seal_open(&k, &h, &s)?; }

    #[test]
    fn seal_open_return_data(k in any::<[u8; 32]>(), h in hdr(), s in return_data()) { check_seal_open(&k, &h, &s)?; }
}

proptest! {
    #[test]
    fn bit_flips_never_open(
        k in any::<[u8; 32]>(),
        h in hdr(),
        s in any_spec(),
        flips in vec((any::<prop::sample::Index>(), 0..8u8), 1..4),
    ) {
        let (phone, server) = keys(&k, h.session_id);
        let mut opener = server.opener;
        let original = seal(&phone.sealer, &h, &s);
        let mut dg = original.clone();
        for (i, bit) in flips {
            let i = i.index(dg.len());
            dg[i] ^= 1 << bit;
        }
        prop_assume!(dg != original); // flips that cancel out
        prop_assert!(opener.open(&mut dg).is_err());
        // The rejected forgery left the window alone.
        prop_assert_eq!(opener.highest_counter(), None);
        prop_assert!(opener.open(&mut original.clone()).is_ok());
    }

    #[test]
    fn arbitrary_bytes_into_open_never_panic(
        k in any::<[u8; 32]>(),
        session_id in any::<u64>(),
        bytes in vec(any::<u8>(), 0..=MAX_DATAGRAM + 100),
    ) {
        let mut opener = SessionKeys::derive(&k, session_id, Role::Server).opener;
        prop_assert!(opener.open(&mut bytes.clone()).is_err());
    }

    #[test]
    fn arbitrary_bytes_behind_valid_header_never_open(
        k in any::<[u8; 32]>(),
        h in hdr(),
        t in select(PacketType::ALL.to_vec()),
        rest in vec(any::<u8>(), 0..=MAX_BODY_LEN + TAG_LEN + 10),
    ) {
        // Passes the cheap checks (header, session), so the tag decides.
        let header = ClearHeader {
            packet_type: t,
            link_id: h.link_id,
            session_id: h.session_id,
            tx_counter: h.tx_counter,
        };
        let mut dg = header.to_bytes().to_vec();
        dg.extend_from_slice(&rest);
        let mut opener = SessionKeys::derive(&k, h.session_id, Role::Server).opener;
        let result = opener.open(&mut dg);
        prop_assert!(
            matches!(result, Err(OpenError::AuthFailed | OpenError::Malformed(_))),
            "{:?}", result
        );
        prop_assert_eq!(opener.highest_counter(), None);
    }

    #[test]
    fn shuffled_and_duplicated_datagrams_open_exactly_once(
        k in any::<[u8; 32]>(),
        h in hdr(),
        specs in vec(any_spec(), 1..40),
        dups in vec(any::<prop::sample::Index>(), 0..40),
        seed in any::<u64>(),
    ) {
        let (phone, server) = keys(&k, h.session_id);
        let mut datagrams: Vec<Vec<u8>> =
            specs.iter().map(|s| seal(&phone.sealer, &h, s)).collect();
        for d in &dups {
            datagrams.push(datagrams[d.index(specs.len())].clone());
        }
        shuffle(&mut datagrams, seed);
        let mut opener = server.opener;
        let mut opened = vec![0usize; specs.len()];
        for dg in &mut datagrams {
            match opener.open(dg) {
                Ok(p) => opened[p.tx_counter as usize] += 1,
                Err(OpenError::Replayed) => {}
                Err(e) => prop_assert!(false, "unexpected {:?}", e),
            }
        }
        prop_assert!(opened.iter().all(|&n| n == 1), "opens per counter: {:?}", opened);
    }
}

// ---------- plugin CONTROL payloads ----------

/// Whatever decodes must re-encode to exactly the same bytes (one
/// encoding per value).
fn check_plugin_canonical(payload: &[u8]) -> Result<(), TestCaseError> {
    let sub = Control {
        command: CMD_SUBSCRIBE_SET,
        payload,
    };
    if let Ok(p) = SubscribePart::decode(&sub) {
        let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
        let len = p.encode(&mut buf);
        prop_assert!(len.is_ok(), "decoded part failed to encode: {:?}", len);
        prop_assert_eq!(&buf[..len.unwrap()], payload);
    }
    let fs = Control {
        command: CMD_FEED_STATE,
        payload,
    };
    if let Ok(f) = FeedState::decode(&fs) {
        let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
        let len = f.encode(&mut buf);
        prop_assert!(
            len.is_ok(),
            "decoded feed state failed to encode: {:?}",
            len
        );
        prop_assert_eq!(&buf[..len.unwrap()], payload);
    }
    let kr = Control {
        command: CMD_KEYFRAME_REQUEST,
        payload,
    };
    if let Ok(k) = KeyframeRequest::decode(&kr) {
        let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
        let len = k.encode(&mut buf);
        prop_assert!(
            len.is_ok(),
            "decoded keyframe request failed to encode: {:?}",
            len
        );
        prop_assert_eq!(&buf[..len.unwrap()], payload);
    }
    let cm = Control {
        command: CMD_CLOCK_MAP,
        payload,
    };
    if let Ok(m) = ClockMap::decode(&cm) {
        let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
        let len = m.encode(&mut buf);
        prop_assert!(len.is_ok(), "decoded clock map failed to encode: {:?}", len);
        prop_assert_eq!(&buf[..len.unwrap()], payload);
        // The helpers never panic on decoded values.
        for e in &m.entries {
            let _ = e.capture_to_release_us();
            let _ = e.original_capture_ts(e.valid_from);
            let _ = e.original_capture_ts(u64::MAX);
        }
    }
    Ok(())
}

proptest! {
    /// Any valid set survives encode, a CONTROL body, decode and assembly
    /// with its parts shuffled and duplicated, and with stale parts of an
    /// older version mixed in.
    #[test]
    fn subscribe_set_round_trips_through_assembler(
        set in subscribe_set(),
        seed in any::<u64>(),
        dups in vec(any::<prop::sample::Index>(), 0..8),
    ) {
        let payloads = set.encode_parts().unwrap();
        prop_assert!(!payloads.is_empty());
        prop_assert!(payloads.len() <= usize::from(MAX_SUBSCRIBE_PARTS));
        let mut parts = Vec::new();
        for p in &payloads {
            let body = Body::Control(Control { command: CMD_SUBSCRIBE_SET, payload: p });
            let mut buf = vec![0u8; MAX_BODY_LEN];
            let len = body.encode(&mut buf).unwrap();
            let Body::Control(c) = Body::decode(PacketType::Control, &buf[..len]).unwrap() else {
                return Err(TestCaseError::fail("not a control"));
            };
            parts.push(SubscribePart::decode(&c).unwrap());
        }
        for d in dups {
            let p = parts[d.index(parts.len())].clone();
            parts.push(p);
        }
        shuffle(&mut parts, seed);

        let mut a = SubscribeAssembler::new();
        if set.version > 1 {
            // An older version applied first; its parts later are stale.
            let old = SubscribeSet { version: set.version - 1, entries: vec![], caps: set.caps };
            let old_part = SubscribePart::decode(&Control {
                command: CMD_SUBSCRIBE_SET,
                payload: &old.encode_parts().unwrap()[0],
            }).unwrap();
            prop_assert_eq!(a.push(old_part.clone()), Ok(Assembled::Complete(old)));
            parts.insert(parts.len() / 2, old_part);
        }
        let mut complete = Vec::new();
        for p in parts {
            if let Assembled::Complete(s) = a.push(p).unwrap() {
                complete.push(s);
            }
        }
        prop_assert_eq!(complete, vec![set.clone()]);
        prop_assert_eq!(a.applied_version(), set.version);
    }

    #[test]
    fn feed_state_round_trips(fs in feed_state()) {
        let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
        let len = fs.encode(&mut buf).unwrap();
        prop_assert_eq!(len, fs.encoded_len());
        let c = Control { command: CMD_FEED_STATE, payload: &buf[..len] };
        prop_assert_eq!(FeedState::decode(&c), Ok(fs));
    }

    #[test]
    fn keyframe_request_round_trips(kr in keyframe_request()) {
        let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
        let len = kr.encode(&mut buf).unwrap();
        prop_assert_eq!(len, kr.encoded_len());
        let c = Control { command: CMD_KEYFRAME_REQUEST, payload: &buf[..len] };
        prop_assert_eq!(KeyframeRequest::decode(&c), Ok(kr));
    }

    #[test]
    fn clock_map_round_trips(m in clock_map()) {
        let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
        let len = m.encode(&mut buf).unwrap();
        prop_assert_eq!(len, m.encoded_len());
        let c = Control { command: CMD_CLOCK_MAP, payload: &buf[..len] };
        prop_assert_eq!(ClockMap::decode(&c), Ok(m));
    }

    /// The helpers agree with exact (i128) arithmetic and never panic.
    #[test]
    fn clock_map_entry_helpers_match_exact_math(
        valid_from in any::<u64>(),
        ts_offset in any::<i64>(),
        clock_offset in proptest::option::of(any::<i64>()),
        restamped in any::<u64>(),
    ) {
        let e = ClockMapEntry { slot: 0, valid_from, ts_offset, clock_offset };
        let exact = i128::from(restamped) + i128::from(ts_offset);
        let want = (restamped >= valid_from)
            .then(|| u64::try_from(exact).ok())
            .flatten();
        prop_assert_eq!(e.original_capture_ts(restamped), want);
        let want = clock_offset
            .and_then(|c| i64::try_from(i128::from(c) - i128::from(ts_offset)).ok());
        prop_assert_eq!(e.capture_to_release_us(), want);
    }

    #[test]
    fn arbitrary_plugin_payloads_never_panic(
        payload in vec(any::<u8>(), 0..=MAX_CONTROL_PAYLOAD + 10),
    ) {
        check_plugin_canonical(&payload)?;
    }

    #[test]
    fn mutated_plugin_payloads_never_panic(
        set in subscribe_set(),
        fs in feed_state(),
        kr in keyframe_request(),
        m in clock_map(),
        flips in vec((any::<prop::sample::Index>(), 1..=u8::MAX), 1..8),
        cut in any::<prop::sample::Index>(),
    ) {
        let mut buf = vec![0u8; MAX_CONTROL_PAYLOAD];
        let len = fs.encode(&mut buf).unwrap();
        let mut payloads = set.encode_parts().unwrap();
        payloads.push(buf[..len].to_vec());
        let len = kr.encode(&mut buf).unwrap();
        payloads.push(buf[..len].to_vec());
        let len = m.encode(&mut buf).unwrap();
        payloads.push(buf[..len].to_vec());
        for mut p in payloads {
            check_plugin_canonical(&p[..cut.index(p.len() + 1)])?;
            for (i, x) in &flips {
                let i = i.index(p.len());
                p[i] ^= x;
            }
            check_plugin_canonical(&p)?;
        }
    }

    /// Arbitrary decoded parts never panic the assembler, and it never
    /// applies a version twice or goes back.
    #[test]
    fn assembler_is_monotonic_under_junk(
        payloads in vec(vec(any::<u8>(), 7..64), 0..64),
        versions in vec((1u32..6, 0u8..3, 1u8..4), 0..64),
    ) {
        let mut a = SubscribeAssembler::new();
        let mut applied = 0;
        let mut parts: Vec<SubscribePart> = payloads
            .iter()
            .filter_map(|p| SubscribePart::decode(&Control { command: CMD_SUBSCRIBE_SET, payload: p }).ok())
            .collect();
        // Mostly-valid parts with small versions so some sets complete.
        for (version, part, part_count) in versions {
            let part = part % part_count;
            parts.push(SubscribePart {
                caps: 0,
                version,
                part,
                part_count,
                entries: vec![Subscription {
                    slot: part,
                    key: OutputKey::new("k").unwrap(),
                }],
            });
        }
        for p in parts {
            if let Ok(Assembled::Complete(s)) = a.push(p) {
                prop_assert!(s.version > applied);
                applied = s.version;
                prop_assert!(s.validate().is_ok());
            }
            prop_assert_eq!(a.applied_version(), applied);
        }
    }
}
