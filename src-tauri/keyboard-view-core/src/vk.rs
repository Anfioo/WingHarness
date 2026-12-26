/// A0 stub. B1 fills in the VK normalization and reserved-range policy.
pub const STATS_VK_MAX: usize = 512;
pub const VK_NUMPAD_RETURN: u32 = 0x10D;

pub fn normalize_stats_vk(vk_code: u32, _extended: bool) -> u32 {
    vk_code
}

pub fn is_reserved_or_unassigned(_vk: u32) -> bool {
    false
}
