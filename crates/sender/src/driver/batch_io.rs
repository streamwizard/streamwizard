//! One `sendmmsg` per link per wake (SWIRL-373): the datagrams the pacer
//! hands out in one wake go to the kernel in one syscall instead of one
//! `sendto` each. Linux and Android only; elsewhere, and for any datagram
//! `sendmmsg` refuses, one send per datagram, so each still gets its own
//! result.
//!
//! No send waits for room in the socket's send buffer (`MSG_DONTWAIT`, on
//! Linux and Android): one thread serves every link, so a full one must not
//! hold up the others. The datagram and the rest of its batch then fail with
//! `WouldBlock`. The flag is per call: the receive thread reads the same
//! socket and does wait.
//!
//! No UDP GSO (`UDP_SEGMENT`): it needs equal sizes except the last, and a
//! wake mixes full fragments with a frame's short last one, audio and
//! control; the batches are 1–4 datagrams, so it would save little over
//! `sendmmsg`.

use std::io;
use std::net::{SocketAddr, UdpSocket};

/// Most datagrams [`super::Core::pump`] collects before it sends them
/// (with pacing off; with pacing on, the bucket depth).
pub(super) const MAX_BATCH: usize = 32;

/// Longest a polled datagram waits in a batch for the next ones (µs): a
/// fifth of the token interval at the top speed (250 µs), so batching keeps
/// the pacer's spacing on the wire. Sealing takes a few µs in a release
/// build, so a wake's 3–4 datagrams fit; in a debug build it is ~100 µs and
/// each datagram goes alone, as before.
pub(super) const MAX_HOLD_US: u64 = 50;

/// Sends `bufs` to `remote` in order; pushes each datagram's result to
/// `out`. Returns the syscalls it took.
pub(super) fn send_batch(
    socket: &UdpSocket,
    remote: SocketAddr,
    bufs: &[&[u8]],
    out: &mut Vec<io::Result<()>>,
) -> u64 {
    send_with(
        bufs,
        out,
        |rest| sendmmsg(socket, remote, rest),
        |b| send_one(socket, remote, b),
    )
}

/// Sends one datagram.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub(super) fn send_one(socket: &UdpSocket, remote: SocketAddr, buf: &[u8]) -> io::Result<()> {
    sendmmsg(socket, remote, &[buf]).map(drop)
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
pub(super) fn send_one(socket: &UdpSocket, remote: SocketAddr, buf: &[u8]) -> io::Result<()> {
    socket.send_to(buf, remote).map(drop)
}

/// Whether the socket takes a datagram now. The kernel says so again once
/// half of the send buffer is free.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub(super) fn writable(socket: &UdpSocket) -> bool {
    use std::os::fd::AsRawFd;

    let mut p = libc::pollfd {
        fd: socket.as_raw_fd(),
        events: libc::POLLOUT,
        revents: 0,
    };
    // SAFETY: `p` is one valid pollfd that outlives the call, and its fd is
    // open as long as `socket`; a timeout of 0 returns at once.
    let rc = unsafe { libc::poll(&mut p, 1, 0) };
    // An error state counts too: the next send reports it.
    rc > 0
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
pub(super) fn writable(_: &UdpSocket) -> bool {
    true
}

/// [`send_batch`] with the syscalls as closures (tests). `many` sends a
/// prefix of its slice and returns how many went; on its error (or 0) the
/// first datagram goes alone through `one`, which reports its own error,
/// as before batching. After a partial send the rest is tried again; after
/// `one` failed too (a dead link) the rest go one by one, so a dead link
/// costs one syscall per datagram, as before; but with a full send buffer
/// (`WouldBlock`) the rest fail the same without a try. Returns the
/// syscalls: each call of `one`, and of `many` unless it is unsupported
/// here.
fn send_with(
    bufs: &[&[u8]],
    out: &mut Vec<io::Result<()>>,
    mut many: impl FnMut(&[&[u8]]) -> io::Result<usize>,
    mut one: impl FnMut(&[u8]) -> io::Result<()>,
) -> u64 {
    let (mut i, mut alone, mut calls) = (0, false, 0);
    while i < bufs.len() {
        let rest = &bufs[i..];
        let n = if rest.len() > 1 && !alone {
            let r = many(rest);
            // The stub without `sendmmsg` makes no syscall.
            if !matches!(&r, Err(e) if e.kind() == io::ErrorKind::Unsupported) {
                calls += 1;
            }
            r.unwrap_or(0).min(rest.len())
        } else {
            0
        };
        if n == 0 {
            calls += 1;
            let r = one(rest[0]);
            let full = matches!(&r, Err(e) if e.kind() == io::ErrorKind::WouldBlock);
            alone |= r.is_err();
            out.push(r);
            i += 1;
            if full {
                out.extend(
                    bufs[i..]
                        .iter()
                        .map(|_| Err(io::ErrorKind::WouldBlock.into())),
                );
                return calls;
            }
        } else {
            out.extend((0..n).map(|_| Ok(())));
            i += n;
        }
    }
    calls
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn sendmmsg(socket: &UdpSocket, remote: SocketAddr, bufs: &[&[u8]]) -> io::Result<usize> {
    use std::os::fd::AsRawFd;

    let (addr, addr_len) = sockaddr(remote);
    // Fixed arrays, no allocation; a longer slice sends its first
    // `MAX_BATCH` (the caller retries the rest).
    let bufs = &bufs[..bufs.len().min(MAX_BATCH)];
    // SAFETY: all-zero iovecs and mmsghdrs are valid (null pointers, 0
    // lengths).
    let mut iov: [libc::iovec; MAX_BATCH] = unsafe { std::mem::zeroed() };
    let mut msgs: [libc::mmsghdr; MAX_BATCH] = unsafe { std::mem::zeroed() };
    for ((b, v), m) in bufs.iter().zip(&mut iov).zip(&mut msgs) {
        v.iov_base = b.as_ptr() as *mut libc::c_void;
        v.iov_len = b.len();
        m.msg_hdr.msg_name = std::ptr::from_ref(&addr) as *mut libc::c_void;
        m.msg_hdr.msg_namelen = addr_len;
        m.msg_hdr.msg_iov = std::ptr::from_mut(v);
        m.msg_hdr.msg_iovlen = 1;
    }
    let msgs = &mut msgs[..bufs.len()];
    let len = libc::c_uint::try_from(msgs.len()).unwrap_or(libc::c_uint::MAX);
    // SAFETY: `msgs` points at `len` headers whose name and iovecs borrow
    // `addr`, `iov` and `bufs`, all alive until the call returns; the
    // kernel only reads them (and writes `msg_len`).
    let rc = unsafe {
        libc::sendmmsg(
            socket.as_raw_fd(),
            msgs.as_mut_ptr(),
            len,
            libc::MSG_DONTWAIT,
        )
    };
    if rc < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(rc as usize)
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
fn sendmmsg(_: &UdpSocket, _: SocketAddr, _: &[&[u8]]) -> io::Result<usize> {
    Err(io::ErrorKind::Unsupported.into())
}

/// `remote` as a C socket address.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn sockaddr(remote: SocketAddr) -> (libc::sockaddr_storage, libc::socklen_t) {
    // SAFETY: an all-zero sockaddr_storage is valid.
    let mut s: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
    let len = match remote {
        SocketAddr::V4(a) => {
            // SAFETY: sockaddr_storage is large and aligned enough for any
            // sockaddr type.
            let sin = unsafe { &mut *std::ptr::from_mut(&mut s).cast::<libc::sockaddr_in>() };
            sin.sin_family = libc::AF_INET as libc::sa_family_t;
            sin.sin_port = a.port().to_be();
            sin.sin_addr.s_addr = u32::from_ne_bytes(a.ip().octets());
            size_of::<libc::sockaddr_in>()
        }
        SocketAddr::V6(a) => {
            // SAFETY: as above.
            let sin6 = unsafe { &mut *std::ptr::from_mut(&mut s).cast::<libc::sockaddr_in6>() };
            sin6.sin6_family = libc::AF_INET6 as libc::sa_family_t;
            sin6.sin6_port = a.port().to_be();
            sin6.sin6_flowinfo = a.flowinfo();
            sin6.sin6_addr.s6_addr = a.ip().octets();
            sin6.sin6_scope_id = a.scope_id();
            size_of::<libc::sockaddr_in6>()
        }
    };
    (s, len as libc::socklen_t)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bufs() -> Vec<Vec<u8>> {
        (0..5u8).map(|i| vec![i; 10 + usize::from(i)]).collect()
    }

    #[test]
    fn partial_sendmmsg_retries_the_rest() {
        let data = bufs();
        let refs: Vec<&[u8]> = data.iter().map(Vec::as_slice).collect();
        let (mut calls, mut out) = (Vec::new(), Vec::new());
        // 2 of 5, then all 3 left.
        let mut sizes = vec![2, 3].into_iter();
        let syscalls = send_with(
            &refs,
            &mut out,
            |rest| {
                calls.push(rest[0][0]);
                Ok(sizes.next().unwrap())
            },
            |_| panic!("no fallback"),
        );
        assert_eq!(calls, [0, 2]);
        assert_eq!(syscalls, 2);
        assert_eq!(out.len(), 5);
        assert!(out.iter().all(Result::is_ok));
    }

    #[test]
    fn sendmmsg_error_falls_back_per_datagram() {
        let data = bufs();
        let refs: Vec<&[u8]> = data.iter().map(Vec::as_slice).collect();
        let (mut out, mut alone, mut many_calls) = (Vec::new(), Vec::new(), 0);
        // 0 goes; 1 fails in sendmmsg but goes alone; 2 goes; 3 fails in
        // sendmmsg and alone (its error is kept), so 4 goes alone too.
        let syscalls = send_with(
            &refs,
            &mut out,
            |rest| {
                many_calls += 1;
                match rest[0][0] {
                    0 | 2 => Ok(1),
                    _ => Err(io::ErrorKind::WouldBlock.into()),
                }
            },
            |b| {
                alone.push(b[0]);
                if b[0] == 3 {
                    Err(io::Error::other("unreachable"))
                } else {
                    Ok(())
                }
            },
        );
        assert_eq!(alone, [1, 3, 4]);
        assert_eq!(many_calls, 4);
        assert_eq!(syscalls, 7);
        let ok: Vec<bool> = out.iter().map(Result::is_ok).collect();
        assert_eq!(ok, [true, true, true, false, true]);
    }

    /// A full send buffer: the rest is not tried.
    #[test]
    fn full_buffer_ends_the_batch() {
        let data = bufs();
        let refs: Vec<&[u8]> = data.iter().map(Vec::as_slice).collect();
        let mut out = Vec::new();
        let mut sizes = vec![2].into_iter();
        let syscalls = send_with(
            &refs,
            &mut out,
            |_| sizes.next().ok_or(io::ErrorKind::WouldBlock.into()),
            |_| Err(io::ErrorKind::WouldBlock.into()),
        );
        assert_eq!(syscalls, 3);
        let ok: Vec<bool> = out.iter().map(Result::is_ok).collect();
        assert_eq!(ok, [true, true, false, false, false]);
        assert!(
            out[2..]
                .iter()
                .all(|r| r.as_ref().unwrap_err().kind() == io::ErrorKind::WouldBlock)
        );
    }

    /// Without `sendmmsg` (not Linux/Android) only the `send_to`s count.
    #[test]
    fn unsupported_sendmmsg_is_no_syscall() {
        let data = bufs();
        let refs: Vec<&[u8]> = data.iter().map(Vec::as_slice).collect();
        let mut out = Vec::new();
        let syscalls = send_with(
            &refs,
            &mut out,
            |_| Err(io::ErrorKind::Unsupported.into()),
            |_| Ok(()),
        );
        assert_eq!((syscalls, out.len()), (5, 5));
    }

    #[test]
    fn single_datagram_uses_send_to() {
        let mut out = Vec::new();
        let mut sent = 0;
        let syscalls = send_with(
            &[b"x".as_slice()],
            &mut out,
            |_| panic!("no sendmmsg for one"),
            |_| {
                sent += 1;
                Ok(())
            },
        );
        assert_eq!((sent, out.len(), syscalls), (1, 1, 1));
    }

    /// Real sockets: every datagram arrives once, in order, sizes intact.
    #[test]
    fn loopback_batch_arrives_in_order() {
        for ip in ["127.0.0.1:0", "[::1]:0"] {
            let Ok(rx) = UdpSocket::bind(ip) else {
                continue; // no IPv6 loopback here
            };
            rx.set_read_timeout(Some(std::time::Duration::from_secs(2)))
                .unwrap();
            let tx = UdpSocket::bind(ip).unwrap();
            let remote = rx.local_addr().unwrap();
            let data: Vec<Vec<u8>> = (0..100u16)
                .map(|i| {
                    let mut v = i.to_be_bytes().to_vec();
                    v.resize(2 + usize::from(i % 7) * 150, 0xAB);
                    v
                })
                .collect();
            let refs: Vec<&[u8]> = data.iter().map(Vec::as_slice).collect();
            let mut out = Vec::new();
            for chunk in refs.chunks(MAX_BATCH) {
                send_batch(&tx, remote, chunk, &mut out);
            }
            assert!(out.iter().all(Result::is_ok), "{ip}");
            assert!(writable(&tx), "{ip}");
            let mut buf = [0u8; 2048];
            for want in &data {
                let n = rx.recv(&mut buf).unwrap();
                assert_eq!(&buf[..n], want.as_slice(), "{ip}");
            }
        }
    }
}
