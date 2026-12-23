use super::*;

/// The fields of a test H.264 SPS (Baseline, or High with a scaling
/// list when `scaling_delta` is set).
#[derive(Default)]
struct H264SpsBits {
    id: u32,
    log2_max_frame_num_minus4: u32,
    /// POC type 0 with this `log2_max_pic_order_cnt_lsb_minus4`, else
    /// type 2.
    log2_max_poc_lsb_minus4: Option<u32>,
    /// The first `delta_scale` of the first scaling list.
    scaling_delta: Option<i32>,
}

impl H264SpsBits {
    /// The RBSP after the NAL header.
    fn rbsp(&self) -> Vec<u8> {
        let mut w = BitWriter::default();
        w.bits(
            if self.scaling_delta.is_some() {
                100
            } else {
                66
            },
            8,
        );
        w.bits(0x001e, 16); // constraint flags, level 3.0
        w.ue(self.id);
        if let Some(delta) = self.scaling_delta {
            w.ue(1); // chroma_format_idc
            w.ue(0); // bit_depth_luma_minus8
            w.ue(0); // bit_depth_chroma_minus8
            w.flag(false); // qpprime_y_zero_transform_bypass_flag
            w.flag(true); // seq_scaling_matrix_present_flag
            w.flag(true); // seq_scaling_list_present_flag[0]
            w.se(delta);
            for _ in 1..16 {
                w.se(0);
            }
            for _ in 1..8 {
                w.flag(false);
            }
        }
        w.ue(self.log2_max_frame_num_minus4);
        match self.log2_max_poc_lsb_minus4 {
            Some(v) => {
                w.ue(0);
                w.ue(v);
            }
            None => w.ue(2),
        }
        w.ue(1); // max_num_ref_frames
        w.flag(false); // gaps_in_frame_num_value_allowed_flag
        w.ue(19); // pic_width_in_mbs_minus1: 320
        w.ue(14); // pic_height_in_map_units_minus1: 240
        w.flag(true); // frame_mbs_only_flag
        w.flag(true); // direct_8x8_inference_flag
        w.flag(false); // frame_cropping_flag
        w.flag(false); // vui_parameters_present_flag
        w.trailing();
        w.bytes
    }

    fn nal(&self) -> Vec<u8> {
        let mut w = BitWriter::default();
        for b in self.rbsp() {
            w.bits(u32::from(b), 8);
        }
        w.into_nal(&[0x67])
    }
}

/// The fields of a test HEVC SPS (Main, 4:2:0, one sub-layer).
struct HevcSpsBits {
    id: u32,
    width: u32,
    height: u32,
    log2_max_poc_lsb_minus4: u32,
    log2_min_cb_minus3: u32,
    log2_diff_max_min_cb: u32,
    /// One short-term RPS with one negative picture at this
    /// `delta_poc_s0_minus1`.
    st_rps_delta_minus1: Option<u32>,
}

impl Default for HevcSpsBits {
    fn default() -> Self {
        Self {
            id: 0,
            width: 64,
            height: 64,
            log2_max_poc_lsb_minus4: 4,
            log2_min_cb_minus3: 0,
            log2_diff_max_min_cb: 1,
            st_rps_delta_minus1: None,
        }
    }
}

impl HevcSpsBits {
    /// The RBSP after the NAL header.
    fn rbsp(&self) -> Vec<u8> {
        let mut w = BitWriter::default();
        w.bits(0, 4); // sps_video_parameter_set_id
        w.bits(0, 3); // sps_max_sub_layers_minus1
        w.flag(true); // sps_temporal_id_nesting_flag
        // profile_tier_level: Main.
        w.bits(0, 3);
        w.bits(1, 5); // general_profile_idc
        for _ in 0..(32 + 4 + 43 + 1) {
            w.bit(0);
        }
        w.bits(93, 8); // general_level_idc
        w.ue(self.id);
        w.ue(1); // chroma_format_idc
        w.ue(self.width);
        w.ue(self.height);
        w.flag(false); // conformance_window_flag
        w.ue(0); // bit_depth_luma_minus8
        w.ue(0); // bit_depth_chroma_minus8
        w.ue(self.log2_max_poc_lsb_minus4);
        w.flag(true); // sps_sub_layer_ordering_info_present_flag
        w.ue(1);
        w.ue(0);
        w.ue(0);
        w.ue(self.log2_min_cb_minus3);
        w.ue(self.log2_diff_max_min_cb);
        w.ue(0); // log2_min_luma_transform_block_size_minus2
        w.ue(1); // log2_diff_max_min_luma_transform_block_size
        w.ue(1); // max_transform_hierarchy_depth_inter
        w.ue(1); // max_transform_hierarchy_depth_intra
        w.flag(false); // scaling_list_enabled_flag
        w.flag(false); // amp_enabled_flag
        w.flag(false); // sample_adaptive_offset_enabled_flag
        w.flag(false); // pcm_enabled_flag
        match self.st_rps_delta_minus1 {
            Some(d) => {
                w.ue(1); // num_short_term_ref_pic_sets
                w.ue(1); // num_negative_pics
                w.ue(0); // num_positive_pics
                w.ue(d);
                w.flag(true); // used_by_curr_pic_s0_flag
            }
            None => w.ue(0),
        }
        w.flag(false); // long_term_ref_pics_present_flag
        w.flag(false); // sps_temporal_mvp_enabled_flag
        w.flag(false); // strong_intra_smoothing_enabled_flag
        w.flag(false); // vui_parameters_present_flag
        w.flag(false); // sps_extension_present_flag
        w.trailing();
        w.bytes
    }

    fn nal(&self) -> Vec<u8> {
        let mut w = BitWriter::default();
        for b in self.rbsp() {
            w.bits(u32::from(b), 8);
        }
        w.into_nal(&[33 << 1, 1])
    }
}

/// The first slice segment of an HEVC `TRAIL_R` picture with PPS 0 and
/// an 8-bit POC LSB: as far as the generator reads it.
fn hevc_trail_slice(poc_lsb: u32) -> Vec<u8> {
    let mut w = BitWriter::default();
    w.flag(true); // first_slice_segment_in_pic_flag
    w.ue(0); // slice_pic_parameter_set_id
    w.ue(1); // slice_type: P
    w.bits(poc_lsb, 8);
    w.trailing();
    w.into_nal(&[1 << 1, 1])
}

/// The first slice of an H.264 IDR picture with PPS 0 (frame_num 4
/// bits, POC type 2).
fn h264_idr_slice() -> Vec<u8> {
    let mut w = BitWriter::default();
    w.ue(0); // first_mb_in_slice
    w.ue(7); // slice_type: I
    w.ue(0); // pic_parameter_set_id
    w.bits(0, 4); // frame_num
    w.ue(0); // idr_pic_id
    w.trailing();
    w.into_nal(&[0x65])
}

#[test]
fn test_parameter_sets_parse() {
    let (id, s) = parse_h264_sps(&H264SpsBits::default().rbsp()).unwrap();
    assert_eq!((id, s.mbs, s.poc_type), (0, 300, 2));
    let (_, s) = parse_h264_sps(
        &H264SpsBits {
            log2_max_poc_lsb_minus4: Some(2),
            scaling_delta: Some(0),
            ..Default::default()
        }
        .rbsp(),
    )
    .unwrap();
    assert_eq!((s.poc_type, s.log2_max_poc_lsb), (0, 6));
    let (id, s) = parse_hevc_sps(&HevcSpsBits::default().rbsp()).unwrap();
    assert_eq!((id, s.width, s.log2_min_cb, s.log2_ctb), (0, 64, 3, 4));
    assert_eq!(s.log2_max_poc_lsb, 8);
    let (_, s) = parse_hevc_sps(
        &HevcSpsBits {
            st_rps_delta_minus1: Some((1 << 15) - 1),
            ..Default::default()
        }
        .rbsp(),
    )
    .unwrap();
    assert_eq!(s.num_short_term_rps, 1);
    // And a skip frame of both.
    for codec in [VideoCodec::H264, VideoCodec::Hevc] {
        let mut g = SkipFrames::new(codec);
        match codec {
            VideoCodec::H264 => {
                g.observe(&H264SpsBits::default().nal());
                g.observe(&pps_nal(codec, 0, 0));
                g.observe(&h264_idr_slice());
            }
            VideoCodec::Hevc => {
                g.observe(&HevcSpsBits::default().nal());
                g.observe(&pps_nal(codec, 0, 0));
                g.observe(&hevc_trail_slice(3));
            }
        }
        assert_eq!(g.check(), Ok(()), "{codec}");
        assert!(g.next_frame().is_ok(), "{codec}");
    }
}

/// SWIRL-204 (M1): SPS and PPS ids past the standards' maximum, and a
/// PPS naming such an SPS, are not stored.
#[test]
fn parameter_set_ids_out_of_range_are_not_stored() {
    let mut g = SkipFrames::new(VideoCodec::H264);
    for id in 0..1000 {
        g.observe(
            &H264SpsBits {
                id,
                ..Default::default()
            }
            .nal(),
        );
    }
    assert_eq!(g.table_sizes(), (32, 0, 0));
    assert!(g.h264_sps.contains_key(&31) && !g.h264_sps.contains_key(&32));
    g.observe(&pps_nal(VideoCodec::H264, 256, 0));
    g.observe(&pps_nal(VideoCodec::H264, 3, 32));
    assert_eq!(g.table_sizes(), (32, 0, 0));
    g.observe(&pps_nal(VideoCodec::H264, 255, 31));
    assert_eq!(g.table_sizes(), (32, 0, 1));

    let mut g = SkipFrames::new(VideoCodec::Hevc);
    for id in 0..1000 {
        g.observe(
            &HevcSpsBits {
                id,
                ..Default::default()
            }
            .nal(),
        );
    }
    assert_eq!(g.table_sizes(), (0, 16, 0));
    assert!(g.hevc_sps.contains_key(&15) && !g.hevc_sps.contains_key(&16));
    g.observe(&pps_nal(VideoCodec::Hevc, 64, 0));
    g.observe(&pps_nal(VideoCodec::Hevc, 3, 16));
    assert_eq!(g.table_sizes(), (0, 16, 0));
    g.observe(&pps_nal(VideoCodec::Hevc, 63, 15));
    assert_eq!(g.table_sizes(), (0, 16, 1));
}

/// SWIRL-204: an HEVC picture size that is not a multiple of the
/// minimum coding block (20x20 with 8x8 blocks) is refused, and the
/// generator then makes no frame instead of indexing past its table.
#[test]
fn hevc_size_not_a_multiple_of_the_min_cb_is_refused() {
    let bad = HevcSpsBits {
        width: 20,
        height: 20,
        ..Default::default()
    };
    assert!(parse_hevc_sps(&bad.rbsp()).is_none());
    for (width, height) in [(20, 24), (24, 20), (24, 24)] {
        let sps = HevcSpsBits {
            width,
            height,
            ..Default::default()
        };
        assert_eq!(
            parse_hevc_sps(&sps.rbsp()).is_some(),
            width == 24 && height == 24,
            "{width}x{height}"
        );
    }
    let mut g = SkipFrames::new(VideoCodec::Hevc);
    g.observe(&bad.nal());
    g.observe(&pps_nal(VideoCodec::Hevc, 0, 0));
    g.observe(&hevc_trail_slice(3));
    assert_eq!(g.check(), Err(Unsupported::NoState));
    assert_eq!(g.next_frame(), Err(Unsupported::NoState));
    // The same with a valid size makes frames (the test stream is right).
    g.observe(
        &HevcSpsBits {
            width: 24,
            height: 24,
            ..Default::default()
        }
        .nal(),
    );
    g.observe(&hevc_trail_slice(4));
    assert!(g.next_frame().is_ok());
    // A CTB past 64x64 is refused (log2_ctb below log2_min_cb cannot
    // be coded: the difference is unsigned).
    let big_ctb = HevcSpsBits {
        log2_min_cb_minus3: 1,
        log2_diff_max_min_cb: 3,
        ..Default::default()
    };
    assert!(parse_hevc_sps(&big_ctb.rbsp()).is_none());
}

/// HEVC skip frames are made up to 4K, in any shape. A larger picture is
/// known but gets none, also after a smaller one with the same SPS id.
#[test]
fn hevc_pictures_larger_than_4k_get_no_skip_frame() {
    let mut g = SkipFrames::new(VideoCodec::Hevc);
    g.observe(&pps_nal(VideoCodec::Hevc, 0, 0));
    for (width, height, made) in [
        (3840, 2176, true),
        (2304, 4096, true),
        (4096, 2312, false),
        (8192, 4320, false),
        (64, 64, true),
        (16_384, 16_384, false),
    ] {
        let sps = HevcSpsBits {
            width,
            height,
            ..Default::default()
        };
        g.observe(&sps.nal());
        g.observe(&hevc_trail_slice(3));
        let want = if made {
            Ok(())
        } else {
            Err(Unsupported::Sps("HEVC picture larger than 4K"))
        };
        assert_eq!(g.next_frame().map(|_| ()), want, "{width}x{height}");
    }
}

/// SWIRL-204: `ue(v)` values that would overflow the parsers'
/// sums are refused, not wrapped (or a panic in debug builds).
#[test]
fn overflowing_parameter_set_fields_are_refused() {
    // The largest value `BitReader::ue` returns.
    let max = u32::MAX - 1;
    for sps in [
        H264SpsBits {
            log2_max_frame_num_minus4: max,
            ..Default::default()
        },
        H264SpsBits {
            log2_max_poc_lsb_minus4: Some(max),
            ..Default::default()
        },
        H264SpsBits {
            scaling_delta: Some(i32::MAX),
            ..Default::default()
        },
        H264SpsBits {
            scaling_delta: Some(128),
            ..Default::default()
        },
    ] {
        assert!(parse_h264_sps(&sps.rbsp()).is_none());
    }
    for sps in [
        HevcSpsBits {
            log2_max_poc_lsb_minus4: max,
            ..Default::default()
        },
        HevcSpsBits {
            log2_min_cb_minus3: max,
            ..Default::default()
        },
        HevcSpsBits {
            log2_diff_max_min_cb: max,
            ..Default::default()
        },
        HevcSpsBits {
            st_rps_delta_minus1: Some(i32::MAX as u32),
            ..Default::default()
        },
        HevcSpsBits {
            st_rps_delta_minus1: Some(1 << 15),
            ..Default::default()
        },
    ] {
        assert!(parse_hevc_sps(&sps.rbsp()).is_none());
    }
}
