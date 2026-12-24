use super::*;

#[derive(Debug, Clone)]
pub(super) struct H264Sps {
    pub(super) log2_max_frame_num: u32,
    pub(super) poc_type: u32,
    pub(super) log2_max_poc_lsb: u32,
    /// POC type 1 with `delta_pic_order_always_zero_flag` 0.
    pub(super) poc_deltas: bool,
    pub(super) separate_colour_plane: bool,
    pub(super) frame_mbs_only: bool,
    pub(super) mbs: u32,
    pub(super) max_num_ref_frames: u32,
}

pub(super) fn parse_h264_sps(rbsp: &[u8]) -> Option<(u32, H264Sps)> {
    let mut r = BitReader::new(rbsp);
    let profile = r.bits(8)?;
    r.skip(16)?;
    let id = r.ue()?;
    let mut separate_colour_plane = false;
    if matches!(
        profile,
        100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135
    ) {
        let chroma = r.ue()?;
        if chroma == 3 {
            separate_colour_plane = r.flag()?;
        }
        r.ue()?;
        r.ue()?;
        r.skip(1)?;
        if r.flag()? {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if r.flag()? {
                    let size = if i < 6 { 16 } else { 64 };
                    let (mut last, mut next) = (8i32, 8i32);
                    for _ in 0..size {
                        if next != 0 {
                            // delta_scale is -128..=127 (7.4.2.1.1.1).
                            let delta = r.se()?;
                            if !(-128..=127).contains(&delta) {
                                return None;
                            }
                            next = (last + delta + 256).rem_euclid(256);
                        }
                        if next != 0 {
                            last = next;
                        }
                    }
                }
            }
        }
    }
    let log2_max_frame_num = r.ue()?.checked_add(4)?;
    let poc_type = r.ue()?;
    let mut log2_max_poc_lsb = 0;
    let mut poc_deltas = false;
    match poc_type {
        0 => log2_max_poc_lsb = r.ue()?.checked_add(4)?,
        1 => {
            poc_deltas = !r.flag()?;
            r.se()?;
            r.se()?;
            for _ in 0..r.ue()? {
                r.se()?;
            }
        }
        _ => {}
    }
    let max_num_ref_frames = r.ue()?;
    r.skip(1)?;
    let w = r.ue()?.checked_add(1)?;
    let h = r.ue()?.checked_add(1)?;
    let frame_mbs_only = r.flag()?;
    if log2_max_frame_num > 16 || log2_max_poc_lsb > 16 {
        return None;
    }
    Some((
        id,
        H264Sps {
            log2_max_frame_num,
            poc_type,
            log2_max_poc_lsb,
            poc_deltas,
            separate_colour_plane,
            frame_mbs_only,
            mbs: w.checked_mul(h)?,
            max_num_ref_frames,
        },
    ))
}

/// The largest HEVC picture a skip frame is made for: 4K, 4096x2304 in any
/// shape. An HEVC skip frame codes every block of the picture, so its cost
/// grows with the picture (an H.264 one is a single count).
pub(super) const HEVC_MAX_LUMA_SAMPLES: u32 = 4096 * 2304;

#[derive(Debug, Clone)]
pub(super) struct HevcSps {
    pub(super) separate_colour_plane: bool,
    pub(super) chroma_array_type: u32,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) log2_min_cb: u32,
    pub(super) log2_ctb: u32,
    pub(super) log2_max_poc_lsb: u32,
    pub(super) num_short_term_rps: u32,
    pub(super) long_term_present: bool,
    pub(super) num_long_term_sps: u32,
    pub(super) temporal_mvp: bool,
    pub(super) sao: bool,
    pub(super) profile_idc: u32,
}

fn skip_profile_tier_level(r: &mut BitReader<'_>, max_sub_layers_minus1: u32) -> Option<u32> {
    r.skip(2 + 1)?;
    let profile_idc = r.bits(5)?;
    r.skip(32 + 4 + 43 + 1 + 8)?;
    let mut present = Vec::new();
    for _ in 0..max_sub_layers_minus1 {
        present.push((r.flag()?, r.flag()?));
    }
    if max_sub_layers_minus1 > 0 {
        r.skip(2 * (8 - max_sub_layers_minus1 as usize))?;
    }
    for (profile, level) in present {
        if profile {
            r.skip(88)?;
        }
        if level {
            r.skip(8)?;
        }
    }
    Some(profile_idc)
}

/// One short-term RPS of the SPS: (negative deltas, positive deltas),
/// HEVC 7.4.8.
type Rps = (Vec<i32>, Vec<i32>);

/// `abs_delta_rps_minus1`, `delta_poc_s0_minus1` or `delta_poc_s1_minus1`:
/// each 0..=2^15-1 (HEVC 7.4.8). With that bound no POC delta of the at
/// most 64 sets (at most 16 + 16 explicit deltas, then 2^15 more per
/// predicted set) comes near the `i32` range.
fn delta_poc_minus1(r: &mut BitReader<'_>) -> Option<i32> {
    let v = r.ue()?;
    (v < 1 << 15).then_some(v as i32)
}

fn parse_st_rps(r: &mut BitReader<'_>, idx: usize, sets: &[Rps]) -> Option<Rps> {
    if idx != 0 && r.flag()? {
        // inter_ref_pic_set_prediction_flag (in the SPS: from set idx-1).
        let (ref_neg, ref_pos) = sets.get(idx - 1)?.clone();
        let sign = r.flag()?;
        let abs = delta_poc_minus1(r)? + 1;
        let delta_rps = if sign { -abs } else { abs };
        let n = ref_neg.len() + ref_pos.len();
        let mut use_delta = Vec::with_capacity(n + 1);
        for _ in 0..=n {
            let used = r.flag()?;
            use_delta.push(used || r.flag()?);
        }
        // 7-61 and 7-62.
        let mut neg = Vec::new();
        for j in (0..ref_pos.len()).rev() {
            let d = ref_pos[j] + delta_rps;
            if d < 0 && use_delta[ref_neg.len() + j] {
                neg.push(d);
            }
        }
        if delta_rps < 0 && use_delta[n] {
            neg.push(delta_rps);
        }
        for (j, &p) in ref_neg.iter().enumerate() {
            let d = p + delta_rps;
            if d < 0 && use_delta[j] {
                neg.push(d);
            }
        }
        let mut pos = Vec::new();
        for j in (0..ref_neg.len()).rev() {
            let d = ref_neg[j] + delta_rps;
            if d > 0 && use_delta[j] {
                pos.push(d);
            }
        }
        if delta_rps > 0 && use_delta[n] {
            pos.push(delta_rps);
        }
        for (j, &p) in ref_pos.iter().enumerate() {
            let d = p + delta_rps;
            if d > 0 && use_delta[ref_neg.len() + j] {
                pos.push(d);
            }
        }
        return Some((neg, pos));
    }
    let num_neg = r.ue()?;
    let num_pos = r.ue()?;
    if num_neg > 16 || num_pos > 16 {
        return None;
    }
    let mut neg = Vec::new();
    let mut poc = 0i32;
    for _ in 0..num_neg {
        poc -= delta_poc_minus1(r)? + 1;
        r.skip(1)?;
        neg.push(poc);
    }
    let mut pos = Vec::new();
    poc = 0;
    for _ in 0..num_pos {
        poc += delta_poc_minus1(r)? + 1;
        r.skip(1)?;
        pos.push(poc);
    }
    Some((neg, pos))
}

pub(super) fn parse_hevc_sps(rbsp: &[u8]) -> Option<(u32, HevcSps)> {
    let mut r = BitReader::new(rbsp);
    r.skip(4)?;
    let max_sub_layers_minus1 = r.bits(3)?;
    r.skip(1)?;
    let profile_idc = skip_profile_tier_level(&mut r, max_sub_layers_minus1)?;
    let id = r.ue()?;
    let chroma_format_idc = r.ue()?;
    let mut separate_colour_plane = false;
    if chroma_format_idc == 3 {
        separate_colour_plane = r.flag()?;
    }
    let width = r.ue()?;
    let height = r.ue()?;
    if r.flag()? {
        for _ in 0..4 {
            r.ue()?;
        }
    }
    r.ue()?;
    r.ue()?;
    let log2_max_poc_lsb = r.ue()?.checked_add(4)?;
    if log2_max_poc_lsb > 16 {
        return None;
    }
    let ordering_all = r.flag()?;
    let from = if ordering_all {
        0
    } else {
        max_sub_layers_minus1
    };
    for _ in from..=max_sub_layers_minus1 {
        r.ue()?;
        r.ue()?;
        r.ue()?;
    }
    let log2_min_cb = r.ue()?.checked_add(3)?;
    let log2_ctb = log2_min_cb.checked_add(r.ue()?)?;
    r.ue()?;
    r.ue()?;
    r.ue()?;
    r.ue()?;
    if r.flag()? && r.flag()? {
        // scaling_list_data()
        for size_id in 0..4u32 {
            let step = if size_id == 3 { 3 } else { 1 };
            let mut matrix = 0;
            while matrix < 6 {
                if !r.flag()? {
                    r.ue()?;
                } else {
                    let coefs = 64.min(1 << (4 + (size_id << 1)));
                    if size_id > 1 {
                        r.se()?;
                    }
                    for _ in 0..coefs {
                        r.se()?;
                    }
                }
                matrix += step;
            }
        }
    }
    r.skip(1)?; // amp
    let sao = r.flag()?;
    if r.flag()? {
        r.skip(8)?;
        r.ue()?;
        r.ue()?;
        r.skip(1)?;
    }
    let num_short_term_rps = r.ue()?;
    if num_short_term_rps > 64 {
        return None;
    }
    let mut sets: Vec<Rps> = Vec::new();
    for i in 0..num_short_term_rps as usize {
        let s = parse_st_rps(&mut r, i, &sets)?;
        sets.push(s);
    }
    let long_term_present = r.flag()?;
    let mut num_long_term_sps = 0;
    if long_term_present {
        num_long_term_sps = r.ue()?;
        for _ in 0..num_long_term_sps {
            r.skip(log2_max_poc_lsb as usize + 1)?;
        }
    }
    let temporal_mvp = r.flag()?;
    if !(3..=6).contains(&log2_min_cb) || !(4..=6).contains(&log2_ctb) || log2_ctb < log2_min_cb {
        return None;
    }
    if width == 0 || height == 0 || width > 16384 || height > 16384 {
        return None;
    }
    // The picture size is a multiple of the minimum coding block (7.4.3.2.1;
    // encoders code 1080 rows as 1088 with a conformance window). The
    // filler's per-block table relies on it.
    let min_cb = 1u32 << log2_min_cb;
    if width % min_cb != 0 || height % min_cb != 0 {
        return None;
    }
    Some((
        id,
        HevcSps {
            separate_colour_plane,
            chroma_array_type: if separate_colour_plane {
                0
            } else {
                chroma_format_idc
            },
            width,
            height,
            log2_min_cb,
            log2_ctb,
            log2_max_poc_lsb,
            num_short_term_rps,
            long_term_present,
            num_long_term_sps,
            temporal_mvp,
            sao,
            profile_idc,
        },
    ))
}

/// What the generator needs of a PPS of the stream.
#[derive(Debug, Clone, Copy)]
pub(super) struct Pps {
    pub(super) sps: u32,
    /// HEVC only.
    pub(super) output_flag_present: bool,
    pub(super) extra_slice_header_bits: u32,
}

pub(super) fn parse_pps(codec: VideoCodec, rbsp: &[u8]) -> Option<(u32, Pps)> {
    let mut r = BitReader::new(rbsp);
    let id = r.ue()?;
    let sps = r.ue()?;
    let (mut output_flag_present, mut extra_slice_header_bits) = (false, 0);
    if codec == VideoCodec::Hevc {
        r.skip(1)?; // dependent_slice_segments_enabled_flag
        output_flag_present = r.flag()?;
        extra_slice_header_bits = r.bits(3)?;
    }
    Some((
        id,
        Pps {
            sps,
            output_flag_present,
            extra_slice_header_bits,
        },
    ))
}
