// SPDX-License-Identifier: MIT
//! One secret per plugin process run (architecture §4.3, §11.2, SWIRL-130).
//!
//! A plugin client's transmit counter lives and dies with the client. A
//! second client on the same secret would start its counter at 0 again and
//! reuse AEAD nonces, so every plugin client the C API starts goes through
//! [`start_once`]: it refuses a session id or a secret that an earlier
//! client in this process already used.
//!
//! Kept in memory for the whole process: the session id and a SHA-256
//! fingerprint of the secret (domain-separated), never the secret itself.
//! Nothing here is logged.

use std::sync::{Mutex, PoisonError};

use sha2::{Digest, Sha256};

const FINGERPRINT_LABEL: &[u8] = b"swl/1 plugin used-secret fingerprint\0";

/// SHA-256 over a label and the secret: tells secrets apart without
/// keeping them.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Fingerprint([u8; 32]);

impl Fingerprint {
    pub(crate) fn of(secret: &[u8; 32]) -> Self {
        Self(
            Sha256::new()
                .chain_update(FINGERPRINT_LABEL)
                .chain_update(secret)
                .finalize()
                .into(),
        )
    }
}

struct Used {
    session_id: u64,
    fingerprint: Fingerprint,
}

static USED: Mutex<Vec<Used>> = Mutex::new(Vec::new());

/// The session id or the secret was used by an earlier client.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct AlreadyUsed;

fn used_in(list: &[Used], session_id: u64, fp: &Fingerprint) -> bool {
    list.iter()
        .any(|u| u.session_id == session_id || u.fingerprint == *fp)
}

/// Whether a client in this process already used this session id or
/// secret.
pub(crate) fn is_used(session_id: u64, fp: &Fingerprint) -> bool {
    used_in(
        &USED.lock().unwrap_or_else(PoisonError::into_inner),
        session_id,
        fp,
    )
}

/// Runs `start` unless the credentials were used before; they count as
/// used once `start` returns `Some` (a client runs and may have sealed).
/// `None` means nothing was started, so nothing was sealed with them. The
/// check and the record are atomic: two concurrent starts with the same
/// credentials cannot both run.
pub(crate) fn start_once<T>(
    session_id: u64,
    fp: &Fingerprint,
    start: impl FnOnce() -> Option<T>,
) -> Result<Option<T>, AlreadyUsed> {
    let mut used = USED.lock().unwrap_or_else(PoisonError::into_inner);
    if used_in(&used, session_id, fp) {
        return Err(AlreadyUsed);
    }
    let started = start();
    if started.is_some() {
        used.push(Used {
            session_id,
            fingerprint: fp.clone(),
        });
    }
    Ok(started)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Process-wide state shared with the c_api tests: these ids and
    // secrets are used nowhere else.
    #[test]
    fn credentials_are_used_once_started() {
        let (sid, fp) = (0x5726_0000_0000_1301, Fingerprint::of(&[0x41; 32]));
        assert!(!is_used(sid, &fp));
        // A start that fails does not use them up.
        assert_eq!(start_once(sid, &fp, || None::<()>), Ok(None));
        assert!(!is_used(sid, &fp));
        assert_eq!(start_once(sid, &fp, || Some(1)), Ok(Some(1)));
        assert!(is_used(sid, &fp));
        let mut ran = false;
        assert_eq!(
            start_once(sid, &fp, || {
                ran = true;
                Some(2)
            }),
            Err(AlreadyUsed)
        );
        assert!(!ran, "never even started");
        // Either half alone is enough to refuse.
        let other = Fingerprint::of(&[0x42; 32]);
        assert!(is_used(sid, &other), "same session id, other secret");
        assert!(
            is_used(0x5726_0000_0000_1302, &fp),
            "same secret, other session id"
        );
        assert!(!is_used(0x5726_0000_0000_1302, &other));
    }

    #[test]
    fn the_fingerprint_is_not_the_secret() {
        let secret = [0x43; 32];
        assert_ne!(Fingerprint::of(&secret).0, secret);
        assert!(Fingerprint::of(&secret) != Fingerprint::of(&[0x44; 32]));
    }
}
