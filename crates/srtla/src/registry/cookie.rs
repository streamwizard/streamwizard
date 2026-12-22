//! Stateless REG1 (design §4.7 rule 3, Q3 answered 2026-12-11): the
//! receiver's half of the group id is a cookie, checked when it comes back
//! in REG2. A REG1 costs one MAC and no memory.
//!
//! The receiver's half (128 bytes; the sender treats the id as opaque, B1):
//!
//! | bytes   | field                                         |
//! |---------|-----------------------------------------------|
//! | 0..16   | creator IP (IPv4 as IPv4-mapped IPv6)         |
//! | 16..18  | creator port, big-endian                      |
//! | 18..22  | time step (10 s since the first datagram), BE |
//! | 22..96  | random nonce                                  |
//! | 96..128 | HMAC-SHA-256 tag                              |
//!
//! tag = HMAC-SHA-256(key, key generation (u64 BE) || sender half || bytes
//! 0..96). The key is 32 random bytes, replaced every 10 minutes; the
//! previous key is still accepted, so a cookie survives one rotation.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Instant;

use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use zeroize::Zeroizing;

use super::RandomFill;
use crate::packet::{GroupId, HALF_ID_LEN};

const STEP_SECS: u64 = 10;
/// Steps back a cookie stays valid besides the current one: 20 to 30 s.
const STEPS_VALID: u32 = 2;
/// A new key every 60 steps (10 minutes).
const ROTATE_STEPS: u32 = 60;
const PORT_AT: usize = 16;
const STEP_AT: usize = 18;
const NONCE_AT: usize = 22;
const TAG_AT: usize = HALF_ID_LEN - 32;

/// A keyed HMAC. With the `zeroize` features of `hmac` and `sha2` its state
/// is wiped on drop; the raw key only lives in a `Zeroizing` buffer. No
/// `Debug`: nothing about the key is ever printed.
struct Key {
    mac: Hmac<Sha256>,
    generation: u64,
    /// The time step it was made in.
    since: u32,
}

impl Key {
    fn new(random: &mut RandomFill, generation: u64, since: u32) -> Key {
        let mut raw = Zeroizing::new([0u8; 32]);
        random(&mut raw[..]);
        let mac = Hmac::<Sha256>::new_from_slice(&raw[..]).expect("HMAC takes any key length");
        Key {
            mac,
            generation,
            since,
        }
    }

    /// The MAC over everything the tag covers.
    fn mac(&self, id: &GroupId) -> Hmac<Sha256> {
        let mut m = self.mac.clone();
        m.update(&self.generation.to_be_bytes());
        m.update(&id.0[..HALF_ID_LEN + TAG_AT]);
        m
    }
}

pub(super) struct Cookies {
    current: Key,
    previous: Option<Key>,
    /// Time steps count from the first datagram (time comes in as
    /// [`Instant`], so there is no clock to read at [`Cookies::new`]).
    epoch: Option<Instant>,
}

impl Cookies {
    pub(super) fn new(random: &mut RandomFill) -> Cookies {
        Cookies {
            current: Key::new(random, 0, 0),
            previous: None,
            epoch: None,
        }
    }

    /// Fills the receiver's half of `id` with a cookie for `creator`.
    pub(super) fn issue(
        &mut self,
        now: Instant,
        random: &mut RandomFill,
        id: &mut GroupId,
        creator: SocketAddr,
    ) {
        let step = self.step(now, random);
        let ip = match creator.ip() {
            IpAddr::V4(v4) => v4.to_ipv6_mapped(),
            IpAddr::V6(v6) => v6,
        };
        let half = &mut id.0[HALF_ID_LEN..];
        half[..PORT_AT].copy_from_slice(&ip.octets());
        half[PORT_AT..STEP_AT].copy_from_slice(&creator.port().to_be_bytes());
        half[STEP_AT..NONCE_AT].copy_from_slice(&step.to_be_bytes());
        random(&mut half[NONCE_AT..TAG_AT]);
        let tag = self.current.mac(id).finalize().into_bytes();
        id.0[HALF_ID_LEN + TAG_AT..].copy_from_slice(&tag);
    }

    /// The creator address of a valid cookie: made by the current or the
    /// previous key, at most `STEPS_VALID` steps ago, for a plausible
    /// unicast address. `None` for anything else.
    pub(super) fn check(
        &mut self,
        now: Instant,
        random: &mut RandomFill,
        id: &GroupId,
    ) -> Option<SocketAddr> {
        let step = self.step(now, random);
        let half = &id.0[HALF_ID_LEN..];
        let made = u32::from_be_bytes(half[STEP_AT..NONCE_AT].try_into().ok()?);
        if made > step || step - made > STEPS_VALID {
            return None;
        }
        let tag = &half[TAG_AT..];
        let valid = [Some(&self.current), self.previous.as_ref()]
            .into_iter()
            .flatten()
            .any(|k| k.mac(id).verify_slice(tag).is_ok());
        if !valid {
            return None;
        }
        let ip: [u8; 16] = half[..PORT_AT].try_into().ok()?;
        let port = u16::from_be_bytes(half[PORT_AT..STEP_AT].try_into().ok()?);
        let addr = SocketAddr::new(Ipv6Addr::from(ip).to_canonical(), port);
        plausible(addr).then_some(addr)
    }

    /// Replaces the key; the old one stays valid until the next rotation.
    pub(super) fn rotate(&mut self, random: &mut RandomFill, step: u32) {
        let next = Key::new(random, self.current.generation + 1, step);
        self.previous = Some(std::mem::replace(&mut self.current, next));
    }

    #[cfg(test)]
    pub(super) fn generation(&self) -> u64 {
        self.current.generation
    }

    /// The time step of `now`; rotates the key when it is due.
    fn step(&mut self, now: Instant, random: &mut RandomFill) -> u32 {
        let epoch = *self.epoch.get_or_insert(now);
        let secs = now.saturating_duration_since(epoch).as_secs();
        let step = u32::try_from(secs / STEP_SECS).unwrap_or(u32::MAX);
        if step.saturating_sub(self.current.since) >= ROTATE_STEPS {
            self.rotate(random, step);
        }
        step
    }
}

/// An address a sender can have: not unspecified, multicast or broadcast,
/// port not 0. The tag already binds it; this is a second check.
fn plausible(addr: SocketAddr) -> bool {
    let ip = addr.ip();
    addr.port() != 0
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && ip != IpAddr::V4(Ipv4Addr::BROADCAST)
}
