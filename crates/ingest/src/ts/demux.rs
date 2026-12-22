use std::collections::BTreeMap;

use super::{TS_PACKET_LEN, crc32_mpeg2};

/// One PES packet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pes {
    pub pid: u16,
    pub stream_id: u8,
    pub pts: Option<u64>,
    pub dts: Option<u64>,
    /// `random_access_indicator` of its first TS packet.
    pub random_access: bool,
    /// Index of its first TS packet.
    pub first_packet: usize,
    pub data: Vec<u8>,
}

/// A demuxed stream.
#[derive(Debug, Clone, Default)]
pub struct Demuxed {
    pub packets: usize,
    pub pmt_pid: Option<u16>,
    pub pcr_pid: Option<u16>,
    /// (elementary PID, stream type) from the last PMT.
    pub streams: Vec<(u16, u8)>,
    pub pmt_versions: Vec<u8>,
    pub pat_count: usize,
    pub pmt_count: usize,
    /// (packet index, PCR base in 90 kHz).
    pub pcrs: Vec<(usize, u64)>,
    pub pes: Vec<Pes>,
    /// Continuity counter breaks (payload packets of a PID that are not
    /// the previous counter + 1).
    pub cc_errors: usize,
    /// Packet indexes of the PATs.
    pub pat_packets: Vec<usize>,
}

impl Demuxed {
    pub fn stream_pes(&self, pid: u16) -> impl Iterator<Item = &Pes> {
        self.pes.iter().filter(move |p| p.pid == pid)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum DemuxError {
    #[error("length {0} is not a multiple of 188")]
    Length(usize),
    #[error("no sync byte in packet {0}")]
    Sync(usize),
    #[error("bad adaptation field in packet {0}")]
    Adaptation(usize),
    #[error("bad PSI section in packet {0}")]
    Section(usize),
    #[error("PSI CRC mismatch in packet {0}")]
    Crc(usize),
    #[error("bad PES header in packet {0}")]
    Pes(usize),
}

pub(crate) fn read_ts(b: &[u8]) -> u64 {
    (u64::from(b[0] >> 1) & 0x07) << 30
        | u64::from(b[1]) << 22
        | (u64::from(b[2] >> 1)) << 15
        | u64::from(b[3]) << 7
        | u64::from(b[4] >> 1)
}

struct Partial {
    first_packet: usize,
    random_access: bool,
    data: Vec<u8>,
}

/// Demuxes whole packets.
pub fn demux(ts: &[u8]) -> Result<Demuxed, DemuxError> {
    if !ts.len().is_multiple_of(TS_PACKET_LEN) {
        return Err(DemuxError::Length(ts.len()));
    }
    let mut d = Demuxed::default();
    let mut last_cc: BTreeMap<u16, u8> = BTreeMap::new();
    let mut partial: BTreeMap<u16, Partial> = BTreeMap::new();
    for (i, p) in ts.as_chunks::<TS_PACKET_LEN>().0.iter().enumerate() {
        d.packets += 1;
        if p[0] != 0x47 {
            return Err(DemuxError::Sync(i));
        }
        let pusi = p[1] & 0x40 != 0;
        let pid = (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2]);
        let afc = (p[3] >> 4) & 0x03;
        let cc = p[3] & 0x0f;
        let mut pos = 4;
        let mut rai = false;
        if afc & 0x02 != 0 {
            let len = usize::from(p[4]);
            if 5 + len > TS_PACKET_LEN {
                return Err(DemuxError::Adaptation(i));
            }
            if len > 0 {
                let flags = p[5];
                rai = flags & 0x40 != 0;
                if flags & 0x10 != 0 {
                    if len < 7 {
                        return Err(DemuxError::Adaptation(i));
                    }
                    let b = &p[6..12];
                    let base = u64::from(b[0]) << 25
                        | u64::from(b[1]) << 17
                        | u64::from(b[2]) << 9
                        | u64::from(b[3]) << 1
                        | u64::from(b[4] >> 7);
                    d.pcrs.push((i, base));
                }
            }
            pos = 5 + len;
        }
        if afc & 0x01 == 0 {
            continue; // no payload, no counter step
        }
        if let Some(&prev) = last_cc.get(&pid)
            && cc != (prev + 1) & 0x0f
        {
            d.cc_errors += 1;
        }
        last_cc.insert(pid, cc);
        let payload = &p[pos..];
        if pid == 0 || Some(pid) == d.pmt_pid {
            if !pusi {
                continue; // our sections fit one packet
            }
            let ptr = usize::from(*payload.first().ok_or(DemuxError::Section(i))?);
            let s = payload.get(1 + ptr..).ok_or(DemuxError::Section(i))?;
            if s.len() < 3 {
                return Err(DemuxError::Section(i));
            }
            let len = (usize::from(s[1] & 0x0f) << 8) | usize::from(s[2]);
            let s = s.get(..3 + len).ok_or(DemuxError::Section(i))?;
            // 5 header bytes after the length field, then the CRC: a
            // shorter section would underflow the body slice (SWIRL-445).
            if len < 9 {
                return Err(DemuxError::Section(i));
            }
            if crc32_mpeg2(&s[..s.len() - 4])
                != u32::from_be_bytes(s[s.len() - 4..].try_into().expect("4 bytes"))
            {
                return Err(DemuxError::Crc(i));
            }
            let body = &s[8..s.len() - 4];
            if pid == 0 {
                d.pat_count += 1;
                d.pat_packets.push(i);
                if body.len() >= 4 {
                    d.pmt_pid = Some((u16::from(body[2] & 0x1f) << 8) | u16::from(body[3]));
                }
            } else {
                d.pmt_count += 1;
                d.pmt_versions.push((s[5] >> 1) & 0x1f);
                if body.len() < 4 {
                    return Err(DemuxError::Section(i));
                }
                d.pcr_pid = Some((u16::from(body[0] & 0x1f) << 8) | u16::from(body[1]));
                let info_len = (usize::from(body[2] & 0x0f) << 8) | usize::from(body[3]);
                let mut es = body.get(4 + info_len..).ok_or(DemuxError::Section(i))?;
                d.streams.clear();
                while es.len() >= 5 {
                    let ty = es[0];
                    let epid = (u16::from(es[1] & 0x1f) << 8) | u16::from(es[2]);
                    let elen = (usize::from(es[3] & 0x0f) << 8) | usize::from(es[4]);
                    d.streams.push((epid, ty));
                    es = es.get(5 + elen..).ok_or(DemuxError::Section(i))?;
                }
            }
            continue;
        }
        if pusi {
            if let Some(done) = partial.remove(&pid) {
                d.pes.push(finish(pid, done)?);
            }
            partial.insert(
                pid,
                Partial {
                    first_packet: i,
                    random_access: rai,
                    data: payload.to_vec(),
                },
            );
        } else if let Some(part) = partial.get_mut(&pid) {
            part.data.extend_from_slice(payload);
        }
    }
    for (pid, part) in partial {
        d.pes.push(finish(pid, part)?);
    }
    d.pes.sort_by_key(|p| p.first_packet);
    Ok(d)
}

fn finish(pid: u16, part: Partial) -> Result<Pes, DemuxError> {
    let at = part.first_packet;
    let b = &part.data;
    if b.len() < 9 || b[..3] != [0, 0, 1] {
        return Err(DemuxError::Pes(at));
    }
    let stream_id = b[3];
    let packet_len = usize::from(u16::from_be_bytes([b[4], b[5]]));
    let flags = b[7] >> 6;
    let header_len = usize::from(b[8]);
    let start = 9 + header_len;
    let h = b.get(9..start).ok_or(DemuxError::Pes(at))?;
    let (pts, dts) = match flags {
        0b10 if h.len() >= 5 => (Some(read_ts(&h[..5])), None),
        0b11 if h.len() >= 10 => (Some(read_ts(&h[..5])), Some(read_ts(&h[5..10]))),
        0b00 => (None, None),
        _ => return Err(DemuxError::Pes(at)),
    };
    let end = if packet_len == 0 {
        b.len()
    } else {
        (6 + packet_len).min(b.len())
    };
    if packet_len != 0 && 6 + packet_len != b.len() {
        return Err(DemuxError::Pes(at));
    }
    Ok(Pes {
        pid,
        stream_id,
        pts,
        dts,
        random_access: part.random_access,
        first_packet: at,
        data: b.get(start..end).ok_or(DemuxError::Pes(at))?.to_vec(),
    })
}
