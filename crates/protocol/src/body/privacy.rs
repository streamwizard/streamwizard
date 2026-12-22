// SPDX-License-Identifier: MIT
//! The privacy backup command (SWIRL-441).

/// Phone to ingest: the streamer tapped the privacy button (SWIRL-441), a
/// backup for the app's own OBS websocket switch. Payload ([`PrivacyCmd`]):
/// `change u32 | on u8 | scene uuid 16 B` (the uuid only when `on` = 1).
/// `change` counts up per sender from 1; the phone sends 3 copies on every
/// link, then one a second for 30 s, and the ingest acts only on a `change`
/// above the last it saw (copies and late ones are no-ops). An "on" makes the
/// ingest ask rest-api to switch the cloud OBS to that scene; an "off" only
/// cancels what is still pending. Another length or `on` value: ignored.
/// Additive: an ingest without it ignores the command.
pub const CMD_PRIVACY: u16 = 0x0004;

/// The payload of a `CONTROL` [`CMD_PRIVACY`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PrivacyCmd {
    /// Counts up per sender from 1; a higher one replaces a lower one.
    pub change: u32,
    /// The privacy scene's OBS uuid; `None` = privacy off.
    pub scene: Option<[u8; 16]>,
}

impl PrivacyCmd {
    const OFF_LEN: usize = 5;
    const ON_LEN: usize = Self::OFF_LEN + 16;

    /// This command's `CMD_PRIVACY` payload (5 or 21 bytes).
    pub fn payload(&self) -> Vec<u8> {
        let mut p = Vec::with_capacity(Self::ON_LEN);
        p.extend_from_slice(&self.change.to_be_bytes());
        match &self.scene {
            Some(uuid) => {
                p.push(1);
                p.extend_from_slice(uuid);
            }
            None => p.push(0),
        }
        p
    }

    /// Reads a [`CMD_PRIVACY`] payload; `None` if it is malformed.
    pub fn from_payload(p: &[u8]) -> Option<Self> {
        let change = u32::from_be_bytes(p.get(..4)?.try_into().ok()?);
        let scene = match (p.len(), *p.get(4)?) {
            (Self::OFF_LEN, 0) => None,
            (Self::ON_LEN, 1) => Some(p[Self::OFF_LEN..].try_into().ok()?),
            _ => return None,
        };
        Some(Self { change, scene })
    }

    /// A scene uuid's 16 bytes from its 8-4-4-4-12 hex text (any case).
    pub fn parse_scene(s: &str) -> Option<[u8; 16]> {
        let b = s.as_bytes();
        if b.len() != 36 || [8, 13, 18, 23].iter().any(|&i| b[i] != b'-') {
            return None;
        }
        let mut hex = b.iter().filter(|&&c| c != b'-');
        let mut out = [0u8; 16];
        for byte in &mut out {
            let hi = char::from(*hex.next()?).to_digit(16)?;
            let lo = char::from(*hex.next()?).to_digit(16)?;
            *byte = (hi * 16 + lo) as u8;
        }
        // A dash anywhere else leaves too few hex digits.
        hex.next().is_none().then_some(out)
    }

    /// A scene uuid as lower-case 8-4-4-4-12 text.
    pub fn scene_text(scene: &[u8; 16]) -> String {
        let hex: String = scene.iter().map(|x| format!("{x:02x}")).collect();
        format!(
            "{}-{}-{}-{}-{}",
            &hex[..8],
            &hex[8..12],
            &hex[12..16],
            &hex[16..20],
            &hex[20..]
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const UUID: [u8; 16] = [
        0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd,
        0xef,
    ];

    #[test]
    fn exact_bytes() {
        let on = PrivacyCmd {
            change: 0x0102_0304,
            scene: Some(UUID),
        };
        let mut want = vec![1, 2, 3, 4, 1];
        want.extend_from_slice(&UUID);
        assert_eq!(on.payload(), want);
        let off = PrivacyCmd {
            change: 7,
            scene: None,
        };
        assert_eq!(off.payload(), [0, 0, 0, 7, 0]);
        assert_eq!(PrivacyCmd::from_payload(&want), Some(on));
        assert_eq!(PrivacyCmd::from_payload(&[0, 0, 0, 7, 0]), Some(off));
    }

    #[test]
    fn malformed_is_none() {
        let on = PrivacyCmd {
            change: 1,
            scene: Some(UUID),
        }
        .payload();
        let bad: [&[u8]; 8] = [
            &[],
            &[0, 0, 0, 1],                                 // no on byte
            &[0, 0, 0, 1, 2],                              // on = 2
            &[0, 0, 0, 1, 1],                              // on without a uuid
            &[0, 0, 0, 1, 0, 9],                           // off with a trailing byte
            &on[..20],                                     // short uuid
            &[on.as_slice(), &[0]].concat(),               // trailing byte
            &[[0, 0, 0, 1, 0].as_slice(), &UUID].concat(), // off with a uuid
        ];
        for p in bad {
            assert_eq!(PrivacyCmd::from_payload(p), None, "{p:?}");
        }
    }

    #[test]
    fn scene_text_round_trips_any_case() {
        let text = "12345678-9abc-def0-0123-456789abcdef";
        assert_eq!(PrivacyCmd::parse_scene(text), Some(UUID));
        assert_eq!(PrivacyCmd::parse_scene(&text.to_uppercase()), Some(UUID));
        assert_eq!(PrivacyCmd::scene_text(&UUID), text);
    }

    #[test]
    fn rejects_what_is_not_a_uuid() {
        for s in [
            "",
            "123456789abcdef00123456789abcdef",      // no dashes
            "12345678-9abc-def0-0123-456789abcde",   // short
            "12345678-9abc-def0-0123-456789abcdef0", // long
            "1234567-89abc-def0-0123-456789abcdef",  // dash moved
            "12345678-9abc-def0-0123-456789abcdeg",  // not hex
            "12345678-9abc-def0-0123-45678-abcdef",  // extra dash
            "+2345678-9abc-def0-0123-456789abcdef",  // sign
            "12345678-9abc-def0-0123-456789abcdé",   // non-ASCII
        ] {
            assert_eq!(PrivacyCmd::parse_scene(s), None, "{s}");
        }
    }
}
