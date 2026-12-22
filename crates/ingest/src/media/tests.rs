use super::*;

fn h264_au() -> Vec<u8> {
    let mut v = Vec::new();
    v.extend_from_slice(&[0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x0d]); // SPS
    v.extend_from_slice(&[0, 0, 0, 1, 0x68, 0xce, 0x3c, 0x80]); // PPS
    v.extend_from_slice(&[0, 0, 1, 0x06, 0x05, 0x01, 0x80]); // SEI
    v.extend_from_slice(&[0, 0, 1, 0x65, 0x88, 0x84]); // IDR
    v
}

#[test]
fn nal_spans_cover_the_buffer() {
    let au = h264_au();
    let nals: Vec<_> = nal_units(&au).collect();
    assert_eq!(nals.len(), 4);
    assert_eq!(nals.iter().map(|n| n.span.len()).sum::<usize>(), au.len());
    assert_eq!(nals[0].unit, &[0x67, 0x42, 0xc0, 0x0d]);
    assert_eq!(nals[2].span, &[0, 0, 1, 0x06, 0x05, 0x01, 0x80]);
    assert_eq!(nals[3].unit, &[0x65, 0x88, 0x84]);
}

#[test]
fn trailing_zeros_stay_in_spans() {
    // trailing_zero_8bits before a start code: in the span, not the unit.
    let data = [0, 0, 1, 0x65, 0x88, 0, 0, 0, 0, 1, 0x41, 0x9a];
    let nals: Vec<_> = nal_units(&data).collect();
    assert_eq!(nals.len(), 2);
    assert_eq!(nals[0].unit, &[0x65, 0x88]);
    assert_eq!(nals[1].unit, &[0x41, 0x9a]);
    assert_eq!([nals[0].span, nals[1].span].concat(), data);
    // Garbage before the first start code is skipped.
    assert_eq!(
        nal_units(&[7, 7, 0, 0, 1, 0x41]).next().unwrap().unit,
        &[0x41]
    );
}

#[test]
fn codec_detection() {
    assert_eq!(detect_codec(&h264_au()), Some(VideoCodec::H264));
    let hevc = [0, 0, 0, 1, 0x40, 0x01, 0x0c, 0, 0, 0, 1, 0x42, 0x01, 0x01];
    assert_eq!(detect_codec(&hevc), Some(VideoCodec::Hevc));
    let hevc_sps_first = [0, 0, 1, 0x42, 0x01, 0x01];
    assert_eq!(detect_codec(&hevc_sps_first), Some(VideoCodec::Hevc));
    // H.264 PPS first, slice first, no start code, empty, forbidden bit.
    assert_eq!(detect_codec(&[0, 0, 1, 0x68, 0xce]), None);
    assert_eq!(detect_codec(&[0, 0, 1, 0x65, 0x88]), None);
    assert_eq!(detect_codec(&[0x67, 0x42]), None);
    assert_eq!(detect_codec(&[]), None);
    assert_eq!(detect_codec(&[0, 0, 1, 0xe7]), None);
    assert_eq!(detect_codec(&[0, 0, 1]), None);
}

#[test]
fn parameter_sets_and_random_access() {
    let au = h264_au();
    assert!(has_parameter_sets(VideoCodec::H264, &au));
    assert!(is_random_access(VideoCodec::H264, &au));
    assert_eq!(parameter_sets(VideoCodec::H264, &au), au[..16]);
    let delta = [0, 0, 1, 0x41, 0x9a, 0x00];
    assert!(!has_parameter_sets(VideoCodec::H264, &delta));
    assert!(!is_random_access(VideoCodec::H264, &delta));
}

#[test]
fn access_unit_split() {
    let mut stream = h264_au();
    let p1 = [0, 0, 1, 0x41, 0x9a, 0x01]; // first_mb 0
    let p2a = [0, 0, 1, 0x41, 0x9a, 0x02];
    let p2b = [0, 0, 1, 0x41, 0x1a, 0x03]; // second slice of the same picture
    stream.extend_from_slice(&p1);
    stream.extend_from_slice(&p2a);
    stream.extend_from_slice(&p2b);
    stream.extend_from_slice(&h264_au());
    let aus = access_units(VideoCodec::H264, &stream);
    assert_eq!(aus.len(), 4);
    assert_eq!(aus[0], h264_au());
    assert_eq!(aus[1], p1);
    assert_eq!(aus[2], [p2a, p2b].concat());
    assert_eq!(aus[3], h264_au());
    assert_eq!(aus.concat(), stream);
}

#[test]
fn asc_round_trip_and_limits() {
    // AAC-LC, 48 kHz, stereo.
    let asc = AudioSpecificConfig::parse(&[0x11, 0x90]).unwrap();
    assert_eq!(
        asc,
        AudioSpecificConfig {
            object_type: 2,
            sampling_index: 3,
            channel_config: 2
        }
    );
    assert_eq!(asc.to_bytes(), [0x11, 0x90]);
    assert_eq!(asc.sample_rate(), 48_000);
    assert!(AudioSpecificConfig::parse(&[0x11]).is_none());
    assert!(AudioSpecificConfig::parse(&[0xf8, 0x00]).is_none()); // escape type 31
    assert!(AudioSpecificConfig::parse(&[0x17, 0x90]).is_none()); // explicit rate (15)
    assert!(AudioSpecificConfig::parse(&[0x11, 0x80]).is_none()); // channel config 0
    assert!(AudioSpecificConfig::parse(&[0x29, 0x90]).is_none()); // object type 5 (SBR)
}

#[test]
fn adts_header_round_trip() {
    let asc = AudioSpecificConfig::parse(&[0x11, 0x90]).unwrap();
    let payload = vec![0xab; 300];
    let mut frame = asc.adts_header(payload.len()).unwrap().to_vec();
    frame.extend_from_slice(&payload);
    let mut stream = frame.clone();
    stream.extend_from_slice(&frame);
    let frames = adts_frames(&stream).unwrap();
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0].config, asc);
    assert_eq!(frames[0].payload, payload);
    assert_eq!(frames[1].frame, frame);
    assert!(asc.adts_header(ADTS_MAX_FRAME_LEN - 7).is_some());
    assert!(asc.adts_header(ADTS_MAX_FRAME_LEN - 6).is_none());
    assert_eq!(adts_frames(&stream[..10]), Err(AdtsError::Truncated(0)));
    assert_eq!(adts_frames(&[0x12; 9]), Err(AdtsError::NoSync(0)));
}
