// SPDX-License-Identifier: MIT
use std::collections::HashSet;
use std::sync::Arc;

use super::*;
use crate::body::{Control, Nack, Probe};
use crate::header::PacketType;
use crate::media::{FrameType, MediaHeader, MediaPacket};
use crate::{MAX_DATAGRAM, REPLAY_WINDOW};

mod counters_sessions;
mod tamper_replay;

const SECRET: [u8; 32] = {
    let mut s = [0u8; 32];
    let mut i = 0;
    while i < 32 {
        s[i] = i as u8;
        i += 1;
    }
    s
};
const SID: u64 = 0x0123_4567_89AB_CDEF;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

/// `(phone_to_server, server_to_phone)`.
fn phone_keys(secret: &[u8; 32], sid: u64) -> (Zeroizing<[u8; KEY_LEN]>, Zeroizing<[u8; KEY_LEN]>) {
    let [p2s, s2p] = derive_keys(secret, sid, Role::Phone.labels());
    (p2s, s2p)
}

/// `(plugin_to_server, server_to_plugin)`.
fn plugin_keys(
    secret: &[u8; 32],
    sid: u64,
) -> (Zeroizing<[u8; KEY_LEN]>, Zeroizing<[u8; KEY_LEN]>) {
    let [pl2s, s2pl] = derive_keys(secret, sid, Role::PluginClient.labels());
    (pl2s, s2pl)
}

const ALL_ROLES: [Role; 4] = [
    Role::Phone,
    Role::Server,
    Role::PluginClient,
    Role::PluginServer,
];

/// The role that opens what `role` seals.
fn peer(role: Role) -> Role {
    match role {
        Role::Phone => Role::Server,
        Role::Server => Role::Phone,
        Role::PluginClient => Role::PluginServer,
        Role::PluginServer => Role::PluginClient,
    }
}

fn phone() -> SessionKeys {
    SessionKeys::derive(&SECRET, SID, Role::Phone)
}

fn server() -> SessionKeys {
    SessionKeys::derive(&SECRET, SID, Role::Server)
}

fn probe_packet(link_id: u8) -> Packet<'static> {
    Packet {
        link_id,
        session_id: SID,
        tx_counter: 0,
        body: Body::Probe(Probe {
            probe_id: 0x0A0B_0C0D,
            is_reply: true,
            send_ts: 0x1122_3344_5566_7788,
            echo_ts: 0x99AA_BBCC_DDEE_FF00,
        }),
    }
}

fn data_packet(link_id: u8, payload: &[u8]) -> Packet<'_> {
    Packet {
        link_id,
        session_id: SID,
        tx_counter: 0,
        body: Body::Data(MediaPacket {
            header: MediaHeader {
                pts_offset: 0,
                seq: 42,
                feed_id: 0,
                capture_ts: 1_000_000,
                frame_type: FrameType::VideoKey,
                priority: 7,
                frame_seq: 3,
                frag_index: 0,
                frag_count: 1,
            },
            payload,
        }),
    }
}

fn seal_vec(sealer: &Sealer, packet: &Packet<'_>) -> (Vec<u8>, u64) {
    let mut buf = vec![0u8; MAX_DATAGRAM];
    let sealed = sealer.seal(packet, &mut buf).unwrap();
    buf.truncate(sealed.len);
    (buf, sealed.tx_counter)
}

/// Seals arbitrary header bytes and body with a direction key, bypassing
/// the sealer's validation. For packets the sealer would never produce.
fn seal_raw(key: &[u8; KEY_LEN], header: [u8; CLEAR_HEADER_LEN], body: &[u8]) -> Vec<u8> {
    let counter = u64::from_be_bytes(header[12..20].try_into().unwrap());
    let mut out = header.to_vec();
    let mut b = body.to_vec();
    let tag = cipher(key)
        .encrypt_inout_detached(&nonce(counter), &header, b.as_mut_slice().into())
        .unwrap();
    out.extend_from_slice(&b);
    out.extend_from_slice(&tag);
    out
}

// ---------- known-answer tests ----------

#[test]
fn kat_hkdf_sha256_rfc5869_case_1() {
    let ikm = [0x0b; 22];
    let salt = unhex("000102030405060708090a0b0c");
    let info = unhex("f0f1f2f3f4f5f6f7f8f9");
    let (prk, hk) = Hkdf::<Sha256>::extract(Some(&salt), &ikm);
    assert_eq!(
        hex(&prk),
        "077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5"
    );
    let mut okm = [0u8; 42];
    hk.expand(&info, &mut okm).unwrap();
    assert_eq!(
        hex(&okm),
        "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865"
    );
}

#[test]
fn kat_chacha20_poly1305_rfc8439_2_8_2() {
    let key: [u8; 32] = unhex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f")
        .try_into()
        .unwrap();
    let nonce = Nonce::from(<[u8; 12]>::try_from(unhex("070000004041424344454647")).unwrap());
    let aad = unhex("50515253c0c1c2c3c4c5c6c7");
    let plaintext = b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.";
    let expected_ct = "d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d63dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b3692ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc3ff4def08e4b7a9de576d26586cec64b6116";

    let c = cipher(&key);
    let mut buf = plaintext.to_vec();
    let tag = c
        .encrypt_inout_detached(&nonce, &aad, buf.as_mut_slice().into())
        .unwrap();
    assert_eq!(hex(&buf), expected_ct);
    assert_eq!(hex(&tag), "1ae10b594f09e26a7e902ecbd0600691");
    c.decrypt_inout_detached(&nonce, &aad, buf.as_mut_slice().into(), &tag)
        .unwrap();
    assert_eq!(buf, plaintext);
}

/// Our own golden vector: secret 0x00..0x1f, session 0x0123456789abcdef.
/// Cross-checked against an independent from-the-RFC implementation.
#[test]
fn golden_derived_keys() {
    let (p2s, s2p) = phone_keys(&SECRET, SID);
    assert_eq!(
        hex(p2s.as_slice()),
        "c8be71ef8421a731d5b9e676b038c9a45ee7f0fcb5039d58a5005df0e3f9d910"
    );
    assert_eq!(
        hex(s2p.as_slice()),
        "3dc40158e61d4cd6d7261b1a65dacb266b54a84421dd232b896abc9253678e8c"
    );
}

#[test]
fn labels_are_exact() {
    assert_eq!(LABEL_PHONE_TO_SERVER, b"swl/1 phone->server");
    assert_eq!(LABEL_SERVER_TO_PHONE, b"swl/1 server->phone");
    assert_eq!(LABEL_PLUGIN_TO_SERVER, b"swl/1 plugin->server");
    assert_eq!(LABEL_SERVER_TO_PLUGIN, b"swl/1 server->plugin");
    assert_eq!(
        Role::PluginClient.labels(),
        [LABEL_PLUGIN_TO_SERVER, LABEL_SERVER_TO_PLUGIN]
    );
    assert_eq!(
        Role::PluginServer.labels(),
        [LABEL_SERVER_TO_PLUGIN, LABEL_PLUGIN_TO_SERVER]
    );
}

/// Golden vector for the plugin labels, same secret and session as
/// `golden_derived_keys`. Computed with Python's `hmac`/`hashlib` (RFC 5869
/// by hand), independent of the `hkdf` crate.
#[test]
fn golden_plugin_keys() {
    let (pl2s, s2pl) = plugin_keys(&SECRET, SID);
    assert_eq!(
        hex(pl2s.as_slice()),
        "69bef5557441e13c8d5bc1e9c22ea4a7906b8d71321655f1befced3ed9124818"
    );
    assert_eq!(
        hex(s2pl.as_slice()),
        "7d210fe5f223232e97c8342e519654fe2d977d6e3e17709a38de2100c45655fa"
    );
}

/// Phone seals a PROBE on link 2 with counter 0x0102030405060708.
#[test]
fn golden_sealed_datagram() {
    let keys = phone();
    keys.sealer.set_next_counter(0x0102_0304_0506_0708);
    // session_id and tx_counter in the packet are overwritten by the sealer.
    let packet = Packet {
        session_id: 0,
        tx_counter: 999,
        ..probe_packet(2)
    };
    let (mut dg, counter) = seal_vec(&keys.sealer, &packet);
    assert_eq!(counter, 0x0102_0304_0506_0708);
    assert_eq!(
        hex(&dg),
        concat!(
            "01050200",                                   // version, PROBE, link 2, flags
            "0123456789abcdef",                           // session_id
            "0102030405060708",                           // tx_counter
            "1bac8576973ad12f85a6a2d3caa012a19ccebbeff3", // encrypted body (21 B)
            "72db8b45bdef73550c76e8ff55261bb4",           // tag
        )
    );
    let mut opener = server().opener;
    let opened = opener.open(&mut dg).unwrap();
    assert_eq!(
        opened,
        Packet {
            session_id: SID,
            tx_counter: 0x0102_0304_0506_0708,
            ..probe_packet(2)
        }
    );
}
