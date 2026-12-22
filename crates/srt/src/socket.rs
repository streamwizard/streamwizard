use super::*;

// ---------------------------------------------------------------------------
// Socket

/// Connection state (`SRT_SOCKSTATUS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SocketState {
    Init,
    Opened,
    Listening,
    Connecting,
    Connected,
    Broken,
    Closing,
    Closed,
    NonExistent,
}

/// What [`SrtSocket::settings`] reads back. (`SRTO_TRANSTYPE` cannot be
/// read; every socket of this crate is live mode, which sets TSBPD,
/// too-late drop and NAK reports, shown here.)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settings {
    /// `SRTO_RCVLATENCY` (after the handshake: the negotiated value).
    pub receive_latency: Duration,
    /// `SRTO_PEERLATENCY`.
    pub peer_latency: Duration,
    /// `SRTO_PAYLOADSIZE`.
    pub payload_size: usize,
    /// `SRTO_LOSSMAXTTL`.
    pub loss_max_ttl: u32,
    /// `SRTO_TLPKTDROP`.
    pub too_late_drop: bool,
    /// `SRTO_TSBPDMODE`.
    pub tsbpd: bool,
    /// `SRTO_NAKREPORT`.
    pub nak_report: bool,
    /// `SRTO_PEERIDLETIMEO`.
    pub peer_idle_timeout: Duration,
    /// `SRTO_RCVBUF`, bytes.
    pub receive_buffer_bytes: usize,
}

/// Counters of `srt_bstats` / `srt_bistats`: every one ingest-media
/// reports (`ingest_media/libsrt.py:get_stats`) and a few more. Window
/// counters cover the time since the last call with `clear`.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Stats {
    pub pkt_sent_total: i64,
    pub pkt_recv_total: i64,
    pub pkt_retrans_total: i64,
    pub pkt_snd_loss_total: i64,
    pub pkt_snd_drop_total: i64,
    pub pkt_rcv_loss_total: i64,
    pub pkt_rcv_drop_total: i64,
    pub byte_sent_total: u64,
    pub byte_recv_total: u64,
    pub ms_rtt: f64,
    pub mbps_send_rate: f64,
    pub mbps_recv_rate: f64,
    pub mbps_bandwidth: f64,
    /// Unacknowledged data in the send buffer, in ms.
    pub ms_snd_buf: i64,
    /// Unacknowledged data in the send buffer, in packets and bytes.
    pub pkt_snd_buf: i64,
    pub byte_snd_buf: i64,
    /// Free space in the send buffer, bytes.
    pub byte_avail_snd_buf: i64,
    /// Undelivered data in the receive buffer, in ms.
    pub ms_rcv_buf: i64,
    /// Undelivered data in the receive buffer, in bytes.
    pub byte_rcv_buf: i64,
    /// Configured maximum bandwidth, Mbit/s.
    pub mbps_max_bw: f64,
    /// Packets in flight (sent, not acknowledged).
    pub pkt_flight_size: i64,
    pub pkt_rcv_undecrypt_total: i64,
    /// Loss reports (NAK control packets) this side sent as a receiver.
    pub pkt_sent_nak_total: i64,
    /// Loss reports this side received as a sender (each asks for
    /// retransmissions).
    pub pkt_recv_nak_total: i64,
    // Window counters.
    pub pkt_sent: i64,
    pub pkt_retrans: i64,
    pub pkt_snd_loss: i64,
    /// Packets the sender dropped as too late (TLPKTDROP).
    pub pkt_snd_drop: i64,
    pub pkt_recv: i64,
    pub pkt_rcv_loss: i64,
    pub pkt_rcv_drop: i64,
    pub pkt_rcv_retrans: i64,
    pub pkt_rcv_belated: i64,
    pub pkt_rcv_undecrypt: i64,
    pub pkt_reorder_distance: i64,
    pub pkt_sent_nak: i64,
    pub pkt_recv_nak: i64,
    pub byte_recv: u64,
}

impl From<&sys::SRT_TRACEBSTATS> for Stats {
    fn from(s: &sys::SRT_TRACEBSTATS) -> Self {
        Self {
            pkt_sent_total: s.pktSentTotal,
            pkt_recv_total: s.pktRecvTotal,
            pkt_retrans_total: s.pktRetransTotal.into(),
            pkt_snd_loss_total: s.pktSndLossTotal.into(),
            pkt_snd_drop_total: s.pktSndDropTotal.into(),
            pkt_rcv_loss_total: s.pktRcvLossTotal.into(),
            pkt_rcv_drop_total: s.pktRcvDropTotal.into(),
            byte_sent_total: s.byteSentTotal,
            byte_recv_total: s.byteRecvTotal,
            ms_rtt: s.msRTT,
            mbps_send_rate: s.mbpsSendRate,
            mbps_recv_rate: s.mbpsRecvRate,
            mbps_bandwidth: s.mbpsBandwidth,
            ms_snd_buf: s.msSndBuf.into(),
            pkt_snd_buf: s.pktSndBuf.into(),
            byte_snd_buf: s.byteSndBuf.into(),
            byte_avail_snd_buf: s.byteAvailSndBuf.into(),
            ms_rcv_buf: s.msRcvBuf.into(),
            byte_rcv_buf: s.byteRcvBuf.into(),
            mbps_max_bw: s.mbpsMaxBW,
            pkt_flight_size: s.pktFlightSize.into(),
            pkt_rcv_undecrypt_total: s.pktRcvUndecryptTotal.into(),
            pkt_sent_nak_total: s.pktSentNAKTotal.into(),
            pkt_recv_nak_total: s.pktRecvNAKTotal.into(),
            pkt_sent: s.pktSent,
            pkt_retrans: s.pktRetrans.into(),
            pkt_snd_loss: s.pktSndLoss.into(),
            pkt_snd_drop: s.pktSndDrop.into(),
            pkt_recv: s.pktRecv,
            pkt_rcv_loss: s.pktRcvLoss.into(),
            pkt_rcv_drop: s.pktRcvDrop.into(),
            pkt_rcv_retrans: s.pktRcvRetrans.into(),
            pkt_rcv_belated: s.pktRcvBelated,
            pkt_rcv_undecrypt: s.pktRcvUndecrypt.into(),
            pkt_reorder_distance: s.pktReorderDistance.into(),
            pkt_sent_nak: s.pktSentNAK.into(),
            pkt_recv_nak: s.pktRecvNAK.into(),
            byte_recv: s.byteRecv,
        }
    }
}

/// An SRT socket, closed on drop. See the crate docs for threading.
#[derive(Debug)]
pub struct SrtSocket {
    pub(super) id: SRTSOCKET,
}

/// One message from [`SrtSocket::recv_with_time`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Received {
    /// Bytes written to the buffer (0: nothing this time).
    pub len: usize,
    /// `SRT_MSGCTRL::srctime`: when libsrt meant to deliver the message to
    /// the application (its TSBPD play time), in µs on libsrt's steady
    /// clock ([`time_now`]). That is the sender's origin time of the
    /// message, carried in the SRT packet timestamps and mapped to this
    /// side's clock at the handshake, plus the receive latency (and
    /// libsrt's drift correction). 0 when libsrt has none (no TSBPD).
    pub srctime_us: i64,
    /// `SRT_MSGCTRL::pktseq`: the SRT sequence number (31 bits, wrapping)
    /// of the message's first packet; -1 if libsrt gives none. In live
    /// mode a message is one packet, so a jump means messages that never
    /// came (lost for good, or dropped too late).
    pub pktseq: i32,
}

/// Now on libsrt's steady clock, in µs (`srt_time_now`): the clock of
/// [`Received::srctime_us`]. Sample it together with
/// `std::time::Instant::now()` to convert between the two.
pub fn time_now() -> i64 {
    let _ = startup();
    sys::srt_time_now()
}

impl SrtSocket {
    pub(super) fn create() -> Result<Self> {
        startup()?;
        let id = sys::srt_create_socket();
        if id == sys::SRT_INVALID_SOCK {
            return Err(Error::last("srt_create_socket"));
        }
        let s = Self { id };
        s.set_int(sys::SRTO_TRANSTYPE, sys::SRTT_LIVE, "SRTO_TRANSTYPE")?;
        Ok(s)
    }

    pub(super) fn set_int(&self, opt: c_int, value: c_int, op: &'static str) -> Result<()> {
        // SAFETY: optval points to a live c_int of the given size.
        let r = unsafe {
            sys::srt_setsockflag(
                self.id,
                opt,
                (&value as *const c_int).cast(),
                size_of::<c_int>() as c_int,
            )
        };
        if r == sys::SRT_ERROR {
            return Err(Error::last(op));
        }
        Ok(())
    }

    pub(super) fn set_bool(&self, opt: c_int, value: bool, op: &'static str) -> Result<()> {
        // SAFETY: optval points to a live bool of the given size (libsrt
        // reads bool options as a bool or an int, by optlen).
        let r = unsafe {
            sys::srt_setsockflag(
                self.id,
                opt,
                (&value as *const bool).cast(),
                size_of::<bool>() as c_int,
            )
        };
        if r == sys::SRT_ERROR {
            return Err(Error::last(op));
        }
        Ok(())
    }

    pub(super) fn get_bool(&self, opt: c_int, op: &'static str) -> Result<bool> {
        // libsrt writes one byte (a bool) for bool options; an int buffer
        // that starts at zero then reads != 0 exactly when it is true.
        let mut value: c_int = 0;
        let mut len = size_of::<c_int>() as c_int;
        // SAFETY: optval/optlen point to a live c_int and its size.
        let r = unsafe {
            sys::srt_getsockflag(self.id, opt, (&mut value as *mut c_int).cast(), &mut len)
        };
        if r == sys::SRT_ERROR {
            return Err(Error::last(op));
        }
        Ok(value != 0)
    }

    pub(super) fn get_int(&self, opt: c_int, op: &'static str) -> Result<c_int> {
        let mut value: c_int = 0;
        let mut len = size_of::<c_int>() as c_int;
        // SAFETY: optval/optlen point to a live c_int and its size.
        let r = unsafe {
            sys::srt_getsockflag(self.id, opt, (&mut value as *mut c_int).cast(), &mut len)
        };
        if r == sys::SRT_ERROR {
            return Err(Error::last(op));
        }
        Ok(value)
    }

    pub(super) fn apply(&self, o: &Options) -> Result<()> {
        if let Some(l) = o.latency {
            self.set_int(sys::SRTO_RCVLATENCY, ms(l), "SRTO_RCVLATENCY")?;
            self.set_int(sys::SRTO_PEERLATENCY, ms(l), "SRTO_PEERLATENCY")?;
        }
        if let Some(p) = o.payload_size {
            if p == 0 || p > sys::SRT_LIVE_MAX_PLSIZE as usize {
                return Err(Error::invalid("SRTO_PAYLOADSIZE", "payload size 1..=1456"));
            }
            self.set_int(sys::SRTO_PAYLOADSIZE, p as c_int, "SRTO_PAYLOADSIZE")?;
        }
        if let Some(sid) = &o.stream_id {
            if sid.len() > MAX_STREAM_ID || sid.as_bytes().contains(&0) {
                return Err(Error::invalid(
                    "SRTO_STREAMID",
                    "stream id longer than 512 bytes or containing NUL",
                ));
            }
            // SAFETY: optval points to sid.len() readable bytes.
            let r = unsafe {
                sys::srt_setsockflag(
                    self.id,
                    sys::SRTO_STREAMID,
                    sid.as_ptr().cast(),
                    sid.len() as c_int,
                )
            };
            if r == sys::SRT_ERROR {
                return Err(Error::last("SRTO_STREAMID"));
            }
        }
        if let Some(t) = o.send_timeout {
            self.set_int(sys::SRTO_SNDTIMEO, ms(t), "SRTO_SNDTIMEO")?;
        }
        if let Some(t) = o.recv_timeout {
            self.set_int(sys::SRTO_RCVTIMEO, ms(t), "SRTO_RCVTIMEO")?;
        }
        if let Some(t) = o.connect_timeout {
            self.set_int(sys::SRTO_CONNTIMEO, ms(t), "SRTO_CONNTIMEO")?;
        }
        if let Some(n) = o.loss_max_ttl {
            let n = c_int::try_from(n)
                .map_err(|_| Error::invalid("SRTO_LOSSMAXTTL", "loss max TTL too large"))?;
            self.set_int(sys::SRTO_LOSSMAXTTL, n, "SRTO_LOSSMAXTTL")?;
        }
        if let Some(on) = o.too_late_drop {
            self.set_bool(sys::SRTO_TLPKTDROP, on, "SRTO_TLPKTDROP")?;
        }
        if let Some(t) = o.peer_idle_timeout {
            self.set_int(sys::SRTO_PEERIDLETIMEO, ms(t), "SRTO_PEERIDLETIMEO")?;
        }
        if let Some(n) = o.udp_receive_buffer {
            let n = c_int::try_from(n)
                .map_err(|_| Error::invalid("SRTO_UDP_RCVBUF", "UDP receive buffer too large"))?;
            self.set_int(sys::SRTO_UDP_RCVBUF, n, "SRTO_UDP_RCVBUF")?;
        }
        if let Some(p) = &o.passphrase {
            let p = p.expose_secret();
            // SAFETY: optval points to p.len() readable bytes.
            let r = unsafe {
                sys::srt_setsockflag(
                    self.id,
                    sys::SRTO_PASSPHRASE,
                    p.as_ptr().cast(),
                    p.len() as c_int,
                )
            };
            if r == sys::SRT_ERROR {
                return Err(Error::last("SRTO_PASSPHRASE"));
            }
        }
        Ok(())
    }

    /// Connects to a listener as a caller (blocking, up to
    /// [`Options::connect_timeout`]). A rejection is
    /// [`ErrorKind::Rejected`] with the listener's reason.
    pub fn connect(addr: SocketAddr, options: &Options) -> Result<Self> {
        let s = Self::create()?;
        s.apply(options)?;
        let (sa, len) = Storage::from_std(&addr);
        // SAFETY: sa holds a valid sockaddr of length len.
        let r = unsafe { sys::srt_connect(s.id, sa.as_ptr(), len) };
        if r == sys::SRT_ERROR {
            let mut e = Error::last("srt_connect");
            if e.kind() == ErrorKind::Rejected {
                e.reject = Some(sys::srt_getrejectreason(s.id));
            }
            return Err(e);
        }
        Ok(s)
    }

    /// The raw libsrt socket id (for logs; never reused while this lives).
    pub fn id(&self) -> i32 {
        self.id
    }

    /// Sends one message (at most the payload size, 1316 by default).
    /// Blocks while the send buffer is full, up to
    /// [`Options::send_timeout`].
    pub fn send(&self, msg: &[u8]) -> Result<usize> {
        let len =
            c_int::try_from(msg.len()).map_err(|_| Error::invalid("srt_sendmsg2", "too long"))?;
        // SAFETY: buf points to len readable bytes; a null mctrl means
        // default message control.
        let r =
            unsafe { sys::srt_sendmsg2(self.id, msg.as_ptr().cast(), len, std::ptr::null_mut()) };
        if r == sys::SRT_ERROR {
            return Err(Error::last("srt_sendmsg2"));
        }
        Ok(r as usize)
    }

    /// Receives one message into `buf` (1500 bytes hold any live
    /// message). Blocks up to [`Options::recv_timeout`].
    pub fn recv(&self, buf: &mut [u8]) -> Result<usize> {
        let len = c_int::try_from(buf.len()).unwrap_or(c_int::MAX);
        // SAFETY: buf points to len writable bytes; a null mctrl means
        // default message control.
        let r = unsafe {
            sys::srt_recvmsg2(self.id, buf.as_mut_ptr().cast(), len, std::ptr::null_mut())
        };
        if r == sys::SRT_ERROR {
            return Err(Error::last("srt_recvmsg2"));
        }
        Ok(r as usize)
    }

    /// [`Self::recv`] that also returns the message's `srctime`
    /// ([`Received::srctime_us`]). Same blocking and errors.
    pub fn recv_with_time(&self, buf: &mut [u8]) -> Result<Received> {
        let len = c_int::try_from(buf.len()).unwrap_or(c_int::MAX);
        let mut mctrl = std::mem::MaybeUninit::<sys::SRT_MSGCTRL>::uninit();
        // SAFETY: srt_msgctrl_init writes every field of the struct (the
        // layout of srt.h 1.5, `sys::SRT_MSGCTRL`).
        let mut mctrl = unsafe {
            sys::srt_msgctrl_init(mctrl.as_mut_ptr());
            mctrl.assume_init()
        };
        // SAFETY: buf points to len writable bytes; mctrl is an initialized
        // SRT_MSGCTRL libsrt may write to.
        let r = unsafe { sys::srt_recvmsg2(self.id, buf.as_mut_ptr().cast(), len, &mut mctrl) };
        if r == sys::SRT_ERROR {
            return Err(Error::last("srt_recvmsg2"));
        }
        Ok(Received {
            len: r as usize,
            srctime_us: mctrl.srctime,
            pktseq: mctrl.pktseq,
        })
    }

    /// The `streamid` the caller set (empty if none).
    pub fn stream_id(&self) -> Result<String> {
        let mut buf = [0u8; MAX_STREAM_ID + 1];
        let mut len = buf.len() as c_int;
        // SAFETY: optval/optlen describe a live writable buffer.
        let r = unsafe {
            sys::srt_getsockflag(
                self.id,
                sys::SRTO_STREAMID,
                buf.as_mut_ptr().cast(),
                &mut len,
            )
        };
        if r == sys::SRT_ERROR {
            return Err(Error::last("SRTO_STREAMID"));
        }
        let n = usize::try_from(len).unwrap_or(0).min(MAX_STREAM_ID);
        let n = buf[..n].iter().position(|&b| b == 0).unwrap_or(n);
        Ok(String::from_utf8_lossy(&buf[..n]).into_owned())
    }

    pub fn peer_addr(&self) -> Result<SocketAddr> {
        let mut s = Storage::zeroed();
        let mut len = Storage::capacity();
        // SAFETY: s is a writable sockaddr_storage of len bytes.
        let r = unsafe { sys::srt_getpeername(self.id, s.as_mut_ptr(), &mut len) };
        if r == sys::SRT_ERROR {
            return Err(Error::last("srt_getpeername"));
        }
        s.to_std(len as usize)
            .ok_or_else(|| Error::invalid("srt_getpeername", "unknown address family"))
    }

    pub fn local_addr(&self) -> Result<SocketAddr> {
        let mut s = Storage::zeroed();
        let mut len = Storage::capacity();
        // SAFETY: s is a writable sockaddr_storage of len bytes.
        let r = unsafe { sys::srt_getsockname(self.id, s.as_mut_ptr(), &mut len) };
        if r == sys::SRT_ERROR {
            return Err(Error::last("srt_getsockname"));
        }
        s.to_std(len as usize)
            .ok_or_else(|| Error::invalid("srt_getsockname", "unknown address family"))
    }

    /// The negotiated receive latency (`SRTO_RCVLATENCY`).
    pub fn latency(&self) -> Result<Duration> {
        let ms = self.get_int(sys::SRTO_RCVLATENCY, "SRTO_RCVLATENCY")?;
        Ok(Duration::from_millis(ms.max(0) as u64))
    }

    /// The socket's live-mode settings as libsrt reports them (accepted
    /// sockets inherit the listener's), for checks and logs.
    pub fn settings(&self) -> Result<Settings> {
        let ms = |v: c_int| Duration::from_millis(v.max(0) as u64);
        let count = |v: c_int| usize::try_from(v).unwrap_or(0);
        Ok(Settings {
            receive_latency: ms(self.get_int(sys::SRTO_RCVLATENCY, "SRTO_RCVLATENCY")?),
            peer_latency: ms(self.get_int(sys::SRTO_PEERLATENCY, "SRTO_PEERLATENCY")?),
            payload_size: count(self.get_int(sys::SRTO_PAYLOADSIZE, "SRTO_PAYLOADSIZE")?),
            loss_max_ttl: count(self.get_int(sys::SRTO_LOSSMAXTTL, "SRTO_LOSSMAXTTL")?) as u32,
            too_late_drop: self.get_bool(sys::SRTO_TLPKTDROP, "SRTO_TLPKTDROP")?,
            tsbpd: self.get_bool(sys::SRTO_TSBPDMODE, "SRTO_TSBPDMODE")?,
            nak_report: self.get_bool(sys::SRTO_NAKREPORT, "SRTO_NAKREPORT")?,
            peer_idle_timeout: ms(self.get_int(sys::SRTO_PEERIDLETIMEO, "SRTO_PEERIDLETIMEO")?),
            receive_buffer_bytes: count(self.get_int(sys::SRTO_RCVBUF, "SRTO_RCVBUF")?),
        })
    }

    pub fn set_send_timeout(&self, t: Duration) -> Result<()> {
        self.set_int(sys::SRTO_SNDTIMEO, ms(t), "SRTO_SNDTIMEO")
    }

    pub fn set_recv_timeout(&self, t: Duration) -> Result<()> {
        self.set_int(sys::SRTO_RCVTIMEO, ms(t), "SRTO_RCVTIMEO")
    }

    pub fn state(&self) -> SocketState {
        match sys::srt_getsockstate(self.id) {
            sys::SRTS_INIT => SocketState::Init,
            sys::SRTS_OPENED => SocketState::Opened,
            sys::SRTS_LISTENING => SocketState::Listening,
            sys::SRTS_CONNECTING => SocketState::Connecting,
            sys::SRTS_CONNECTED => SocketState::Connected,
            sys::SRTS_BROKEN => SocketState::Broken,
            sys::SRTS_CLOSING => SocketState::Closing,
            sys::SRTS_CLOSED => SocketState::Closed,
            _ => SocketState::NonExistent,
        }
    }

    /// Statistics as ingest-media samples them (`srt_bstats`, which is
    /// `srt_bistats` with averaged rather than instantaneous buffer
    /// figures). `clear` resets the window counters.
    pub fn bstats(&self, clear: bool) -> Result<Stats> {
        let mut s = sys::SRT_TRACEBSTATS::default();
        // SAFETY: perf points to a complete, writable SRT_TRACEBSTATS.
        let r = unsafe { sys::srt_bstats(self.id, &mut s, c_int::from(clear)) };
        if r == sys::SRT_ERROR {
            return Err(Error::last("srt_bstats"));
        }
        Ok(Stats::from(&s))
    }

    /// Statistics (`srt_bistats`, instantaneous buffer figures). `clear`
    /// resets the window counters.
    pub fn stats(&self, clear: bool) -> Result<Stats> {
        let mut s = sys::SRT_TRACEBSTATS::default();
        // SAFETY: perf points to a complete, writable SRT_TRACEBSTATS.
        let r = unsafe { sys::srt_bistats(self.id, &mut s, c_int::from(clear), 1) };
        if r == sys::SRT_ERROR {
            return Err(Error::last("srt_bistats"));
        }
        Ok(Stats::from(&s))
    }
}

impl Drop for SrtSocket {
    fn drop(&mut self) {
        sys::srt_close(self.id);
    }
}

/// A socket that receives in non-blocking mode and waits in libsrt's
/// epoll (SWIRL-335). libsrt 1.5.3's blocking receive reads the next
/// message and then throws it away when the connection breaks during its
/// wait (`CUDT::receiveMessage`: `readMessage` before the broken check),
/// so a sender's close cost one message. Without that wait, a broken
/// connection still hands out what its receive buffer holds, each message
/// at its TSBPD time; libsrt keeps a broken socket while it holds data.
#[derive(Debug)]
pub struct SrtReceiver {
    socket: SrtSocket,
    epoll: c_int,
}

impl SrtReceiver {
    pub fn new(socket: SrtSocket) -> Result<Self> {
        socket.set_bool(sys::SRTO_RCVSYN, false, "SRTO_RCVSYN")?;
        let epoll = sys::srt_epoll_create();
        if epoll < 0 {
            return Err(Error::last("srt_epoll_create"));
        }
        let r = Self { socket, epoll };
        let events = sys::SRT_EPOLL_IN | sys::SRT_EPOLL_ERR;
        // SAFETY: events points to a live c_int.
        if unsafe { sys::srt_epoll_add_usock(epoll, r.socket.id, &events) } == sys::SRT_ERROR {
            return Err(Error::last("srt_epoll_add_usock"));
        }
        Ok(r)
    }

    pub fn socket(&self) -> &SrtSocket {
        &self.socket
    }

    /// Packets in the receive buffer (`SRTO_RCVDATA`), due or not, up to
    /// its first hole: after a break, 0 means nothing more can be read
    /// (libsrt 1.5.3 never skips a hole once the peer shut down).
    pub fn buffered(&self) -> Result<usize> {
        let n = self.socket.get_int(sys::SRTO_RCVDATA, "SRTO_RCVDATA")?;
        Ok(n.max(0) as usize)
    }

    /// [`SrtSocket::recv_with_time`], waiting up to `timeout` for a
    /// message ([`ErrorKind::Timeout`] when none came). After the
    /// connection broke: the next message that is due, else
    /// [`ErrorKind::Disconnected`] at once (more may be due later).
    pub fn recv_with_time(&self, buf: &mut [u8], timeout: Duration) -> Result<Received> {
        let r = self.socket.recv_with_time(buf);
        if !matches!(&r, Err(e) if e.kind() == ErrorKind::Timeout) {
            return r;
        }
        let mut ev = [sys::SRT_EPOLL_EVENT::default(); 1];
        let ms = timeout.as_millis().min(i64::MAX as u128) as i64;
        // SAFETY: fds_set points to one writable SRT_EPOLL_EVENT. Its
        // result does not matter: the receive below says what happened.
        unsafe { sys::srt_epoll_uwait(self.epoll, ev.as_mut_ptr(), 1, ms) };
        self.socket.recv_with_time(buf)
    }
}

impl Drop for SrtReceiver {
    fn drop(&mut self) {
        sys::srt_epoll_release(self.epoll);
        // The socket closes in its own drop.
    }
}
