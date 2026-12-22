use super::*;

fn data(seq: u32, w1: u32) -> Vec<u8> {
    let mut v = seq.to_be_bytes().to_vec();
    v.extend(w1.to_be_bytes());
    v.extend([0; 8]);
    v
}

#[test]
fn reads_data_header() {
    let p = data(0x1234_5678, RETRANSMIT_FLAG);
    assert!(is_data(&p));
    assert_eq!(data_seq(&p), Some(0x1234_5678));
    assert!(is_retransmit(&p));
    assert!(!is_retransmit(&data(1, 0)));
    assert_eq!(control_type(&p), None);
    assert_eq!(data_seq(&p[..15]), None);
}

#[test]
fn reads_control_type() {
    assert_eq!(control_type(&[0x80, 0x02]), Some(2)); // SRT ACK
    assert_eq!(control_type(&[0x91, 0x00]), Some(0x1100)); // SRTLA ACK
    assert_eq!(data_seq(&[0x80; 16]), None);
    assert_eq!(control_type(&[0x91]), None);
}

#[test]
fn seq_wraps_at_31_bits() {
    assert_eq!(seq_diff(SEQ_MASK, 0), 1);
    assert_eq!(seq_diff(0, SEQ_MASK), -1);
    assert!(seq_lt(SEQ_MASK - 5, 3));
    assert!(!seq_lt(3, SEQ_MASK - 5));
    assert_eq!(seq_diff(10, 10), 0);
}
