//! Lock-free bitmap tracking physical key press state to filter OS auto-repeat.
//!
//! Tracks 512 virtual-key slots (standard VK 0x00..=0xFF plus synthetic extended
//! codes such as `0x10D` for the numpad Enter key) in eight 64-bit atomic words.

use std::sync::atomic::{AtomicU64, Ordering};

const WORD_COUNT: usize = 8;
const BITS_PER_WORD: u32 = 64;
const MAX_TRACKED_SLOTS: usize = WORD_COUNT * BITS_PER_WORD as usize;

/// A cache-line-sized bitmap of physically pressed keys.
pub struct KeyPressRepeatFilter {
    pressed_bits: [AtomicU64; WORD_COUNT],
}

impl KeyPressRepeatFilter {
    /// Creates an empty press bitmap in a const context.
    pub const fn new() -> Self {
        Self {
            pressed_bits: [const { AtomicU64::new(0) }; WORD_COUNT],
        }
    }

    fn slot_coords(stats_vk: u32) -> Option<(usize, u64)> {
        let slot = stats_vk as usize;
        if slot >= MAX_TRACKED_SLOTS {
            return None;
        }
        Some((slot >> 6, 1u64 << (slot & 63)))
    }

    /// Handles a key-down (including OS auto-repeat). Returns `true` when the
    /// press should be counted: the first physical press always counts, while
    /// repeats only count when `count_key_repeat` is enabled.
    pub fn on_key_down(&self, stats_vk: u32, count_key_repeat: bool) -> bool {
        let Some((word_idx, bit)) = Self::slot_coords(stats_vk) else {
            return false;
        };
        let prev = self.pressed_bits[word_idx].fetch_or(bit, Ordering::AcqRel);
        let was_already_down = (prev & bit) != 0;
        !was_already_down || count_key_repeat
    }

    /// Clears the press bit for a key-up. Call unconditionally for every
    /// physical key-up so a lost repeat never leaves a stuck press bit.
    pub fn on_key_up(&self, stats_vk: u32) {
        if let Some((word_idx, bit)) = Self::slot_coords(stats_vk) {
            self.pressed_bits[word_idx].fetch_and(!bit, Ordering::AcqRel);
        }
    }

    /// Atomically clears all tracked slots (hook pause/reinstall or reset).
    pub fn reset_all(&self) {
        for word in &self.pressed_bits {
            word.store(0, Ordering::Release);
        }
    }

    /// Returns whether `stats_vk` is currently marked as pressed.
    pub fn is_pressed(&self, stats_vk: u32) -> bool {
        match Self::slot_coords(stats_vk) {
            Some((word_idx, bit)) => {
                (self.pressed_bits[word_idx].load(Ordering::Acquire) & bit) != 0
            }
            None => false,
        }
    }

    /// Returns every slot whose press bit is currently set, in ascending order.
    pub fn pressed_slots(&self) -> Vec<u32> {
        let mut slots = Vec::new();
        for (word_idx, word) in self.pressed_bits.iter().enumerate() {
            let mut bits = word.load(Ordering::Acquire);
            while bits != 0 {
                let bit = bits.trailing_zeros();
                slots.push(word_idx as u32 * BITS_PER_WORD + bit);
                bits &= bits - 1;
            }
        }
        slots
    }
}

impl Default for KeyPressRepeatFilter {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_press_counts_and_repeat_is_filtered_by_default() {
        let filter = KeyPressRepeatFilter::new();
        assert!(filter.on_key_down(0x41, false));
        assert!(filter.is_pressed(0x41));
        assert!(!filter.on_key_down(0x41, false));
        assert!(!filter.on_key_down(0x41, false));
    }

    #[test]
    fn repeat_counts_only_when_enabled() {
        let filter = KeyPressRepeatFilter::new();
        assert!(filter.on_key_down(0x41, true));
        assert!(filter.on_key_down(0x41, true));
        assert!(!filter.on_key_down(0x41, false));
        assert!(filter.on_key_down(0x41, true));
        assert!(!filter.on_key_down(0x41, false));
    }

    #[test]
    fn key_up_allows_the_next_press_to_count() {
        let filter = KeyPressRepeatFilter::new();
        assert!(filter.on_key_down(0x10D, false));
        assert!(!filter.on_key_down(0x10D, false));
        filter.on_key_up(0x10D);
        assert!(!filter.is_pressed(0x10D));
        assert!(filter.on_key_down(0x10D, false));
    }

    #[test]
    fn out_of_range_slots_are_ignored() {
        let filter = KeyPressRepeatFilter::new();
        for vk in [512, 513, 1024, u32::MAX] {
            assert!(!filter.on_key_down(vk, true));
            assert!(!filter.is_pressed(vk));
            filter.on_key_up(vk);
        }
        assert!(filter.on_key_down(511, false));
        assert!(!filter.on_key_down(511, false));
        filter.on_key_up(511);
        assert!(filter.on_key_down(511, false));
    }

    #[test]
    fn reset_all_clears_every_word() {
        let filter = KeyPressRepeatFilter::new();
        for vk in [0, 63, 64, 127, 255, 269, 511] {
            assert!(filter.on_key_down(vk, false));
            assert!(filter.is_pressed(vk));
        }
        filter.reset_all();
        for vk in [0, 63, 64, 127, 255, 269, 511] {
            assert!(!filter.is_pressed(vk));
            assert!(filter.on_key_down(vk, false));
        }
    }

    #[test]
    fn words_do_not_interfere() {
        let filter = KeyPressRepeatFilter::new();
        assert!(filter.on_key_down(63, false));
        assert!(filter.on_key_down(64, false));
        assert!(!filter.on_key_down(63, false));
        filter.on_key_up(63);
        assert!(filter.is_pressed(64));
        assert!(!filter.is_pressed(63));
        assert!(filter.on_key_down(63, false));
    }

    #[test]
    fn pressed_slots_lists_combo_keys_in_ascending_order() {
        let filter = KeyPressRepeatFilter::new();
        assert!(filter.pressed_slots().is_empty());
        assert!(filter.on_key_down(0x57, false)); // W
        assert!(filter.on_key_down(0x10, false)); // Shift
        assert!(filter.on_key_down(0x10D, false)); // Numpad Enter
        assert!(filter.on_key_down(0, false)); // slot 0
        assert_eq!(filter.pressed_slots(), vec![0, 0x10, 0x57, 0x10D]);
        filter.on_key_up(0x10);
        assert_eq!(filter.pressed_slots(), vec![0, 0x57, 0x10D]);
        filter.reset_all();
        assert!(filter.pressed_slots().is_empty());
    }

    #[test]
    fn key_up_without_a_press_is_harmless() {
        let filter = KeyPressRepeatFilter::new();
        filter.on_key_up(0x41);
        filter.on_key_up(511);
        filter.on_key_up(512);
        assert!(!filter.is_pressed(0x41));
        assert!(filter.on_key_down(0x41, false));
        assert!(!filter.on_key_down(0x41, false));
        // A repeated key-up clears the bit exactly once and keeps it cleared.
        filter.on_key_up(0x41);
        filter.on_key_up(0x41);
        assert!(!filter.is_pressed(0x41));
        assert!(filter.on_key_down(0x41, false));
    }
}
