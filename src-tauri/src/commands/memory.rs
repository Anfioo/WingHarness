//! The app's own memory: what the title bar's memory pill shows and trims.
//!
//! Both commands cover the calling process and every process below it in the
//! parent tree, so the number matches what the app actually costs on the
//! machine: the Rust process, the WebView2 children and anything a plugin or a
//! terminal spawned. "Cleaning" empties each process's working set — the same
//! operation the system's RAM tools use — which drops the figure without
//! touching committed memory.

use serde::Serialize;

/// Memory in use by the app and its child processes.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryStatus {
    pub used_bytes: u64,
    pub process_count: u32,
}

/// What one cleanup measured and trimmed.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryTrim {
    pub before_bytes: u64,
    pub after_bytes: u64,
    pub trimmed: u32,
    pub failed: u32,
}

#[cfg(windows)]
mod imp {
    use std::collections::{HashMap, HashSet, VecDeque};

    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::ProcessStatus::{
        K32EmptyWorkingSet, K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
    };

    /// The calling process and every process below it in the parent tree.
    ///
    /// A parent id is not proof by itself: Windows reuses ids, so a process
    /// that inherited a dead parent's id would look like a child. A real child
    /// started after its parent, and the creation times settle it.
    fn tree() -> Vec<u32> {
        let root = std::process::id();
        let mut children: HashMap<u32, Vec<u32>> = HashMap::new();

        // SAFETY: every handle is checked and closed, and the entry size is
        // what the API expects; the snapshot only lives inside this block.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return vec![root];
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    children
                        .entry(entry.th32ParentProcessID)
                        .or_default()
                        .push(entry.th32ProcessID);
                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snapshot);
        }

        let mut created = HashMap::new();
        let mut seen = HashSet::new();
        let mut queue = VecDeque::from([root]);
        let mut pids = Vec::new();
        while let Some(pid) = queue.pop_front() {
            if !seen.insert(pid) {
                continue;
            }
            pids.push(pid);
            let parent_created = created_at(pid, &mut created);
            for child in children.get(&pid).into_iter().flatten() {
                let child_created = created_at(*child, &mut created);
                if let (Some(parent), Some(child)) = (parent_created, child_created) {
                    if child < parent {
                        continue;
                    }
                }
                queue.push_back(*child);
            }
        }
        pids
    }

    /// When a process started, in 100 ns units since 1601, cached per pid.
    fn created_at(pid: u32, cache: &mut HashMap<u32, Option<u64>>) -> Option<u64> {
        *cache.entry(pid).or_insert_with(|| {
            let handle = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
            let mut created = FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            };
            let mut exited = created;
            let mut kernel = created;
            let mut user = created;
            // SAFETY: the handle is open for the query, and all five
            // structures are live for the call.
            let ok = unsafe {
                GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user)
            };
            unsafe { CloseHandle(handle) };
            (ok != 0).then(|| {
                (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime)
            })
        })
    }

    fn open(pid: u32, access: u32) -> Option<HANDLE> {
        // SAFETY: a plain OpenProcess call; a null answer is reported as None.
        let handle = unsafe { OpenProcess(access, 0, pid) };
        (!handle.is_null()).then_some(handle)
    }

    fn working_set(pid: u32) -> Option<u64> {
        let handle = open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?;
        let mut counters: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
        counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        // SAFETY: `handle` is open for the query, and the structure is sized
        // and initialised as the API requires.
        let ok = unsafe { K32GetProcessMemoryInfo(handle, &mut counters, counters.cb) };
        unsafe { CloseHandle(handle) };
        (ok != 0).then_some(counters.WorkingSetSize as u64)
    }

    fn trim(pid: u32) -> bool {
        let Some(handle) = open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA) else {
            return false;
        };
        // SAFETY: the handle carries both rights EmptyWorkingSet asks for.
        let ok = unsafe { K32EmptyWorkingSet(handle) };
        unsafe { CloseHandle(handle) };
        ok != 0
    }

    fn total(pids: &[u32]) -> u64 {
        pids.iter().filter_map(|pid| working_set(*pid)).sum()
    }

    pub(super) fn status() -> Result<(u64, u32), String> {
        let pids = tree();
        let mut counted = 0u32;
        let mut used = 0u64;
        for pid in &pids {
            if let Some(bytes) = working_set(*pid) {
                used += bytes;
                counted += 1;
            }
        }
        if counted == 0 {
            return Err("Memory usage could not be read.".to_string());
        }
        Ok((used, counted))
    }

    pub(super) fn trim_all() -> Result<(u64, u64, u32, u32), String> {
        let pids = tree();
        let before = total(&pids);

        let mut trimmed = 0u32;
        let mut failed = 0u32;
        for pid in &pids {
            if trim(*pid) {
                trimmed += 1;
            } else {
                failed += 1;
            }
        }

        if trimmed == 0 {
            return Err("No process could be cleaned.".to_string());
        }
        Ok((before, total(&pids), trimmed, failed))
    }
}

#[cfg(not(windows))]
mod imp {
    pub(super) fn status() -> Result<(u64, u32), String> {
        Err("Memory usage is only available on Windows.".to_string())
    }

    pub(super) fn trim_all() -> Result<(u64, u64, u32, u32), String> {
        Err("Memory cleanup is only available on Windows.".to_string())
    }
}

#[tauri::command]
pub async fn memory_status() -> Result<MemoryStatus, String> {
    let (used_bytes, process_count) = tauri::async_runtime::spawn_blocking(imp::status)
        .await
        .map_err(|error| format!("Memory task failed: {error}"))??;
    Ok(MemoryStatus {
        used_bytes,
        process_count,
    })
}

#[tauri::command]
pub async fn memory_trim() -> Result<MemoryTrim, String> {
    let (before_bytes, after_bytes, trimmed, failed) =
        tauri::async_runtime::spawn_blocking(imp::trim_all)
            .await
            .map_err(|error| format!("Memory task failed: {error}"))??;
    Ok(MemoryTrim {
        before_bytes,
        after_bytes,
        trimmed,
        failed,
    })
}

#[cfg(all(test, windows))]
mod tests {
    use super::imp;

    #[test]
    fn status_reads_this_process() {
        let (used, count) = imp::status().expect("memory usage");
        assert!(used > 0);
        assert!(count >= 1);
    }
}
