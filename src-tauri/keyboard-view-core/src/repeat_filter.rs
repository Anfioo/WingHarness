/// A0 stub. B1 replaces the internals with the `[AtomicU64; 8]` press bitmap.
pub struct KeyPressRepeatFilter;

impl KeyPressRepeatFilter {
    pub const fn new() -> Self {
        Self
    }

    pub fn on_key_down(&self, _stats_vk: u32, _count_key_repeat: bool) -> bool {
        false
    }

    pub fn on_key_up(&self, _stats_vk: u32) {}

    pub fn reset_all(&self) {}

    pub fn is_pressed(&self, _stats_vk: u32) -> bool {
        false
    }
}

impl Default for KeyPressRepeatFilter {
    fn default() -> Self {
        Self::new()
    }
}
