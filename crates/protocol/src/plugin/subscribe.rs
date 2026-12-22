// SPDX-License-Identifier: MIT
use super::*;

// ---------- SUBSCRIBE_SET ----------

/// One subscription: the plugin's `slot` (the `feed_id` of the media the
/// server sends for it) and the output key it wants.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Subscription {
    pub slot: u8,
    pub key: OutputKey,
}

impl Subscription {
    fn encoded_len(&self) -> usize {
        2 + self.key.0.len()
    }
}

/// The full set of subscriptions the plugin wants.
///
/// Rules: `version` ≥ 1 (a `FEED_STATE` with version 0 means nothing is
/// applied yet); the plugin raises it by one for every change and never
/// reuses one within a connection. At most [`MAX_SUBSCRIPTIONS`] entries,
/// slots strictly ascending (so unique). The same key may appear in more
/// than one slot.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SubscribeSet {
    pub version: u32,
    pub entries: Vec<Subscription>,
    /// What the plugin can take: [`CAP_PTS_OFFSET`]; other bits are
    /// written as 0 and ignored. 0 for a plugin before SWIRL-174 (no byte
    /// on the wire).
    pub caps: u8,
}

impl SubscribeSet {
    pub fn validate(&self) -> Result<(), Invalid> {
        if self.version == 0 {
            return Err(Invalid::SubscribeVersionZero);
        }
        validate_entries(&self.entries)
    }

    /// Encodes the set as `SUBSCRIBE_SET` payloads, one per part (at most
    /// [`MAX_SUBSCRIBE_PARTS`], usually one). Send each as
    /// `Control { command: CMD_SUBSCRIBE_SET, payload }`, and resend all of
    /// them until a `FEED_STATE` echoes `version`.
    pub fn encode_parts(&self) -> Result<Vec<Vec<u8>>, EncodeError> {
        self.validate()?;
        // Greedy: a part is closed when the next entry does not fit.
        let mut ranges = Vec::new();
        let (mut start, mut bytes) = (0, 0);
        for (i, e) in self.entries.iter().enumerate() {
            if bytes + e.encoded_len() > PART_CAPACITY {
                ranges.push(start..i);
                (start, bytes) = (i, 0);
            }
            bytes += e.encoded_len();
        }
        ranges.push(start..self.entries.len());
        debug_assert!(ranges.len() <= usize::from(MAX_SUBSCRIBE_PARTS));
        let part_count = ranges.len() as u8;
        ranges
            .into_iter()
            .enumerate()
            .map(|(index, range)| {
                let part = PartRef {
                    version: self.version,
                    index: index as u8,
                    part_count,
                    entries: &self.entries[range],
                    caps: self.caps,
                };
                let mut buf = vec![0u8; part.encoded_len()];
                part.encode(&mut buf)?;
                Ok(buf)
            })
            .collect()
    }
}

fn validate_entries(entries: &[Subscription]) -> Result<(), Invalid> {
    if entries.len() > MAX_SUBSCRIPTIONS {
        return Err(Invalid::TooManySubscriptions {
            count: entries.len(),
            max: MAX_SUBSCRIPTIONS,
        });
    }
    if !entries.windows(2).all(|w| w[0].slot < w[1].slot) {
        return Err(Invalid::SlotOrder);
    }
    Ok(())
}

/// One `SUBSCRIBE_SET` payload: `version u32 | part u8 | part_count u8 |
/// count u8 | count × (slot u8 | key_len u8 | key) [| caps u8]`.
///
/// Rules: `version` ≥ 1; `part_count` 1..=[`MAX_SUBSCRIBE_PARTS`];
/// `part` < `part_count`; at most [`MAX_SUBSCRIPTIONS`] entries; at least
/// one entry unless the set has a single part (the empty set is one empty
/// part); slots strictly ascending within the part and across parts in
/// part order; key rules of [`OutputKey`]; `caps` (SWIRL-174) is there
/// only when not 0, the same in every part of a version; no other trailing
/// bytes; at most [`MAX_CONTROL_PAYLOAD`] bytes.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SubscribePart {
    pub version: u32,
    pub part: u8,
    pub part_count: u8,
    pub entries: Vec<Subscription>,
    pub caps: u8,
}

impl SubscribePart {
    fn as_ref(&self) -> PartRef<'_> {
        PartRef {
            version: self.version,
            index: self.part,
            part_count: self.part_count,
            entries: &self.entries,
            caps: self.caps,
        }
    }

    pub fn validate(&self) -> Result<(), Invalid> {
        self.as_ref().validate()
    }

    pub fn encoded_len(&self) -> usize {
        self.as_ref().encoded_len()
    }

    /// Writes the payload to the start of `buf` and returns its length.
    pub fn encode(&self, buf: &mut [u8]) -> Result<usize, EncodeError> {
        self.as_ref().encode(buf)
    }

    /// Decodes a `SUBSCRIBE_SET` control. Never panics.
    pub fn decode(control: &Control<'_>) -> Result<Self, DecodeError> {
        if control.command != CMD_SUBSCRIBE_SET {
            return Err(DecodeError::UnexpectedCommand(control.command));
        }
        check_payload_len(control.payload)?;
        let mut r = Reader::new(control.payload);
        let version = r.u32()?;
        let part = r.u8()?;
        let part_count = r.u8()?;
        let count = usize::from(r.u8()?);
        if count > MAX_SUBSCRIPTIONS {
            return Err(Invalid::TooManySubscriptions {
                count,
                max: MAX_SUBSCRIPTIONS,
            }
            .into());
        }
        let mut entries = Vec::with_capacity(count);
        for _ in 0..count {
            let slot = r.u8()?;
            let len = usize::from(r.u8()?);
            let key = OutputKey::from_bytes(r.take(len)?)?;
            entries.push(Subscription { slot, key });
        }
        // A plugin before SWIRL-174 writes no caps byte, and 0 is never
        // written (one encoding per part).
        let caps = match r.remaining() {
            0 => 0,
            _ => match r.u8()? {
                0 => return Err(Invalid::SubscribeCapsZero.into()),
                c => c,
            },
        };
        r.finish()?;
        let out = Self {
            version,
            part,
            part_count,
            entries,
            caps,
        };
        out.validate()?;
        Ok(out)
    }
}

/// A part over borrowed entries, so [`SubscribeSet::encode_parts`] needs
/// no copies of the keys.
struct PartRef<'a> {
    version: u32,
    index: u8,
    part_count: u8,
    entries: &'a [Subscription],
    caps: u8,
}

impl PartRef<'_> {
    fn validate(&self) -> Result<(), Invalid> {
        if self.version == 0 {
            return Err(Invalid::SubscribeVersionZero);
        }
        if !(1..=MAX_SUBSCRIBE_PARTS).contains(&self.part_count) {
            return Err(Invalid::SubscribePartCount(self.part_count));
        }
        if self.index >= self.part_count {
            return Err(Invalid::SubscribePartIndex {
                index: self.index,
                count: self.part_count,
            });
        }
        validate_entries(self.entries)?;
        if self.entries.is_empty() && self.part_count > 1 {
            return Err(Invalid::EmptySubscribePart);
        }
        let len = self.encoded_len();
        if len > MAX_CONTROL_PAYLOAD {
            return Err(Invalid::BodyTooLarge {
                len: len + 2,
                max: MAX_BODY_LEN,
            });
        }
        Ok(())
    }

    fn encoded_len(&self) -> usize {
        len_without_caps(self.entries) + if self.caps != 0 { PART_CAPS_LEN } else { 0 }
    }

    fn encode(&self, buf: &mut [u8]) -> Result<usize, EncodeError> {
        self.validate()?;
        let len = self.encoded_len();
        let mut w = writer(buf, len)?;
        w.u32(self.version);
        w.u8(self.index);
        w.u8(self.part_count);
        w.u8(self.entries.len() as u8);
        for e in self.entries {
            w.u8(e.slot);
            w.u8(e.key.0.len() as u8);
            w.put(e.key.0.as_bytes());
        }
        if self.caps != 0 {
            w.u8(self.caps);
        }
        debug_assert_eq!(w.position(), len);
        Ok(len)
    }
}

/// A part's length without its caps byte.
fn len_without_caps(entries: &[Subscription]) -> usize {
    PART_HEADER_LEN + entries.iter().map(Subscription::encoded_len).sum::<usize>()
}

/// Result of [`SubscribeAssembler::push`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Assembled {
    /// All parts of a newer version are in: apply this set. It is now the
    /// applied version.
    Complete(SubscribeSet),
    /// Stored; more parts of this version are missing.
    Incomplete,
    /// The part is for the applied version or an older one, or older than
    /// the version being assembled (a late resend): ignored. Answer with
    /// `FEED_STATE` anyway, so the plugin learns what is applied.
    Stale,
}

/// Server side: collects the parts of a `SUBSCRIBE_SET` version.
///
/// Holds at most one version in progress (at most
/// [`MAX_SUBSCRIBE_PARTS`] parts, about 9 KiB). A part of a newer version
/// discards the one in progress, a part of an older one is stale, so
/// reordered resends never roll the set back.
#[derive(Debug, Default)]
pub struct SubscribeAssembler {
    applied: u32,
    pending: Option<Pending>,
}

#[derive(Debug)]
struct Pending {
    version: u32,
    caps: u8,
    parts: Vec<Option<Vec<Subscription>>>,
}

impl SubscribeAssembler {
    pub fn new() -> Self {
        Self::default()
    }

    /// The last version returned as [`Assembled::Complete`], 0 before the
    /// first. This is the version `FEED_STATE` echoes.
    pub fn applied_version(&self) -> u32 {
        self.applied
    }

    /// Adds a decoded part.
    ///
    /// Errors when parts of one version disagree (part count, caps, a
    /// repeated part with other entries, slots not ascending across parts, more
    /// than [`MAX_SUBSCRIPTIONS`] in total). The version in progress is
    /// then dropped and the applied set stays; an authentic plugin never
    /// does this.
    pub fn push(&mut self, part: SubscribePart) -> Result<Assembled, Invalid> {
        part.validate()?;
        if part.version <= self.applied {
            return Ok(Assembled::Stale);
        }
        match &self.pending {
            Some(p) if p.version > part.version => return Ok(Assembled::Stale),
            Some(p) if p.version == part.version => {
                if p.parts.len() != usize::from(part.part_count) || p.caps != part.caps {
                    self.pending = None;
                    return Err(Invalid::SubscribePartMismatch);
                }
            }
            _ => {
                self.pending = Some(Pending {
                    version: part.version,
                    caps: part.caps,
                    parts: vec![None; usize::from(part.part_count)],
                });
            }
        }
        let pending = self.pending.as_mut().expect("set above");
        let slot = &mut pending.parts[usize::from(part.part)];
        match slot {
            Some(entries) if *entries != part.entries => {
                self.pending = None;
                return Err(Invalid::SubscribePartMismatch);
            }
            Some(_) => return Ok(Assembled::Incomplete),
            None => *slot = Some(part.entries),
        }
        if pending.parts.iter().any(Option::is_none) {
            return Ok(Assembled::Incomplete);
        }
        let pending = self.pending.take().expect("set above");
        let set = SubscribeSet {
            version: pending.version,
            entries: pending.parts.into_iter().flatten().flatten().collect(),
            caps: pending.caps,
        };
        set.validate()?;
        self.applied = set.version;
        Ok(Assembled::Complete(set))
    }
}
