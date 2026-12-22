use super::*;
use protocol::{CAP_PTS_OFFSET, ClientVersion, FrameInfo, LinkHello, LinkKind, fragment};

/// SWIRL-174: phones send no `pts_offset` (no B-frames in v1, §4.4). A
/// phone that flags one anyway has it dropped where its session releases
/// frames, so a plugin with `CAP_PTS_OFFSET` still gets 0.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_phone_pts_offset_never_reaches_a_plugin() {
    let mock = MockServer::start().await;
    let id = session_id(174);
    let key_phone = secret(174);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let pid = plugin_id(174);
    let psecret = secret(175);
    let file = dev_sessions("plugin-phone-offset-sessions", pid, &psecret, &["out-1"]);
    let ingest = TestIngest::start("plugin-phone-offset", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let mut client = Client::new(
        ingest.plugin_addr.unwrap(),
        pid,
        &psecret,
        Role::PluginClient,
    )
    .await;
    let mut s = set(1, &[(0, "out-1")]);
    s.caps = CAP_PTS_OFFSET;
    client.apply(&s).await;

    // A hand-made phone: every video frame flags a 66.7 ms offset.
    let sealer = SessionKeys::derive(&key_phone, id.get(), Role::Phone).sealer;
    let socket = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let send = |body: Body<'_>| {
        let packet = Packet {
            link_id: 0,
            session_id: id.get(),
            tx_counter: 0,
            body,
        };
        let mut buf = vec![0u8; MAX_DATAGRAM];
        let n = sealer.seal(&packet, &mut buf).unwrap().len;
        buf.truncate(n);
        buf
    };
    let hello = LinkHello {
        link_kind: LinkKind::Wifi,
        client_version: ClientVersion {
            major: 0,
            minor: 1,
            patch: 0,
        },
        send_ts: 0,
        first_seq: 0,
    };
    socket
        .send_to(&send(Body::LinkHello(hello)), ingest.addr)
        .await
        .unwrap();
    let start = Instant::now();
    let mut seq = 0;
    let frames: Vec<_> = fixture_frames()
        .into_iter()
        .take_while(|f| f.ts_us < 1_500_000)
        .collect();
    for (n, f) in frames.iter().enumerate() {
        tokio::time::sleep_until((start + Duration::from_micros(f.ts_us)).into()).await;
        let video = matches!(f.frame_type, FrameType::VideoKey | FrameType::VideoDelta);
        let info = FrameInfo {
            feed_id: 0,
            frame_seq: n as u32,
            capture_ts: 10_000_000 + f.ts_us,
            frame_type: f.frame_type,
            priority: 2,
            pts_offset: if video { 66_667 } else { 0 },
        };
        for p in fragment(info, &f.data, &mut seq).unwrap() {
            socket
                .send_to(&send(Body::Data(p)), ingest.addr)
                .await
                .unwrap();
        }
    }
    let got = client
        .pump_until(Instant::now() + Duration::from_secs(5), |seen| {
            seen.frames
                .iter()
                .filter(|(_, f)| f.frame_type == FrameType::VideoDelta)
                .count()
                >= 10
        })
        .await;
    assert!(got, "video reached the plugin: {:?}", ingest.snap());
    assert!(
        client.seen.frames.iter().all(|(_, f)| f.pts_offset == 0),
        "no phone offset passed on"
    );
    ingest.stop().await;
}
