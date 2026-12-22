//! The kernel side of the phone socket (SWIRL-268): its receive buffer and
//! the kernel's count of datagrams it dropped for it.
//!
//! Both links of every phone session arrive on one UDP socket. While the
//! ingest process does not run (a loaded host, a stall of the runtime), the
//! kernel keeps receiving into that socket's buffer; once the buffer is
//! full it drops what comes. The kernel default (`net.core.rmem_default`,
//! often 208 KiB) holds about 0.15 s at 6 Mbit/s, so the ingest asks for
//! more ([`ServerConfig::udp_rcvbuf_bytes`](crate::ServerConfig), default
//! 8 MiB). Linux doubles what it is asked for (bookkeeping overhead) and
//! grants at most twice `net.core.rmem_max`, a host-wide setting that a
//! container cannot change (it is not per network namespace on the 6.6
//! kernels this was checked on). [`set_recv_buffer`] reads the size back,
//! so the start log line shows what was granted.
//!
//! The drop count is the socket's `drops` column in `/proc/self/net/udp`
//! (or `udp6`), the kernel's `sk_drops`, found by the socket's inode. That
//! is the counter `SO_RXQ_OVFL` would report; reading it from procfs needs
//! no `recvmsg` with control messages (no unsafe code and no change to the
//! receive path). Linux only; elsewhere [`DropCounter::new`] gives `None`.

use std::io;

use tokio::net::UdpSocket;
use tracing::{info, warn};

/// What the phone socket asked for and got (`SO_RCVBUF`), bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecvBuffer {
    /// Asked; 0: the kernel default was kept.
    pub asked: usize,
    /// What `SO_RCVBUF` reads back after setting it (on Linux twice the
    /// value it accepted).
    pub granted: usize,
}

impl RecvBuffer {
    /// The kernel granted less than asked: it capped the request at
    /// `net.core.rmem_max`.
    pub fn short(&self) -> bool {
        self.asked > 0 && self.granted < self.asked
    }
}

/// Asks for a receive buffer of `asked` bytes (none when 0) and reads back
/// what the kernel granted.
pub fn set_recv_buffer(socket: &UdpSocket, asked: usize) -> io::Result<RecvBuffer> {
    let sock = socket2::SockRef::from(socket);
    if asked > 0 {
        sock.set_recv_buffer_size(asked)?;
    }
    Ok(RecvBuffer {
        asked,
        granted: sock.recv_buffer_size()?,
    })
}

/// The start log line: asked and granted, and a warning naming
/// `net.core.rmem_max` when the kernel granted less.
pub fn log_recv_buffer(buf: RecvBuffer) {
    if buf.asked == 0 {
        info!(
            granted_bytes = buf.granted,
            "UDP receive buffer: kernel default (SWL_UDP_RCVBUF_MIB=0)"
        );
    } else if buf.short() {
        warn!(
            asked_bytes = buf.asked,
            granted_bytes = buf.granted,
            "UDP receive buffer is smaller than asked: the kernel caps SO_RCVBUF at net.core.rmem_max. \
             A stall of this process longer than the buffer holds drops packets in the kernel. \
             Raise it on the host (not settable per container), e.g. sysctl -w net.core.rmem_max={}",
            buf.asked
        );
    } else {
        info!(
            asked_bytes = buf.asked,
            granted_bytes = buf.granted,
            "UDP receive buffer (SWL_UDP_RCVBUF_MIB)"
        );
    }
}

/// Reads the kernel's drop count of one UDP socket.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DropCounter {
    inode: u64,
}

impl DropCounter {
    /// The counter of `socket`; `None` off Linux or without procfs.
    pub fn new(socket: &UdpSocket) -> Option<Self> {
        let counter = Self {
            inode: socket_inode(socket)?,
        };
        // The socket must be in the table: else every read would say None.
        counter.read().map(|_| counter)
    }

    /// Datagrams the kernel dropped for this socket since it was created
    /// (buffer full, and the rarer checksum or filter drops). Blocking
    /// file reads of procfs (about a millisecond on a host with few UDP
    /// sockets): call it off the runtime's threads.
    pub fn read(&self) -> Option<u64> {
        ["/proc/self/net/udp", "/proc/self/net/udp6"]
            .into_iter()
            .find_map(|path| parse_drops(&std::fs::read_to_string(path).ok()?, self.inode))
    }
}

#[cfg(target_os = "linux")]
fn socket_inode(socket: &UdpSocket) -> Option<u64> {
    use std::os::fd::AsRawFd;
    let link = std::fs::read_link(format!("/proc/self/fd/{}", socket.as_raw_fd())).ok()?;
    parse_socket_link(link.to_str()?)
}

#[cfg(not(target_os = "linux"))]
fn socket_inode(_socket: &UdpSocket) -> Option<u64> {
    None
}

/// `socket:[12345]` → 12345.
fn parse_socket_link(link: &str) -> Option<u64> {
    link.strip_prefix("socket:[")?
        .strip_suffix(']')?
        .parse()
        .ok()
}

/// The `drops` column of the row with `inode` in a `/proc/net/udp` or
/// `udp6` table:
///
/// ```text
///   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops
///  1213: 00000000:1B58 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 52214 2 0000000000000000 17
/// ```
fn parse_drops(table: &str, inode: u64) -> Option<u64> {
    table.lines().skip(1).find_map(|line| {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 13 || cols[9].parse::<u64>().ok()? != inode {
            return None;
        }
        cols[12].parse().ok()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TABLE: &str = "   sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops
  343: 0100007F:0035 00000000:0000 07 00000000:00000000 00:00000000 00000000   101        0 18012 2 0000000000000000 0
 1213: 00000000:1B58 00000000:0000 07 00000000:00034000 00:00000000 00000000  1000        0 52214 2 0000000000000000 381
";

    #[test]
    fn drops_of_the_socket_by_inode() {
        assert_eq!(parse_drops(TABLE, 52214), Some(381));
        assert_eq!(parse_drops(TABLE, 18012), Some(0));
        assert_eq!(parse_drops(TABLE, 1), None);
        // The header never matches; a short or garbled row is skipped.
        assert_eq!(parse_drops("sl local inode\n 1: x y\n", 0), None);
        assert_eq!(parse_drops("", 52214), None);
    }

    #[test]
    fn socket_link() {
        assert_eq!(parse_socket_link("socket:[52214]"), Some(52214));
        assert_eq!(parse_socket_link("pipe:[52214]"), None);
        assert_eq!(parse_socket_link("socket:[x]"), None);
    }

    #[test]
    fn short_grant() {
        let b = |asked, granted| RecvBuffer { asked, granted };
        assert!(b(8 << 20, 425_984).short());
        assert!(!b(8 << 20, 16 << 20).short());
        assert!(!b(8 << 20, 8 << 20).short());
        assert!(!b(0, 212_992).short());
    }

    #[tokio::test]
    async fn sets_and_reads_back() {
        let socket = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let default = set_recv_buffer(&socket, 0).unwrap();
        assert_eq!(default.asked, 0);
        assert!(default.granted > 0);
        // Small enough for any rmem_max: Linux doubles it.
        let small = set_recv_buffer(&socket, 64 * 1024).unwrap();
        assert!(small.granted >= 64 * 1024, "{small:?}");
        assert!(!small.short());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn drop_counter_of_a_fresh_socket() {
        let socket = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let counter = DropCounter::new(&socket).expect("procfs lists the socket");
        assert_eq!(counter.read(), Some(0));
    }
}
