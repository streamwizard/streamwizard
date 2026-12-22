// SPDX-License-Identifier: MIT
//! AEAD layer: per-direction keys, sealing and opening datagrams, replay
//! protection (§4.3).
//!
//! - Keys: HKDF-SHA256 over the 32-byte `session_secret` (no salt), one key
//!   per direction. The info string is an ASCII label followed by the
//!   `session_id` as 8 bytes big-endian. Phone sessions use
//!   `"swl/1 phone->server"` and `"swl/1 server->phone"`, plugin
//!   connections (§11.2) `"swl/1 plugin->server"` and
//!   `"swl/1 server->plugin"`, so a key of one kind never opens a packet
//!   of the other, even with the same secret and session id.
//! - Cipher: ChaCha20-Poly1305 (RustCrypto `chacha20poly1305`).
//! - Nonce: 4 zero bytes followed by the 64-bit `tx_counter` big-endian.
//! - AAD: the 20 clear-header bytes exactly as they are on the wire.
//!
//! A [`Sealer`] owns the transmit counter of its direction and gives every
//! sealed datagram a fresh one, so a retransmit or a duplicate send on a
//! second link can never reuse a nonce. An [`Opener`] checks the header,
//! the session and the replay window before any crypto, and records a
//! counter in the window only after the tag verified.
//!
//! **A session secret must never be used again after its counter state is
//! lost** (for example after an app restart): a new `Sealer` starts at
//! counter 0 and would repeat nonces. The app keeps the secret in memory
//! only and requests a new session every time. The same holds for a
//! plugin connection: one secret per plugin process run. The ingest
//! derives a phone session's keys once per session id per process and
//! keeps them over an idle end (its key ring, SWIRL-128).
//!
//! Keys live inside the cipher instances and are zeroized when they are
//! dropped. No type here prints key material in `Debug`, and errors carry
//! none.

use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};

use chacha20poly1305::aead::{AeadInOut, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce, Tag};
use hkdf::Hkdf;
use sha2::Sha256;
use zeroize::{Zeroize, Zeroizing};

use crate::body::Body;
use crate::error::{DecodeError, EncodeError, Invalid, OpenError, SealError};
use crate::header::ClearHeader;
use crate::packet::Packet;
use crate::replay::{Reject, ReplayWindow};
use crate::{CLEAR_HEADER_LEN, MAX_BODY_LEN, TAG_LEN};

/// Length of the session secret from the session endpoint (§4.2).
pub const SESSION_SECRET_LEN: usize = 32;

/// Length of each derived direction key.
const KEY_LEN: usize = 32;

/// HKDF info label for the phone → server key.
const LABEL_PHONE_TO_SERVER: &[u8] = b"swl/1 phone->server";
/// HKDF info label for the server → phone key.
const LABEL_SERVER_TO_PHONE: &[u8] = b"swl/1 server->phone";
/// HKDF info label for the plugin → server key.
const LABEL_PLUGIN_TO_SERVER: &[u8] = b"swl/1 plugin->server";
/// HKDF info label for the server → plugin key.
const LABEL_SERVER_TO_PLUGIN: &[u8] = b"swl/1 server->plugin";

/// Which end of which kind of session this is. It picks the key each side
/// seals and opens with.
///
/// Phone sessions (`Phone`/`Server`) and plugin connections
/// (`PluginClient`/`PluginServer`, §11.2) use different HKDF labels, so
/// only the two roles of one kind interoperate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Role {
    /// Seals with the phone → server key, opens server → phone.
    Phone,
    /// Seals with the server → phone key, opens phone → server.
    Server,
    /// OBS plugin end of a plugin connection: seals with the
    /// plugin → server key, opens server → plugin.
    PluginClient,
    /// Ingest end of a plugin connection: seals with the server → plugin
    /// key, opens plugin → server.
    PluginServer,
}

impl Role {
    /// HKDF labels as `[seal, open]`.
    fn labels(self) -> [&'static [u8]; 2] {
        match self {
            Role::Phone => [LABEL_PHONE_TO_SERVER, LABEL_SERVER_TO_PHONE],
            Role::Server => [LABEL_SERVER_TO_PHONE, LABEL_PHONE_TO_SERVER],
            Role::PluginClient => [LABEL_PLUGIN_TO_SERVER, LABEL_SERVER_TO_PLUGIN],
            Role::PluginServer => [LABEL_SERVER_TO_PLUGIN, LABEL_PLUGIN_TO_SERVER],
        }
    }
}

/// The sealer and opener of one end of a session.
#[derive(Debug)]
pub struct SessionKeys {
    pub sealer: Sealer,
    pub opener: Opener,
}

impl SessionKeys {
    /// Derives both direction keys from the session secret and returns the
    /// sealer and opener for `role`.
    ///
    /// Call this once per session. The sealer's counter starts at 0, so
    /// deriving again for the same secret and sending would reuse nonces
    /// (see the module docs).
    pub fn derive(secret: &[u8; SESSION_SECRET_LEN], session_id: u64, role: Role) -> Self {
        let [seal_key, open_key] = derive_keys(secret, session_id, role.labels());
        Self {
            sealer: Sealer {
                cipher: cipher(&seal_key),
                session_id,
                role,
                next_counter: AtomicU64::new(0),
            },
            opener: Opener {
                cipher: cipher(&open_key),
                session_id,
                role,
                window: ReplayWindow::new(),
            },
        }
    }
}

/// HKDF-SHA256: one extract over the secret, one expand per label. Returns
/// the keys in the order of `labels`.
fn derive_keys(
    secret: &[u8; SESSION_SECRET_LEN],
    session_id: u64,
    labels: [&[u8]; 2],
) -> [Zeroizing<[u8; KEY_LEN]>; 2] {
    // No salt: the secret is fresh random per session (RFC 5869 §3.1).
    let (mut prk, hkdf) = Hkdf::<Sha256>::extract(None, secret);
    prk.as_mut_slice().zeroize();
    let sid = session_id.to_be_bytes();
    let expand = |label: &[u8]| {
        let mut okm = Zeroizing::new([0u8; KEY_LEN]);
        hkdf.expand_multi_info(&[label, &sid], okm.as_mut_slice())
            .expect("32 bytes is a valid HKDF-SHA256 output length");
        okm
    };
    labels.map(expand)
}

fn cipher(key: &[u8; KEY_LEN]) -> ChaCha20Poly1305 {
    ChaCha20Poly1305::new(<&Key>::from(key))
}

/// 96-bit nonce: 4 zero bytes, then the counter big-endian.
fn nonce(tx_counter: u64) -> Nonce {
    let mut n = [0u8; 12];
    n[4..].copy_from_slice(&tx_counter.to_be_bytes());
    Nonce::from(n)
}

/// Result of [`Sealer::seal`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sealed {
    /// Datagram length: clear header + encrypted body + tag. Send
    /// `buf[..len]`.
    pub len: usize,
    /// The counter this datagram got (for traces and stats).
    pub tx_counter: u64,
}

/// Seals outgoing packets of one direction.
///
/// Owns the direction's transmit counter: one counter for all links, so
/// every datagram on every link gets a unique nonce. `seal` takes `&self`,
/// so link threads can share one `Sealer` (for example in an `Arc`).
pub struct Sealer {
    cipher: ChaCha20Poly1305,
    session_id: u64,
    role: Role,
    /// The counter the next `seal` gets. `u64::MAX` means exhausted.
    next_counter: AtomicU64,
}

impl Sealer {
    pub fn session_id(&self) -> u64 {
        self.session_id
    }

    pub fn role(&self) -> Role {
        self.role
    }

    /// Encodes `packet` into `buf`, encrypts the body in place and appends
    /// the tag. Returns the datagram length and the counter it got.
    ///
    /// The packet's `tx_counter` and `session_id` are ignored: the sealer
    /// writes the next counter of its direction and its own session. Every
    /// call gets a new counter, including a resend of the same packet, so
    /// retransmits and duplicate sends on another link are just more
    /// `seal` calls.
    ///
    /// `buf` needs room for `packet.encoded_len() + TAG_LEN` bytes. The
    /// packet is validated and encoded before a counter is taken, so an
    /// `Encode` error consumes no counter. (A skipped counter would be
    /// harmless anyway; only reuse is unsafe.) The last usable counter is
    /// `u64::MAX - 1`; after it every call returns
    /// [`SealError::CounterExhausted`]. On error the contents of `buf` are
    /// unspecified.
    pub fn seal(&self, packet: &Packet<'_>, buf: &mut [u8]) -> Result<Sealed, SealError> {
        packet.body.validate().map_err(EncodeError::from)?;
        let len = packet.encoded_len() + TAG_LEN;
        if buf.len() < len {
            return Err(EncodeError::BufferTooSmall {
                needed: len,
                available: buf.len(),
            }
            .into());
        }
        let encoded = packet.encode(&mut buf[..len - TAG_LEN])?;

        let tx_counter = self.take_counter()?;

        let header = ClearHeader {
            session_id: self.session_id,
            tx_counter,
            ..packet.header()
        };
        let (aad, rest) = buf.split_at_mut(CLEAR_HEADER_LEN);
        aad.copy_from_slice(&header.to_bytes());
        let (body, rest) = rest.split_at_mut(encoded.body.len());
        let tag = self
            .cipher
            .encrypt_inout_detached(&nonce(tx_counter), aad, body.into())
            .expect("body within MAX_BODY_LEN is far below the ChaCha20-Poly1305 limit");
        rest[..TAG_LEN].copy_from_slice(&tag);
        Ok(Sealed { len, tx_counter })
    }

    /// Takes the next counter. Atomic read-modify-write, so concurrent
    /// callers always get distinct counters (`Relaxed` is enough: all
    /// operations on one atomic have a single total order). Never wraps.
    fn take_counter(&self) -> Result<u64, SealError> {
        let mut current = self.next_counter.load(Ordering::Relaxed);
        loop {
            let next = current.checked_add(1).ok_or(SealError::CounterExhausted)?;
            match self.next_counter.compare_exchange_weak(
                current,
                next,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => return Ok(current),
                Err(actual) => current = actual,
            }
        }
    }

    /// Sets the next counter. Tests only: lets them reach the end of the
    /// counter space.
    #[cfg(test)]
    pub(crate) fn set_next_counter(&self, counter: u64) {
        self.next_counter.store(counter, Ordering::Relaxed);
    }
}

impl fmt::Debug for Sealer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Sealer")
            .field("role", &self.role)
            .field("session_id", &format_args!("{:016x}", self.session_id))
            .field("next_counter", &self.next_counter.load(Ordering::Relaxed))
            .finish_non_exhaustive()
    }
}

/// Opens incoming datagrams of one direction and keeps its replay window.
///
/// Takes `&mut self`: the receive side runs one opener per session (the
/// window is shared by all links).
pub struct Opener {
    cipher: ChaCha20Poly1305,
    session_id: u64,
    role: Role,
    window: ReplayWindow,
}

impl Opener {
    pub fn session_id(&self) -> u64 {
        self.session_id
    }

    pub fn role(&self) -> Role {
        self.role
    }

    /// Highest counter accepted so far.
    pub fn highest_counter(&self) -> Option<u64> {
        self.window.highest()
    }

    /// Verifies and decrypts `datagram` in place and decodes the packet.
    /// The returned packet borrows its payloads from `datagram`.
    ///
    /// Checks, in order (all before the first crypto operation except the
    /// last two):
    ///
    /// 1. the clear header decodes (version, packet type, length):
    ///    [`OpenError::Malformed`];
    /// 2. `session_id` is this opener's: [`OpenError::WrongSession`];
    /// 3. the datagram holds header and tag and no more than the largest
    ///    body: [`OpenError::Malformed`];
    /// 4. the counter is inside the replay window and new:
    ///    [`OpenError::TooOld`], [`OpenError::Replayed`];
    /// 5. the tag verifies, with the received header bytes as AAD:
    ///    [`OpenError::AuthFailed`];
    /// 6. only now the counter is recorded in the window, so forged
    ///    packets never move or fill it;
    /// 7. the plaintext body decodes: [`OpenError::Decode`]. The counter
    ///    stays recorded (the packet was authentic).
    ///
    /// On `AuthFailed` (and `Decode`) the contents of `datagram` are
    /// unspecified; drop it.
    pub fn open<'a>(&mut self, datagram: &'a mut [u8]) -> Result<Packet<'a>, OpenError> {
        let header = ClearHeader::decode(datagram).map_err(OpenError::Malformed)?;
        if header.session_id != self.session_id {
            return Err(OpenError::WrongSession);
        }
        let Some(body_len) = datagram.len().checked_sub(CLEAR_HEADER_LEN + TAG_LEN) else {
            return Err(OpenError::Malformed(DecodeError::Truncated {
                needed: CLEAR_HEADER_LEN + TAG_LEN,
                available: datagram.len(),
            }));
        };
        if body_len > MAX_BODY_LEN {
            return Err(OpenError::Malformed(
                Invalid::BodyTooLarge {
                    len: body_len,
                    max: MAX_BODY_LEN,
                }
                .into(),
            ));
        }
        self.window.check(header.tx_counter).map_err(|r| match r {
            Reject::TooOld => OpenError::TooOld,
            Reject::Replayed => OpenError::Replayed,
        })?;

        let (aad, rest) = datagram.split_at_mut(CLEAR_HEADER_LEN);
        let (body, tag) = rest.split_at_mut(body_len);
        let tag = Tag::try_from(&*tag).map_err(|_| OpenError::AuthFailed)?;
        self.cipher
            .decrypt_inout_detached(&nonce(header.tx_counter), aad, (&mut *body).into(), &tag)
            .map_err(|_| OpenError::AuthFailed)?;

        self.window.commit(header.tx_counter);

        let body: &'a [u8] = body;
        let body = Body::decode(header.packet_type, body).map_err(OpenError::Decode)?;
        Ok(Packet::from_parts(header, body))
    }
}

impl fmt::Debug for Opener {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Opener")
            .field("role", &self.role)
            .field("session_id", &format_args!("{:016x}", self.session_id))
            .field("highest_counter", &self.window.highest())
            .finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests;
