//! The process-wide vault engine.
//!
//! A0 ships a compiling stub: the global slot, the frozen method surface and the
//! free functions module crates call. Every operation reports `not-implemented`
//! until B1 fills in the unlocked state, the crypto and the store. From W1 on
//! B1 owns the internals of this file; the public signatures and the module-level
//! free functions are frozen.

use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use zeroize::Zeroizing;

use crate::error::{VaultError, VaultResult};
use crate::models::{
    VaultEntryView, VaultModule, VaultSetInput, VaultStatus,
};

/// The in-memory lock state. B1 replaces this with the unlocked master key and
/// the decrypted entries; the stub only tracks the two flags.
#[allow(dead_code)]
struct LockState {
    initialized: bool,
    unlocked: bool,
}

/// The global engine. The fields are the state B1 fills in; the stub keeps them
/// so the type and its synchronization are already right.
#[allow(dead_code)]
pub struct VaultEngine {
    state: Mutex<LockState>,
    /// Unix milliseconds of the last explicit `vault_touch`.
    last_activity: AtomicI64,
    /// Deadline of the 120-second reveal authorization window.
    reveal_until: Mutex<Option<Instant>>,
    /// Fallback idle timeout in minutes; `vault_status` overrides it from config.
    auto_lock_minutes: AtomicU64,
}

static ENGINE: OnceLock<VaultEngine> = OnceLock::new();

/// Publishes the data directory and returns the one engine for this process.
///
/// The root crate calls this once from `.setup()`; later calls are ignored, so
/// the first directory and timeout win. It never panics.
pub fn init(dir: PathBuf, auto_lock_minutes: u64) -> &'static VaultEngine {
    let _ = crate::paths::CONFIG_DIR.set(dir);
    ENGINE.get_or_init(|| VaultEngine {
        state: Mutex::new(LockState {
            initialized: false,
            unlocked: false,
        }),
        last_activity: AtomicI64::new(now_millis()),
        reveal_until: Mutex::new(None),
        auto_lock_minutes: AtomicU64::new(auto_lock_minutes),
    })
}

/// The global engine, if `init` has run.
pub fn try_global() -> Option<&'static VaultEngine> {
    ENGINE.get()
}

/// The global engine, or `not-initialized` when the root crate never called
/// [`init`].
pub fn global() -> VaultResult<&'static VaultEngine> {
    ENGINE.get().ok_or_else(VaultError::not_initialized)
}

impl VaultEngine {
    pub fn status(&self) -> VaultResult<VaultStatus> {
        Err(VaultError::not_implemented())
    }

    pub fn init_vault(&self, _password: &str, _remember: bool) -> VaultResult<VaultStatus> {
        Err(VaultError::not_implemented())
    }

    pub fn unlock(&self, _password: &str, _remember: bool) -> VaultResult<VaultStatus> {
        Err(VaultError::not_implemented())
    }

    pub fn lock(&self, _forget: bool) -> VaultResult<VaultStatus> {
        Err(VaultError::not_implemented())
    }

    pub fn list(&self) -> VaultResult<Vec<VaultEntryView>> {
        Err(VaultError::not_implemented())
    }

    pub fn reveal(&self, _id: &str, _password: &str) -> VaultResult<String> {
        Err(VaultError::not_implemented())
    }

    pub fn set(
        &self,
        _input: VaultSetInput,
        _password: Option<&str>,
    ) -> VaultResult<VaultEntryView> {
        Err(VaultError::not_implemented())
    }

    pub fn remove(&self, _id: &str, _password: Option<&str>) -> VaultResult<()> {
        Err(VaultError::not_implemented())
    }

    pub fn change_password(
        &self,
        _old: &str,
        _new: &str,
        _remember: bool,
    ) -> VaultResult<VaultStatus> {
        Err(VaultError::not_implemented())
    }

    /// Resets the idle timer. Unlike the other operations this cannot fail.
    pub fn touch(&self) {
        self.last_activity.store(now_millis(), Ordering::Relaxed);
    }

    /// Whether the idle timeout has elapsed; the root task locks on `true`.
    pub fn idle_check(&self, _auto_lock_minutes: u64) -> VaultResult<bool> {
        Err(VaultError::not_implemented())
    }

    pub fn secret(
        &self,
        _module: VaultModule,
        _owner: &str,
        _field: &str,
    ) -> VaultResult<Option<Zeroizing<String>>> {
        Err(VaultError::not_implemented())
    }

    pub fn set_secret(&self, _input: VaultSetInput) -> VaultResult<()> {
        Err(VaultError::not_implemented())
    }

    pub fn remove_secret(
        &self,
        _module: VaultModule,
        _owner: &str,
        _field: &str,
    ) -> VaultResult<()> {
        Err(VaultError::not_implemented())
    }

    pub fn remove_owner(&self, _module: VaultModule, _owner: &str) -> VaultResult<()> {
        Err(VaultError::not_implemented())
    }
}

/// Read one secret through the global engine.
pub fn secret(
    module: VaultModule,
    owner: &str,
    field: &str,
) -> VaultResult<Option<Zeroizing<String>>> {
    global()?.secret(module, owner, field)
}

/// Upsert one secret through the global engine.
pub fn set_secret(input: VaultSetInput) -> VaultResult<()> {
    global()?.set_secret(input)
}

/// Remove every entry of one module and owner through the global engine.
pub fn remove_owner(module: VaultModule, owner: &str) -> VaultResult<()> {
    global()?.remove_owner(module, owner)
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}
