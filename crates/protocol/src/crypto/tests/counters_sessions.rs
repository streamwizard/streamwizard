// SPDX-License-Identifier: MIT
use super::*;

// ---------- counter uniqueness ----------

#[test]
fn every_send_gets_a_new_counter() {
    let sealer = phone().sealer;
    let packet = data_packet(1, b"same frame");
    // First send on link 1, duplicate send on link 2, retransmit on link 1.
    let (a, ca) = seal_vec(&sealer, &packet);
    let (b, cb) = seal_vec(
        &sealer,
        &Packet {
            link_id: 2,
            ..packet.clone()
        },
    );
    let (c, cc) = seal_vec(&sealer, &packet);
    assert_eq!((ca, cb, cc), (0, 1, 2));
    // Different nonces: no two share header counter bytes or ciphertext.
    assert_ne!(a[CLEAR_HEADER_LEN..], c[CLEAR_HEADER_LEN..]);
    let mut opener = server().opener;
    for (mut dg, link) in [(a, 1), (b, 2), (c, 1)] {
        let p = opener.open(&mut dg).unwrap();
        assert_eq!(p.link_id, link);
        assert_eq!(p.body, packet.body);
    }
}

#[test]
fn concurrent_seals_never_share_a_counter() {
    const THREADS: usize = 8;
    const PER_THREAD: usize = 2_000;
    let SessionKeys { sealer, .. } = phone();
    let sealer = Arc::new(sealer);
    let handles: Vec<_> = (0..THREADS)
        .map(|t| {
            let sealer = Arc::clone(&sealer);
            std::thread::spawn(move || {
                let payload = [t as u8; 64];
                (0..PER_THREAD)
                    .map(|_| seal_vec(&sealer, &data_packet(t as u8, &payload)))
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    let mut all: Vec<(Vec<u8>, u64)> = handles
        .into_iter()
        .flat_map(|h| h.join().unwrap())
        .collect();
    let counters: HashSet<u64> = all.iter().map(|(_, c)| *c).collect();
    assert_eq!(counters.len(), THREADS * PER_THREAD, "duplicate counter");
    assert_eq!(counters, (0..(THREADS * PER_THREAD) as u64).collect());
    // The counter in each header is the one reported.
    for (dg, c) in &all {
        assert_eq!(ClearHeader::decode(dg).unwrap().tx_counter, *c);
    }
    all.sort_by_key(|(_, c)| *c);
    let mut opener = server().opener;
    for (dg, c) in &mut all {
        assert_eq!(opener.open(dg).map(|p| p.tx_counter), Ok(*c));
    }
}

#[test]
fn counter_exhaustion_never_wraps() {
    let sealer = phone().sealer;
    sealer.set_next_counter(u64::MAX - 1);
    let (last, c) = seal_vec(&sealer, &probe_packet(1));
    assert_eq!(c, u64::MAX - 1);
    let mut buf = [0u8; MAX_DATAGRAM];
    for _ in 0..3 {
        assert_eq!(
            sealer.seal(&probe_packet(1), &mut buf),
            Err(SealError::CounterExhausted)
        );
    }
    let mut opener = server().opener;
    assert!(opener.open(&mut last.clone()).is_ok());
}

#[test]
fn seal_errors_consume_no_counter() {
    let sealer = phone().sealer;
    let packet = probe_packet(1);
    let needed = packet.encoded_len() + TAG_LEN;
    let mut small = vec![0u8; needed - 1];
    assert_eq!(
        sealer.seal(&packet, &mut small),
        Err(SealError::Encode(EncodeError::BufferTooSmall {
            needed,
            available: needed - 1
        }))
    );
    let bad = Packet {
        body: Body::Nack(Nack { ranges: vec![] }),
        ..probe_packet(1)
    };
    let mut buf = [0u8; MAX_DATAGRAM];
    assert_eq!(
        sealer.seal(&bad, &mut buf),
        Err(SealError::Encode(EncodeError::Invalid(Invalid::NoRanges)))
    );
    let mut exact = vec![0u8; needed];
    assert_eq!(
        sealer.seal(&packet, &mut exact),
        Ok(Sealed {
            len: needed,
            tx_counter: 0
        })
    );
}

#[test]
fn largest_body_fits_max_datagram() {
    let payload = vec![0x5A; MAX_BODY_LEN - 2];
    let packet = Packet {
        body: Body::Control(Control {
            command: 1,
            payload: &payload,
        }),
        ..probe_packet(1)
    };
    let mut buf = [0u8; MAX_DATAGRAM];
    let sealed = phone().sealer.seal(&packet, &mut buf).unwrap();
    assert_eq!(sealed.len, MAX_DATAGRAM);
    let p = server().opener.open(&mut buf).unwrap();
    assert_eq!(p.body, packet.body);
}

// ---------- direction and session ----------

#[test]
fn reflected_datagrams_fail() {
    let phone = phone();
    let server = server();
    let (mut up, _) = seal_vec(&phone.sealer, &probe_packet(1));
    let mut phone_opener = phone.opener;
    assert_eq!(phone_opener.open(&mut up), Err(OpenError::AuthFailed));
    let (mut down, _) = seal_vec(&server.sealer, &probe_packet(1));
    let mut server_opener = server.opener;
    assert_eq!(server_opener.open(&mut down), Err(OpenError::AuthFailed));
}

#[test]
fn wrong_session_and_wrong_secret() {
    let (dg, _) = seal_vec(&phone().sealer, &probe_packet(1));
    let mut other_session = SessionKeys::derive(&SECRET, SID ^ 1, Role::Server).opener;
    assert_eq!(
        other_session.open(&mut dg.clone()),
        Err(OpenError::WrongSession)
    );
    let mut other_secret = SECRET;
    other_secret[31] ^= 1;
    let mut wrong_key = SessionKeys::derive(&other_secret, SID, Role::Server).opener;
    assert_eq!(wrong_key.open(&mut dg.clone()), Err(OpenError::AuthFailed));
    assert_eq!(wrong_key.highest_counter(), None);
}

#[test]
fn keys_differ_per_direction_kind_and_session() {
    let (a1, a2) = phone_keys(&SECRET, SID);
    let (b1, b2) = phone_keys(&SECRET, SID + 1);
    let (c1, c2) = plugin_keys(&SECRET, SID);
    let (d1, d2) = plugin_keys(&SECRET, SID + 1);
    let keys = [a1, a2, b1, b2, c1, c2, d1, d2];
    for i in 0..keys.len() {
        for j in i + 1..keys.len() {
            assert_ne!(*keys[i], *keys[j], "keys {i} and {j}");
        }
    }
}

// ---------- session kinds ----------

/// Same secret and session id for every role: only a role and its peer
/// interoperate. A phone key never opens a plugin packet and vice versa,
/// and a datagram reflected to its own kind's sender fails too.
#[test]
fn only_peer_roles_interoperate() {
    for sealer_role in ALL_ROLES {
        for opener_role in ALL_ROLES {
            let sealer = SessionKeys::derive(&SECRET, SID, sealer_role).sealer;
            let mut opener = SessionKeys::derive(&SECRET, SID, opener_role).opener;
            for packet in [probe_packet(1), data_packet(2, b"media")] {
                let (mut dg, _) = seal_vec(&sealer, &packet);
                let result = opener.open(&mut dg);
                if opener_role == peer(sealer_role) {
                    assert_eq!(
                        result.map(|p| p.body),
                        Ok(packet.body.clone()),
                        "{sealer_role:?} -> {opener_role:?}"
                    );
                } else {
                    assert_eq!(
                        result,
                        Err(OpenError::AuthFailed),
                        "{sealer_role:?} -> {opener_role:?}"
                    );
                }
            }
            // Failed opens never touched the window.
            if opener_role != peer(sealer_role) {
                assert_eq!(opener.highest_counter(), None);
            }
        }
    }
}

#[test]
fn plugin_connection_round_trips_both_ways() {
    let client = SessionKeys::derive(&SECRET, SID, Role::PluginClient);
    let server = SessionKeys::derive(&SECRET, SID, Role::PluginServer);
    let mut server_opener = server.opener;
    let mut client_opener = client.opener;
    // Plugin -> server: heartbeat. Server -> plugin: media.
    let (mut up, c_up) = seal_vec(&client.sealer, &probe_packet(0));
    let (mut down, c_down) = seal_vec(&server.sealer, &data_packet(0, b"frame"));
    assert_eq!((c_up, c_down), (0, 0));
    assert_eq!(
        server_opener.open(&mut up).map(|p| p.body),
        Ok(probe_packet(0).body)
    );
    assert_eq!(
        client_opener.open(&mut down).map(|p| p.body),
        Ok(data_packet(0, b"frame").body)
    );
    assert_eq!(client.sealer.role(), Role::PluginClient);
    assert_eq!(server_opener.role(), Role::PluginServer);
}

// ---------- secrets hygiene ----------

#[test]
fn debug_shows_no_key_material() {
    let keys = phone();
    keys.sealer.set_next_counter(5);
    let mut opener = server().opener;
    let (mut dg, _) = seal_vec(&keys.sealer, &probe_packet(1));
    opener.open(&mut dg).unwrap();
    assert_eq!(
        format!("{:?}", keys.sealer),
        "Sealer { role: Phone, session_id: 0123456789abcdef, next_counter: 6, .. }"
    );
    assert_eq!(
        format!("{opener:?}"),
        "Opener { role: Server, session_id: 0123456789abcdef, highest_counter: Some(5), .. }"
    );
    let all = format!("{keys:?} {keys:#?} {opener:?}");
    let plugin = SessionKeys::derive(&SECRET, SID, Role::PluginServer);
    let all = format!("{all} {plugin:?} {plugin:#?}");
    let (p2s, s2p) = phone_keys(&SECRET, SID);
    let (pl2s, s2pl) = plugin_keys(&SECRET, SID);
    for secret in [
        &SECRET[..],
        p2s.as_slice(),
        s2p.as_slice(),
        pl2s.as_slice(),
        s2pl.as_slice(),
    ] {
        assert!(!all.contains(&hex(secret)));
        assert!(!all.contains(&format!("{secret:?}")));
    }
    for e in [
        OpenError::AuthFailed,
        OpenError::Replayed,
        OpenError::TooOld,
        OpenError::WrongSession,
    ] {
        assert!(!e.to_string().is_empty());
    }
}
