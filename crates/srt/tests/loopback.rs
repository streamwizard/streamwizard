//! Caller and listener over localhost through the real libsrt.

use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use srt::{
    AcceptFilter, ConnectRequest, ErrorKind, Options, RejectCode, SecretString, SocketState,
    SrtListener, SrtReceiver, SrtSocket,
};

fn listener_opts() -> Options {
    Options {
        latency: Some(Duration::from_millis(120)),
        payload_size: Some(1316),
        ..Options::default()
    }
}

const WAIT: Duration = Duration::from_millis(200);

fn caller_opts(stream_id: &str) -> Options {
    Options {
        latency: Some(Duration::from_millis(120)),
        stream_id: Some(stream_id.to_owned()),
        connect_timeout: Some(Duration::from_secs(2)),
        recv_timeout: Some(Duration::from_secs(2)),
        ..Options::default()
    }
}

fn local(l: &SrtListener) -> SocketAddr {
    let a = l.local_addr().unwrap();
    SocketAddr::new("127.0.0.1".parse().unwrap(), a.port())
}

#[test]
fn caller_and_listener_exchange_messages_with_stream_id() {
    let l = SrtListener::bind("127.0.0.1:0".parse().unwrap(), &listener_opts(), 4, None).unwrap();
    let addr = local(&l);
    assert_ne!(addr.port(), 0);

    let caller = thread::spawn(move || {
        let s = SrtSocket::connect(addr, &caller_opts("#!::r=out-key,m=request")).unwrap();
        assert_eq!(s.state(), SocketState::Connected);
        // Data sent by the listener before the caller's side of the
        // handshake completes can be lost; the caller speaks first.
        s.send(b"ready").unwrap();
        let mut buf = [0u8; 1500];
        let mut got = Vec::new();
        for _ in 0..3 {
            let n = s.recv(&mut buf).unwrap();
            got.push(buf[..n].to_vec());
        }
        (s, got)
    });

    let start = Instant::now();
    let (conn, peer) = loop {
        if let Some(c) = l.accept_timeout(WAIT).unwrap() {
            break c;
        }
        assert!(start.elapsed() < Duration::from_secs(5), "no caller");
    };
    assert_eq!(conn.stream_id().unwrap(), "#!::r=out-key,m=request");
    let peer = peer.expect("peer address");
    assert_eq!(peer.ip().to_string(), "127.0.0.1");
    assert_eq!(conn.peer_addr().unwrap(), peer);
    assert_eq!(conn.latency().unwrap(), Duration::from_millis(120));

    conn.set_recv_timeout(Duration::from_secs(2)).unwrap();
    let mut buf = [0u8; 1500];
    let n = conn.recv(&mut buf).unwrap();
    assert_eq!(&buf[..n], b"ready");
    let msgs: [&[u8]; 3] = [&[0x47; 1316], b"hello", &[1, 2, 3]];
    for m in msgs {
        assert_eq!(conn.send(m).unwrap(), m.len());
    }
    let (caller, got) = caller.join().unwrap();
    assert_eq!(got, msgs.map(|m| m.to_vec()));
    let st = conn.stats(false).unwrap();
    assert!(
        st.pkt_sent_total >= 3 && st.byte_sent_total >= 1316,
        "{st:?}"
    );
    // The window counters and send buffer figures come through too.
    assert!(
        st.pkt_sent >= 3 && st.pkt_snd_buf >= 0 && st.byte_avail_snd_buf > 0,
        "{st:?}"
    );
    drop(caller);

    // After the caller closes, the connection reports it.
    let start = Instant::now();
    loop {
        match conn.recv(&mut buf) {
            Err(e) if e.kind() == ErrorKind::Disconnected => break,
            Err(e) if e.kind() == ErrorKind::Timeout => {}
            other => panic!("expected a disconnect, got {other:?}"),
        }
        assert!(start.elapsed() < Duration::from_secs(10));
    }
    // Too large for one live message.
    assert!(conn.send(&[0u8; 2000]).is_err());
}

#[test]
fn accept_times_out_without_callers() {
    let l = SrtListener::bind("127.0.0.1:0".parse().unwrap(), &listener_opts(), 4, None).unwrap();
    let start = Instant::now();
    assert!(l.accept_timeout(WAIT).unwrap().is_none());
    let took = start.elapsed();
    assert!(
        took >= Duration::from_millis(150) && took < Duration::from_secs(2),
        "{took:?}"
    );
}

/// Callers that close right after their handshake can be gone before
/// `srt_accept` takes them: the accepting thread never blocks on that
/// (SWIRL-87: it made the listener's thread hang until the next caller).
#[test]
fn callers_gone_before_accept_never_block_it() {
    let l = SrtListener::bind("127.0.0.1:0".parse().unwrap(), &listener_opts(), 16, None).unwrap();
    let addr = local(&l);
    for i in 0..8 {
        drop(SrtSocket::connect(addr, &caller_opts(&format!("gone-{i}"))).unwrap());
    }
    thread::sleep(Duration::from_millis(300));
    let start = Instant::now();
    let (tx, rx) = std::sync::mpsc::channel();
    let t = thread::spawn(move || {
        let mut accepted = Vec::new();
        while start.elapsed() < Duration::from_secs(2) {
            if let Some((s, _)) = l.accept_timeout(WAIT).unwrap() {
                accepted.push(s);
            }
        }
        tx.send(()).unwrap();
        accepted.len()
    });
    rx.recv_timeout(Duration::from_secs(5))
        .expect("accept_timeout returns although callers vanished");
    let n = t.join().unwrap();
    assert!(n <= 8, "{n}");
    // An accepted socket blocks in recv again (up to its timeout).
    let l = SrtListener::bind("127.0.0.1:0".parse().unwrap(), &listener_opts(), 4, None).unwrap();
    let addr = local(&l);
    let caller = SrtSocket::connect(addr, &caller_opts("stay")).unwrap();
    let (conn, _) = l.accept().unwrap();
    conn.set_recv_timeout(Duration::from_millis(300)).unwrap();
    let t = Instant::now();
    let e = conn.recv(&mut [0u8; 1500]).unwrap_err();
    assert_eq!(e.kind(), ErrorKind::Timeout);
    assert!(
        t.elapsed() >= Duration::from_millis(250),
        "{:?}",
        t.elapsed()
    );
    drop(caller);
}

#[test]
fn filter_rejects_in_the_handshake() {
    let seen = Arc::new(AtomicUsize::new(0));
    let seen2 = seen.clone();
    let filter: AcceptFilter = Arc::new(move |r: &ConnectRequest<'_>| {
        seen2.fetch_add(1, Ordering::Relaxed);
        assert!(r.peer.is_some());
        match r.stream_id {
            "good" => Ok(None),
            "" => Err(RejectCode::BAD_REQUEST),
            _ => Err(RejectCode::NOT_FOUND),
        }
    });
    let l = SrtListener::bind(
        "127.0.0.1:0".parse().unwrap(),
        &listener_opts(),
        4,
        Some(filter),
    )
    .unwrap();
    let addr = local(&l);

    let e = SrtSocket::connect(addr, &caller_opts("wrong-key")).unwrap_err();
    assert_eq!(e.kind(), ErrorKind::Rejected, "{e}");
    assert_eq!(e.reject_reason(), Some(RejectCode::NOT_FOUND.0));
    let mut no_id = caller_opts("");
    no_id.stream_id = None;
    let e = SrtSocket::connect(addr, &no_id).unwrap_err();
    assert_eq!(e.reject_reason(), Some(RejectCode::BAD_REQUEST.0));
    // Rejected callers never reach accept.
    assert!(l.accept_timeout(WAIT).unwrap().is_none());

    let good = thread::spawn(move || SrtSocket::connect(addr, &caller_opts("good")));
    let (conn, _) = l.accept_timeout(Duration::from_secs(5)).unwrap().unwrap();
    assert_eq!(conn.stream_id().unwrap(), "good");
    let caller = good.join().unwrap().unwrap();
    assert_eq!(caller.state(), SocketState::Connected);
    assert_eq!(seen.load(Ordering::Relaxed), 3);
    drop(l);
}

#[test]
fn connect_without_listener_fails() {
    // A port nothing listens on: the caller gives up after its timeout.
    let probe = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let addr = probe.local_addr().unwrap();
    drop(probe);
    let mut o = caller_opts("x");
    o.connect_timeout = Some(Duration::from_millis(300));
    let e = SrtSocket::connect(addr, &o).unwrap_err();
    assert!(
        matches!(e.kind(), ErrorKind::NoServer | ErrorKind::Rejected),
        "{e}"
    );
}

/// The SRT input's options (SWIRL-87): accepted sockets inherit them and
/// libsrt reports them back; `bstats` counts what the caller sent.
#[test]
fn accepted_sockets_inherit_live_settings_and_report_bstats() {
    // A plain listener has libsrt's live defaults.
    let l = SrtListener::bind("127.0.0.1:0".parse().unwrap(), &listener_opts(), 4, None).unwrap();
    let s = l.settings().unwrap();
    assert!(s.tsbpd && s.too_late_drop && s.nak_report, "{s:?}");
    assert_eq!(s.loss_max_ttl, 0);
    assert_eq!(s.peer_idle_timeout, Duration::from_secs(5));
    assert_eq!(s.payload_size, 1316);
    drop(l);

    let opts = Options {
        latency: Some(Duration::from_millis(250)),
        payload_size: Some(1316),
        loss_max_ttl: Some(40),
        too_late_drop: Some(true),
        peer_idle_timeout: Some(Duration::from_millis(3000)),
        udp_receive_buffer: Some(4 << 20),
        ..Options::default()
    };
    let too_big = Options {
        udp_receive_buffer: Some(usize::MAX),
        ..opts.clone()
    };
    assert!(SrtListener::bind("127.0.0.1:0".parse().unwrap(), &too_big, 4, None).is_err());
    let l = SrtListener::bind("127.0.0.1:0".parse().unwrap(), &opts, 4, None).unwrap();
    let addr = local(&l);
    let caller = thread::spawn(move || {
        let s = SrtSocket::connect(addr, &caller_opts("k")).unwrap();
        for i in 0..20u8 {
            s.send(&[i; 1316]).unwrap();
        }
        thread::sleep(Duration::from_millis(800));
        s
    });
    let start = Instant::now();
    let (conn, _) = loop {
        if let Some(c) = l.accept_timeout(WAIT).unwrap() {
            break c;
        }
        assert!(start.elapsed() < Duration::from_secs(5), "no caller");
    };
    let s = conn.settings().unwrap();
    assert!(s.tsbpd && s.too_late_drop && s.nak_report, "{s:?}");
    assert_eq!(s.payload_size, 1316);
    assert_eq!(s.loss_max_ttl, 40);
    assert_eq!(s.peer_idle_timeout, Duration::from_millis(3000));
    // Negotiated: the larger of both sides (the caller asks for 120 ms).
    assert_eq!(s.receive_latency, Duration::from_millis(250));
    assert!(s.receive_buffer_bytes > 0);

    conn.set_recv_timeout(Duration::from_secs(2)).unwrap();
    let mut buf = [0u8; 1500];
    for i in 0..20u8 {
        let n = conn.recv(&mut buf).unwrap();
        assert_eq!(&buf[..n], &[i; 1316][..]);
    }
    let st = conn.bstats(true).unwrap();
    assert!(st.pkt_recv >= 20 && st.byte_recv >= 20 * 1316, "{st:?}");
    assert!(st.byte_recv_total >= 20 * 1316, "{st:?}");
    assert_eq!((st.pkt_rcv_loss, st.pkt_rcv_drop), (0, 0), "{st:?}");
    // Cleared: the next window starts at zero, totals stay.
    let st = conn.bstats(true).unwrap();
    assert_eq!(st.pkt_recv, 0, "{st:?}");
    assert!(st.byte_recv_total >= 20 * 1316, "{st:?}");
    drop(caller.join().unwrap());
}

#[test]
fn received_messages_carry_their_srctime() {
    let opts = Options {
        latency: Some(Duration::from_millis(200)),
        payload_size: Some(1316),
        ..Options::default()
    };
    let l = SrtListener::bind("127.0.0.1:0".parse().unwrap(), &opts, 4, None).unwrap();
    let addr = local(&l);
    let caller = thread::spawn(move || {
        let s = SrtSocket::connect(addr, &caller_opts("k")).unwrap();
        let mut sent = Vec::new();
        for i in 0..10u8 {
            sent.push(srt::time_now());
            s.send(&[i; 1316]).unwrap();
            thread::sleep(Duration::from_millis(30));
        }
        thread::sleep(Duration::from_millis(800));
        (s, sent)
    });
    let start = Instant::now();
    let (conn, _) = loop {
        if let Some(c) = l.accept_timeout(WAIT).unwrap() {
            break c;
        }
        assert!(start.elapsed() < Duration::from_secs(5), "no caller");
    };
    let latency_us = conn.latency().unwrap().as_micros() as i64;
    assert_eq!(latency_us, 200_000);
    conn.set_recv_timeout(Duration::from_secs(2)).unwrap();
    let mut buf = [0u8; 1500];
    let mut got = Vec::new();
    let mut seqs = Vec::new();
    for i in 0..10u8 {
        let r = conn.recv_with_time(&mut buf).unwrap();
        let now = srt::time_now();
        assert_eq!(&buf[..r.len], &[i; 1316][..]);
        got.push((r.srctime_us, now));
        seqs.push(r.pktseq);
    }
    let (_s, sent) = caller.join().unwrap();
    for (i, ((src, now), sent)) in got.iter().zip(&sent).enumerate() {
        // Delivered at its play time: srctime is (about) now on the
        // receiver's clock, never far in the future.
        assert!(
            (now - src).abs() < 50_000,
            "message {i}: srctime {src}, received at {now}"
        );
        // srctime − latency is the sender's origin time (same process,
        // same clock): within the handshake's one-way delay and libsrt's
        // timestamp rounding.
        let origin = src - latency_us;
        assert!(
            (origin - sent).abs() < 20_000,
            "message {i}: origin {origin}, sent at {sent}"
        );
    }
    assert!(got.windows(2).all(|w| w[1].0 > w[0].0), "{got:?}");
    // One packet per message: consecutive sequence numbers.
    assert!(seqs[0] >= 0, "{seqs:?}");
    assert!(
        seqs.windows(2).all(|w| w[1] == (w[0] + 1) & 0x7fff_ffff),
        "{seqs:?}"
    );
}

/// SWIRL-335: a sender that closes while the receiver's TSBPD latency
/// still holds its last messages loses none of them through
/// [`SrtReceiver`] (libsrt 1.5.3's blocking receive dropped one at the
/// break, and a receiver that stopped at the first error lost the whole
/// latency). Each comes out at its play time; then libsrt closes the
/// socket.
#[test]
fn receiver_reads_the_tail_of_a_closed_sender() {
    let latency = Duration::from_millis(400);
    let opts = Options {
        latency: Some(latency),
        payload_size: Some(1316),
        ..Options::default()
    };
    let l = SrtListener::bind("127.0.0.1:0".parse().unwrap(), &opts, 4, None).unwrap();
    let addr = local(&l);
    let caller = thread::spawn(move || {
        let s = SrtSocket::connect(addr, &caller_opts("k")).unwrap();
        thread::sleep(Duration::from_millis(100));
        for i in 0..200u32 {
            let mut m = [0x47u8; 1316];
            m[4..8].copy_from_slice(&i.to_be_bytes());
            s.send(&m).unwrap();
            thread::sleep(Duration::from_millis(2));
        }
        // Closed with about the latency's worth not yet delivered.
        Instant::now()
    });
    let start = Instant::now();
    let (conn, _) = loop {
        if let Some(c) = l.accept_timeout(WAIT).unwrap() {
            break c;
        }
        assert!(start.elapsed() < Duration::from_secs(5), "no caller");
    };
    let rx = SrtReceiver::new(conn).unwrap();
    let mut buf = [0u8; 1500];
    let (mut got, mut broke, mut buffered) = (Vec::new(), None, None);
    loop {
        match rx.recv_with_time(&mut buf, Duration::from_millis(100)) {
            Ok(r) => {
                got.push(u32::from_be_bytes(buf[4..8].try_into().unwrap()));
                assert!(r.srctime_us > 0 && r.pktseq >= 0);
            }
            Err(e) if e.kind() == ErrorKind::Timeout => {}
            Err(e) => {
                assert_eq!(e.kind(), ErrorKind::Disconnected, "{e}");
                broke.get_or_insert((Instant::now(), got.len()));
                let n = rx.buffered().unwrap();
                buffered.get_or_insert(n);
                if n == 0 {
                    break;
                }
                thread::sleep(Duration::from_millis(5));
            }
        }
        assert!(start.elapsed() < Duration::from_secs(10), "no end");
    }
    let end = Instant::now();
    let closed = caller.join().unwrap();
    assert_eq!(got, (0..200).collect::<Vec<_>>());
    let (broke, before) = broke.unwrap();
    assert!(200 - before > 50, "{before} read before the break");
    assert_eq!(buffered, Some(200 - before), "the rest, waiting");
    // The break showed at the close; the end with the last play time.
    assert!(broke < closed + latency / 2);
    assert!(end < closed + latency + Duration::from_millis(100));
}

/// SWIRL-502: the filter sets `SRTO_PASSPHRASE` per connection on the new
/// socket (libsrt's own `test_listen_callback.cpp` does the same), and
/// libsrt's enforced encryption (default on) refuses a caller whose side
/// differs.
#[test]
fn filter_sets_a_passphrase_per_connection() {
    const PASS: &str = "correct-horse-battery";
    let ids = Arc::new(std::sync::Mutex::new(Vec::new()));
    let ids2 = ids.clone();
    let filter: AcceptFilter = Arc::new(move |r: &ConnectRequest<'_>| {
        ids2.lock()
            .unwrap()
            .push((r.stream_id.to_owned(), r.socket));
        Ok(match r.stream_id {
            "enc" => Some(SecretString::from(PASS)),
            // Too short for libsrt (10..=79): the set fails, ISE.
            "short" => Some(SecretString::from("short")),
            _ => None,
        })
    });
    let l = SrtListener::bind(
        "127.0.0.1:0".parse().unwrap(),
        &listener_opts(),
        4,
        Some(filter),
    )
    .unwrap();
    let addr = local(&l);
    let connect = move |sid: &str, pass: Option<&str>| {
        let mut o = caller_opts(sid);
        o.passphrase = pass.map(SecretString::from);
        SrtSocket::connect(addr, &o)
    };
    let refused = |sid: &str, pass: Option<&str>| {
        let e = connect(sid, pass).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::Rejected, "{sid} {e}");
        e.reject_reason()
    };
    // Wrong, missing, and a passphrase the socket does not have.
    use srt::sys::{SRT_REJ_BADSECRET, SRT_REJ_UNSECURE};
    assert_eq!(
        refused("enc", Some("wrong-passphrase")),
        Some(SRT_REJ_BADSECRET)
    );
    assert_eq!(refused("enc", None), Some(SRT_REJ_UNSECURE));
    assert_eq!(refused("plain", Some(PASS)), Some(SRT_REJ_UNSECURE));
    assert_eq!(refused("short", None), Some(RejectCode::INTERNAL.0));
    assert!(l.accept_timeout(WAIT).unwrap().is_none(), "none accepted");

    // The right one connects, and data flows (decrypted) both ways.
    for (sid, pass) in [("enc", Some(PASS)), ("plain", None)] {
        let caller = thread::spawn(move || {
            let s = connect(sid, pass).unwrap();
            s.send(b"hello").unwrap();
            s
        });
        let (conn, _) = l.accept_timeout(Duration::from_secs(5)).unwrap().unwrap();
        let last = ids.lock().unwrap().last().cloned().unwrap();
        assert_eq!(last, (sid.to_owned(), conn.id()), "the request's socket id");
        let mut buf = [0u8; 1500];
        let n = conn.recv(&mut buf).unwrap();
        assert_eq!(&buf[..n], b"hello", "{sid}");
        let s = caller.join().unwrap();
        conn.send(b"back").unwrap();
        let n = s.recv(&mut buf).unwrap();
        assert_eq!(&buf[..n], b"back", "{sid}");
    }
}
