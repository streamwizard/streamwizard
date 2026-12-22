// SPDX-License-Identifier: MIT
use super::*;
use crate::body::Body;
use crate::header::PacketType;

mod clock_map_msgs;
mod feed_and_keyframe;
mod subscribe_set;

const HEX_KEY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

fn key(s: &str) -> OutputKey {
    OutputKey::new(s).unwrap()
}

fn sub(slot: u8, k: &str) -> Subscription {
    Subscription { slot, key: key(k) }
}

fn ctl(command: u16, payload: &[u8]) -> Control<'_> {
    Control { command, payload }
}

/// A key of `len` bytes, distinct per `n`.
fn long_key(n: u8, len: usize) -> String {
    let mut k = format!("k{n:03}-");
    while k.len() < len {
        k.push('x');
    }
    k.truncate(len);
    k
}

fn parts_of(set: &SubscribeSet) -> Vec<SubscribePart> {
    set.encode_parts()
        .unwrap()
        .iter()
        .map(|p| SubscribePart::decode(&ctl(CMD_SUBSCRIBE_SET, p)).unwrap())
        .collect()
}

fn assemble(set: &SubscribeSet) -> Assembled {
    let mut a = SubscribeAssembler::new();
    let mut last = Assembled::Incomplete;
    for p in parts_of(set) {
        last = a.push(p).unwrap();
    }
    last
}

// ---------- constants ----------

#[test]
fn command_numbers_and_limits() {
    assert_eq!(CMD_SUBSCRIBE_SET, 0x0101);
    assert_eq!(CMD_FEED_STATE, 0x0102);
    assert_eq!(CMD_KEYFRAME_REQUEST, 0x0103);
    assert_eq!(CMD_CLOCK_MAP, 0x0104);
    assert_eq!(MAX_CONTROL_PAYLOAD, 1162);
    // 26 B per CLOCK_MAP entry: 40 fit (1041 B), at most 44 would.
    assert_eq!(CLOCK_MAP_ENTRY_LEN, 26);
    assert_eq!(MAX_CLOCK_MAP_ENTRIES, 40);
    assert_eq!(1 + MAX_CLOCK_MAP_ENTRIES * CLOCK_MAP_ENTRY_LEN, 1041);
    assert_eq!((MAX_CONTROL_PAYLOAD - 1) / CLOCK_MAP_ENTRY_LEN, 44);
    // One byte of the part is kept for the caps (SWIRL-174).
    assert_eq!(PART_CAPACITY, 1154);
    assert_eq!(CAP_PTS_OFFSET, 0x01);
    // 64 × 130 B = 8320 B > one body, so sets go out in parts.
    assert_eq!(MAX_SUBSCRIPTIONS * MAX_ENTRY_LEN, 8320);
    assert_eq!(MAX_SUBSCRIBE_PARTS, 8);
}

// ---------- output key ----------

#[test]
fn output_key_rules() {
    assert!(OutputKey::new(HEX_KEY).is_ok());
    assert!(OutputKey::new("out-1").is_ok());
    assert!(OutputKey::new("!~").is_ok());
    assert!(OutputKey::new("x".repeat(MAX_OUTPUT_KEY_LEN)).is_ok());
    assert_eq!(OutputKey::new(""), Err(Invalid::OutputKeyLength(0)));
    assert_eq!(
        OutputKey::new("x".repeat(MAX_OUTPUT_KEY_LEN + 1)),
        Err(Invalid::OutputKeyLength(MAX_OUTPUT_KEY_LEN + 1))
    );
    for bad in ["a b", "a\tb", "a\nb", "é", "a\u{7f}", "a\0"] {
        assert_eq!(
            OutputKey::new(bad),
            Err(Invalid::OutputKeyCharset),
            "{bad:?}"
        );
    }
    assert_eq!(key("out-1").as_str(), "out-1");
}

#[test]
fn output_key_debug_and_hint_are_redacted() {
    let k = key(HEX_KEY);
    assert_eq!(k.hint(), "0123…");
    assert_eq!(format!("{k:?}"), "OutputKey(\"0123…\")");
    let short = key("out-1");
    assert_eq!(short.hint(), "…");
    assert_eq!(format!("{short:?}"), "OutputKey(\"…\")");
    assert_eq!(key("#!::r=abcdefghijklmnop").hint(), "????…");

    let set = SubscribeSet {
        caps: 0,
        version: 1,
        entries: vec![sub(0, HEX_KEY)],
    };
    let parts = parts_of(&set);
    let dump = format!("{set:?} {set:#?} {parts:?} {:?}", assemble(&set));
    assert!(!dump.contains(&HEX_KEY[..5]), "{dump}");
    assert!(!dump.contains("out-1"));
}
