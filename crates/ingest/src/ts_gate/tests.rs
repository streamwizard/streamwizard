use super::*;
use crate::ts::demux::demux;
use crate::ts::{PID_AUDIO, PID_PMT, PID_VIDEO, TsMuxer};
use protocol::Frame;

/// The A/V test fixture as MPEG-TS from our own muxer (H.264 with a
/// keyframe every second, AAC).
pub(crate) fn fixture_ts() -> Vec<u8> {
    let frames = fixture_media();
    let mut m = TsMuxer::new(0);
    let mut out = Vec::new();
    for (i, f) in frames.iter().enumerate() {
        let frame = Frame {
            pts_offset: 0,
            feed_id: 0,
            frame_seq: i as u32,
            capture_ts: 1_000_000 + f.ts_us,
            frame_type: f.frame_type,
            priority: 0,
            data: f.data.clone(),
        };
        if let Some(x) = m.push(&frame) {
            out.extend_from_slice(x.bytes);
        }
    }
    out
}

/// The A/V fixture's frames (5 s, 30 fps, a keyframe every second).
pub(crate) fn fixture_media() -> Vec<crate::fake_phone::MediaFrame> {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let read = |f: &str| std::fs::read(dir.join(f)).expect("fixture");
    crate::fake_phone::load_av(&read("av.h264"), 30.0, &read("av.aac")).expect("fixture parses")
}

/// `frames` as MPEG-TS from our muxer, cut into 7-packet messages as an
/// SRT sender sends them, each with the media time at which its last
/// byte exists (when a real-time sender sends it, and when SRT's TSBPD
/// delivers it, shifted by the latency).
pub(crate) fn timed_messages(frames: &[crate::fake_phone::MediaFrame]) -> Vec<(Duration, Vec<u8>)> {
    let mut m = TsMuxer::new(0);
    let mut bytes = Vec::new();
    let mut ends = Vec::new();
    for (i, f) in frames.iter().enumerate() {
        let frame = Frame {
            pts_offset: 0,
            feed_id: 0,
            frame_seq: i as u32,
            capture_ts: 1_000_000 + f.ts_us,
            frame_type: f.frame_type,
            priority: 0,
            data: f.data.clone(),
        };
        if let Some(x) = m.push(&frame) {
            bytes.extend_from_slice(x.bytes);
            ends.push((bytes.len(), f.ts_us));
        }
    }
    let len = 7 * TS_PACKET_LEN;
    let mut frame = 0;
    bytes
        .chunks(len)
        .enumerate()
        .map(|(n, chunk)| {
            let end = n * len + chunk.len();
            while ends[frame].0 < end {
                frame += 1;
            }
            (Duration::from_micros(ends[frame].1), chunk.to_vec())
        })
        .collect()
}

fn muxed() -> Vec<u8> {
    fixture_ts()
}

fn pid(p: &[u8]) -> u16 {
    (u16::from(p[1] & 0x1f) << 8) | u16::from(p[2])
}

#[test]
fn finds_the_video_keyframe_and_its_psi() {
    let ts = muxed();
    let mut g = TsGate::new();
    let now = Instant::now();
    let mut found = Vec::new();
    for (n, msg) in ts.chunks(7 * TS_PACKET_LEN).enumerate() {
        let s = g.scan(msg, now);
        assert!(s.aligned);
        if let Some(r) = s.rai {
            found.push((n, r));
        }
    }
    assert_eq!(g.video_pid(), Some(PID_VIDEO));
    assert!(!g.audio_only());
    // One per keyframe; audio packets never count.
    let keyframes = demux(&ts)
        .unwrap()
        .stream_pes(PID_VIDEO)
        .filter(|p| p.random_access)
        .count();
    assert!(keyframes >= 2, "{keyframes}");
    assert_eq!(found.len(), keyframes, "{:?}", g.stats());
    assert_eq!(g.stats().random_access, keyframes as u64);
    let (n, r) = &found[1];
    let msg = ts.chunks(7 * TS_PACKET_LEN).nth(*n).unwrap();
    let entry = TsGate::entry(msg, r);
    assert_eq!(pid(&entry[..]), 0, "PAT first");
    assert_eq!(pid(&entry[TS_PACKET_LEN..]), PID_PMT, "then the PMT");
    assert_eq!(pid(&entry[2 * TS_PACKET_LEN..]), PID_VIDEO);
    // A caller starting here decodes a clean stream: the keyframe is
    // the first PES and the PSI counters continue.
    let mut joined = entry.clone();
    let next = ((n + 1) * 7 * TS_PACKET_LEN).min(ts.len());
    joined.extend_from_slice(&ts[next..]);
    let d = demux(&joined).unwrap();
    assert_eq!(d.cc_errors, 0);
    assert!(d.pes[0].pid == PID_VIDEO && d.pes[0].random_access);
    assert!(d.stream_pes(PID_AUDIO).count() > 0);
}

/// A stream whose PSI is not right before the keyframe: the entry
/// carries the cached PAT and PMT, and their continuity counters go on
/// with the next real ones.
#[test]
fn cached_psi_keeps_continuity() {
    let ts = muxed();
    let packets: Vec<Packet> = ts.as_chunks::<TS_PACKET_LEN>().0.to_vec();
    // Drop the PAT/PMT pair right before the second keyframe and
    // renumber the PSI counters, as a sender that sends PSI only on a
    // timer would.
    let second_key = packets
        .iter()
        .enumerate()
        .filter(|(_, p)| pid(&p[..]) == PID_VIDEO && p[5] & 0x40 != 0 && p[3] & 0x20 != 0)
        .nth(1)
        .unwrap()
        .0;
    let mut kept: Vec<Packet> = packets
        .iter()
        .enumerate()
        .filter(|&(i, p)| !(i + 2 >= second_key && i < second_key && pid(&p[..]) != PID_VIDEO))
        .map(|(_, p)| *p)
        .collect();
    let mut cc = std::collections::HashMap::<u16, u8>::new();
    for p in &mut kept {
        let pid = pid(&p[..]);
        if pid == 0 || pid == PID_PMT {
            let c = cc.entry(pid).or_insert(0);
            p[3] = (p[3] & 0xf0) | (*c & 0x0f);
            *c = c.wrapping_add(1);
        }
    }
    let stream: Vec<u8> = kept.iter().flatten().copied().collect();
    assert_eq!(demux(&stream).unwrap().cc_errors, 0, "valid source");

    let mut g = TsGate::new();
    let now = Instant::now();
    let msgs: Vec<&[u8]> = stream.chunks(7 * TS_PACKET_LEN).collect();
    let mut hits = Vec::new();
    for (n, m) in msgs.iter().enumerate() {
        if let Some(r) = g.scan(m, now).rai {
            hits.push((n, r));
        }
    }
    let (n, r) = &hits[1];
    let mut joined = TsGate::entry(msgs[*n], r);
    for m in &msgs[n + 1..] {
        joined.extend_from_slice(m);
    }
    let d = demux(&joined).unwrap();
    assert_eq!(d.pat_packets.first(), Some(&0));
    assert_eq!(d.cc_errors, 0, "cached PSI continues the counters");
    assert!(d.pes[0].pid == PID_VIDEO && d.pes[0].random_access);
}

/// What counts as video and as other payload: PES packets of the PMT's
/// streams; never PCR-only packets on the video PID, PSI or null
/// packets.
#[test]
fn scan_tells_video_from_other_payload() {
    let ts = muxed();
    let packets = ts.as_chunks::<TS_PACKET_LEN>().0;
    let mut g = TsGate::new();
    let now = Instant::now();
    // Learn the program first.
    let psi: Vec<u8> = packets[..2].iter().flatten().copied().collect();
    assert_eq!(pid(&psi), 0);
    let s = g.scan(&psi, now);
    assert!(
        s.aligned && !s.video_payload && !s.other_payload,
        "PSI alone"
    );
    let first = |want: u16| *packets.iter().find(|p| pid(&p[..]) == want).unwrap();
    let s = g.scan(&first(PID_VIDEO), now);
    assert!(s.video_payload && !s.other_payload);
    let s = g.scan(&first(PID_AUDIO), now);
    assert!(!s.video_payload && s.other_payload);
    // A PCR on the video PID without payload (afc 2), and a null packet.
    let mut pcr = [0xffu8; TS_PACKET_LEN];
    pcr[..6].copy_from_slice(&[0x47, 0x01, 0x00, 0x20, 183, 0x10]);
    let mut null = [0xffu8; TS_PACKET_LEN];
    null[..4].copy_from_slice(&[0x47, 0x1f, 0xff, 0x10]);
    let mut sdt = [0xffu8; TS_PACKET_LEN];
    sdt[..4].copy_from_slice(&[0x47, 0x40, 0x11, 0x10]);
    let odd: Vec<u8> = [pcr, null, sdt].into_iter().flatten().collect();
    let s = g.scan(&odd, now);
    assert!(s.aligned && !s.video_payload && !s.other_payload, "{s:?}");
    assert_eq!(g.other_pids, [PID_AUDIO]);
}

#[test]
fn unaligned_and_odd_input() {
    let mut g = TsGate::new();
    let now = Instant::now();
    assert!(!g.scan(&[0x47; 100], now).aligned);
    assert!(!g.scan(&[], now).aligned);
    let mut p = [0u8; TS_PACKET_LEN];
    p[0] = 0x46;
    assert!(!g.scan(&p, now).aligned);
    assert_eq!(g.stats().unaligned, 3);
    // A bad adaptation field length.
    p[0] = 0x47;
    p[3] = 0x30;
    p[4] = 200;
    assert!(!g.scan(&p, now).aligned);
    // Garbage PSI is never cached.
    let mut pat = [0xffu8; TS_PACKET_LEN];
    pat[..4].copy_from_slice(&[0x47, 0x40, 0x00, 0x10]);
    pat[4] = 0;
    pat[5..13].copy_from_slice(&[0x00, 0xb0, 0x0d, 0, 1, 0xc1, 0, 0]);
    assert!(g.scan(&pat, now).aligned);
    assert_eq!(g.video_pid(), None);
    assert_eq!(g.stats().psi_skipped, 1);
}

#[test]
fn wait_bound_follows_the_keyframe_interval() {
    let mut g = TsGate::new();
    let base = Duration::from_secs(3);
    assert_eq!(g.wait_bound(base), base);
    g.rai_interval = Some(Duration::from_secs(2));
    assert_eq!(g.wait_bound(base), base);
    g.rai_interval = Some(Duration::from_secs(4));
    assert_eq!(g.wait_bound(base), Duration::from_millis(4500));
    g.rai_interval = Some(Duration::from_secs(30));
    assert_eq!(g.wait_bound(base), Duration::from_secs(10));
}
