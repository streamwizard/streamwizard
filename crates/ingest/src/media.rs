//! Elementary-stream helpers for the payload rules of architecture §4.4:
//! Annex B NAL units (H.264, HEVC), AAC AudioSpecificConfig and ADTS.
//!
//! Everything here works on borrowed bytes, never panics on malformed
//! input and allocates only where it returns owned data.

use std::fmt;

/// Video codec of a feed, detected from its `VIDEO_CONFIG` frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VideoCodec {
    H264,
    Hevc,
}

impl VideoCodec {
    /// File extension of the raw Annex B recording.
    pub fn extension(self) -> &'static str {
        match self {
            VideoCodec::H264 => "h264",
            VideoCodec::Hevc => "hevc",
        }
    }

    /// NAL unit type from the first byte of a NAL header.
    pub fn nal_type(self, first_header_byte: u8) -> u8 {
        match self {
            VideoCodec::H264 => first_header_byte & 0x1f,
            VideoCodec::Hevc => (first_header_byte >> 1) & 0x3f,
        }
    }

    /// Whether `nal_type` is a parameter set (H.264 SPS/PPS, HEVC
    /// VPS/SPS/PPS).
    pub fn is_parameter_set(self, nal_type: u8) -> bool {
        match self {
            VideoCodec::H264 => matches!(nal_type, H264_SPS | H264_PPS),
            VideoCodec::Hevc => matches!(nal_type, HEVC_VPS | HEVC_SPS | HEVC_PPS),
        }
    }

    /// Whether `nal_type` is a random access point (H.264 IDR, HEVC IRAP).
    pub fn is_random_access(self, nal_type: u8) -> bool {
        match self {
            VideoCodec::H264 => nal_type == H264_IDR,
            VideoCodec::Hevc => (16..=21).contains(&nal_type),
        }
    }

    /// Whether `nal_type` is a VCL (slice) NAL unit.
    pub fn is_vcl(self, nal_type: u8) -> bool {
        match self {
            VideoCodec::H264 => (1..=5).contains(&nal_type),
            VideoCodec::Hevc => nal_type < 32,
        }
    }
}

impl fmt::Display for VideoCodec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            VideoCodec::H264 => "H.264",
            VideoCodec::Hevc => "HEVC",
        })
    }
}

pub const H264_IDR: u8 = 5;
pub const H264_SEI: u8 = 6;
pub const H264_SPS: u8 = 7;
pub const H264_PPS: u8 = 8;
pub const H264_AUD: u8 = 9;
pub const HEVC_VPS: u8 = 32;
pub const HEVC_SPS: u8 = 33;
pub const HEVC_PPS: u8 = 34;
pub const HEVC_AUD: u8 = 35;

/// One NAL unit inside an Annex B buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Nal<'a> {
    /// The NAL unit's span in the buffer: its start code (3 or 4 bytes),
    /// the NAL unit and any trailing zero bytes up to the next start code.
    /// The spans of all NAL units of a buffer that starts with a start
    /// code concatenate to the whole buffer.
    pub span: &'a [u8],
    /// The NAL unit without the start code (header byte first).
    pub unit: &'a [u8],
}

impl Nal<'_> {
    pub fn first_byte(&self) -> Option<u8> {
        self.unit.first().copied()
    }
}

/// Finds the next `00 00 01` at or after `from`. Returns the position of
/// the start code, including one leading zero byte if it is a 4-byte code,
/// and the position right after it.
fn find_start_code(data: &[u8], from: usize) -> Option<(usize, usize)> {
    let mut i = from;
    while i + 3 <= data.len() {
        if data[i + 2] > 1 {
            i += 3;
        } else if data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 {
            let start = if i > from && data[i - 1] == 0 {
                i - 1
            } else {
                i
            };
            return Some((start, i + 3));
        } else {
            i += 1;
        }
    }
    None
}

/// Whether `data` starts with an Annex B start code (`00 00 01` or
/// `00 00 00 01`).
pub fn starts_with_start_code(data: &[u8]) -> bool {
    data.starts_with(&[0, 0, 1]) || data.starts_with(&[0, 0, 0, 1])
}

/// Iterates over the NAL units of an Annex B buffer. Bytes before the
/// first start code are skipped.
pub fn nal_units(data: &[u8]) -> NalUnits<'_> {
    NalUnits {
        data,
        next: find_start_code(data, 0),
    }
}

#[derive(Debug, Clone)]
pub struct NalUnits<'a> {
    data: &'a [u8],
    next: Option<(usize, usize)>,
}

impl<'a> Iterator for NalUnits<'a> {
    type Item = Nal<'a>;

    fn next(&mut self) -> Option<Nal<'a>> {
        let (span_start, unit_start) = self.next?;
        let following = find_start_code(self.data, unit_start);
        let span_end = following.map_or(self.data.len(), |(s, _)| s);
        self.next = following;
        let span = &self.data[span_start..span_end];
        let mut unit = &self.data[unit_start..span_end];
        // Trailing zero bytes belong to the span, not the unit.
        while let [rest @ .., 0] = unit {
            unit = rest;
        }
        Some(Nal { span, unit })
    }
}

/// Detects the codec from the first NAL unit of a `VIDEO_CONFIG` frame:
/// H.264 SPS (type 7) or HEVC VPS/SPS (type 32/33). The two never collide:
/// an H.264 SPS header byte read as HEVC gives type 3, 19, 35 or 51.
pub fn detect_codec(config: &[u8]) -> Option<VideoCodec> {
    if !starts_with_start_code(config) {
        return None;
    }
    let nal = nal_units(config).next()?;
    let b0 = nal.first_byte()?;
    if b0 & 0x80 != 0 {
        return None; // forbidden_zero_bit
    }
    if VideoCodec::H264.nal_type(b0) == H264_SPS {
        return Some(VideoCodec::H264);
    }
    let hevc = VideoCodec::Hevc.nal_type(b0);
    let temporal_id_ok = nal.unit.get(1).is_some_and(|b1| b1 & 0x07 != 0);
    if matches!(hevc, HEVC_VPS | HEVC_SPS) && temporal_id_ok {
        return Some(VideoCodec::Hevc);
    }
    None
}

/// Whether an access unit carries parameter sets in-band.
pub fn has_parameter_sets(codec: VideoCodec, access_unit: &[u8]) -> bool {
    nal_units(access_unit).any(|n| {
        n.first_byte()
            .is_some_and(|b| codec.is_parameter_set(codec.nal_type(b)))
    })
}

/// Whether an access unit contains a random access point slice.
pub fn is_random_access(codec: VideoCodec, access_unit: &[u8]) -> bool {
    nal_units(access_unit).any(|n| {
        n.first_byte()
            .is_some_and(|b| codec.is_random_access(codec.nal_type(b)))
    })
}

/// The parameter set NAL units of an access unit, concatenated with their
/// start codes (the `VIDEO_CONFIG` payload). Empty if there are none.
pub fn parameter_sets(codec: VideoCodec, access_unit: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    for n in nal_units(access_unit) {
        if n.first_byte()
            .is_some_and(|b| codec.is_parameter_set(codec.nal_type(b)))
        {
            out.extend_from_slice(n.span);
        }
    }
    out
}

/// Splits an Annex B elementary stream into access units. Each returned
/// slice is a run of whole NAL spans, so the access units concatenate to
/// the input (minus any bytes before the first start code).
///
/// A new access unit starts at an AUD, parameter set or SEI (H.264) /
/// prefix SEI (HEVC) after a slice, or at a slice that starts a new picture
/// (`first_mb_in_slice == 0` / `first_slice_segment_in_pic_flag`).
pub fn access_units(codec: VideoCodec, stream: &[u8]) -> Vec<&[u8]> {
    let mut units = Vec::new();
    let mut au_start: Option<usize> = None;
    let mut seen_vcl = false;
    let base = stream.as_ptr() as usize;
    for nal in nal_units(stream) {
        let offset = nal.span.as_ptr() as usize - base;
        let Some(b0) = nal.first_byte() else {
            continue;
        };
        let t = codec.nal_type(b0);
        let starts_au = if codec.is_vcl(t) {
            let header_len = match codec {
                VideoCodec::H264 => 1,
                VideoCodec::Hevc => 2,
            };
            // Both first_mb_in_slice == 0 (ue(v) "1") and
            // first_slice_segment_in_pic_flag == 1 are the top bit.
            let first_in_pic = nal.unit.get(header_len).is_some_and(|b| b & 0x80 != 0);
            seen_vcl && first_in_pic
        } else {
            let boundary = match codec {
                VideoCodec::H264 => matches!(t, H264_AUD | H264_SPS | H264_PPS | H264_SEI),
                VideoCodec::Hevc => matches!(t, HEVC_AUD | HEVC_VPS | HEVC_SPS | HEVC_PPS | 39),
            };
            seen_vcl && boundary
        };
        if starts_au {
            if let Some(s) = au_start {
                units.push(&stream[s..offset]);
            }
            au_start = Some(offset);
            seen_vcl = false;
        }
        if au_start.is_none() {
            au_start = Some(offset);
        }
        if codec.is_vcl(t) {
            seen_vcl = true;
        }
    }
    if let Some(s) = au_start {
        units.push(&stream[s..]);
    }
    units
}

// ---------------------------------------------------------------------------
// AAC

/// Sampling frequencies by index (ISO/IEC 14496-3, Table 1.18).
const SAMPLE_RATES: [u32; 13] = [
    96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000,
    7_350,
];

/// Samples per AAC-LC access unit.
pub const AAC_FRAME_SAMPLES: u32 = 1024;

/// Length of an ADTS header without CRC.
pub const ADTS_HEADER_LEN: usize = 7;

/// Largest ADTS frame (13-bit `aac_frame_length`).
pub const ADTS_MAX_FRAME_LEN: usize = (1 << 13) - 1;

/// The part of an AudioSpecificConfig that ADTS can express: object types
/// 1 to 4 (ADTS profile is 2 bits), a sampling frequency index 0 to 12 and
/// a channel configuration 1 to 7.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct AudioSpecificConfig {
    /// Audio object type, 2 = AAC-LC.
    pub object_type: u8,
    pub sampling_index: u8,
    pub channel_config: u8,
}

impl AudioSpecificConfig {
    /// Parses the first two bytes of an AudioSpecificConfig. Further bytes
    /// (extensions) are ignored. Returns `None` for configs ADTS can't
    /// carry: escape object types, explicit sampling frequencies, channel
    /// configuration 0 (program config element) or above 7.
    pub fn parse(asc: &[u8]) -> Option<Self> {
        let [b0, b1, ..] = *asc else {
            return None;
        };
        let object_type = b0 >> 3;
        let sampling_index = ((b0 & 0x07) << 1) | (b1 >> 7);
        let channel_config = (b1 >> 3) & 0x0f;
        let c = Self {
            object_type,
            sampling_index,
            channel_config,
        };
        c.is_adts_compatible().then_some(c)
    }

    fn is_adts_compatible(&self) -> bool {
        (1..=4).contains(&self.object_type)
            && usize::from(self.sampling_index) < SAMPLE_RATES.len()
            && (1..=7).contains(&self.channel_config)
    }

    /// The two-byte AudioSpecificConfig (frame length 1024, no core coder,
    /// no extension).
    pub fn to_bytes(&self) -> [u8; 2] {
        [
            (self.object_type << 3) | (self.sampling_index >> 1),
            ((self.sampling_index & 1) << 7) | (self.channel_config << 3),
        ]
    }

    pub fn sample_rate(&self) -> u32 {
        SAMPLE_RATES[usize::from(self.sampling_index)]
    }

    /// ADTS header (MPEG-4, no CRC, VBR buffer fullness, one raw data
    /// block) for a raw access unit of `payload_len` bytes. `None` if the
    /// frame would exceed the 13-bit frame length.
    pub fn adts_header(&self, payload_len: usize) -> Option<[u8; ADTS_HEADER_LEN]> {
        let len = payload_len.checked_add(ADTS_HEADER_LEN)?;
        if len > ADTS_MAX_FRAME_LEN {
            return None;
        }
        let profile = self.object_type - 1;
        let sf = self.sampling_index;
        let ch = self.channel_config;
        let fullness: usize = 0x7ff;
        Some([
            0xff,
            0xf1, // sync, MPEG-4, layer 0, protection absent
            (profile << 6) | (sf << 2) | (ch >> 2),
            ((ch & 3) << 6) | (len >> 11) as u8,
            ((len >> 3) & 0xff) as u8,
            (((len & 7) << 5) | (fullness >> 6)) as u8,
            (((fullness & 0x3f) << 2) as u8), // number_of_raw_data_blocks - 1 = 0
        ])
    }
}

/// One frame of an ADTS stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdtsFrame<'a> {
    pub config: AudioSpecificConfig,
    /// The whole frame, header included.
    pub frame: &'a [u8],
    /// The raw access unit (header and CRC removed).
    pub payload: &'a [u8],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum AdtsError {
    #[error("no ADTS sync word at byte {0}")]
    NoSync(usize),
    #[error("truncated ADTS frame at byte {0}")]
    Truncated(usize),
    #[error("unsupported ADTS frame at byte {0} (multiple raw data blocks or bad config)")]
    Unsupported(usize),
}

/// Splits an ADTS stream into frames.
pub fn adts_frames(data: &[u8]) -> Result<Vec<AdtsFrame<'_>>, AdtsError> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos < data.len() {
        let h = data
            .get(pos..pos + ADTS_HEADER_LEN)
            .ok_or(AdtsError::Truncated(pos))?;
        if h[0] != 0xff || h[1] & 0xf6 != 0xf0 {
            return Err(AdtsError::NoSync(pos));
        }
        let protection_absent = h[1] & 1 == 1;
        let profile = h[2] >> 6;
        let sampling_index = (h[2] >> 2) & 0x0f;
        let channel_config = ((h[2] & 1) << 2) | (h[3] >> 6);
        let len =
            (usize::from(h[3] & 0x03) << 11) | (usize::from(h[4]) << 3) | usize::from(h[5] >> 5);
        let raw_blocks = h[6] & 0x03;
        let header_len = if protection_absent { 7 } else { 9 };
        let config = AudioSpecificConfig {
            object_type: profile + 1,
            sampling_index,
            channel_config,
        };
        if raw_blocks != 0 || len <= header_len || !config.is_adts_compatible() {
            return Err(AdtsError::Unsupported(pos));
        }
        let frame = data.get(pos..pos + len).ok_or(AdtsError::Truncated(pos))?;
        out.push(AdtsFrame {
            config,
            frame,
            payload: &frame[header_len..],
        });
        pos += len;
    }
    Ok(out)
}

#[cfg(test)]
mod tests;
