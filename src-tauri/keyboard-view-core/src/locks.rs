//! Caps Lock, Num Lock and Scroll Lock indicator states.

use crate::models::KeyboardLockStates;

/// Read the current state of the three keyboard lock indicators.
///
/// Uses the Win32 keyboard message state on Windows; other platforms return
/// all false since the indicators are unavailable there.
pub fn read() -> KeyboardLockStates {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetKeyState, VK_CAPITAL, VK_NUMLOCK, VK_SCROLL,
        };

        const LOCK_STATE_ON: i16 = 0x0001;
        KeyboardLockStates {
            caps_lock: (unsafe { GetKeyState(VK_CAPITAL.0 as i32) } & LOCK_STATE_ON) != 0,
            num_lock: (unsafe { GetKeyState(VK_NUMLOCK.0 as i32) } & LOCK_STATE_ON) != 0,
            scroll_lock: (unsafe { GetKeyState(VK_SCROLL.0 as i32) } & LOCK_STATE_ON) != 0,
        }
    }
    #[cfg(not(windows))]
    {
        KeyboardLockStates::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_lock_states_does_not_panic() {
        let states = read();
        #[cfg(not(windows))]
        assert_eq!(states, KeyboardLockStates::default());
        #[cfg(windows)]
        let _ = states;
    }
}
