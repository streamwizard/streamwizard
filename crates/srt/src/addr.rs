//! `struct sockaddr_in` / `sockaddr_in6` / `sockaddr_storage` for the
//! platforms the ingest runs on, without the libc crate. Layouts from the
//! system headers: Linux/Android (`sa_family_t` is u16) and the BSDs/macOS
//! (`sin_len` u8 + `sa_family_t` u8).

use std::ffi::c_int;
use std::mem::size_of;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4, SocketAddrV6};

#[cfg(any(target_os = "linux", target_os = "android"))]
mod os {
    pub const AF_INET: u16 = 2;
    pub const AF_INET6: u16 = 10;

    #[repr(C)]
    pub struct SockaddrIn {
        pub family: u16,
        pub port: [u8; 2],
        pub addr: [u8; 4],
        pub zero: [u8; 8],
    }

    #[repr(C)]
    pub struct SockaddrIn6 {
        pub family: u16,
        pub port: [u8; 2],
        pub flowinfo: u32,
        pub addr: [u8; 16],
        pub scope_id: u32,
    }

    pub fn family(storage: &[u8]) -> u16 {
        u16::from_ne_bytes([storage[0], storage[1]])
    }

    pub fn v4(family: u16) -> SockaddrIn {
        SockaddrIn {
            family,
            port: [0; 2],
            addr: [0; 4],
            zero: [0; 8],
        }
    }

    pub fn v6(family: u16) -> SockaddrIn6 {
        SockaddrIn6 {
            family,
            port: [0; 2],
            flowinfo: 0,
            addr: [0; 16],
            scope_id: 0,
        }
    }
}

#[cfg(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "freebsd",
    target_os = "netbsd",
    target_os = "openbsd"
))]
mod os {
    pub const AF_INET: u16 = 2;
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    pub const AF_INET6: u16 = 30;
    #[cfg(target_os = "freebsd")]
    pub const AF_INET6: u16 = 28;
    #[cfg(any(target_os = "netbsd", target_os = "openbsd"))]
    pub const AF_INET6: u16 = 24;

    #[repr(C)]
    pub struct SockaddrIn {
        pub len: u8,
        pub family: u8,
        pub port: [u8; 2],
        pub addr: [u8; 4],
        pub zero: [u8; 8],
    }

    #[repr(C)]
    pub struct SockaddrIn6 {
        pub len: u8,
        pub family: u8,
        pub port: [u8; 2],
        pub flowinfo: u32,
        pub addr: [u8; 16],
        pub scope_id: u32,
    }

    pub fn family(storage: &[u8]) -> u16 {
        u16::from(storage[1])
    }

    pub fn v4(family: u16) -> SockaddrIn {
        SockaddrIn {
            len: std::mem::size_of::<SockaddrIn>() as u8,
            family: family as u8,
            port: [0; 2],
            addr: [0; 4],
            zero: [0; 8],
        }
    }

    pub fn v6(family: u16) -> SockaddrIn6 {
        SockaddrIn6 {
            len: std::mem::size_of::<SockaddrIn6>() as u8,
            family: family as u8,
            port: [0; 2],
            flowinfo: 0,
            addr: [0; 16],
            scope_id: 0,
        }
    }
}

use os::{AF_INET, AF_INET6, SockaddrIn, SockaddrIn6};

/// `struct sockaddr_storage`: 128 bytes, aligned for any address type.
#[repr(C, align(8))]
pub struct Storage {
    bytes: [u8; 128],
}

const _: () = assert!(size_of::<SockaddrIn>() == 16);
const _: () = assert!(size_of::<SockaddrIn6>() == 28);
const _: () = assert!(size_of::<SockaddrIn6>() <= size_of::<Storage>());

impl Storage {
    pub fn zeroed() -> Self {
        Self { bytes: [0; 128] }
    }

    pub fn capacity() -> c_int {
        size_of::<Self>() as c_int
    }

    pub fn as_ptr(&self) -> *const crate::sys::sockaddr {
        self.bytes.as_ptr().cast()
    }

    pub fn as_mut_ptr(&mut self) -> *mut crate::sys::sockaddr {
        self.bytes.as_mut_ptr().cast()
    }

    /// The address and its length for `srt_bind` / `srt_connect`.
    pub fn from_std(addr: &SocketAddr) -> (Self, c_int) {
        let mut s = Self::zeroed();
        let len = match addr {
            SocketAddr::V4(a) => {
                let mut sin = os::v4(AF_INET);
                sin.port = a.port().to_be_bytes();
                sin.addr = a.ip().octets();
                s.write(&sin);
                size_of::<SockaddrIn>()
            }
            SocketAddr::V6(a) => {
                let mut sin6 = os::v6(AF_INET6);
                sin6.port = a.port().to_be_bytes();
                sin6.flowinfo = a.flowinfo().to_be();
                sin6.addr = a.ip().octets();
                sin6.scope_id = a.scope_id();
                s.write(&sin6);
                size_of::<SockaddrIn6>()
            }
        };
        (s, len as c_int)
    }

    fn write<T>(&mut self, v: &T) {
        // SAFETY: T is one of the plain-old-data sockaddr structs above
        // (checked smaller than the storage); copying its bytes into the
        // byte array is a plain memcpy without alignment requirements.
        let src =
            unsafe { std::slice::from_raw_parts((v as *const T).cast::<u8>(), size_of::<T>()) };
        self.bytes[..src.len()].copy_from_slice(src);
    }

    /// Parses the first `len` bytes. `None` for an unknown family or a
    /// short length.
    pub fn to_std(&self, len: usize) -> Option<SocketAddr> {
        let b = &self.bytes[..len.min(self.bytes.len())];
        if b.len() < 2 {
            return None;
        }
        let family = os::family(b);
        let port = |o: usize| u16::from_be_bytes([b[o], b[o + 1]]);
        if family == AF_INET && b.len() >= size_of::<SockaddrIn>() {
            let ip = Ipv4Addr::new(b[4], b[5], b[6], b[7]);
            Some(SocketAddr::V4(SocketAddrV4::new(ip, port(2))))
        } else if family == AF_INET6 && b.len() >= size_of::<SockaddrIn6>() {
            let flow = u32::from_be_bytes([b[4], b[5], b[6], b[7]]);
            let mut ip = [0u8; 16];
            ip.copy_from_slice(&b[8..24]);
            let scope = u32::from_ne_bytes([b[24], b[25], b[26], b[27]]);
            Some(SocketAddr::V6(SocketAddrV6::new(
                Ipv6Addr::from(ip),
                port(2),
                flow,
                scope,
            )))
        } else {
            None
        }
    }

    /// Reads an address libsrt hands to a callback (`const struct
    /// sockaddr*`), using the family to pick the length.
    ///
    /// # Safety
    ///
    /// `ptr` is null or points to a valid `sockaddr_in` or `sockaddr_in6`
    /// (as libsrt guarantees for the listen callback's `peeraddr`).
    pub unsafe fn read_raw(ptr: *const crate::sys::sockaddr) -> Option<SocketAddr> {
        if ptr.is_null() {
            return None;
        }
        let bytes = ptr.cast::<u8>();
        // SAFETY: every sockaddr starts with at least 2 bytes of family.
        let head = unsafe { std::slice::from_raw_parts(bytes, 2) };
        let len = match os::family(head) {
            AF_INET => size_of::<SockaddrIn>(),
            AF_INET6 => size_of::<SockaddrIn6>(),
            _ => return None,
        };
        let mut s = Self::zeroed();
        // SAFETY: the caller guarantees a full address of this family.
        let src = unsafe { std::slice::from_raw_parts(bytes, len) };
        s.bytes[..len].copy_from_slice(src);
        s.to_std(len)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        for a in ["127.0.0.1:9000", "0.0.0.0:0", "[::1]:1234", "[fe80::1%3]:7"] {
            let addr: SocketAddr = a.parse().unwrap();
            let (s, len) = Storage::from_std(&addr);
            assert_eq!(s.to_std(len as usize), Some(addr), "{a}");
            // SAFETY: s holds a valid address written above.
            assert_eq!(unsafe { Storage::read_raw(s.as_ptr()) }, Some(addr));
        }
        assert_eq!(Storage::zeroed().to_std(128), None);
    }
}
