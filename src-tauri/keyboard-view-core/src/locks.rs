use crate::models::KeyboardLockStates;

/// A0 stub. B3 reads the Caps/Num/Scroll lock indicators on Windows.
pub fn read() -> KeyboardLockStates {
    KeyboardLockStates::default()
}
