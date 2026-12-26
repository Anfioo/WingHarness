//! Virtual-key normalization and reserved/unassigned VK policy.
//!
//! Mirrors the behaviour of the reference keyboard hook without copying its
//! source: only the extended numpad Enter receives a synthetic statistics VK.

pub const STATS_VK_MAX: usize = 512;
/// Synthetic statistics VK for the numpad Enter (`VK_RETURN` + extended flag).
pub const VK_NUMPAD_RETURN: u32 = 0x10D;

const VK_RETURN: u32 = 0x0D;

/// Maps the extended numpad Enter to `0x10D`; all other VK codes pass through.
pub fn normalize_stats_vk(vk_code: u32, extended: bool) -> u32 {
    if vk_code == VK_RETURN && extended {
        VK_NUMPAD_RETURN
    } else {
        vk_code
    }
}

/// Whether a raw VK is reserved, unassigned, or otherwise excluded from stats.
pub fn is_reserved_or_unassigned(vk: u32) -> bool {
    if vk == 0x00 || vk > 0xFF {
        return true;
    }
    matches!(
        vk,
        0x07 | 0x0A
            | 0x0B
            | 0x0E
            | 0x0F
            | 0x16
            | 0x1A
            | 0x3A..=0x40
            | 0x5E
            | 0x88..=0x8F
            | 0x97..=0x9F
            | 0xB8
            | 0xB9
            | 0xC1..=0xDA
            | 0xE0
            | 0xE7
            | 0xE8
            | 0xFC..=0xFF
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_maps_only_extended_return() {
        assert_eq!(normalize_stats_vk(VK_RETURN, true), VK_NUMPAD_RETURN);
        assert_eq!(normalize_stats_vk(VK_RETURN, false), VK_RETURN);
        assert_eq!(normalize_stats_vk(0x41, true), 0x41);
        assert_eq!(normalize_stats_vk(0x20, false), 0x20);
        assert_eq!(normalize_stats_vk(0xE8, true), 0xE8);
        assert_eq!(normalize_stats_vk(u32::MAX, true), u32::MAX);
    }

    #[test]
    fn reserved_ranges_and_single_values() {
        for vk in [
            0x00,
            0x07,
            0x0A,
            0x0B,
            0x0E,
            0x0F,
            0x16,
            0x1A,
            0x3A,
            0x3F,
            0x40,
            0x5E,
            0x88,
            0x8F,
            0x97,
            0x9F,
            0xB8,
            0xB9,
            0xC1,
            0xDA,
            0xE0,
            0xE7,
            0xE8,
            0xFC,
            0xFD,
            0xFE,
            0xFF,
            0x100,
            0x10D,
            u32::MAX,
        ] {
            assert!(
                is_reserved_or_unassigned(vk),
                "vk=0x{vk:X} should be reserved"
            );
        }
    }

    #[test]
    fn common_keys_are_not_reserved() {
        for vk in [
            0x01, 0x08, 0x09, 0x0D, 0x10, 0x20, 0x30, 0x41, 0x5A, 0x7A, 0x87, 0x90, 0xA0, 0xBA,
            0xDB, 0xDF, 0xE1, 0xFB,
        ] {
            assert!(
                !is_reserved_or_unassigned(vk),
                "vk=0x{vk:X} should not be reserved"
            );
        }
    }

    #[test]
    fn reserved_range_boundaries_are_exact() {
        for vk in [
            0x06, 0x08, 0x39, 0x41, 0x5D, 0x5F, 0x87, 0x90, 0x96, 0xA0, 0xB7, 0xBA, 0xC0, 0xDB,
            0xDF, 0xE1, 0xE6, 0xE9, 0xFB,
        ] {
            assert!(
                !is_reserved_or_unassigned(vk),
                "vk=0x{vk:X} is just outside a reserved range"
            );
        }
        assert_eq!(STATS_VK_MAX, 512);
        assert_eq!(VK_NUMPAD_RETURN, 269);
    }
}
