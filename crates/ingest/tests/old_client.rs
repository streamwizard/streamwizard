//! SWIRL-149: an older client build against the current ingest. The
//! datagrams below are frozen bytes: what an app build of wire version 1
//! (client 0.1.0) sent for a session with `secret(149)` and
//! `session_id(149)`, sealed once and pasted here. They are never rebuilt
//! from the current `protocol` crate, so a change that breaks the v1 layout
//! or the key schedule for builds already out fails this test instead of
//! shipping (architecture §4.10: such a change needs a new wire version).
//! `print_frozen_datagrams` shows how they were made.

mod common;

use std::time::{Duration, Instant};

use common::*;
use protocol::{Body, Role, SessionKeys};
use tokio::net::UdpSocket;
use wiremock::MockServer;

/// `LINK_HELLO`: Wi-Fi, client 0.1.0, send_ts 1 s, first_seq 0 (tx_counter 0).
const HELLO: &str = "0101000057190000000000950000000000000000f873a19b6758332a225968c691583156a0718821414c3db7b986a24c5adea9cb748803";
/// `DATA`: one 64-byte audio frame, frame_seq 0, seq 0, capture_ts 1 s
/// (tx_counter 1).
const AUDIO: &str = "0102000057190000000000950000000000000001b9c09ecc4d127c411c22568221f9545c83ca9ed157f52c8353f7309fe8d35bfdd4465f353b4b310bd4716cd4eb6cfcaba5a1f278d5af803e4da1394f792e456d08e1e79307207e6b30f6a62322792394d1d8bb4b88b850cd46bc3fe38f8c2c63c10710cd35d807";

/// The v1 datagram frame, frozen: 20-byte clear header, 16-byte tag.
const V1_CLEAR_HEADER: usize = 20;
const V1_TAG: usize = 16;

/// Whether a v1 build that never had FEC on accepts this server-to-phone
/// body (§4.4 as of wire version 1), frozen here on purpose: a new packet
/// type, or a `FEEDBACK` that grew (the FEC field), fails it.
fn v1_accepts_from_server(ty: u8, body: &[u8]) -> bool {
    let n = body.len();
    let count = |at: usize| usize::from(body.get(at).copied().unwrap_or(0));
    match ty {
        // ACK: next_expected u32, count u8, count × (start u32, count u16).
        3 => n >= 5 && n == 5 + 6 * count(4),
        // NACK: count u8 (1..=64), count × (start u32, count u16).
        4 => (1..=64).contains(&count(0)) && n == 1 + 6 * count(0),
        // PROBE: probe_id u32, is_reply u8, send_ts u64, echo_ts u64.
        5 => n == 21,
        // FEEDBACK: target u32, flags u8, count u8 (<= 16), count × 11 B
        // (link_id u8, rtt_us u32, loss u16, recv_rate_kbps u32),
        // and no FEC flag or field.
        6 => n >= 6 && body[4] & 0x02 == 0 && count(5) <= 16 && n == 6 + 11 * count(5),
        // CONTROL: command u16, payload.
        8 => n >= 2,
        // RETURN_DATA: the DATA layout, 23-byte media header, payload.
        9 => n >= 23,
        _ => false,
    }
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_v1_client_build_streams_on_the_current_ingest() {
    let mock = MockServer::start().await;
    let id = session_id(149);
    let key = secret(149);
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("old-client", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.srt_output = None;
    })
    .await;
    let socket = UdpSocket::bind("127.0.0.1:0").await.unwrap();

    // A build of a wire version this ingest does not speak: dropped before
    // any lookup or crypto, nothing else happens.
    let mut future = unhex(HELLO);
    future[0] = 2;
    socket.send_to(&future, ingest.addr).await.unwrap();
    assert!(
        wait_for(Duration::from_secs(2), || ingest.snap().malformed == 1).await,
        "{:?}",
        ingest.snap()
    );
    assert_eq!(ingest.snap().lookups, 0);

    // The v1 build: its hello starts the session, its audio frame is
    // released.
    socket.send_to(&unhex(HELLO), ingest.addr).await.unwrap();
    assert!(
        wait_for(Duration::from_secs(5), || ingest.snap().sessions_started
            == 1)
        .await,
        "session up: {:?}",
        ingest.snap()
    );
    socket.send_to(&unhex(AUDIO), ingest.addr).await.unwrap();
    assert!(
        wait_for(Duration::from_secs(5), || ingest.snap().frames_released
            == 1)
        .await,
        "frame released: {:?}",
        ingest.snap()
    );

    // Everything the ingest sent back is authentic, and is what a v1 build
    // accepts: a v1 type and the v1 body size for it, read by the frozen
    // layout below, not the current decoder.
    // shortcut: decryption uses the current crate, so a change to the
    // server-to-phone key schedule alone is not caught here; freeze a
    // server datagram too if that schedule is ever touched.
    let mut opener = SessionKeys::derive(&key, id.get(), Role::Phone).opener;
    let mut buf = vec![0u8; 2048];
    let (mut authentic, mut feedback) = (0, 0);
    let end = Instant::now() + Duration::from_secs(1);
    while let Ok(Ok((len, _))) =
        tokio::time::timeout_at(end.into(), socket.recv_from(&mut buf)).await
    {
        let (version, ty) = (buf[0], buf[1]);
        assert_eq!(version, 1, "wire version");
        opener
            .open(&mut buf[..len])
            .expect("authentic for the v1 build");
        authentic += 1;
        // Opened in place: the plaintext body sits between header and tag.
        let body = &buf[V1_CLEAR_HEADER..len - V1_TAG];
        assert!(
            v1_accepts_from_server(ty, body),
            "type {ty}, {} B body: not what a v1 build accepts",
            body.len()
        );
        feedback += usize::from(ty == 6);
    }
    assert!(
        authentic > 0 && feedback > 0,
        "{authentic} answers, {feedback} FEEDBACK"
    );
    let s = ingest.stop().await;
    assert_eq!(
        (s.auth_failed, s.decode_errors, s.frames_lost),
        (0, 0, 0),
        "{s:?}"
    );
}

/// The frozen rules refuse what a v1 build cannot read: a new packet type,
/// and a `FEEDBACK` with the FEC field to a client that never had FEC on.
#[test]
fn the_frozen_v1_rules_refuse_what_v1_cannot_read() {
    let mut feedback = vec![0, 0, 0x0f, 0xa0, 0, 1]; // 4000 kbps, no flags, one link
    feedback.extend([0u8; 11]);
    assert!(v1_accepts_from_server(6, &feedback));
    let mut with_fec = feedback.clone();
    with_fec[4] |= 0x02;
    with_fec.push(20);
    assert!(!v1_accepts_from_server(6, &with_fec));
    feedback.push(20); // the field without the flag
    assert!(!v1_accepts_from_server(6, &feedback));
    for ty in [0, 1, 2, 7, 10, 11, 255] {
        assert!(!v1_accepts_from_server(ty, &[0; 21]), "type {ty}");
    }
    assert!(!v1_accepts_from_server(5, &[0; 22]));
}

/// How `HELLO` and `AUDIO` were made (at the commit that added them).
/// `cargo test -p ingest --test old_client -- --ignored --nocapture`.
#[test]
#[ignore = "prints the frozen datagrams; not a check"]
fn print_frozen_datagrams() {
    use protocol::{
        ClientVersion, FrameInfo, FrameType, LinkHello, LinkKind, MAX_DATAGRAM, Packet,
    };
    let id = session_id(149);
    let sealer = SessionKeys::derive(&secret(149), id.get(), Role::Phone).sealer;
    let seal = |body: Body<'_>| {
        let packet = Packet {
            link_id: 0,
            session_id: id.get(),
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let n = sealer.seal(&packet, &mut buf).unwrap().len;
        buf[..n]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    };
    println!(
        "HELLO {}",
        seal(Body::LinkHello(LinkHello {
            link_kind: LinkKind::Wifi,
            client_version: ClientVersion {
                major: 0,
                minor: 1,
                patch: 0,
            },
            send_ts: 1_000_000,
            first_seq: 0,
        }))
    );
    let audio: Vec<u8> = (0..64).collect();
    let info = FrameInfo {
        pts_offset: 0,
        feed_id: 0,
        frame_seq: 0,
        capture_ts: 1_000_000,
        frame_type: FrameType::Audio,
        priority: 0,
    };
    let mut seq = 0;
    let frag = protocol::fragment(info, &audio, &mut seq)
        .unwrap()
        .next()
        .unwrap();
    println!("AUDIO {}", seal(Body::Data(frag)));
}
