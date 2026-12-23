//! Skip frames: tiny P pictures that repeat the last decoded picture
//! exactly, for the SRT output's video outage filler (SWIRL-185,
//! architecture §5.3 "Video outage").
//!
//! While the phone's video is missing and audio goes on, the MPEG-TS output
//! keeps its video elementary stream going at the stream's frame rate with
//! these instead of leaving a hole (OBS's Media Source stalls its audio
//! while a video frame is missing, and breaks for good after about 2 s).
//! They have to come at the full frame rate, not one every 0.5 s: OBS's
//! ffmpeg decoder runs with frame threads (up to 16, `thread_count` 0 in
//! OBS's `mp_open_codec`), so it gives a picture back only some 15 frames
//! after its packet went in, and that pipeline costs 15 times the frame
//! interval in time; with a frame every 0.5 s the Media Source would wait
//! about 7 s for each picture and hold its audio back that long. Repeating
//! the last keyframe at 30 fps would cost the keyframe's size 30 times a
//! second. A skip frame is a few dozen bytes.
//!
//! Each skip frame is one access unit: our own picture parameter set (an id
//! the stream does not use, so the stream's own PPS stays untouched) and
//! one P slice in which every block is skipped with a zero motion vector
//! from the previous picture, deblocking off: the decoded picture is the
//! reference picture, bit for bit (tested with ffmpeg in the `#[ignore]`d
//! tests below).
//!
//! - **H.264**: our PPS selects CAVLC (whatever the stream uses), so the
//!   slice is `mb_skip_run` = all macroblocks. The slices are reference
//!   pictures: `frame_num` continues from the stream's last reference
//!   picture + 1, POC (type 0) from the last picture + 2, so the decoder's
//!   POC order and sliding window stay valid. Not supported (no skip
//!   frames, the caller falls back): interlaced SPS (`frame_mbs_only` 0),
//!   separate colour planes, POC type 1 with per-picture deltas, no
//!   reference frames.
//! - **HEVC**: CABAC only, so the slice data is arithmetic coded here:
//!   per CTU the largest coding units that fit the picture, each
//!   `cu_skip_flag` 1 with one merge candidate (`five_minus_max_num_merge_cand`
//!   4), which is the zero vector to the previous picture. The slice is a
//!   `TRAIL_R` with its own short-term RPS {−1}, POC = the last picture's +
//!   1, SAO, TMVP and deblocking off. Not supported: separate colour
//!   planes, profiles past RExt (SCC changes the slice syntax), pictures
//!   larger than 4K.
//!
//! The state follows the real access units the output muxed ([`SkipFrames::observe`]):
//! parameter sets, the last picture's `frame_num` / POC. After skip frames
//! the stream can only go on at a keyframe (its next delta would reference
//! pictures out of order), so the muxer waits for one, and an
//! end-of-sequence NAL unit goes in front of it ([`SkipFrames::end_of_sequence`]),
//! so an HEVC CRA after the skip frames starts a new coded video sequence.

use std::collections::BTreeMap;

use crate::media::{self, VideoCodec};

mod bits;
mod cabac;
mod params;

use bits::{BitReader, BitWriter, rbsp};
#[cfg(test)]
use cabac::Ctx;
use cabac::hevc_skip_slice_data;
use params::{
    H264Sps, HEVC_MAX_LUMA_SAMPLES, HevcSps, Pps, parse_h264_sps, parse_hevc_sps, parse_pps,
};

// ---------------------------------------------------------------------------
// The generator

/// Why no skip frame can be made for a stream (logged once by the caller).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unsupported {
    /// No picture yet, or its parameter sets are unknown or unreadable.
    NoState,
    /// The SPS uses a feature the generator does not handle (see the
    /// module docs).
    Sps(&'static str),
}

impl Unsupported {
    pub fn as_str(self) -> &'static str {
        match self {
            Unsupported::NoState => "no picture with known parameter sets yet",
            Unsupported::Sps(why) => why,
        }
    }
}

/// The last picture the decoder saw, as far as the next skip frame needs
/// it.
#[derive(Debug, Clone, Copy)]
struct LastPicture {
    /// The SPS of its PPS.
    sps: u32,
    /// H.264: `frame_num` of the last reference picture (`PrevRefFrameNum`).
    prev_ref_frame_num: u32,
    /// POC LSB of the last picture (H.264 type 0, HEVC).
    poc_lsb: u32,
}

/// The highest parameter-set ids the standards allow: H.264 7.4.2.1.1 and
/// 7.4.2.2 (`seq_parameter_set_id` 0..=31, `pic_parameter_set_id` 0..=255),
/// HEVC 7.4.3.2.1 and 7.4.3.3.1 (`sps_seq_parameter_set_id` 0..=15,
/// `pps_pic_parameter_set_id` 0..=63). Parameter sets with a higher id (or a
/// PPS naming a higher SPS id) are not stored, so a stream cannot grow the
/// tables past these sizes.
const H264_MAX_SPS_ID: u32 = 31;
const H264_MAX_PPS_ID: u32 = 255;
const HEVC_MAX_SPS_ID: u32 = 15;
const HEVC_MAX_PPS_ID: u32 = 63;

/// Skip-frame generator for one video stream. See the module docs.
#[derive(Debug)]
pub struct SkipFrames {
    codec: VideoCodec,
    h264_sps: BTreeMap<u32, H264Sps>,
    hevc_sps: BTreeMap<u32, HevcSps>,
    pps: BTreeMap<u32, Pps>,
    last: Option<LastPicture>,
    /// Skip frames made since the last real picture.
    made: u64,
}

impl SkipFrames {
    pub fn new(codec: VideoCodec) -> Self {
        Self {
            codec,
            h264_sps: BTreeMap::new(),
            hevc_sps: BTreeMap::new(),
            pps: BTreeMap::new(),
            last: None,
            made: 0,
        }
    }

    pub fn codec(&self) -> VideoCodec {
        self.codec
    }

    /// Entries in the H.264 SPS, HEVC SPS and PPS tables.
    #[cfg(test)]
    pub(crate) fn table_sizes(&self) -> (usize, usize, usize) {
        (self.h264_sps.len(), self.hevc_sps.len(), self.pps.len())
    }

    /// Takes note of an Annex B buffer the decoder gets: parameter sets
    /// (a `VIDEO_CONFIG`, or in-band in an access unit) and the slices of a
    /// real access unit.
    pub fn observe(&mut self, annex_b: &[u8]) {
        let (max_sps, max_pps) = match self.codec {
            VideoCodec::H264 => (H264_MAX_SPS_ID, H264_MAX_PPS_ID),
            VideoCodec::Hevc => (HEVC_MAX_SPS_ID, HEVC_MAX_PPS_ID),
        };
        for nal in media::nal_units(annex_b) {
            let Some(&b0) = nal.unit.first() else {
                continue;
            };
            let t = self.codec.nal_type(b0);
            let header_len = match self.codec {
                VideoCodec::H264 => 1,
                VideoCodec::Hevc => 2,
            };
            let Some(payload) = nal.unit.get(header_len..) else {
                continue;
            };
            match (self.codec, t) {
                (VideoCodec::H264, media::H264_SPS) => {
                    if let Some((id, s)) = parse_h264_sps(&rbsp(payload))
                        && id <= max_sps
                    {
                        self.h264_sps.insert(id, s);
                    }
                }
                (VideoCodec::Hevc, media::HEVC_SPS) => {
                    if let Some((id, s)) = parse_hevc_sps(&rbsp(payload))
                        && id <= max_sps
                    {
                        self.hevc_sps.insert(id, s);
                    }
                }
                (VideoCodec::H264, media::H264_PPS) | (VideoCodec::Hevc, media::HEVC_PPS) => {
                    if let Some((id, p)) = parse_pps(self.codec, &rbsp(payload))
                        && id <= max_pps
                        && p.sps <= max_sps
                    {
                        self.pps.insert(id, p);
                    }
                }
                (VideoCodec::H264, 1 | 5) => self.observe_h264_slice(b0, t, payload),
                (VideoCodec::Hevc, 0..=21) => self.observe_hevc_slice(t, payload),
                _ => {}
            }
        }
    }

    fn observe_h264_slice(&mut self, b0: u8, nal_type: u8, payload: &[u8]) {
        // The header fields sit in the first bytes; no need to unescape all.
        let head = rbsp(&payload[..payload.len().min(64)]);
        let mut r = BitReader::new(&head);
        let parsed = (|| {
            if r.ue()? != 0 {
                return None; // not the first slice of the picture
            }
            r.ue()?;
            let pps = self.pps.get(&r.ue()?)?;
            let sps = self.h264_sps.get(&pps.sps)?;
            if sps.separate_colour_plane {
                r.skip(2)?;
            }
            let frame_num = r.bits(sps.log2_max_frame_num)?;
            if !sps.frame_mbs_only && r.flag()? {
                r.skip(1)?;
            }
            if nal_type == media::H264_IDR {
                r.ue()?;
            }
            let poc_lsb = if sps.poc_type == 0 {
                r.bits(sps.log2_max_poc_lsb)?
            } else {
                0
            };
            Some((pps.sps, frame_num, poc_lsb))
        })();
        let Some((sps, frame_num, poc_lsb)) = parsed else {
            return;
        };
        let reference = b0 & 0x60 != 0;
        let prev_ref_frame_num = if reference {
            frame_num
        } else if nal_type == media::H264_IDR {
            0
        } else {
            // A non-reference picture has PrevRefFrameNum + 1 (no gaps).
            match self.last {
                Some(l) if l.sps == sps => l.prev_ref_frame_num,
                _ => frame_num.wrapping_sub(1),
            }
        };
        self.last = Some(LastPicture {
            sps,
            prev_ref_frame_num,
            poc_lsb,
        });
        self.made = 0;
    }

    fn observe_hevc_slice(&mut self, nal_type: u8, payload: &[u8]) {
        let head = rbsp(&payload[..payload.len().min(64)]);
        let mut r = BitReader::new(&head);
        let parsed = (|| {
            if !r.flag()? {
                return None; // not the first slice segment of the picture
            }
            if (16..=23).contains(&nal_type) {
                r.skip(1)?;
            }
            let pps = self.pps.get(&r.ue()?)?;
            let sps = self.hevc_sps.get(&pps.sps)?;
            r.skip(pps.extra_slice_header_bits as usize)?;
            r.ue()?;
            if pps.output_flag_present {
                r.skip(1)?;
            }
            if sps.separate_colour_plane {
                r.skip(2)?;
            }
            // IDR pictures have POC 0.
            let poc_lsb = if matches!(nal_type, 19 | 20) {
                0
            } else {
                r.bits(sps.log2_max_poc_lsb)?
            };
            Some((pps.sps, poc_lsb))
        })();
        if let Some((sps, poc_lsb)) = parsed {
            self.last = Some(LastPicture {
                sps,
                prev_ref_frame_num: 0,
                poc_lsb,
            });
            self.made = 0;
        }
    }

    /// Whether a skip frame can be made now, or why not.
    pub fn check(&self) -> Result<(), Unsupported> {
        let last = self.last.ok_or(Unsupported::NoState)?;
        match self.codec {
            VideoCodec::H264 => {
                let sps = self.h264_sps.get(&last.sps).ok_or(Unsupported::NoState)?;
                if !sps.frame_mbs_only {
                    return Err(Unsupported::Sps("interlaced H.264 (frame_mbs_only_flag 0)"));
                }
                if sps.separate_colour_plane {
                    return Err(Unsupported::Sps("separate colour planes"));
                }
                if sps.poc_type == 1 && sps.poc_deltas {
                    return Err(Unsupported::Sps("H.264 POC type 1 with per-picture deltas"));
                }
                if sps.max_num_ref_frames == 0 {
                    return Err(Unsupported::Sps("no reference frames in the SPS"));
                }
            }
            VideoCodec::Hevc => {
                let sps = self.hevc_sps.get(&last.sps).ok_or(Unsupported::NoState)?;
                if sps.separate_colour_plane {
                    return Err(Unsupported::Sps("separate colour planes"));
                }
                if sps.profile_idc > 4 {
                    return Err(Unsupported::Sps("HEVC profile past RExt (SCC syntax)"));
                }
                if sps.width * sps.height > HEVC_MAX_LUMA_SAMPLES {
                    return Err(Unsupported::Sps("HEVC picture larger than 4K"));
                }
            }
        }
        Ok(())
    }

    /// A PPS id the stream does not use: one above the highest it uses,
    /// else the lowest free one.
    fn free_pps_id(&self, max: u32) -> u32 {
        match self.pps.keys().next_back() {
            None => 0,
            Some(&top) if top < max => top + 1,
            Some(_) => (0..=max).find(|i| !self.pps.contains_key(i)).unwrap_or(max),
        }
    }

    /// The next skip frame as Annex B NAL units (our PPS, then the slice;
    /// without an access unit delimiter), and advances the state, or why
    /// none can be made.
    pub fn next_frame(&mut self) -> Result<Vec<u8>, Unsupported> {
        self.check()?;
        let last = self.last.expect("checked");
        let out = match self.codec {
            VideoCodec::H264 => {
                let sps = self.h264_sps[&last.sps].clone();
                self.h264_frame(&sps, last)
            }
            VideoCodec::Hevc => {
                let sps = self.hevc_sps[&last.sps].clone();
                self.hevc_frame(&sps, last)
            }
        };
        self.made += 1;
        Ok(out)
    }

    fn h264_frame(&mut self, sps: &H264Sps, last: LastPicture) -> Vec<u8> {
        let pps_id = self.free_pps_id(H264_MAX_PPS_ID);
        // PPS: CAVLC, one reference, no weighted prediction, deblocking
        // control present.
        let mut p = BitWriter::default();
        p.ue(pps_id);
        p.ue(last.sps);
        p.flag(false); // entropy_coding_mode_flag: CAVLC
        p.flag(false); // bottom_field_pic_order_in_frame_present_flag
        p.ue(0); // num_slice_groups_minus1
        p.ue(0); // num_ref_idx_l0_default_active_minus1
        p.ue(0); // num_ref_idx_l1_default_active_minus1
        p.flag(false); // weighted_pred_flag
        p.bits(0, 2); // weighted_bipred_idc
        p.se(0); // pic_init_qp_minus26
        p.se(0); // pic_init_qs_minus26
        p.se(0); // chroma_qp_index_offset
        p.flag(true); // deblocking_filter_control_present_flag
        p.flag(false); // constrained_intra_pred_flag
        p.flag(false); // redundant_pic_cnt_present_flag
        p.trailing();
        let mut out = p.into_nal(&[0x68]);

        let max_frame_num = 1u32 << sps.log2_max_frame_num;
        let frame_num = (last.prev_ref_frame_num + 1) % max_frame_num;
        let poc_lsb = if sps.poc_type == 0 {
            (last.poc_lsb + 2) % (1 << sps.log2_max_poc_lsb)
        } else {
            0
        };
        let mut s = BitWriter::default();
        s.ue(0); // first_mb_in_slice
        s.ue(5); // slice_type: P (all slices)
        s.ue(pps_id);
        s.bits(frame_num, sps.log2_max_frame_num);
        if sps.poc_type == 0 {
            s.bits(poc_lsb, sps.log2_max_poc_lsb);
        }
        s.flag(false); // num_ref_idx_active_override_flag
        s.flag(false); // ref_pic_list_modification_flag_l0
        s.flag(false); // adaptive_ref_pic_marking_mode_flag (nal_ref_idc 2)
        s.se(0); // slice_qp_delta
        s.ue(1); // disable_deblocking_filter_idc
        s.ue(sps.mbs); // mb_skip_run: every macroblock
        s.trailing();
        out.extend(s.into_nal(&[0x41])); // nal_ref_idc 2, non-IDR slice
        self.last = Some(LastPicture {
            sps: last.sps,
            prev_ref_frame_num: frame_num,
            poc_lsb,
        });
        out
    }

    fn hevc_frame(&mut self, sps: &HevcSps, last: LastPicture) -> Vec<u8> {
        let pps_id = self.free_pps_id(HEVC_MAX_PPS_ID);
        let mut p = BitWriter::default();
        p.ue(pps_id);
        p.ue(last.sps);
        p.flag(false); // dependent_slice_segments_enabled_flag
        p.flag(false); // output_flag_present_flag
        p.bits(0, 3); // num_extra_slice_header_bits
        p.flag(false); // sign_data_hiding_enabled_flag
        p.flag(false); // cabac_init_present_flag
        p.ue(0); // num_ref_idx_l0_default_active_minus1
        p.ue(0); // num_ref_idx_l1_default_active_minus1
        p.se(0); // init_qp_minus26
        p.flag(false); // constrained_intra_pred_flag
        p.flag(false); // transform_skip_enabled_flag
        p.flag(false); // cu_qp_delta_enabled_flag
        p.se(0); // pps_cb_qp_offset
        p.se(0); // pps_cr_qp_offset
        p.flag(false); // pps_slice_chroma_qp_offsets_present_flag
        p.flag(false); // weighted_pred_flag
        p.flag(false); // weighted_bipred_flag
        p.flag(false); // transquant_bypass_enabled_flag
        p.flag(false); // tiles_enabled_flag
        p.flag(false); // entropy_coding_sync_enabled_flag
        p.flag(false); // pps_loop_filter_across_slices_enabled_flag
        p.flag(true); // deblocking_filter_control_present_flag
        p.flag(false); // deblocking_filter_override_enabled_flag
        p.flag(true); // pps_deblocking_filter_disabled_flag
        p.flag(false); // pps_scaling_list_data_present_flag
        p.flag(false); // lists_modification_present_flag
        p.ue(0); // log2_parallel_merge_level_minus2
        p.flag(false); // slice_segment_header_extension_present_flag
        p.flag(false); // pps_extension_present_flag
        p.trailing();
        // PPS_NUT, layer 0, TemporalId 0.
        let mut out = p.into_nal(&[34 << 1, 1]);

        let poc_lsb = (last.poc_lsb + 1) % (1 << sps.log2_max_poc_lsb);
        let mut s = BitWriter::default();
        s.flag(true); // first_slice_segment_in_pic_flag
        s.ue(pps_id);
        s.ue(1); // slice_type: P
        s.bits(poc_lsb, sps.log2_max_poc_lsb);
        s.flag(false); // short_term_ref_pic_set_sps_flag: our own set
        if sps.num_short_term_rps != 0 {
            s.flag(false); // inter_ref_pic_set_prediction_flag
        }
        s.ue(1); // num_negative_pics
        s.ue(0); // num_positive_pics
        s.ue(0); // delta_poc_s0_minus1: the previous picture
        s.flag(true); // used_by_curr_pic_s0_flag
        if sps.long_term_present {
            if sps.num_long_term_sps > 0 {
                s.ue(0); // num_long_term_sps
            }
            s.ue(0); // num_long_term_pics
        }
        if sps.temporal_mvp {
            s.flag(false); // slice_temporal_mvp_enabled_flag
        }
        if sps.sao {
            s.flag(false); // slice_sao_luma_flag
            if sps.chroma_array_type != 0 {
                s.flag(false); // slice_sao_chroma_flag
            }
        }
        s.flag(false); // num_ref_idx_active_override_flag
        s.ue(4); // five_minus_max_num_merge_cand: one merge candidate
        s.se(0); // slice_qp_delta
        // byte_alignment()
        s.bit(1);
        s.align_zero();
        let data = hevc_skip_slice_data(sps, s);
        // TRAIL_R, layer 0, TemporalId 0.
        out.extend(data.into_nal(&[1 << 1, 1]));
        self.last = Some(LastPicture {
            sps: last.sps,
            prev_ref_frame_num: 0,
            poc_lsb,
        });
        out
    }

    /// An end-of-sequence NAL unit, to go in front of the first real
    /// keyframe after skip frames (see the module docs).
    pub fn end_of_sequence(&self) -> &'static [u8] {
        match self.codec {
            VideoCodec::H264 => &[0, 0, 0, 1, 0x0a],
            VideoCodec::Hevc => &[0, 0, 0, 1, 36 << 1, 1],
        }
    }

    /// Skip frames made since the last real picture.
    pub fn made(&self) -> u64 {
        self.made
    }
}

#[cfg(test)]
pub(crate) mod tests;
