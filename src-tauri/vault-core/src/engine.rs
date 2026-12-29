//! The process-wide vault engine.
//!
//! One [`VaultEngine`] owns the data directory, the in-memory unlocked state and
//! the window session that authorizes viewing and editing entries. The root
//! crate calls [`init`] once from `.setup()`; module crates reach the same
//! engine through the free [`secret`] / [`set_secret`] / [`set_many`] /
//! [`remove_owner`] functions, so no module has to hold Tauri state.
//!
//! ## Lock discipline
//!
//! `state` only guards the in-memory values and is held for a few instructions
//! at a time. Argon2 derivation, file IO and keychain calls happen outside it;
//! `op_lock` serializes whole write operations so two concurrent updates cannot
//! lose each other, and it is never held while `state` is held.
//!
//! ## Locking and automatic unlocking
//!
//! `lock(false)` drops the key and every decrypted entry (their `Zeroizing`
//! wrappers wipe them) but keeps the OS-keychain entry, so module reads can
//! transparently unlock again with the stored key. Viewing plaintext in the
//! vault window is gated by a session bound to that window's label: the page
//! never auto-unlocks, the session starts only when the user types the password
//! there, and closing the window ends it without locking the vault for the
//! modules.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use zeroize::Zeroizing;

use crate::crypto::{self, Header, KEY_LEN};
use crate::error::{VaultError, VaultResult};
use crate::keychain;
use crate::models::{
    entry_id, VaultEntry, VaultEntryView, VaultModule, VaultSetInput, VaultStatus,
};
use crate::store::{self, StoredVault};

/// Minimum length of a vault password, in characters.
const MIN_PASSWORD_CHARS: usize = 12;

/// Milliseconds in one minute.
const MINUTE_MILLIS: i64 = 60_000;

/// The unlocked master key, header and decrypted entries.
struct Unlocked {
    key: Zeroizing<[u8; KEY_LEN]>,
    header: Header,
    entries: HashMap<String, VaultEntry>,
    /// Unix milliseconds when this session was opened.
    #[allow(dead_code)]
    opened_at: i64,
}

struct LockState {
    initialized: bool,
    unlocked: Option<Unlocked>,
    remembered: bool,
    /// The window label that unlocked the vault for viewing, if any. Bound to
    /// one window: revealing and editing require it, and closing that window
    /// clears it without locking the vault for the modules.
    session: Option<String>,
}

/// The global engine.
pub struct VaultEngine {
    dir: PathBuf,
    /// Whether this engine may touch the OS keychain. Isolated test engines set
    /// this to `false` so they never read or write the user's real credentials.
    allow_keychain: bool,
    state: Mutex<LockState>,
    /// Serializes whole write operations; never held together with `state`.
    op_lock: Mutex<()>,
    /// Unix milliseconds of the last explicit activity.
    last_activity: AtomicI64,
    /// Fallback idle timeout in minutes; `vault_status` overrides it from config.
    auto_lock_minutes: AtomicU64,
}

static ENGINE: OnceLock<VaultEngine> = OnceLock::new();

impl fmt::Debug for VaultEngine {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let flags = self
            .state
            .lock()
            .map(|state| {
                (
                    state.initialized,
                    state.unlocked.is_some(),
                    state.remembered,
                )
            })
            .unwrap_or((false, false, false));
        formatter
            .debug_struct("VaultEngine")
            .field("dir", &self.dir)
            .field("initialized", &flags.0)
            .field("unlocked", &flags.1)
            .field("remembered", &flags.2)
            .finish()
    }
}

/// Publishes the data directory and returns the one engine for this process.
///
/// The root crate calls this once from `.setup()`; later calls are ignored, so
/// the first directory and timeout win. If the vault exists and the OS keychain
/// holds a key for it, the engine starts unlocked. It never panics.
pub fn init(dir: PathBuf, auto_lock_minutes: u64) -> &'static VaultEngine {
    let _ = crate::paths::CONFIG_DIR.set(dir.clone());
    ENGINE.get_or_init(|| {
        let engine = VaultEngine::new(dir, auto_lock_minutes, true);
        engine.auto_unlock_on_startup();
        engine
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
    fn new(dir: PathBuf, auto_lock_minutes: u64, allow_keychain: bool) -> Self {
        let initialized = dir.join(crate::paths::VAULT_FILE).exists();
        Self {
            dir,
            allow_keychain,
            state: Mutex::new(LockState {
                initialized,
                unlocked: None,
                remembered: false,
                session: None,
            }),
            op_lock: Mutex::new(()),
            last_activity: AtomicI64::new(now_millis()),
            auto_lock_minutes: AtomicU64::new(auto_lock_minutes),
        }
    }

    fn vault_file(&self) -> PathBuf {
        self.dir.join(crate::paths::VAULT_FILE)
    }

    // ---------------------------------------------------------------- status

    pub fn status(&self) -> VaultResult<VaultStatus> {
        // A plain stat, outside the state lock.
        let on_disk = self.vault_file().exists();
        let minutes = self.auto_lock_minutes.load(Ordering::Relaxed);
        let mut state = self.lock_state()?;
        if on_disk {
            state.initialized = true;
        }
        let unlocked = state.unlocked.is_some();
        let idle_deadline = if unlocked && minutes > 0 {
            Some(self.last_activity.load(Ordering::Relaxed) + minutes as i64 * MINUTE_MILLIS)
        } else {
            None
        };
        Ok(VaultStatus {
            initialized: state.initialized,
            unlocked,
            session: unlocked && state.session.is_some(),
            remembered: state.remembered,
            auto_lock_minutes: minutes,
            idle_deadline,
        })
    }

    /// Status with an explicit idle timeout.
    ///
    /// The root crate reads the current timeout from `config.json`, so the
    /// returned `autoLockMinutes` and `idleDeadline` always describe the same
    /// setting even after the user changes it without a restart.
    pub fn status_with_minutes(&self, auto_lock_minutes: u64) -> VaultResult<VaultStatus> {
        let mut status = self.status()?;
        status.auto_lock_minutes = auto_lock_minutes;
        status.idle_deadline = if status.unlocked && auto_lock_minutes > 0 {
            Some(
                self.last_activity.load(Ordering::Relaxed)
                    + auto_lock_minutes as i64 * MINUTE_MILLIS,
            )
        } else {
            None
        };
        Ok(status)
    }

    // ------------------------------------------------------------- open/lock

    pub fn init_vault(&self, password: &str, remember: bool) -> VaultResult<VaultStatus> {
        self.initialize(password, remember, true)
    }

    fn initialize(
        &self,
        password: &str,
        remember: bool,
        enforce_policy: bool,
    ) -> VaultResult<VaultStatus> {
        if enforce_policy {
            validate_password(password)?;
        }

        let _guard = self.lock_operations()?;
        let path = self.vault_file();
        if path.exists() {
            return Err(VaultError::already_initialized());
        }
        std::fs::create_dir_all(&self.dir).map_err(|error| {
            VaultError::io(format!("Failed to create {}: {error}", self.dir.display()))
        })?;

        let (header, key) = crypto::create_header(password.as_bytes(), 0)?;
        let sealed = crypto::seal_entries(&key, &header, &[])?;
        store::save(&path, &header, &sealed)?;

        {
            let mut state = self.lock_state()?;
            state.initialized = true;
            state.unlocked = Some(Unlocked {
                key: key.clone(),
                header,
                entries: HashMap::new(),
                opened_at: now_millis(),
            });
            state.session = None;
            state.remembered = false;
        }
        self.touch();

        if remember {
            self.remember_key(&key);
        } else if self.allow_keychain {
            // A fresh vault must not inherit a stale key from a deleted one.
            let _ = keychain::clear();
            self.set_remembered(false);
        }
        self.status()
    }

    pub fn unlock(&self, password: &str, remember: bool) -> VaultResult<VaultStatus> {
        let _guard = self.lock_operations()?;
        self.open_with_password(password)?;
        self.touch();

        if remember {
            let key = self.engine_key()?;
            self.remember_key(&key);
        }
        // remember = false leaves an existing device key untouched: the locked
        // page always unlocks this way and the "remembered" flag must survive.
        self.status()
    }

    pub fn lock(&self, forget: bool) -> VaultResult<VaultStatus> {
        let _guard = self.lock_operations()?;
        {
            let mut state = self.lock_state()?;
            // Dropping Unlocked wipes the key and every entry value.
            state.unlocked = None;
            state.session = None;
        }

        if forget {
            if self.allow_keychain {
                match keychain::clear() {
                    Ok(()) => self.set_remembered(false),
                    // The vault is already locked in memory; report the keychain
                    // failure without undoing that.
                    Err(error) => return Err(error),
                }
            } else {
                self.set_remembered(false);
            }
        }
        self.status()
    }

    // --------------------------------------------------------------- reading

    pub fn list(&self) -> VaultResult<Vec<VaultEntryView>> {
        let state = self.lock_state()?;
        if !state.initialized {
            return Err(VaultError::not_initialized());
        }
        let unlocked = state.unlocked.as_ref().ok_or_else(VaultError::locked)?;
        let mut views: Vec<VaultEntryView> =
            unlocked.entries.values().map(VaultEntry::to_view).collect();
        views.sort_by(|left, right| left.id.cmp(&right.id));
        Ok(views)
    }

    pub fn reveal(&self, id: &str, window: &str) -> VaultResult<String> {
        let value = {
            let state = self.lock_state()?;
            if !state.initialized {
                return Err(VaultError::not_initialized());
            }
            if state.session.as_deref() != Some(window) {
                return Err(VaultError::locked());
            }
            let unlocked = state.unlocked.as_ref().ok_or_else(VaultError::locked)?;
            match unlocked.entries.get(id) {
                Some(entry) => entry.value.to_string(),
                None => return Err(VaultError::not_found()),
            }
        };
        self.touch();
        Ok(value)
    }

    /// Open the viewing session for one window. The caller has already proved
    /// the password (init or unlock); the session is what later reveals and
    /// edits in that same window rely on.
    pub fn start_session(&self, window: &str) -> VaultResult<()> {
        let mut state = self.lock_state()?;
        if state.unlocked.is_none() {
            return Err(VaultError::locked());
        }
        state.session = Some(window.to_string());
        Ok(())
    }

    /// End the session of `window`, if it owns one. Closing the vault window
    /// calls this; the vault itself may stay unlocked for the modules. Returns
    /// whether a session was actually cleared.
    pub fn end_session(&self, window: &str) -> bool {
        match self.state.lock() {
            Ok(mut state) if state.session.as_deref() == Some(window) => {
                state.session = None;
                true
            }
            _ => false,
        }
    }

    pub fn secret(
        &self,
        module: VaultModule,
        owner: &str,
        field: &str,
    ) -> VaultResult<Option<Zeroizing<String>>> {
        if !self.is_unlocked()? {
            let _guard = self.lock_operations()?;
            if !self.is_unlocked()? {
                self.try_auto_unlock()?;
            }
        }

        let state = self.lock_state()?;
        if !state.initialized {
            return Err(VaultError::not_initialized());
        }
        let unlocked = state.unlocked.as_ref().ok_or_else(VaultError::locked)?;
        let id = entry_id(module, owner, field);
        Ok(unlocked
            .entries
            .get(&id)
            .map(|entry| Zeroizing::new(entry.value.to_string())))
    }

    // --------------------------------------------------------------- writing

    pub fn set(&self, input: VaultSetInput, window: &str) -> VaultResult<VaultEntryView> {
        self.upsert(input, Some(window))
    }

    pub fn remove(&self, id: &str, window: &str) -> VaultResult<()> {
        let _guard = self.lock_operations()?;
        self.prepare_write(Some(window))?;
        let removed = self.delete_where(|entry| entry.id != id)?;
        if removed == 0 {
            return Err(VaultError::not_found());
        }
        Ok(())
    }

    pub fn change_password(
        &self,
        old: &str,
        new: &str,
        remember: bool,
    ) -> VaultResult<VaultStatus> {
        validate_password(new)?;

        let _guard = self.lock_operations()?;
        let path = self.vault_file();
        let stored = store::load(&path)?.ok_or_else(VaultError::not_initialized)?;

        // The current password is the only proof: the remembered device key
        // opens the vault for module operations, it must never re-key it.
        let key = crypto::verify_password(&stored.header, old.as_bytes())?;

        let entries = crypto::open_entries(&key, &stored.header, &stored.entries)?;
        let (header, new_key) = crypto::create_header(new.as_bytes(), entries.len() as u32)?;
        let sealed = crypto::seal_entries(&new_key, &header, &entries)?;
        // The backup must not stay decryptable by the old password.
        store::save_rekeyed(&path, &header, &sealed)?;

        let mapped = map_entries(entries)?;
        {
            let mut state = self.lock_state()?;
            state.initialized = true;
            state.unlocked = Some(Unlocked {
                key: new_key.clone(),
                header,
                entries: mapped,
                opened_at: now_millis(),
            });
        }
        self.touch();

        if remember {
            self.remember_key(&new_key);
        } else if self.allow_keychain {
            // The old device key cannot open the re-keyed vault any more.
            let _ = keychain::clear();
            self.set_remembered(false);
        }
        self.status()
    }

    pub fn set_secret(&self, input: VaultSetInput) -> VaultResult<()> {
        self.upsert(input, None).map(|_| ())
    }

    /// Upsert many entries with one snapshot and one save.
    ///
    /// The batch is all-or-nothing: every id is validated before the snapshot,
    /// and any later failure leaves both the in-memory state and the file
    /// untouched. A duplicate id inside the batch keeps the last value. Returns
    /// the number of distinct entries written; an empty batch is a no-op.
    pub fn set_many(&self, inputs: Vec<VaultSetInput>) -> VaultResult<usize> {
        if inputs.is_empty() {
            return Ok(0);
        }

        // Validate before taking the snapshot, so a bad id cannot leave a
        // half-applied batch behind.
        let mut keyed: Vec<(String, VaultSetInput)> = Vec::with_capacity(inputs.len());
        for input in inputs {
            let id = entry_id(input.module, &input.owner_id, &input.field);
            if let Some(requested) = &input.id {
                if requested != &id {
                    return Err(VaultError::internal(
                        "The entry id does not match its module, owner and field.",
                    ));
                }
            }
            keyed.push((id, input));
        }

        let _guard = self.lock_operations()?;
        self.prepare_write(None)?;

        let (key, mut header, mut entries) = self.snapshot()?;
        let now = now_millis();
        let mut seen: HashSet<String> = HashSet::with_capacity(keyed.len());
        for (id, input) in keyed {
            let created_at = entries
                .get(&id)
                .map(|entry| entry.created_at)
                .unwrap_or(now);
            let entry = VaultEntry {
                id: id.clone(),
                module: input.module,
                owner_id: input.owner_id,
                field: input.field,
                kind: input.kind,
                label: input.label,
                username: input.username,
                value: input.value,
                created_at,
                updated_at: now,
            };
            // A repeated id overwrites its own earlier value; the set keeps the
            // count at distinct entries.
            seen.insert(id.clone());
            entries.insert(id, entry);
        }
        let written = seen.len();

        header.entry_count = entries.len() as u32;
        crypto::reseal_verifier(&key, &mut header)?;
        let ordered = ordered_entries(&entries);
        let sealed = crypto::seal_entries(&key, &header, &ordered)?;
        drop(ordered);
        store::save(&self.vault_file(), &header, &sealed)?;
        self.replace_state(key, header, entries)?;
        self.touch();
        Ok(written)
    }

    pub fn remove_secret(&self, module: VaultModule, owner: &str, field: &str) -> VaultResult<()> {
        let _guard = self.lock_operations()?;
        self.prepare_write(None)?;
        self.delete_where(|entry| {
            !(entry.module == module && entry.owner_id == owner && entry.field == field)
        })?;
        Ok(())
    }

    pub fn remove_owner(&self, module: VaultModule, owner: &str) -> VaultResult<()> {
        let _guard = self.lock_operations()?;
        self.prepare_write(None)?;
        self.delete_where(|entry| !(entry.module == module && entry.owner_id == owner))?;
        Ok(())
    }

    // ---------------------------------------------------------------- idle

    /// Resets the idle timer. Unlike the other operations this cannot fail.
    pub fn touch(&self) {
        self.last_activity.store(now_millis(), Ordering::Relaxed);
    }

    /// Lock when the idle timeout has elapsed; `true` means the vault was just
    /// locked. `0` never locks automatically.
    pub fn idle_check(&self, auto_lock_minutes: u64) -> VaultResult<bool> {
        if auto_lock_minutes == 0 || !self.is_unlocked()? {
            return Ok(false);
        }
        let deadline = self
            .last_activity
            .load(Ordering::Relaxed)
            .saturating_add(auto_lock_minutes as i64 * MINUTE_MILLIS);
        if now_millis() < deadline {
            return Ok(false);
        }
        self.lock(false)?;
        Ok(true)
    }

    // ------------------------------------------------------------- internals

    fn lock_state(&self) -> VaultResult<MutexGuard<'_, LockState>> {
        self.state
            .lock()
            .map_err(|_| VaultError::internal("The vault state lock was poisoned."))
    }

    fn lock_operations(&self) -> VaultResult<MutexGuard<'_, ()>> {
        self.op_lock
            .lock()
            .map_err(|_| VaultError::internal("The vault operation lock was poisoned."))
    }

    fn is_unlocked(&self) -> VaultResult<bool> {
        Ok(self.lock_state()?.unlocked.is_some())
    }

    fn engine_key(&self) -> VaultResult<Zeroizing<[u8; KEY_LEN]>> {
        self.lock_state()?
            .unlocked
            .as_ref()
            .map(|unlocked| Zeroizing::new(*unlocked.key))
            .ok_or_else(VaultError::locked)
    }

    /// Read the file and derive the key from `password`; IO and Argon2 run with
    /// no lock held, then the state swap is a short critical section.
    fn open_with_password(&self, password: &str) -> VaultResult<()> {
        let stored = store::load(&self.vault_file())?.ok_or_else(VaultError::not_initialized)?;
        let key = crypto::verify_password(&stored.header, password.as_bytes())?;
        self.install(stored, key)
    }

    fn open_with_key(&self, key: &[u8; KEY_LEN]) -> VaultResult<()> {
        let stored = store::load(&self.vault_file())?.ok_or_else(VaultError::not_initialized)?;
        if !crypto::verify_key(&stored.header, key) {
            return Err(VaultError::wrong_password());
        }
        self.install(stored, Zeroizing::new(*key))
    }

    fn install(&self, stored: StoredVault, key: Zeroizing<[u8; KEY_LEN]>) -> VaultResult<()> {
        let entries = crypto::open_entries(&key, &stored.header, &stored.entries)?;
        let mapped = map_entries(entries)?;
        let mut state = self.lock_state()?;
        state.initialized = true;
        state.unlocked = Some(Unlocked {
            key,
            header: stored.header,
            entries: mapped,
            opened_at: now_millis(),
        });
        Ok(())
    }

    fn auto_unlock_on_startup(&self) {
        if !self.allow_keychain || !self.vault_file().exists() {
            return;
        }
        let key = match keychain::load() {
            Ok(Some(key)) => key,
            Ok(None) => return,
            // An unavailable keychain is not an error here: the vault simply
            // stays locked until the user types the password.
            Err(_) => return,
        };
        // Only claim the device key works once it actually opened the file; a
        // stale key must not offer the "reset with this device" flow.
        match self.open_with_key(&Zeroizing::new(key)) {
            Ok(()) => self.set_remembered(true),
            Err(_) => self.set_remembered(false),
        }
    }

    /// Best-effort unlock with the device key, used by module reads. A failure
    /// (stale key, corrupt file, unavailable keychain) just leaves the engine
    /// locked and lets the explicit unlock report the real reason.
    fn try_auto_unlock(&self) -> VaultResult<bool> {
        if !self.allow_keychain || !self.lock_state()?.remembered || !self.vault_file().exists() {
            return Ok(false);
        }
        let key = match keychain::load() {
            Ok(Some(key)) => key,
            Ok(None) => {
                self.set_remembered(false);
                return Ok(false);
            }
            Err(_) => return Ok(false),
        };
        match self.open_with_key(&Zeroizing::new(key)) {
            Ok(()) => Ok(true),
            Err(_) => Ok(false),
        }
    }

    /// Authorize a write. `Some(window)` needs the viewing session of that
    /// window; `None` is a module-internal write, which only needs an unlocked
    /// vault (or the device key to unlock it).
    fn prepare_write(&self, window: Option<&str>) -> VaultResult<()> {
        match window {
            Some(window) => {
                let state = self.lock_state()?;
                if state.unlocked.is_none() || state.session.as_deref() != Some(window) {
                    return Err(VaultError::locked());
                }
                Ok(())
            }
            None => {
                if self.is_unlocked()? {
                    return Ok(());
                }
                if self.try_auto_unlock()? {
                    return Ok(());
                }
                Err(VaultError::locked())
            }
        }
    }

    fn upsert(&self, input: VaultSetInput, window: Option<&str>) -> VaultResult<VaultEntryView> {
        let _guard = self.lock_operations()?;
        self.prepare_write(window)?;

        let id = entry_id(input.module, &input.owner_id, &input.field);
        if let Some(requested) = &input.id {
            if requested != &id {
                return Err(VaultError::internal(
                    "The entry id does not match its module, owner and field.",
                ));
            }
        }

        let (key, mut header, mut entries) = self.snapshot()?;
        let now = now_millis();
        let created_at = entries
            .get(&id)
            .map(|entry| entry.created_at)
            .unwrap_or(now);
        let entry = VaultEntry {
            id: id.clone(),
            module: input.module,
            owner_id: input.owner_id,
            field: input.field,
            kind: input.kind,
            label: input.label,
            username: input.username,
            value: input.value,
            created_at,
            updated_at: now,
        };
        let view = entry.to_view();
        entries.insert(id, entry);

        header.entry_count = entries.len() as u32;
        crypto::reseal_verifier(&key, &mut header)?;
        let ordered = ordered_entries(&entries);
        let sealed = crypto::seal_entries(&key, &header, &ordered)?;
        drop(ordered);
        store::save(&self.vault_file(), &header, &sealed)?;
        self.replace_state(key, header, entries)?;
        self.touch();
        Ok(view)
    }

    /// Keep only entries for which `keep` returns true; rewrite when anything
    /// was removed. Returns how many entries disappeared.
    fn delete_where(&self, keep: impl Fn(&VaultEntry) -> bool) -> VaultResult<usize> {
        let (key, mut header, entries) = self.snapshot()?;
        let before = entries.len();
        let mut kept: HashMap<String, VaultEntry> = entries
            .into_iter()
            .filter(|(_, entry)| keep(entry))
            .collect();
        let removed = before - kept.len();
        if removed == 0 {
            return Ok(0);
        }

        header.entry_count = kept.len() as u32;
        crypto::reseal_verifier(&key, &mut header)?;
        let ordered = ordered_entries(&kept);
        let sealed = crypto::seal_entries(&key, &header, &ordered)?;
        drop(ordered);
        store::save(&self.vault_file(), &header, &sealed)?;
        self.replace_state(key, header, std::mem::take(&mut kept))?;
        self.touch();
        Ok(removed)
    }

    fn snapshot(
        &self,
    ) -> VaultResult<(
        Zeroizing<[u8; KEY_LEN]>,
        Header,
        HashMap<String, VaultEntry>,
    )> {
        let state = self.lock_state()?;
        let unlocked = state.unlocked.as_ref().ok_or_else(VaultError::locked)?;
        Ok((
            Zeroizing::new(*unlocked.key),
            unlocked.header.clone(),
            unlocked.entries.clone(),
        ))
    }

    fn replace_state(
        &self,
        key: Zeroizing<[u8; KEY_LEN]>,
        header: Header,
        entries: HashMap<String, VaultEntry>,
    ) -> VaultResult<()> {
        let mut state = self.lock_state()?;
        let unlocked = state.unlocked.as_mut().ok_or_else(VaultError::locked)?;
        unlocked.key = key;
        unlocked.header = header;
        unlocked.entries = entries;
        Ok(())
    }

    fn remember_key(&self, key: &[u8; KEY_LEN]) -> bool {
        if !self.allow_keychain {
            self.set_remembered(false);
            return false;
        }
        match keychain::store(key) {
            Ok(()) => {
                self.set_remembered(true);
                true
            }
            // Remembering is a convenience; a keychain failure must not undo a
            // vault that is already open. The status reports remembered = false.
            Err(_) => {
                self.set_remembered(false);
                false
            }
        }
    }

    fn set_remembered(&self, value: bool) {
        if let Ok(mut state) = self.state.lock() {
            state.remembered = value;
        }
    }
}

/// Read one secret through the active engine.
///
/// In a build with `test-support` (or inside this crate's tests) a thread-local
/// engine injected by [`test_support::with_engine`] wins, so module-crate tests
/// never touch the global engine or the real keychain.
pub fn secret(
    module: VaultModule,
    owner: &str,
    field: &str,
) -> VaultResult<Option<Zeroizing<String>>> {
    #[cfg(any(test, feature = "test-support"))]
    {
        if let Some(engine) = test_support::current() {
            return engine.secret(module, owner, field);
        }
    }
    global()?.secret(module, owner, field)
}

/// Upsert one secret through the active engine.
pub fn set_secret(input: VaultSetInput) -> VaultResult<()> {
    #[cfg(any(test, feature = "test-support"))]
    {
        if let Some(engine) = test_support::current() {
            return engine.set_secret(input);
        }
    }
    global()?.set_secret(input)
}

/// Upsert many secrets through the active engine.
pub fn set_many(inputs: Vec<VaultSetInput>) -> VaultResult<usize> {
    #[cfg(any(test, feature = "test-support"))]
    {
        if let Some(engine) = test_support::current() {
            return engine.set_many(inputs);
        }
    }
    global()?.set_many(inputs)
}

/// Remove every entry of one module and owner through the active engine.
pub fn remove_owner(module: VaultModule, owner: &str) -> VaultResult<()> {
    #[cfg(any(test, feature = "test-support"))]
    {
        if let Some(engine) = test_support::current() {
            return engine.remove_owner(module, owner);
        }
    }
    global()?.remove_owner(module, owner)
}

fn validate_password(password: &str) -> VaultResult<()> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(VaultError::invalid_password());
    }
    Ok(())
}

fn map_entries(entries: Vec<VaultEntry>) -> VaultResult<HashMap<String, VaultEntry>> {
    let mut map = HashMap::with_capacity(entries.len());
    for entry in entries {
        if map.insert(entry.id.clone(), entry).is_some() {
            return Err(VaultError::corrupt());
        }
    }
    Ok(map)
}

/// Clone the entries in a deterministic order; entry AAD binds their index, so
/// the order must not depend on hash iteration.
fn ordered_entries(entries: &HashMap<String, VaultEntry>) -> Vec<VaultEntry> {
    let mut ordered: Vec<VaultEntry> = entries.values().cloned().collect();
    ordered.sort_by(|left, right| left.id.cmp(&right.id));
    ordered
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

/// An isolated engine for module-crate tests.
///
/// `with_engine` creates a vault in its own directory, publishes it on this
/// thread, and restores whatever engine was there before — including when the
/// test body panics. These engines never touch the OS keychain, so tests cannot
/// read, overwrite or delete the user's real remembered key.
#[cfg(any(test, feature = "test-support"))]
pub mod test_support {
    use std::cell::RefCell;
    use std::path::PathBuf;
    use std::sync::Arc;

    use super::VaultEngine;

    thread_local! {
        static CURRENT: RefCell<Option<Arc<VaultEngine>>> = RefCell::new(None);
    }

    /// Run `run` against a freshly initialized, isolated vault.
    pub fn with_engine<R>(dir: PathBuf, password: &str, run: impl FnOnce() -> R) -> R {
        let engine = Arc::new(VaultEngine::new(dir, 10, false));
        engine
            .initialize(password, false, false)
            .expect("test vault initialization");
        let previous = CURRENT.with(|slot| slot.borrow_mut().replace(Arc::clone(&engine)));
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
        CURRENT.with(|slot| {
            *slot.borrow_mut() = previous;
        });
        match outcome {
            Ok(value) => value,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    }

    /// The engine on this thread, if any.
    pub(super) fn current() -> Option<Arc<VaultEngine>> {
        CURRENT.with(|slot| slot.borrow().as_ref().cloned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::VaultKind;
    use crate::VaultErrorCode;
    use std::sync::atomic::AtomicU64;

    const PASSWORD: &str = "vault-test-password";
    /// The window label the viewing session is bound to.
    const SESSION: &str = "vault";

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "whvault-engine-{}-{label}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("scratch directory");
            Self(dir)
        }

        fn vault(&self) -> PathBuf {
            self.0.join(crate::paths::VAULT_FILE)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn engine(label: &str) -> (Scratch, VaultEngine) {
        let scratch = Scratch::new(label);
        let engine = VaultEngine::new(scratch.0.clone(), 10, false);
        (scratch, engine)
    }

    fn input(owner: &str, field: &str, value: &str) -> VaultSetInput {
        VaultSetInput {
            id: None,
            module: VaultModule::Servers,
            owner_id: owner.to_string(),
            field: field.to_string(),
            kind: VaultKind::Password,
            label: owner.to_string(),
            username: None,
            value: Zeroizing::new(value.to_string()),
        }
    }

    #[test]
    fn status_init_unlock_and_lock() {
        let (_scratch, engine) = engine("lifecycle");
        let status = engine.status().expect("status");
        assert!(!status.initialized && !status.unlocked && !status.session);

        let status = engine.init_vault(PASSWORD, false).expect("init");
        assert!(status.initialized && status.unlocked);
        assert!(
            !status.session,
            "creating the vault does not open a viewing session"
        );
        assert!(!status.remembered);

        engine.start_session(SESSION).expect("session");
        assert!(engine.status().expect("status").session);

        let status = engine.lock(false).expect("lock");
        assert!(status.initialized && !status.unlocked);
        assert!(!status.session);

        let error = engine.unlock("not-the-password", false).expect_err("wrong");
        assert_eq!(error.code, VaultErrorCode::WrongPassword);
        assert!(!engine.status().expect("status").unlocked);

        let status = engine.unlock(PASSWORD, false).expect("unlock");
        assert!(status.unlocked);
        assert!(
            !status.session,
            "unlocking does not start a viewing session"
        );
    }

    #[test]
    fn status_with_minutes_recomputes_the_deadline() {
        let (_scratch, engine) = engine("status-minutes");
        engine.init_vault(PASSWORD, false).expect("init");

        let ten = engine.status_with_minutes(10).expect("status");
        assert_eq!(ten.auto_lock_minutes, 10);
        let ten_deadline = ten.idle_deadline.expect("deadline");

        let thirty = engine.status_with_minutes(30).expect("status");
        assert_eq!(thirty.auto_lock_minutes, 30);
        assert_eq!(
            thirty.idle_deadline.expect("deadline"),
            ten_deadline + 20 * MINUTE_MILLIS
        );

        let never = engine.status_with_minutes(0).expect("status");
        assert_eq!(never.auto_lock_minutes, 0);
        assert_eq!(never.idle_deadline, None);

        engine.lock(false).expect("lock");
        assert_eq!(
            engine
                .status_with_minutes(10)
                .expect("status")
                .idle_deadline,
            None
        );
    }

    #[test]
    fn a_second_init_is_rejected() {
        let (_scratch, engine) = engine("double-init");
        engine.init_vault(PASSWORD, false).expect("init");
        let error = engine.init_vault(PASSWORD, false).expect_err("second init");
        assert_eq!(error.code, VaultErrorCode::AlreadyInitialized);
    }

    #[test]
    fn a_short_password_is_rejected_before_any_file_is_written() {
        let (scratch, engine) = engine("short-password");
        let error = engine.init_vault("short", false).expect_err("short");
        assert_eq!(error.code, VaultErrorCode::InvalidPassword);
        assert!(!scratch.vault().exists());
    }

    #[test]
    fn list_requires_an_initialized_vault_and_an_unlocked_state() {
        let (_scratch, engine) = engine("list");
        assert_eq!(
            engine.list().expect_err("not initialized").code,
            VaultErrorCode::NotInitialized
        );
        engine.init_vault(PASSWORD, false).expect("init");
        engine.lock(false).expect("lock");
        assert_eq!(
            engine.list().expect_err("locked").code,
            VaultErrorCode::Locked
        );
    }

    #[test]
    fn set_and_remove_need_an_open_window_session() {
        let (_scratch, engine) = engine("authorization");
        engine.init_vault(PASSWORD, false).expect("init");

        let error = engine
            .set(input("owner", "password", "v1"), SESSION)
            .expect_err("no session");
        assert_eq!(error.code, VaultErrorCode::Locked);

        engine.start_session(SESSION).expect("session");
        let view = engine
            .set(input("owner", "password", "v1"), SESSION)
            .expect("within session");
        assert_eq!(view.id, "servers:owner:password");
        assert_eq!(view.masked_value, crate::models::MASKED_VALUE);
        assert_eq!(engine.list().expect("list").len(), 1);

        engine
            .set(input("owner", "password", "v2"), SESSION)
            .expect("another edit");

        // Closing the vault window ends the session but leaves the vault open
        // for module reads.
        engine.end_session(SESSION);
        assert!(engine.status().expect("status").unlocked);
        assert!(!engine.status().expect("status").session);
        let error = engine
            .set(input("owner", "password", "v3"), SESSION)
            .expect_err("session ended");
        assert_eq!(error.code, VaultErrorCode::Locked);

        // A session belongs to one window only.
        engine.start_session(SESSION).expect("session");
        let error = engine
            .set(input("owner", "password", "v4"), "another-window")
            .expect_err("other window");
        assert_eq!(error.code, VaultErrorCode::Locked);
    }

    #[test]
    fn reveal_requires_an_open_window_session() {
        let (_scratch, engine) = engine("reveal");
        engine.init_vault(PASSWORD, false).expect("init");
        engine.start_session(SESSION).expect("session");
        engine
            .set(input("owner", "password", "s3cr3t"), SESSION)
            .expect("set");

        engine.end_session(SESSION);
        assert_eq!(
            engine
                .reveal("servers:owner:password", SESSION)
                .expect_err("session ended")
                .code,
            VaultErrorCode::Locked
        );

        engine.start_session(SESSION).expect("session");
        assert_eq!(
            engine
                .reveal("servers:owner:password", SESSION)
                .expect("reveal"),
            "s3cr3t"
        );
        assert_eq!(
            engine
                .reveal("servers:owner:missing", SESSION)
                .expect_err("missing")
                .code,
            VaultErrorCode::NotFound
        );
    }

    #[test]
    fn the_idle_timer_locks_an_open_vault() {
        let (_scratch, engine) = engine("idle");
        engine.init_vault(PASSWORD, false).expect("init");
        engine.start_session(SESSION).expect("session");
        engine
            .set(input("owner", "password", "value"), SESSION)
            .expect("set");

        engine
            .last_activity
            .store(now_millis() - 11 * MINUTE_MILLIS, Ordering::Relaxed);
        assert!(!engine.idle_check(0).expect("never"));
        assert!(engine.idle_check(10).expect("idle"));
        let status = engine.status().expect("status");
        assert!(!status.unlocked && !status.session);
        assert!(!engine.idle_check(10).expect("already locked"));
    }

    #[test]
    fn change_password_rotates_the_key() {
        let (_scratch, engine) = engine("change-password");
        engine.init_vault(PASSWORD, false).expect("init");
        engine.start_session(SESSION).expect("session");
        engine
            .set(input("owner", "password", "kept-value"), SESSION)
            .expect("set");

        engine
            .change_password(PASSWORD, "a-brand-new-password", false)
            .expect("change");
        engine.lock(false).expect("lock");

        assert_eq!(
            engine
                .unlock(PASSWORD, false)
                .expect_err("old password")
                .code,
            VaultErrorCode::WrongPassword
        );
        engine
            .unlock("a-brand-new-password", false)
            .expect("new password");
        engine.start_session(SESSION).expect("session");
        assert_eq!(
            engine
                .reveal("servers:owner:password", SESSION)
                .expect("reveal"),
            "kept-value"
        );

        let error = engine
            .change_password("not-the-old-password", "another-long-password", false)
            .expect_err("wrong old password");
        assert_eq!(error.code, VaultErrorCode::WrongPassword);
    }

    #[test]
    fn change_password_rejects_an_empty_old_password() {
        let (_scratch, engine) = engine("empty-old-password");
        engine.init_vault(PASSWORD, false).expect("init");
        let error = engine
            .change_password("", "another-long-password", false)
            .expect_err("empty old password");
        assert_eq!(error.code, VaultErrorCode::WrongPassword);
    }

    #[test]
    fn writes_are_deterministic_upserts() {
        let (_scratch, engine) = engine("upsert");
        engine.init_vault(PASSWORD, false).expect("init");
        engine.start_session(SESSION).expect("session");

        let first = engine
            .set(input("owner", "password", "first"), SESSION)
            .expect("first");
        let second = engine
            .set(input("owner", "password", "second"), SESSION)
            .expect("second");
        assert_eq!(first.id, second.id);
        assert_eq!(engine.list().expect("list").len(), 1);
        assert_eq!(engine.reveal(&first.id, SESSION).expect("reveal"), "second");
    }

    #[test]
    fn removing_an_owner_removes_only_that_owner() {
        let (_scratch, engine) = engine("remove-owner");
        engine.init_vault(PASSWORD, false).expect("init");
        engine.start_session(SESSION).expect("session");
        engine
            .set(input("owner-a", "password", "one"), SESSION)
            .expect("a password");
        engine
            .set(input("owner-a", "passphrase", "two"), SESSION)
            .expect("a passphrase");
        engine
            .set(input("owner-b", "password", "three"), SESSION)
            .expect("b");

        engine
            .remove_owner(VaultModule::Servers, "owner-a")
            .expect("remove owner");
        let views = engine.list().expect("list");
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].owner_id, "owner-b");

        // Removing an owner with no entries is a no-op.
        engine
            .remove_owner(VaultModule::Servers, "owner-a")
            .expect("idempotent");
    }

    #[test]
    fn removing_one_secret_keeps_the_others() {
        let (_scratch, engine) = engine("remove-secret");
        engine.init_vault(PASSWORD, false).expect("init");
        engine.start_session(SESSION).expect("session");
        engine
            .set(input("owner", "password", "one"), SESSION)
            .expect("password");
        engine
            .set(input("owner", "passphrase", "two"), SESSION)
            .expect("passphrase");

        engine
            .remove_secret(VaultModule::Servers, "owner", "password")
            .expect("remove secret");
        let views = engine.list().expect("list");
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].field, "passphrase");

        engine
            .remove_secret(VaultModule::Servers, "owner", "password")
            .expect("idempotent");
    }

    #[test]
    fn a_user_remove_reports_a_missing_entry() {
        let (_scratch, engine) = engine("remove-user");
        engine.init_vault(PASSWORD, false).expect("init");
        engine.start_session(SESSION).expect("session");
        engine
            .set(input("owner", "password", "value"), SESSION)
            .expect("set");

        engine
            .remove("servers:owner:password", SESSION)
            .expect("remove");
        let error = engine
            .remove("servers:owner:password", SESSION)
            .expect_err("already gone");
        assert_eq!(error.code, VaultErrorCode::NotFound);
    }

    #[test]
    fn module_writes_fail_while_locked_without_a_device_key() {
        let (_scratch, engine) = engine("locked-module");
        engine.init_vault(PASSWORD, false).expect("init");
        engine.lock(false).expect("lock");

        let error = engine
            .set_secret(input("owner", "password", "value"))
            .expect_err("locked");
        assert_eq!(error.code, VaultErrorCode::Locked);
        assert_eq!(
            engine
                .secret(VaultModule::Servers, "owner", "password")
                .expect_err("locked")
                .code,
            VaultErrorCode::Locked
        );
    }

    fn browser_input(origin: &str, field: &str, value: &str) -> VaultSetInput {
        VaultSetInput {
            id: None,
            module: VaultModule::Browser,
            owner_id: origin.to_string(),
            field: field.to_string(),
            kind: VaultKind::Password,
            label: origin.to_string(),
            username: None,
            value: Zeroizing::new(value.to_string()),
        }
    }

    /// Decrypt the file the engine wrote, so a test can inspect timestamps the
    /// views do not expose.
    fn disk_entries(scratch: &Scratch) -> Vec<VaultEntry> {
        let stored = store::load(&scratch.vault())
            .expect("load")
            .expect("the vault file exists");
        let key = crypto::verify_password(&stored.header, PASSWORD.as_bytes()).expect("key");
        crypto::open_entries(&key, &stored.header, &stored.entries).expect("open")
    }

    #[test]
    fn set_many_writes_every_entry_in_one_save() {
        let (scratch, engine) = engine("set-many");
        engine.init_vault(PASSWORD, false).expect("init");

        let written = engine
            .set_many(vec![
                input("owner-a", "password", "one"),
                input("owner-a", "passphrase", "two"),
                input("owner-b", "password", "three"),
            ])
            .expect("set many");
        assert_eq!(written, 3);
        assert_eq!(engine.list().expect("list").len(), 3);

        // The single save already holds the whole batch.
        let stored = store::load(&scratch.vault())
            .expect("load")
            .expect("present");
        assert_eq!(stored.header.entry_count, 3);
        assert_eq!(disk_entries(&scratch).len(), 3);
    }

    #[test]
    fn an_empty_batch_neither_reads_nor_writes() {
        let (scratch, engine) = engine("set-many-empty");
        assert_eq!(engine.set_many(Vec::new()).expect("empty"), 0);
        assert!(
            !scratch.vault().exists(),
            "an empty batch must not create the vault file"
        );

        engine.init_vault(PASSWORD, false).expect("init");
        let before = std::fs::read(scratch.vault()).expect("read");
        assert_eq!(engine.set_many(Vec::new()).expect("empty"), 0);
        assert_eq!(std::fs::read(scratch.vault()).expect("read"), before);
    }

    #[test]
    fn a_duplicate_id_in_one_batch_keeps_the_last_value() {
        let (_scratch, engine) = engine("set-many-duplicate");
        engine.init_vault(PASSWORD, false).expect("init");

        let written = engine
            .set_many(vec![
                input("owner", "password", "first"),
                input("owner", "password", "second"),
            ])
            .expect("set many");
        assert_eq!(written, 1);
        assert_eq!(engine.list().expect("list").len(), 1);
        assert_eq!(
            engine
                .secret(VaultModule::Servers, "owner", "password")
                .expect("secret")
                .expect("present")
                .as_str(),
            "second"
        );
    }

    #[test]
    fn set_many_fails_while_locked_without_touching_the_file() {
        let (scratch, engine) = engine("set-many-locked");
        engine.init_vault(PASSWORD, false).expect("init");
        let before = std::fs::read(scratch.vault()).expect("read");
        engine.lock(false).expect("lock");

        let error = engine
            .set_many(vec![input("owner", "password", "value")])
            .expect_err("locked");
        assert_eq!(error.code, VaultErrorCode::Locked);
        assert_eq!(std::fs::read(scratch.vault()).expect("read"), before);
    }

    #[test]
    fn set_many_creates_entries_for_any_module_and_owner() {
        let (_scratch, engine) = engine("set-many-new-combos");
        engine.init_vault(PASSWORD, false).expect("init");

        let mut mail = input("account-1", "password", "mail-secret");
        mail.module = VaultModule::Mail;
        let mut frp = input("frp-profile", "token", "frp-secret");
        frp.module = VaultModule::Frp;
        assert_eq!(engine.set_many(vec![mail, frp]).expect("set many"), 2);

        assert_eq!(
            engine
                .secret(VaultModule::Mail, "account-1", "password")
                .expect("mail")
                .expect("present")
                .as_str(),
            "mail-secret"
        );
        assert_eq!(
            engine
                .secret(VaultModule::Frp, "frp-profile", "token")
                .expect("frp")
                .expect("present")
                .as_str(),
            "frp-secret"
        );
    }

    #[test]
    fn set_many_stores_browser_credentials() {
        let (_scratch, engine) = engine("set-many-browser");
        engine.init_vault(PASSWORD, false).expect("init");

        let origin = "https://example.com";
        let written = engine
            .set_many(vec![browser_input(origin, "password", "browser-secret")])
            .expect("set many");
        assert_eq!(written, 1);
        assert_eq!(
            engine.list().expect("list")[0].id,
            "browser:https://example.com:password"
        );
        assert_eq!(
            engine
                .secret(VaultModule::Browser, origin, "password")
                .expect("secret")
                .expect("present")
                .as_str(),
            "browser-secret"
        );
    }

    #[test]
    fn set_many_keeps_created_at_and_replaces_the_value() {
        let (scratch, engine) = engine("set-many-created-at");
        engine.init_vault(PASSWORD, false).expect("init");
        engine
            .set_secret(input("owner", "password", "old"))
            .expect("first write");
        let created_at = disk_entries(&scratch)[0].created_at;

        engine
            .set_many(vec![input("owner", "password", "new")])
            .expect("update");
        let entries = disk_entries(&scratch);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].created_at, created_at);
        assert_eq!(entries[0].value.as_str(), "new");
    }

    #[test]
    fn set_many_rejects_a_mismatched_id_before_writing() {
        let (scratch, engine) = engine("set-many-bad-id");
        engine.init_vault(PASSWORD, false).expect("init");
        let before = std::fs::read(scratch.vault()).expect("read");

        let mut bad = input("owner", "password", "value");
        bad.id = Some("servers:another-owner:password".to_string());
        let error = engine
            .set_many(vec![input("ok", "password", "fine"), bad])
            .expect_err("mismatched id");
        assert_eq!(error.code, VaultErrorCode::Internal);
        assert!(engine.list().expect("list").is_empty());
        assert_eq!(std::fs::read(scratch.vault()).expect("read"), before);
    }

    #[test]
    fn the_free_functions_prefer_the_thread_local_engine() {
        let scratch = Scratch::new("isolated");
        test_support::with_engine(scratch.0.clone(), "secret", || {
            crate::engine::set_secret(input("owner", "password", "isolated-value"))
                .expect("set through test engine");
            let value = crate::engine::secret(VaultModule::Servers, "owner", "password")
                .expect("read through test engine")
                .expect("present");
            assert_eq!(value.as_str(), "isolated-value");

            assert_eq!(
                crate::engine::set_many(vec![input("bulk", "password", "bulk-value")])
                    .expect("set many through test engine"),
                1
            );
            let value = crate::engine::secret(VaultModule::Servers, "bulk", "password")
                .expect("read through test engine")
                .expect("present");
            assert_eq!(value.as_str(), "bulk-value");
        });

        // Outside `with_engine` there is no global engine in this test binary.
        assert!(crate::engine::secret(VaultModule::Servers, "owner", "password").is_err());
    }
}
