use super::*;

/// A phone driven step by step: hellos and probes, no media.
pub struct RawPhone {
    pub uplink: Uplink,
    pub socket: UdpSocket,
    pub to: SocketAddr,
    /// Clear-header `tx_counter` of every datagram received, authentic or
    /// not, in arrival order.
    pub counters: Vec<u64>,
    epoch: Instant,
}

impl RawPhone {
    pub async fn new(
        to: SocketAddr,
        id: SessionId,
        secret: [u8; 32],
        bind: &str,
    ) -> std::io::Result<Self> {
        Ok(Self {
            uplink: Uplink::new(
                id.get(),
                &secret,
                0,
                LinkKind::Wifi,
                ReliabilityConfig::with_latency(LATENCY_US),
            )
            .unwrap(),
            socket: UdpSocket::bind(bind).await?,
            to,
            counters: Vec::new(),
            epoch: Instant::now(),
        })
    }

    fn now_us(&self) -> u64 {
        self.epoch.elapsed().as_micros() as u64
    }

    pub async fn hello(&mut self) {
        let h = self.uplink.hello(self.now_us()).unwrap();
        self.socket.send_to(&h.bytes, self.to).await.unwrap();
    }

    /// Authentic datagrams received within `wait`.
    pub async fn recv_authentic(&mut self, wait: Duration) -> usize {
        let end = Instant::now() + wait;
        let mut buf = vec![0u8; 2048];
        let mut n = 0;
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return n;
            }
            match tokio::time::timeout(left, self.socket.recv_from(&mut buf)).await {
                Ok(Ok((len, _))) => {
                    if let Ok(h) = protocol::ClearHeader::decode(&buf[..len]) {
                        self.counters.push(h.tx_counter);
                    }
                    let now = self.now_us();
                    if self.uplink.on_datagram(&mut buf[..len], now).is_ok() {
                        n += 1;
                    }
                }
                _ => return n,
            }
        }
    }

    /// Sends a hello every 100 ms until an authentic answer arrives.
    pub async fn handshake(&mut self, timeout: Duration) -> bool {
        let end = Instant::now() + timeout;
        while Instant::now() < end {
            self.hello().await;
            if self.recv_authentic(Duration::from_millis(100)).await > 0 {
                return true;
            }
        }
        false
    }
}
