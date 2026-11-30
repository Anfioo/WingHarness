//! The Windows calls behind registration, elevation and the startup waits.
//!
//! Two mechanisms back "launch at login" on purpose. The ordinary case writes
//! the per-user Run entry, which needs no elevation; "run as administrator"
//! registers a fixed Task Scheduler job, which only an elevated process can
//! write. All registry and COM work stays in this module — [`super::registration`]
//! only consumes the booleans.
//!
//! Reads are best effort: a probe that cannot inspect the system reports
//! "absent" instead of failing, so the settings section can always render.
//! Writes return the real error message for the caller to translate into a
//! pending flag.

#[cfg(windows)]
const TASK_NAME: &str = "WingHarness Autostart";
#[cfg(windows)]
const ADMIN_GROUP_SID: &str = "S-1-5-32-544";
#[cfg(windows)]
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(windows)]
const RUN_VALUE: &str = "WingHarness";
#[cfg(windows)]
const STARTUP_APPROVED_KEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
/// What Task Manager writes when it (re-)enables a Run value: a 12-byte blob
/// whose leading byte says "enabled" and whose remaining bytes are zero.
#[cfg(windows)]
const STARTUP_APPROVED_ENABLED_BLOB: [u8; 12] = [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

/// Compares two executable paths the way Windows does: case-insensitively,
/// with either separator, after dropping the `\\?\` prefix long-path APIs
/// return. Used only for the probes, never for opening a file.
#[cfg_attr(not(windows), allow(dead_code))]
fn normalize_exe_path(path: &str) -> String {
    let mut normalized = path.trim().trim_matches('"').trim().replace('/', "\\");
    if let Some(rest) = normalized.strip_prefix("\\\\?\\UNC\\") {
        normalized = format!("\\\\{rest}");
    } else if let Some(rest) = normalized.strip_prefix("\\\\?\\") {
        normalized = rest.to_string();
    }
    while normalized.len() > 3 && normalized.ends_with('\\') {
        normalized.pop();
    }
    normalized.to_lowercase()
}

/// Splits a Run value into its executable path and the remaining argument
/// string. The path is quoted for install locations with spaces; values written
/// by older builds left it unquoted and can only be recognised by the trailing
/// `--autostart`.
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_run_command(value: &str) -> Option<(String, String)> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }

    if let Some(rest) = value.strip_prefix('"') {
        let end = rest.find('"')?;
        let path = rest[..end].trim();
        if path.is_empty() {
            return None;
        }
        return Some((path.to_string(), rest[end + 1..].trim().to_string()));
    }

    let lower = value.to_ascii_lowercase();
    let index = lower.rfind(" --autostart")?;
    let path = value[..index].trim();
    if path.is_empty() {
        return None;
    }
    Some((path.to_string(), value[index + 1..].trim().to_string()))
}

/// Whether a Run value points at this executable and passes `--autostart`.
#[cfg_attr(not(windows), allow(dead_code))]
fn run_command_matches(value: &str, exe: &str) -> bool {
    match parse_run_command(value) {
        Some((path, arguments)) => {
            normalize_exe_path(&path) == normalize_exe_path(exe)
                && arguments.eq_ignore_ascii_case(super::AUTOSTART_FLAG)
        }
        None => false,
    }
}

/// Whether a `StartupApproved\Run` blob leaves the entry enabled.
///
/// Task Manager disables an entry by stamping the last eight bytes with the
/// time it was disabled; an all-zero tail (or no value at all) means enabled.
#[cfg_attr(not(windows), allow(dead_code))]
fn startup_approved_blob_enabled(blob: &[u8]) -> bool {
    match blob.len().checked_sub(8) {
        Some(start) => blob[start..].iter().all(|byte| *byte == 0),
        None => true,
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn current_exe_string() -> Result<String, String> {
    std::env::current_exe()
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| format!("Could not resolve the current executable: {error}"))
}

#[cfg(windows)]
mod platform {
    use std::time::{Duration, Instant};

    use tauri::AppHandle;
    use windows::core::{BSTR, Interface, PCWSTR};
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_CANCELLED, HANDLE, RPC_E_CHANGED_MODE, WAIT_OBJECT_0,
    };
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::TaskScheduler::{
        IExecAction, ILogonTrigger, ITaskFolder, ITaskService, TaskScheduler, TASK_ACTION_EXEC,
        TASK_CREATE_OR_UPDATE, TASK_LOGON_GROUP, TASK_RUNLEVEL_HIGHEST, TASK_TRIGGER_LOGON,
    };
    use windows::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetShellWindow, SW_SHOWNORMAL};
    use windows_registry::{Type, CURRENT_USER};

    use crate::autostart::models::{AutostartError, AutostartErrorCode};
    use crate::autostart::{AUTOSTART_FLAG, RESTART_WAIT_PID_PREFIX};

    use super::{
        current_exe_string, normalize_exe_path, run_command_matches, startup_approved_blob_enabled,
        ADMIN_GROUP_SID, RUN_KEY, RUN_VALUE, STARTUP_APPROVED_ENABLED_BLOB, STARTUP_APPROVED_KEY,
        TASK_NAME,
    };

    /// A COM initialization on this thread. `CoInitializeEx` is reference
    /// counted, so it is undone only when this guard performed the call;
    /// `RPC_E_CHANGED_MODE` means the thread is already initialized in another
    /// apartment and must not be uninitialized here.
    struct ComGuard {
        uninitialize: bool,
    }

    impl ComGuard {
        fn initialize() -> Result<Self, String> {
            let result = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            if result.is_ok() {
                Ok(Self {
                    uninitialize: true,
                })
            } else if result.0 == RPC_E_CHANGED_MODE.0 {
                Ok(Self {
                    uninitialize: false,
                })
            } else {
                Err(format!("COM initialization failed: {result:?}"))
            }
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.uninitialize {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn open_service() -> Result<(ComGuard, ITaskService), String> {
        let guard = ComGuard::initialize()?;
        let service: ITaskService =
            unsafe { CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER) }
                .map_err(|error| format!("Could not open the Task Scheduler: {error}"))?;
        let empty = VARIANT::default();
        unsafe { service.Connect(&empty, &empty, &empty, &empty) }
            .map_err(|error| format!("Could not connect to the Task Scheduler: {error}"))?;
        Ok((guard, service))
    }

    fn open_root() -> Result<(ComGuard, ITaskFolder), String> {
        let (guard, service) = open_service()?;
        let root = unsafe { service.GetFolder(&BSTR::from("\\")) }
            .map_err(|error| format!("Could not open the Task Scheduler root folder: {error}"))?;
        Ok((guard, root))
    }

    fn is_not_found(error: &windows::core::Error) -> bool {
        error.code().0 as u32 == 0x8007_0002
    }

    fn output_bstr(reader: impl FnOnce(*mut BSTR) -> windows::core::Result<()>) -> Option<String> {
        let mut value = BSTR::new();
        reader(&mut value).ok()?;
        let value = value.to_string();
        (!value.trim().is_empty()).then_some(value)
    }

    fn arguments_request_autostart(arguments: &str) -> bool {
        arguments
            .split_whitespace()
            .any(|argument| argument.trim_matches('"').eq_ignore_ascii_case(AUTOSTART_FLAG))
    }

    fn startup_approved_enabled() -> bool {
        match CURRENT_USER
            .open(STARTUP_APPROVED_KEY)
            .and_then(|key| key.get_value(RUN_VALUE))
        {
            Ok(blob) => startup_approved_blob_enabled(&blob),
            Err(_) => true,
        }
    }

    pub fn is_admin() -> bool {
        unsafe {
            let mut token = HANDLE::default();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
                return false;
            }

            let mut elevation = std::mem::zeroed::<TOKEN_ELEVATION>();
            let mut returned = 0u32;
            let result = GetTokenInformation(
                token,
                TokenElevation,
                Some(&mut elevation as *mut _ as *mut core::ffi::c_void),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut returned,
            );
            let _ = CloseHandle(token);
            result.is_ok() && elevation.TokenIsElevated != 0
        }
    }

    pub fn run_value_exists(_app: &AppHandle) -> bool {
        CURRENT_USER
            .open(RUN_KEY)
            .and_then(|key| key.get_string(RUN_VALUE))
            .is_ok()
    }

    pub fn run_entry_registered(_app: &AppHandle) -> bool {
        let value = match CURRENT_USER
            .open(RUN_KEY)
            .and_then(|key| key.get_string(RUN_VALUE))
        {
            Ok(value) => value,
            Err(_) => return false,
        };
        let exe = match current_exe_string() {
            Ok(exe) => exe,
            Err(_) => return false,
        };
        run_command_matches(&value, &exe) && startup_approved_enabled()
    }

    pub fn enable_run_entry(_app: &AppHandle) -> Result<(), String> {
        let exe = current_exe_string()?;
        let key = CURRENT_USER
            .create(RUN_KEY)
            .map_err(|error| format!("Could not open the Run key: {error}"))?;
        key.set_string(RUN_VALUE, format!("\"{exe}\" {}", AUTOSTART_FLAG))
            .map_err(|error| format!("Could not write the Run value: {error}"))?;

        // Task Manager may have disabled a previous value; the enabled blob is
        // what makes the entry start again. A missing StartupApproved key is
        // not an error, so a failed write is only reported in the log.
        match CURRENT_USER.create(STARTUP_APPROVED_KEY) {
            Ok(key) => {
                if let Err(error) = key.set_bytes(
                    RUN_VALUE,
                    Type::Bytes,
                    &STARTUP_APPROVED_ENABLED_BLOB,
                ) {
                    eprintln!("autostart_startup_approved_write_failed error={error}");
                }
            }
            Err(error) => eprintln!("autostart_startup_approved_key_failed error={error}"),
        }
        Ok(())
    }

    pub fn disable_run_entry(_app: &AppHandle) -> Result<(), String> {
        match CURRENT_USER
            .open(RUN_KEY)
            .and_then(|key| key.remove_value(RUN_VALUE))
        {
            Ok(()) => Ok(()),
            Err(error) if error.code().0 as u32 == 0x8007_0002 => Ok(()),
            Err(error) => Err(format!("Could not remove the Run value: {error}")),
        }
    }

    pub fn task_exists() -> bool {
        let (_guard, root) = match open_root() {
            Ok(opened) => opened,
            Err(error) => {
                eprintln!("autostart_task_probe_failed error={error}");
                return false;
            }
        };
        match unsafe { root.GetTask(&BSTR::from(TASK_NAME)) } {
            Ok(_) => true,
            Err(error) => {
                if !is_not_found(&error) {
                    eprintln!("autostart_task_probe_failed error={error}");
                }
                false
            }
        }
    }

    pub fn task_registered() -> bool {
        let (_guard, root) = match open_root() {
            Ok(opened) => opened,
            Err(error) => {
                eprintln!("autostart_task_probe_failed error={error}");
                return false;
            }
        };
        let task = match unsafe { root.GetTask(&BSTR::from(TASK_NAME)) } {
            Ok(task) => task,
            Err(error) => {
                if !is_not_found(&error) {
                    eprintln!("autostart_task_probe_failed error={error}");
                }
                return false;
            }
        };
        if !unsafe { task.Enabled() }.map(|enabled| enabled.as_bool()).unwrap_or(false) {
            return false;
        }
        let definition = match unsafe { task.Definition() } {
            Ok(definition) => definition,
            Err(_) => return false,
        };
        let actions = match unsafe { definition.Actions() } {
            Ok(actions) => actions,
            Err(_) => return false,
        };
        let mut count = 0i32;
        if unsafe { actions.Count(&mut count) }.is_err() || count < 1 {
            return false;
        }
        let action = match unsafe { actions.get_Item(1) } {
            Ok(action) => action,
            Err(_) => return false,
        };
        let Ok(exec) = action.cast::<IExecAction>() else {
            return false;
        };
        let Some(path) = output_bstr(|value| unsafe { exec.Path(value) }) else {
            return false;
        };
        let arguments = output_bstr(|value| unsafe { exec.Arguments(value) }).unwrap_or_default();
        let Ok(exe) = current_exe_string() else {
            return false;
        };
        normalize_exe_path(&path) == normalize_exe_path(&exe)
            && arguments_request_autostart(&arguments)
    }

    pub fn register_task() -> Result<(), String> {
        let exe = current_exe_string()?;
        let (_guard, service) = open_service()?;
        let root = unsafe { service.GetFolder(&BSTR::from("\\")) }
            .map_err(|error| format!("Could not open the Task Scheduler root folder: {error}"))?;
        let definition = unsafe { service.NewTask(0) }
            .map_err(|error| format!("Could not create the task definition: {error}"))?;

        unsafe { definition.Principal() }
            .and_then(|principal| unsafe { principal.SetRunLevel(TASK_RUNLEVEL_HIGHEST) })
            .map_err(|error| format!("Could not set the task run level: {error}"))?;

        let registration = unsafe { definition.RegistrationInfo() }
            .map_err(|error| format!("Could not read the task registration info: {error}"))?;
        unsafe { registration.SetAuthor(&BSTR::from("WingHarness")) }
            .map_err(|error| format!("Could not set the task author: {error}"))?;
        unsafe {
            registration.SetDescription(&BSTR::from(
                "Start WingHarness at logon with administrator rights",
            ))
        }
        .map_err(|error| format!("Could not set the task description: {error}"))?;

        let settings = unsafe { definition.Settings() }
            .map_err(|error| format!("Could not read the task settings: {error}"))?;
        unsafe { settings.SetStartWhenAvailable(true.into()) }
            .map_err(|error| format!("Could not set the task start policy: {error}"))?;
        unsafe { settings.SetExecutionTimeLimit(&BSTR::from("PT0S")) }
            .map_err(|error| format!("Could not remove the task time limit: {error}"))?;
        unsafe { settings.SetDisallowStartIfOnBatteries(false.into()) }
            .map_err(|error| format!("Could not set the task battery policy: {error}"))?;
        unsafe { settings.SetStopIfGoingOnBatteries(false.into()) }
            .map_err(|error| format!("Could not set the task battery policy: {error}"))?;

        let triggers = unsafe { definition.Triggers() }
            .map_err(|error| format!("Could not read the task triggers: {error}"))?;
        let trigger = unsafe { triggers.Create(TASK_TRIGGER_LOGON) }
            .map_err(|error| format!("Could not create the logon trigger: {error}"))?;
        let logon: ILogonTrigger = trigger
            .cast()
            .map_err(|error| format!("Could not configure the logon trigger: {error}"))?;
        unsafe { logon.SetId(&BSTR::from("LogonTrigger")) }
            .map_err(|error| format!("Could not name the logon trigger: {error}"))?;

        let actions = unsafe { definition.Actions() }
            .map_err(|error| format!("Could not read the task actions: {error}"))?;
        let action = unsafe { actions.Create(TASK_ACTION_EXEC) }
            .map_err(|error| format!("Could not create the task action: {error}"))?;
        let exec: IExecAction = action
            .cast()
            .map_err(|error| format!("Could not configure the task action: {error}"))?;
        unsafe { exec.SetPath(&BSTR::from(exe.as_str())) }
            .map_err(|error| format!("Could not set the task executable: {error}"))?;
        unsafe { exec.SetArguments(&BSTR::from(AUTOSTART_FLAG)) }
            .map_err(|error| format!("Could not set the task arguments: {error}"))?;

        let user = VARIANT::from(BSTR::from(ADMIN_GROUP_SID));
        let empty = VARIANT::default();
        let sddl = VARIANT::from("");
        unsafe {
            root.RegisterTaskDefinition(
                &BSTR::from(TASK_NAME),
                &definition,
                TASK_CREATE_OR_UPDATE.0,
                &user,
                &empty,
                TASK_LOGON_GROUP,
                &sddl,
            )
        }
        .map_err(|error| format!("Could not register the scheduled task: {error}"))?;
        Ok(())
    }

    pub fn remove_task() -> Result<(), String> {
        let (_guard, root) = open_root()?;
        match unsafe { root.DeleteTask(&BSTR::from(TASK_NAME), 0) } {
            Ok(()) => Ok(()),
            Err(error) if is_not_found(&error) => Ok(()),
            Err(error) => Err(format!("Could not remove the scheduled task: {error}")),
        }
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn restart_as_admin(app: &AppHandle) -> Result<(), AutostartError> {
        if is_admin() {
            return Ok(());
        }

        let exe = current_exe_string().map_err(|message| AutostartError {
            code: AutostartErrorCode::Internal,
            message,
        })?;
        let parameters = format!("{RESTART_WAIT_PID_PREFIX}{}", std::process::id());

        let verb = wide("runas");
        let file = wide(&exe);
        let arguments = wide(&parameters);
        let mut execution = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS,
            lpVerb: PCWSTR::from_raw(verb.as_ptr()),
            lpFile: PCWSTR::from_raw(file.as_ptr()),
            lpParameters: PCWSTR::from_raw(arguments.as_ptr()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };

        if let Err(error) = unsafe { ShellExecuteExW(&mut execution) } {
            if unsafe { GetLastError() } == ERROR_CANCELLED {
                return Err(AutostartError {
                    code: AutostartErrorCode::Cancelled,
                    message: "The elevation request was cancelled.".to_string(),
                });
            }
            return Err(AutostartError {
                code: AutostartErrorCode::Internal,
                message: format!("Could not start the elevated process: {error}"),
            });
        }

        if !execution.hProcess.is_invalid() {
            let _ = unsafe { CloseHandle(execution.hProcess) };
        }
        app.exit(0);
        Ok(())
    }

    pub fn wait_for_pid(pid: u32, max_ms: u64) -> bool {
        let start = Instant::now();
        loop {
            let handle = match unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) } {
                Ok(handle) => handle,
                Err(_) => return true,
            };
            let wait = unsafe { WaitForSingleObject(handle, 100) };
            let _ = unsafe { CloseHandle(handle) };
            if wait == WAIT_OBJECT_0 {
                return true;
            }
            if start.elapsed().as_millis() as u64 >= max_ms {
                return false;
            }
        }
    }

    pub fn wait_for_desktop_ready(max_ms: u64) -> bool {
        // COM is initialized for WebView2, which the wait precedes. Failure is
        // only logged: the shell can still become ready without it.
        if let Err(error) = ComGuard::initialize() {
            eprintln!("autostart_com_initialize_failed error={error}");
        }

        let start = Instant::now();
        loop {
            if !unsafe { GetShellWindow() }.is_invalid() {
                return true;
            }
            if start.elapsed().as_millis() as u64 >= max_ms {
                return false;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }
}

#[cfg(not(windows))]
mod unsupported {
    use tauri::AppHandle;

    use crate::autostart::models::{AutostartError, AutostartErrorCode};

    const MESSAGE: &str = "Startup registration is only supported on Windows.";

    pub fn is_admin() -> bool {
        false
    }

    pub fn run_value_exists(_app: &AppHandle) -> bool {
        false
    }

    pub fn run_entry_registered(_app: &AppHandle) -> bool {
        false
    }

    pub fn enable_run_entry(_app: &AppHandle) -> Result<(), String> {
        Err(MESSAGE.to_string())
    }

    pub fn disable_run_entry(_app: &AppHandle) -> Result<(), String> {
        Err(MESSAGE.to_string())
    }

    pub fn task_exists() -> bool {
        false
    }

    pub fn task_registered() -> bool {
        false
    }

    pub fn register_task() -> Result<(), String> {
        Err(MESSAGE.to_string())
    }

    pub fn remove_task() -> Result<(), String> {
        Err(MESSAGE.to_string())
    }

    pub fn restart_as_admin(_app: &AppHandle) -> Result<(), AutostartError> {
        Err(AutostartError {
            code: AutostartErrorCode::NotSupported,
            message: MESSAGE.to_string(),
        })
    }

    pub fn wait_for_desktop_ready(_max_ms: u64) -> bool {
        true
    }

    pub fn wait_for_pid(_pid: u32, _max_ms: u64) -> bool {
        true
    }
}

#[cfg(windows)]
pub use platform::{
    disable_run_entry, enable_run_entry, is_admin, register_task, remove_task, restart_as_admin,
    run_entry_registered, run_value_exists, task_exists, task_registered, wait_for_desktop_ready,
    wait_for_pid,
};

#[cfg(not(windows))]
pub use unsupported::{
    disable_run_entry, enable_run_entry, is_admin, register_task, remove_task, restart_as_admin,
    run_entry_registered, run_value_exists, task_exists, task_registered, wait_for_desktop_ready,
    wait_for_pid,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executable_paths_compare_case_and_separator_insensitively() {
        assert_eq!(
            normalize_exe_path(r"C:\Program Files\WingHarness\wingharness.exe"),
            normalize_exe_path(r"c:/program files/wingharness/WINGHARNESS.EXE")
        );
        assert_eq!(
            normalize_exe_path(r"\\?\C:\App\WingHarness.exe"),
            normalize_exe_path(r"C:\App\wingharness.exe")
        );
        assert_ne!(
            normalize_exe_path(r"C:\App\WingHarness.exe"),
            normalize_exe_path(r"C:\Other\WingHarness.exe")
        );
    }

    #[test]
    fn quoted_run_value_matches_the_current_executable() {
        assert!(run_command_matches(
            r#""C:\Program Files\WingHarness\wingharness.exe" --autostart"#,
            r"C:\Program Files\WingHarness\WingHarness.exe"
        ));
    }

    #[test]
    fn legacy_unquoted_run_value_is_accepted() {
        assert!(run_command_matches(
            r"C:\App\wingharness.exe --autostart",
            r"c:\app\wingharness.exe"
        ));
    }

    #[test]
    fn run_value_with_wrong_arguments_or_no_value_does_not_match() {
        assert!(!run_command_matches(
            r#""C:\App\wingharness.exe" --other"#,
            r"C:\App\wingharness.exe"
        ));
        assert!(!run_command_matches(
            r#""C:\App\wingharness.exe""#,
            r"C:\App\wingharness.exe"
        ));
        assert!(!run_command_matches("", r"C:\App\wingharness.exe"));
        assert!(!run_command_matches(
            r#""C:\Old\wingharness.exe" --autostart"#,
            r"C:\App\wingharness.exe"
        ));
    }

    #[test]
    fn startup_approved_blob_is_enabled_unless_the_timestamp_is_set() {
        let enabled = [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert!(startup_approved_blob_enabled(&enabled));

        let disabled = [0x03, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];
        assert!(!startup_approved_blob_enabled(&disabled));

        assert!(startup_approved_blob_enabled(&[0x02, 0]));
    }
}
