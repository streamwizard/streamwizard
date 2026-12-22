// SPDX-License-Identifier: MIT
//! Serial-number arithmetic for wrapping `u32` counters (`seq`,
//! `frame_seq`).
//!
//! Internally the reliability code works on 64-bit "extended" numbers
//! whose low 32 bits are the wire value, so ordering and distances need no
//! wrapping logic. A wire value is extended relative to a nearby reference:
//! it is taken as the closest value, at most 2^31 before or after it (the
//! same rule as the ACK ranges in §4.4).

/// Signed distance from `reference` to `x`, in `-2^31..2^31`.
pub(crate) fn diff(x: u32, reference: u32) -> i64 {
    i64::from(x.wrapping_sub(reference) as i32)
}

/// Extends the wire value `x` relative to the extended reference
/// `reference_ext`. Extended numbers start at [`EXT_START`] or above, so
/// the result never underflows.
pub(crate) fn extend(x: u32, reference_ext: u64) -> u64 {
    let d = diff(x, reference_ext as u32);
    reference_ext.wrapping_add_signed(d)
}

/// First extended value: 2^32 plus the wire value, so stepping back up to
/// 2^31 stays positive.
pub(crate) fn first_ext(x: u32) -> u64 {
    (1u64 << 32) | u64::from(x)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diff_wraps() {
        assert_eq!(diff(5, 3), 2);
        assert_eq!(diff(3, 5), -2);
        assert_eq!(diff(0, u32::MAX), 1);
        assert_eq!(diff(u32::MAX, 0), -1);
        assert_eq!(diff(1 << 31, 0), -(1 << 31));
    }

    #[test]
    fn extend_across_wrap() {
        let r = first_ext(u32::MAX - 1);
        assert_eq!(extend(u32::MAX - 1, r), r);
        assert_eq!(extend(u32::MAX, r), r + 1);
        assert_eq!(extend(0, r), r + 2);
        assert_eq!(extend(3, r), r + 5);
        assert_eq!(extend(u32::MAX - 10, r), r - 9);
        assert_eq!(extend(3, r) as u32, 3);
    }
}
