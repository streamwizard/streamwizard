//! SWIRL-202: a session with two links of different delay (20 ms and
//! 80 ms one way), driven by a test phone that seals its own packets on two
//! local sockets with distinct `link_id`s. The phone follows the first
//! policy of SWIRL-201: video originals on one link (the fast one),
//! audio and retransmits on every live link, video moved to the other
//! link when its link fails.
//!
//! Checked: probe replies come back on the link the probe went out on;
//! `ACK`, `NACK` and `FEEDBACK` stay on the fast link; within 300 ms of the
//! fast link going silent they move to the slow one and no frame is lost;
//! the bitrate target does not drop when the video moves to the slow link;
//! the fast link is used again when it returns; per-link values are in the
//! `FEEDBACK` link list and the trace's stats line.

mod common;

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use common::*;
use protocol::reliability::probe_reply;
use protocol::{
    Body, ClientVersion, Feedback, FrameInfo, FrameType, LinkHello, LinkKind, Packet, Probe,
    ReliabilityConfig, Role, Sealer, Sender, SessionKeys, fragment,
};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

const ONE_WAY: [Duration; 2] = [Duration::from_millis(20), Duration::from_millis(80)];
/// Phone-clock times of the script.
const KILL_US: u64 = 4_000_000;
const VIDEO_TO_SLOW_US: u64 = KILL_US + 150_000;
const BACK_US: u64 = 7_000_000;
const VIDEO_TO_FAST_US: u64 = BACK_US + 500_000;
const END_US: u64 = 10_000_000;

/// What the phone received from the ingest.
#[derive(Debug)]
struct Got {
    /// Phone clock at arrival (after the link's one-way delay).
    at_us: u64,
    link: u8,
    kind: &'static str,
    feedback: Option<Feedback>,
    /// A reply to one of the phone's probes: its id.
    probe_reply: Option<u32>,
}

struct Phone {
    sockets: [Arc<UdpSocket>; 2],
    to: SocketAddr,
    sealer: Arc<Sealer>,
    session_id: u64,
    /// Per link: down (both ways).
    down: Arc<[AtomicBool; 2]>,
}

impl Phone {
    fn alive(&self, link: u8) -> bool {
        !self.down[usize::from(link)].load(Ordering::Relaxed)
    }

    /// Seals now (in `seq` order) and sends after the link's delay.
    fn send(&self, link: u8, body: Body<'_>) {
        if !self.alive(link) {
            return;
        }
        let mut buf = vec![0u8; protocol::MAX_DATAGRAM];
        let packet = Packet {
            link_id: link,
            session_id: self.session_id,
            tx_counter: 0,
            body,
        };
        let len = self.sealer.seal(&packet, &mut buf).unwrap().len;
        buf.truncate(len);
        let socket = self.sockets[usize::from(link)].clone();
        let (to, down) = (self.to, self.down.clone());
        tokio::spawn(async move {
            tokio::time::sleep(ONE_WAY[usize::from(link)]).await;
            // A dead fast link loses what was on the way too.
            if link == 0 && down[0].load(Ordering::Relaxed) {
                return;
            }
            let _ = socket.send_to(&buf, to).await;
        });
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_links_replies_failover_and_return() {
    let mock = wiremock::MockServer::start().await;
    let (id, key) = (session_id(202_001), secret(202));
    mock_session(&mock, id, &key, in_a_day()).await;
    let ingest = TestIngest::start("links_two", &mock, |c| {
        // Only the session itself: no outputs that parse the dummy media.
        c.record = false;
        c.srt_output = None;
        c.plugin_listen = None;
    })
    .await;
    let trace_dir = ingest.trace_dir.clone();

    let keys = SessionKeys::derive(&key, id.get(), Role::Phone);
    let mut opener = keys.opener;
    let down = Arc::new([AtomicBool::new(false), AtomicBool::new(false)]);
    let sockets = [
        Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap()),
        Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap()),
    ];
    let phone = Phone {
        sockets: sockets.clone(),
        to: ingest.addr,
        sealer: Arc::new(keys.sealer),
        session_id: id.get(),
        down: down.clone(),
    };
    // Datagrams from the ingest, after the link's one-way delay.
    let (in_tx, mut in_rx) = mpsc::unbounded_channel::<(u8, Vec<u8>)>();
    for link in 0..2u8 {
        let socket = sockets[usize::from(link)].clone();
        let (tx, down) = (in_tx.clone(), down.clone());
        tokio::spawn(async move {
            let mut buf = vec![0u8; 2048];
            while let Ok((n, _)) = socket.recv_from(&mut buf).await {
                if link == 0 && down[0].load(Ordering::Relaxed) {
                    continue;
                }
                let (tx, d) = (tx.clone(), buf[..n].to_vec());
                tokio::spawn(async move {
                    tokio::time::sleep(ONE_WAY[usize::from(link)]).await;
                    let _ = tx.send((link, d));
                });
            }
        });
    }

    let mut sender = Sender::new(ReliabilityConfig::with_latency(LATENCY_US)).unwrap();
    let epoch = Instant::now();
    let now_us = || epoch.elapsed().as_micros() as u64;
    let (mut seq, mut video_seq, mut audio_seq) = (0u32, 0u32, 0u32);
    let (mut next_video, mut next_audio, mut next_probe, mut next_hello) = (0u64, 0u64, 0u64, 0u64);
    let (mut frames_sent, mut probe_n) = (0u64, 0u32);
    let mut got: Vec<Got> = Vec::new();
    let video = vec![0x55u8; 3_000];
    let keyframe = vec![0x66u8; 12_000];
    let audio = vec![0x77u8; 300];
    let mut tick = tokio::time::interval(Duration::from_millis(2));
    loop {
        let now = now_us();
        if now >= END_US {
            break;
        }
        down[0].store((KILL_US..BACK_US).contains(&now), Ordering::Relaxed);
        // The slow link stops 60 ms early, so both links fall silent at
        // the ingest together at the end (else the fast one would go dead
        // there, correctly, while the slow one's last packets arrive).
        down[1].store(now + 60_000 >= END_US, Ordering::Relaxed);
        if now >= next_hello && next_hello <= 300_000 {
            next_hello += 100_000;
            for link in 0..2u8 {
                let link_kind = if link == 0 {
                    LinkKind::Wifi
                } else {
                    LinkKind::Cellular
                };
                phone.send(
                    link,
                    Body::LinkHello(LinkHello {
                        link_kind,
                        client_version: ClientVersion {
                            major: 0,
                            minor: 2,
                            patch: 2,
                        },
                        send_ts: now,
                        first_seq: 0,
                    }),
                );
            }
        }
        if now >= next_probe {
            next_probe += 250_000;
            probe_n += 1;
            for link in 0..2u8 {
                phone.send(
                    link,
                    Body::Probe(Probe {
                        probe_id: (u32::from(link) << 16) | probe_n,
                        is_reply: false,
                        send_ts: now,
                        echo_ts: 0,
                    }),
                );
            }
        }
        // Media in capture order: audio on every live link, video on one.
        let mut frames: Vec<(FrameType, &[u8], u32, Vec<u8>)> = Vec::new();
        if now >= next_audio {
            next_audio += 21_333;
            frames.push((FrameType::Audio, &audio, audio_seq, vec![0, 1]));
            audio_seq += 1;
        }
        if now >= next_video {
            next_video += 33_333;
            let link = u8::from((VIDEO_TO_SLOW_US..VIDEO_TO_FAST_US).contains(&now));
            let key = video_seq % 30 == 0;
            let (ft, data): (FrameType, &[u8]) = if key {
                (FrameType::VideoKey, &keyframe)
            } else {
                (FrameType::VideoDelta, &video)
            };
            frames.push((ft, data, video_seq, vec![link]));
            video_seq += 1;
        }
        for (ft, data, frame_seq, links) in frames {
            let info = FrameInfo {
                pts_offset: 0,
                feed_id: u8::from(ft == FrameType::Audio),
                frame_seq,
                capture_ts: now,
                frame_type: ft,
                priority: 0,
            };
            for m in fragment(info, data, &mut seq).unwrap() {
                sender.on_data_sent(&m, now);
                for &l in &links {
                    phone.send(l, Body::Data(m));
                }
            }
            frames_sent += 1;
        }
        // From the ingest.
        while let Ok((link, mut d)) = in_rx.try_recv() {
            let at_us = now_us();
            let Ok(p) = opener.open(&mut d) else {
                continue;
            };
            let mut g = Got {
                at_us,
                link,
                kind: "other",
                feedback: None,
                probe_reply: None,
            };
            match p.body {
                Body::Probe(pr) if pr.is_reply => {
                    g.kind = "probe_reply";
                    g.probe_reply = Some(pr.probe_id);
                }
                Body::Probe(pr) => {
                    g.kind = "probe";
                    phone.send(link, Body::Probe(probe_reply(&pr, at_us).unwrap()));
                }
                Body::Ack(a) => {
                    g.kind = "ack";
                    sender.on_ack(&a);
                }
                Body::Nack(n) => {
                    g.kind = "nack";
                    sender.on_nack(&n, at_us);
                }
                Body::Feedback(f) => {
                    g.kind = "feedback";
                    g.feedback = Some(f);
                }
                _ => {}
            }
            got.push(g);
        }
        // Retransmits on every live link.
        let now = now_us();
        sender.poll(now);
        while let Some(m) = sender.poll_retransmit(now) {
            for l in 0..2u8 {
                phone.send(l, Body::Data(m));
            }
        }
        while sender.poll_transmit().is_some() {}
        tick.tick().await;
    }
    // Everything still in flight is released (0.8 s budget).
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    let snap = ingest.stop().await;
    let stats = trace_stats(&trace_dir);

    // 1. Probe replies on the arrival link.
    let replies: Vec<_> = got
        .iter()
        .filter_map(|g| Some((g.link, g.probe_reply?)))
        .collect();
    assert!(replies.len() > 40, "{} probe replies", replies.len());
    for (link, pid) in &replies {
        assert_eq!(
            u32::from(*link),
            pid >> 16,
            "reply to {pid:#x} on link {link}"
        );
    }
    let control = |g: &&Got| matches!(g.kind, "ack" | "nack" | "feedback");
    // 2. Before the kill (after the first RTT samples) only the fast link.
    let early: Vec<_> = got
        .iter()
        .filter(control)
        .filter(|g| (1_000_000..KILL_US).contains(&g.at_us))
        .collect();
    assert!(early.len() > 30, "{} control packets", early.len());
    let slow_early: Vec<_> = early
        .iter()
        .filter(|g| g.link == 1)
        .map(|g| (g.at_us, g.kind))
        .collect();
    assert!(
        slow_early.is_empty(),
        "control on the slow link: {slow_early:?}"
    );
    // Both links in FEEDBACK, each with its own RTT (40 / 160 ms round trip).
    let fb = early
        .iter()
        .rev()
        .find_map(|g| g.feedback.as_ref())
        .expect("a FEEDBACK");
    assert_eq!(fb.links.len(), 2, "{fb:?}");
    let rtt = |l: u8| fb.links.iter().find(|s| s.link_id == l).unwrap().rtt_us;
    assert!((35_000..80_000).contains(&rtt(0)), "{fb:?}");
    assert!((150_000..230_000).contains(&rtt(1)), "{fb:?}");
    assert!(fb.links.iter().all(|s| s.recv_rate_kbps > 0), "{fb:?}");
    // 3. Fail-over: the first FEEDBACK on the slow link left the ingest
    // within 300 ms (dead) + 100 ms (FEEDBACK interval) + slack.
    let first_slow = got
        .iter()
        .filter(|g| g.kind == "feedback" && g.link == 1 && g.at_us >= KILL_US)
        .map(|g| g.at_us - ONE_WAY[1].as_micros() as u64)
        .next()
        .expect("FEEDBACK on the slow link");
    eprintln!(
        "fail-over: first FEEDBACK on the slow link sent {} ms after the kill",
        first_slow.saturating_sub(KILL_US) / 1000
    );
    assert!(
        first_slow.saturating_sub(KILL_US) <= 450_000,
        "replies moved {} ms after the kill",
        (first_slow - KILL_US) / 1000
    );
    // Only one link in FEEDBACK while the fast one is down.
    let mid = got
        .iter()
        .filter(|g| (KILL_US + 600_000..BACK_US).contains(&g.at_us))
        .find_map(|g| g.feedback.as_ref())
        .expect("FEEDBACK during the kill");
    assert_eq!(mid.links.len(), 1, "{mid:?}");
    assert_eq!(mid.links[0].link_id, 1);
    // Repairs went over the slow link.
    assert!(
        got.iter().any(|g| g.kind == "nack" && g.link == 1),
        "no NACK on the slow link"
    );
    // 4. No frame lost or late.
    assert_eq!((snap.frames_lost, snap.frames_late), (0, 0), "{snap:?}");
    assert_eq!(snap.frames_released, frames_sent, "{snap:?}");
    // 5. The target never drops (no cut when the video moves).
    let targets: Vec<u32> = got
        .iter()
        .filter_map(|g| g.feedback.as_ref())
        .map(|f| f.target_bitrate_kbps)
        .filter(|&t| t > 0)
        .collect();
    assert!(!targets.is_empty());
    assert!(
        targets.windows(2).all(|w| w[1] >= w[0]),
        "target dropped: {targets:?}"
    );
    assert_eq!(stats["bitrate"]["cuts"], 0, "{}", stats["bitrate"]);
    // 6. The returning fast link is used again.
    let late: Vec<_> = got
        .iter()
        .filter(control)
        .filter(|g| (BACK_US + 1_500_000..END_US).contains(&g.at_us))
        .collect();
    assert!(!late.is_empty());
    assert!(
        late.iter().all(|g| g.link == 0),
        "not back on the fast link"
    );
    // 7. Per-link values in the stats line.
    let links = stats["links"].as_array().expect("links");
    assert_eq!(links.len(), 2, "{links:?}");
    let (l0, l1) = (&links[0], &links[1]);
    assert_eq!(l0["link_id"], 0);
    assert_eq!(l0["kind"], "Wifi");
    assert_eq!(l1["kind"], "Cellular");
    assert_eq!(l0["downs"], 1, "{l0}");
    assert_eq!(l0["ups"], 1, "{l0}");
    assert_eq!(l1["downs"], 0, "{l1}");
    assert!(l0["srtt_us"].as_u64().unwrap() < 80_000, "{l0}");
    assert!(l1["srtt_us"].as_u64().unwrap() > 150_000, "{l1}");
    assert!(l1["duplicates"].as_u64().unwrap() > 100, "{l1}");
    assert!(l0["probe_replies"].as_u64().unwrap() > 10, "{l0}");
    assert_eq!(stats["reply"]["link"], 0, "{}", stats["reply"]);
    assert_eq!(stats["reply"]["switches"], 2, "{}", stats["reply"]);
    assert_eq!(stats["reply"]["link_downs"], 1, "{}", stats["reply"]);
}
