use super::*;

#[test]
fn frame_trace_dir_applies_to_new_senders_only_when_set() {
    set_frame_trace_dir(None);
    assert!(frame_trace_for_new_sender().is_none());
    let dir = std::env::temp_dir().join(format!("swl-ffi-trace-{}", std::process::id()));
    set_frame_trace_dir(Some(dir.clone()));
    let tc = frame_trace_for_new_sender().unwrap();
    assert_eq!(tc.dir, dir);
    let silent = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let mut config = SenderConfig::new(
        2,
        Zeroizing::new([1; SESSION_SECRET_LEN]),
        silent.local_addr().unwrap(),
    );
    config.frame_trace = Some(tc);
    let sender = Sender::start(config, Box::new(sender::NoCallbacks)).unwrap();
    let path = sender.frame_trace_path().unwrap().to_path_buf();
    assert!(path.starts_with(&dir));
    log_frame_trace(&sender);
    sender.stop();
    assert!(
        std::fs::read_to_string(&path)
            .unwrap()
            .contains("swl-sender-frames")
    );
    set_frame_trace_dir(None);
    assert!(frame_trace_dir().is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

/// The handle lifecycle the exports use, with a real sender (no JVM).
#[test]
fn sender_handle_lifecycle() {
    let silent = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let config = SenderConfig::new(
        1,
        Zeroizing::new([1; SESSION_SECRET_LEN]),
        silent.local_addr().unwrap(),
    );
    let sender = Sender::start(config, Box::new(sender::NoCallbacks)).unwrap();
    let h = SENDERS.insert(Arc::new(SenderEntry {
        sender,
        nets: LinkNets::default(),
    }));
    assert!(h > 0);
    let s = SENDERS.get(h).unwrap();
    assert!(s.sender.is_running());
    assert_eq!(
        s.sender.send_frame(FrameType::Audio, 1, &[1]).unwrap(),
        sender::Outcome::DroppedNotConnected
    );
    drop(s);
    let removed = SENDERS.remove(h).unwrap();
    let st = removed.sender.stop();
    assert_eq!(st.state, State::Stopped);
    assert!(SENDERS.get(h).is_none());
    assert!(SENDERS.remove(h).is_none());
}

/// The link calls behind the exports, with a real sender (no JVM):
/// add, a duplicate id keeps the first binding, rebind stores the new
/// handle, the last link stays.
#[test]
fn link_calls_on_a_running_sender() {
    let silent = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let config = SenderConfig::new(
        2,
        Zeroizing::new([2; SESSION_SECRET_LEN]),
        silent.local_addr().unwrap(),
    );
    let nets = LinkNets::default();
    nets.insert(0, 0);
    let entry = SenderEntry {
        sender: Sender::start(config, Box::new(sender::NoCallbacks)).unwrap(),
        nets,
    };
    let other = Some(silent.local_addr().unwrap());
    assert_eq!(
        add_link(
            &entry,
            1,
            LinkKind::Cellular,
            11,
            other,
            links::bind_to_network
        ),
        links::ADD_OK
    );
    assert_eq!(entry.nets.get(1), Some(11));
    assert_eq!(
        add_link(
            &entry,
            1,
            LinkKind::Cellular,
            12,
            None,
            links::bind_to_network
        ),
        links::ADD_EXISTS
    );
    assert_eq!(entry.nets.get(1), Some(11), "binding kept");
    let mut ids = entry.sender.link_ids();
    ids.sort_unstable();
    assert_eq!(ids, vec![0, 1]);
    assert!(rebind_link(&entry, 1, 13));
    assert_eq!(entry.nets.get(1), Some(13));
    assert!(!rebind_link(&entry, 5, 13), "unknown link");
    assert!(remove_link(&entry, 1));
    assert_eq!(entry.nets.get(1), None);
    assert!(!remove_link(&entry, 0), "the last link stays");
    assert_eq!(entry.nets.get(0), Some(0));
    let _ = entry.sender.stop();
    assert_eq!(
        add_link(&entry, 2, LinkKind::Wifi, 0, None, links::bind_to_network),
        links::ADD_STOPPED
    );
    assert_eq!(entry.nets.get(2), None);
}

/// `nativeSetLinkShares` behind the export: validated shares reach a
/// running sender (true), also before the link exists; a stopped sender
/// says false.
#[test]
fn link_shares_on_a_running_sender() {
    let silent = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let config = SenderConfig::new(
        5,
        Zeroizing::new([5; SESSION_SECRET_LEN]),
        silent.local_addr().unwrap(),
    );
    let nets = LinkNets::default();
    nets.insert(0, 0);
    let entry = SenderEntry {
        sender: Sender::start(config, Box::new(sender::NoCallbacks)).unwrap(),
        nets,
    };
    let pairs = links::link_shares(&[0, 1], &[90, 10]).unwrap();
    assert!(set_link_shares(&entry, &pairs), "link 1 does not exist yet");
    assert!(set_link_shares(&entry, &[]), "back to the automatic split");
    assert_eq!(links::link_shares(&[0, 1], &[90]), None);
    let _ = entry.sender.stop();
    assert!(!set_link_shares(&entry, &pairs));
}

/// A bind that fails for network 99 only (a network that is gone).
fn fail_on_99(net: u64, _s: &std::net::UdpSocket) -> std::io::Result<()> {
    if net == 99 {
        Err(std::io::Error::other("network gone"))
    } else if net == 98 {
        // EPERM, as android_setsocknetwork returns under a VPN without bypass.
        Err(std::io::Error::from_raw_os_error(1))
    } else if net == 97 {
        // EACCES: permission denied too, but not the VPN's EPERM.
        Err(std::io::Error::from_raw_os_error(13))
    } else {
        Ok(())
    }
}

static WARNINGS: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn record_warning(msg: &str) {
    WARNINGS.lock().unwrap().push(msg.to_owned());
}

/// The first link cannot bind to its network: the sender starts anyway,
/// unbound (handle 0), with one warning that names no address.
#[test]
fn first_link_bind_failure_starts_unbound() {
    let silent = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let mut config = SenderConfig::new(
        3,
        Zeroizing::new([3; SESSION_SECRET_LEN]),
        silent.local_addr().unwrap(),
    );
    let nets = LinkNets::default();
    let binding = nets.insert(0, 99);
    config.link_kind = LinkKind::Cellular;
    config.socket_setup = Some(links::first_link_setup(binding, fail_on_99, record_warning));
    let sender = Sender::start(config, Box::new(sender::NoCallbacks))
        .expect("starts unbound instead of failing");
    assert!(sender.is_running());
    assert_eq!(nets.get(0), Some(0), "unbound now");
    let w = WARNINGS.lock().unwrap().clone();
    assert_eq!(w.len(), 1, "{w:?}");
    assert!(w[0].contains("unbound"), "{w:?}");
    assert!(!w[0].contains("127.0.0.1"), "{w:?}");
    let _ = sender.stop();
}

/// Waits until `f` holds for the sender's published link stats.
fn wait_links(sender: &Sender, f: impl Fn(&[LinkStats]) -> bool) -> bool {
    let end = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while std::time::Instant::now() < end {
        if f(&sender.link_stats()) {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    false
}

/// A later link whose socket cannot be set up fails alone (result code,
/// no binding left), can be added again, and a failed rebind keeps its
/// old socket; link 0 is never touched.
#[test]
fn a_failing_link_never_touches_the_running_links() {
    let silent = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let mut config = SenderConfig::new(
        4,
        Zeroizing::new([4; SESSION_SECRET_LEN]),
        silent.local_addr().unwrap(),
    );
    config.stats_interval = std::time::Duration::from_millis(20);
    let nets = LinkNets::default();
    nets.insert(0, 0);
    let entry = SenderEntry {
        sender: Sender::start(config, Box::new(sender::NoCallbacks)).unwrap(),
        nets,
    };
    assert_eq!(
        add_link(&entry, 1, LinkKind::Cellular, 99, None, fail_on_99),
        links::ADD_SOCKET
    );
    assert_eq!(entry.sender.link_ids(), vec![0]);
    assert_eq!(entry.nets.get(1), None);
    assert_eq!(entry.nets.get(0), Some(0));
    // A VPN without bypass refuses the bind with EPERM: its own code.
    assert_eq!(
        add_link(&entry, 1, LinkKind::Cellular, 98, None, fail_on_99),
        links::ADD_VPN_BLOCKED
    );
    assert_eq!(entry.sender.link_ids(), vec![0]);
    assert_eq!(entry.nets.get(1), None);
    assert_eq!(
        add_link(&entry, 1, LinkKind::Cellular, 97, None, fail_on_99),
        links::ADD_SOCKET
    );

    // The network changed: the link is added again and works.
    assert_eq!(
        add_link(&entry, 1, LinkKind::Cellular, 11, None, fail_on_99),
        links::ADD_OK
    );
    assert!(wait_links(&entry.sender, |l| l.len() == 2));

    // Rebind to a network that is gone: the link keeps its old socket.
    assert!(rebind_link(&entry, 1, 99));
    std::thread::sleep(std::time::Duration::from_millis(100));
    let mut ids = entry.sender.link_ids();
    ids.sort_unstable();
    assert_eq!(ids, vec![0, 1]);
    assert!(wait_links(&entry.sender, |l| {
        l.len() == 2 && l.iter().all(|s| s.rebinds == 0)
    }));
    // A working network rebinds it.
    assert!(rebind_link(&entry, 1, 12));
    assert!(wait_links(&entry.sender, |l| {
        l.iter().any(|s| s.link_id == 1 && s.rebinds == 1)
            && l.iter().any(|s| s.link_id == 0 && s.rebinds == 0)
    }));
    let _ = entry.sender.stop();
}
