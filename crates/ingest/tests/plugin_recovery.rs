//! SWIRL-172 end to end with the real plugin client (`crates/feed-client`):
//! an ingest restart. The restarted ingest refuses the dev plugin session
//! it already served (it would reuse server → plugin nonces), so the old
//! session gets no answer and the client reports `Lost`; a fresh entry in
//! the same dev file is picked up without a restart and frames flow again
//! on a new client. A short silence on the plugin link keeps the session.

mod common;

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::*;
use feed_client::{
    Callbacks, Client, ClientConfig, Connection, Frame, FrameTiming, FrameType, OutputKey,
    SlotState, Subscription,
};
use ingest::fake_phone::{self, FakePhoneConfig, SessionRequest};
use ingest::session::SessionId;
use secrecy::SecretString;
use time::OffsetDateTime;
use tokio::net::UdpSocket;
use tokio::task::JoinHandle;
use wiremock::MockServer;
use zeroize::Zeroizing;

fn plugin_id(n: u64) -> SessionId {
    SessionId::new(0x5726_0000_0000_1720 | n).unwrap()
}

/// Writes the dev sessions file (mode 600) with one entry, the way
/// `plugin-test-stack.sh session` does: a temp file renamed over it.
fn write_dev_session(path: &Path, id: SessionId, secret: &[u8; 32]) {
    let json = serde_json::json!([{
        "session_id": id.to_string(),
        "secret": URL_SAFE_NO_PAD.encode(secret),
        "output_keys": ["out-1"],
        "created_at": created_now(),
    }]);
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, json.to_string()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    std::fs::rename(&tmp, path).unwrap();
}

fn out_1() -> Vec<Subscription> {
    vec![Subscription {
        slot: 0,
        key: OutputKey::new("out-1").unwrap(),
    }]
}

#[derive(Default)]
struct Log {
    /// `(when, state)`
    connection: Vec<(Instant, Connection)>,
    states: Vec<(Instant, SlotState)>,
    /// `(when, type)` of slot 0.
    frames: Vec<(Instant, FrameType)>,
}

impl Log {
    fn lost(&self) -> Option<Instant> {
        self.connection
            .iter()
            .find(|(_, c)| *c == Connection::Lost)
            .map(|(t, _)| *t)
    }

    fn frames_after(&self, t: Instant) -> usize {
        self.frames.iter().filter(|(at, _)| *at > t).count()
    }
}

struct Record(Arc<Mutex<Log>>);

impl Callbacks for Record {
    fn on_connection(&mut self, c: Connection) {
        self.0.lock().unwrap().connection.push((Instant::now(), c));
    }
    fn on_feed_state(&mut self, _slot: u8, state: SlotState) {
        self.0.lock().unwrap().states.push((Instant::now(), state));
    }
    fn on_frame(&mut self, f: &Frame, _timing: &FrameTiming) {
        if f.feed_id == 0 {
            self.0
                .lock()
                .unwrap()
                .frames
                .push((Instant::now(), f.frame_type));
        }
    }
}

fn start_client(to: SocketAddr, id: SessionId, secret: [u8; 32]) -> (Client, Arc<Mutex<Log>>) {
    let log = Arc::new(Mutex::new(Log::default()));
    let mut config = ClientConfig::new(id.get(), Zeroizing::new(secret), to);
    config.bind = Some("127.0.0.1:0".parse().unwrap());
    let client = Client::start(config, Box::new(Record(log.clone()))).unwrap();
    client.set_subscriptions(out_1()).unwrap();
    (client, log)
}

/// The fixture `loops` times (5 s each), in real time.
fn phone(to: SocketAddr, id: SessionId, key: [u8; 32], loops: usize) -> FakePhoneConfig {
    let frames = fake_phone::repeat_av(&fixture_frames(), 30.0, loops);
    let mut c = phone_config(to, id, key, frames);
    c.speed = 1.0;
    c
}

fn dev_file(name: &str) -> PathBuf {
    test_dir(name).join("plugin-sessions.json")
}

/// Recovery: ingest restart → old session refused and lost →
/// a fresh dev entry, no ingest restart → frames again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_recovers_from_an_ingest_restart_with_a_fresh_session() {
    let mock = MockServer::start().await;
    let file = dev_file("plugin-recovery-restart-sessions");
    let (p1, s1) = (plugin_id(1), secret(0x71));
    write_dev_session(&file, p1, &s1);

    // Instance 1 has been up for an hour; the dev entry and the phone's
    // session A are newer.
    let f = file.clone();
    let ingest1 = TestIngest::start("plugin-recovery-restart-1", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(f);
    })
    .await;
    let (addr, plugin_addr) = (ingest1.addr, ingest1.plugin_addr.unwrap());
    let api = MockRestApi::mount(&mock, addr).await;
    let (a, key_a) = api.insert(OffsetDateTime::now_utc());
    // The phone switches after about 10 s of silence (SWIRL-496): stream
    // long enough for the new session.
    let mut config = phone(addr, a, key_a, 5);
    config.recovery = Some(SessionRequest {
        base_url: mock.uri(),
        access_token: SecretString::from(ACCESS_TOKEN),
        stream_key: SecretString::from(STREAM_KEY),
        to_override: None,
        latency_ms: None,
        stream_id: None,
    });
    let phone = tokio::spawn(fake_phone::run(config));

    let (client1, log1) = start_client(plugin_addr, p1, s1);
    let l = log1.clone();
    assert!(
        wait_for(Duration::from_secs(10), || l.lock().unwrap().frames.len()
            > 60)
        .await,
        "frames on instance 1"
    );
    assert_eq!(
        ingest1.snap().plugin_sessions_before_start,
        0,
        "the entry is newer than instance 1"
    );

    // The restart: instance 1 goes, instance 2 starts on the same ports
    // with the same dev file.
    let killed = Instant::now();
    let st1 = ingest1.stop().await;
    let f = file.clone();
    let ingest2 = TestIngest::start("plugin-recovery-restart-2", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.listen = addr;
        c.plugin_listen = Some(plugin_addr);
        c.plugin_dev_sessions = Some(f);
        c.process_start = None;
    })
    .await;
    let restarted = killed.elapsed();
    // Anything instance 1 said while stopping is in by now.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let heard_before = client1.stats().downlink.datagrams_in;

    // The old session: refused at instance 2's start (it was created
    // before), never derived, no answer at all.
    let l = log1.clone();
    assert!(
        wait_for(Duration::from_secs(8), || l
            .lock()
            .unwrap()
            .lost()
            .is_some())
        .await,
        "the old client reports Lost"
    );
    let lost_at = log1.lock().unwrap().lost().unwrap();
    let lost_after = lost_at.duration_since(killed);
    let c1 = client1.stats();
    assert_eq!(
        c1.downlink.datagrams_in, heard_before,
        "instance 2 sent nothing on the old session (no nonce reuse)"
    );
    assert_eq!(c1.connection, Connection::Lost);
    assert!(c1.downlink.fast_probes >= 3, "{:?}", c1.downlink);
    let hub2 = ingest2.plugin.clone().unwrap();
    assert!(hub2.conn_stats(p1).is_none(), "no keys for the old session");
    let snap = ingest2.snap();
    assert_eq!(snap.plugin_sessions_before_start, 1, "{snap:?}");
    assert!(snap.plugin_unknown_session > 0, "{snap:?}");
    assert_eq!(snap.plugin_sessions_added, 0);

    // What the shim does: look for new credentials. A fresh session in the
    // same file; instance 2 keeps running. Then stop the lost client and
    // start one on the new session.
    let (p2, s2) = (plugin_id(2), secret(0x72));
    write_dev_session(&file, p2, &s2);
    let lost_stats = client1.stop();
    eprintln!("lost client stats {lost_stats:?}");
    let (client2, log2) = start_client(plugin_addr, p2, s2);
    let l = log2.clone();
    assert!(
        wait_for(Duration::from_secs(13), || l.lock().unwrap().frames.len()
            > 30)
        .await,
        "frames on the new session"
    );
    let first_frame = log2.lock().unwrap().frames[0];
    let frames_after = first_frame.0.duration_since(killed);
    eprintln!(
        "restart: instance 2 up {} ms after the kill; old client Lost {} ms after the kill; \
         first frame on the new plugin session {} ms after the kill",
        restarted.as_millis(),
        lost_after.as_millis(),
        frames_after.as_millis()
    );
    {
        let l = log2.lock().unwrap();
        assert_eq!(l.connection[0].1, Connection::Connected);
        assert!(l.lost().is_none());
        assert_eq!(l.states.last().map(|s| s.1), Some(SlotState::Live));
        let first_video = l
            .frames
            .iter()
            .find(|(_, t)| *t != FrameType::Audio && *t != FrameType::AudioConfig)
            .map(|(_, t)| *t);
        assert!(
            matches!(
                first_video,
                Some(FrameType::VideoConfig | FrameType::VideoKey)
            ),
            "the new slot starts at a keyframe: {first_video:?}"
        );
    }
    // The ingest picked the entry up by itself, once.
    let snap = ingest2.snap();
    assert_eq!(snap.plugin_sessions_added, 1, "{snap:?}");
    assert!(snap.plugin_dev_rereads >= 1, "{snap:?}");
    assert!(hub2.conn_stats(p2).is_some());
    // Lost: 5 s after the last media (plus the stop); frames once the
    // phone has switched (about 10 s after the kill).
    assert!(
        lost_after > Duration::from_millis(4500) && lost_after < Duration::from_secs(7),
        "{lost_after:?}"
    );
    assert!(frames_after < Duration::from_secs(13), "{frames_after:?}");

    client2.stop();
    let report = phone.await.unwrap().expect("fake phone runs");
    let st2 = ingest2.stop().await;
    assert_eq!(
        report.sessions.len(),
        2,
        "the phone recovered too: {report:?}"
    );
    assert!(st1.plugin_datagrams_in > 0);
    assert_eq!(st2.plugin_sessions_before_start, 1);
}

/// Drops everything both ways while `blackout` is set. The client sends to
/// [`Self::addr`]; the relay forwards to the ingest from its own port.
struct Relay {
    addr: SocketAddr,
    blackout: Arc<AtomicBool>,
    task: JoinHandle<()>,
}

impl Relay {
    async fn start(upstream: SocketAddr) -> Self {
        let front = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let back = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let addr = front.local_addr().unwrap();
        let blackout = Arc::new(AtomicBool::new(false));
        let off = blackout.clone();
        let task = tokio::spawn(async move {
            let mut client: Option<SocketAddr> = None;
            let (mut up, mut down) = (vec![0u8; 2048], vec![0u8; 2048]);
            loop {
                tokio::select! {
                    r = front.recv_from(&mut up) => {
                        let Ok((n, src)) = r else { continue };
                        client = Some(src);
                        if !off.load(Ordering::Relaxed) {
                            let _ = back.send_to(&up[..n], upstream).await;
                        }
                    }
                    r = back.recv_from(&mut down) => {
                        let Ok((n, _)) = r else { continue };
                        if let Some(c) = client
                            && !off.load(Ordering::Relaxed)
                        {
                            let _ = front.send_to(&down[..n], c).await;
                        }
                    }
                }
            }
        });
        Self {
            addr,
            blackout,
            task,
        }
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// A silence below the lost timeout (3 s) while media flows: fast probes,
/// no `Lost`, the same session afterwards and media again.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_short_silence_keeps_the_plugin_session() {
    let mock = MockServer::start().await;
    let id = session_id(0x0172_0001);
    let key_phone = secret(0x73);
    mock_session(&mock, id, &key_phone, in_a_day()).await;
    let file = dev_file("plugin-recovery-short-sessions");
    let (p, s) = (plugin_id(3), secret(0x74));
    write_dev_session(&file, p, &s);
    let ingest = TestIngest::start("plugin-recovery-short", &mock, |c| {
        c.trace_dir = None;
        c.record = false;
        c.plugin_dev_sessions = Some(file);
    })
    .await;
    let relay = Relay::start(ingest.plugin_addr.unwrap()).await;
    let (client, log) = start_client(relay.addr, p, s);
    let phone = tokio::spawn(fake_phone::run(phone(ingest.addr, id, key_phone, 3)));
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(10), || l.lock().unwrap().frames.len()
            > 60)
        .await,
        "frames before the silence"
    );

    relay.blackout.store(true, Ordering::Relaxed);
    tokio::time::sleep(Duration::from_secs(3)).await;
    let during = client.stats().downlink;
    relay.blackout.store(false, Ordering::Relaxed);
    let back = Instant::now();
    let l = log.clone();
    assert!(
        wait_for(Duration::from_secs(5), || l
            .lock()
            .unwrap()
            .frames_after(back)
            > 30)
        .await,
        "media again after the silence"
    );
    let cs = client.stop();
    phone.await.unwrap().expect("fake phone runs");
    let snap = ingest.stop().await;

    let l = log.lock().unwrap();
    assert_eq!(
        l.connection.iter().map(|c| c.1).collect::<Vec<_>>(),
        [Connection::Connected],
        "no Lost"
    );
    assert!(
        during.fast_probes >= 1,
        "probed during the silence: {during:?}"
    );
    assert_eq!(cs.downlink.losses, 0);
    assert_eq!(snap.plugin_sessions_added, 0, "no new session: {snap:?}");
    assert_eq!(snap.plugin_sessions_before_start, 0);
    eprintln!(
        "short silence: {} fast probes, client {:?}",
        cs.downlink.fast_probes, cs.downlink
    );
}
