//! Only backend-discovered package records can authorize a manager launch.
mod chocolatey;
mod scoop;
mod steam;

use crate::applications::running_identity::path_identity_key;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::applications::contracts::{
    ApplicationInventorySource as Source, ApplicationSourceIdentity,
    ApplicationUninstallPlatformError as Error, ApplicationUninstallRegistration as Registration,
    ApplicationUninstallRegistrationState as State, Cancellation, InstalledApplication,
};
use crate::platform::contracts::ApplicationUninstallDiagnostic;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Package {
    pub source: Source,
    pub id: String,
    pub name: String,
    pub version: Option<String>,
    pub root: PathBuf,
    pub manager: PathBuf,
}

fn discover(source: Source, cancel: &Cancellation) -> Result<Vec<Package>, String> {
    match source {
        Source::Scoop => scoop::discover(cancel),
        Source::Chocolatey => chocolatey::discover(cancel),
        Source::Steam => steam::discover(cancel),
        _ => Err("Unknown package source".into()),
    }
}

pub(super) fn collect(apps: &mut Vec<InstalledApplication>, cancel: &Cancellation) -> bool {
    let mut complete = true;
    for source in [Source::Steam, Source::Scoop, Source::Chocolatey] {
        if cancel.is_cancelled() {
            return false;
        }
        match discover(source, cancel) {
            Ok(packages) => merge(apps, packages),
            Err(_) => {
                log::warn!("windows_package_inventory_failed source={source:?}");
                complete = false;
            }
        }
    }
    complete
}

fn merge(apps: &mut Vec<InstalledApplication>, packages: Vec<Package>) {
    let mut groups = std::collections::BTreeMap::new();
    for package in packages {
        groups
            .entry((package.source, package.id.to_ascii_lowercase()))
            .or_insert_with(Vec::new)
            .push(package);
    }
    for ((source, id), mut group) in groups {
        group.sort_by(|a, b| {
            (&a.root, &a.manager, &a.version, &a.name)
                .cmp(&(&b.root, &b.manager, &b.version, &b.name))
        });
        group.dedup();
        let ambiguous = group.len() != 1;
        group.dedup_by(|a, b| a.root == b.root);
        for package in group {
            let identity = ApplicationSourceIdentity {
                source,
                identifier: package.id.clone(),
            };
            let registry_id = match source {
                Source::Steam => format!("Steam App {id}"),
                _ => id.clone(),
            };
            let mut matches = apps.iter_mut().filter(|app| {
                app.primary_identifier.eq_ignore_ascii_case(&registry_id)
                    && app
                        .source_identities
                        .iter()
                        .any(|i| i.source == Source::WindowsRegistry)
                    && app.bundle_path.as_ref().is_some_and(|path| {
                        path_identity_key(path) == path_identity_key(&package.root)
                    })
            });
            if let (Some(app), None) = (matches.next(), matches.next()) {
                if !app.source_identities.contains(&identity) {
                    app.source_identities.push(identity);
                }
                // Never replace an MSI, AppX, conflicting or already managed authority.
                if !ambiguous
                    && !app.system_signed
                    && !matches!(
                        app.uninstall_diagnostic,
                        Some(ApplicationUninstallDiagnostic::RegistrationConflict)
                    )
                    && matches!(
                        app.uninstall_registration,
                        None | Some(Registration::WindowsRegistered { .. })
                    )
                {
                    app.uninstall_registration = Some(Registration::Managed {
                        package,
                        estimated_bytes: app.estimated_bytes,
                    });
                    app.uninstall_diagnostic = None;
                }
                continue;
            }
            let root_key = blake3::hash(package.root.as_os_str().as_encoded_bytes());
            apps.push(InstalledApplication {
                catalog_identifier: format!("managed:{source:?}:{id}:{root_key}"),
                primary_identifier: package.id.clone(),
                identifiers: vec![package.id.clone()],
                source_identities: vec![identity],
                system_signed: false,
                name: package.name.clone(),
                version: package.version.clone(),
                publisher: None,
                estimated_bytes: 0,
                installed_at_ms: None,
                icon_path: None,
                bundle_path: Some(package.root.clone()),
                executable_paths: Vec::new(),
                uninstall_registration: (!ambiguous).then_some(Registration::Managed {
                    package,
                    estimated_bytes: 0,
                }),
                uninstall_diagnostic: ambiguous
                    .then_some(ApplicationUninstallDiagnostic::RegistrationConflict),
            });
        }
    }
}

fn compare(expected: &Package, result: Result<Vec<Package>, String>) -> Result<State, Error> {
    let packages = result.map_err(|_| Error::RemovalUnconfirmed)?;
    let mut matches = packages
        .iter()
        .filter(|p| p.id.eq_ignore_ascii_case(&expected.id) || p.root == expected.root);
    match (matches.next(), matches.next()) {
        (Some(found), None) if found == expected => Ok(State::Installed),
        (None, None) => Ok(State::Absent),
        _ => Ok(State::Incomplete),
    }
}

fn probe(package: &Package, cancel: &Cancellation) -> Result<State, Error> {
    if package.source == Source::Winget {
        return super::inventory::winget_state(package, cancel);
    }
    let result = compare(package, discover(package.source, cancel))?;
    if result == State::Absent {
        // A vanished manager, offline library or inaccessible root isn't proof of removal.
        if !package.manager.is_file()
            || !package.root.parent().is_some_and(|p| p.is_dir())
            || package.root.try_exists().unwrap_or(true)
        {
            return Ok(State::Incomplete);
        }
    }
    Ok(result)
}

pub(super) fn state(package: &Package) -> Result<State, Error> {
    probe(package, &Cancellation::new())
}

pub(super) fn execute(package: &Package, cancel: &Cancellation) -> Result<(), Error> {
    if cancel.is_cancelled() {
        return Err(Error::UserCancelled);
    }
    let before = probe(package, cancel);
    if cancel.is_cancelled() {
        return Err(Error::UserCancelled);
    }
    if before != Ok(State::Installed) {
        return Err(Error::RegistrationChanged);
    }
    match package.source {
        Source::Steam => steam::launch(package),
        Source::Scoop => scoop::launch(package),
        Source::Chocolatey => chocolatey::launch(package),
        Source::Winget => return super::inventory::launch_winget(package),
        _ => return Err(Error::Unsupported),
    }
    .map_err(|_| Error::RemovalUnconfirmed)?;
    // External clients may return while confirmation or removal is pending.
    let started = Instant::now();
    loop {
        if cancel.is_cancelled() {
            return Err(Error::UserCancelled);
        }
        match probe(package, cancel) {
            Ok(State::Absent) => return Ok(()),
            Ok(State::Installed) if started.elapsed() < Duration::from_secs(60) => {
                std::thread::sleep(Duration::from_millis(750))
            }
            _ if cancel.is_cancelled() => return Err(Error::UserCancelled),
            _ => return Err(Error::RemovalUnconfirmed),
        }
    }
}

#[cfg(test)]
pub(crate) fn fixture() -> Package {
    Package {
        source: Source::Scoop,
        id: "example".into(),
        name: "Example".into(),
        version: Some("1".into()),
        root: r"C:\apps\example".into(),
        manager: r"C:\apps\manager.exe".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancelled_execution_does_not_discover_or_launch() {
        let cancel = Cancellation::new();
        cancel.cancel();
        assert_eq!(execute(&fixture(), &cancel), Err(Error::UserCancelled));
    }

    #[test]
    fn verification_requires_an_unambiguous_unchanged_record() {
        let p = fixture();
        assert_eq!(
            compare(&p, Err("offline".into())),
            Err(Error::RemovalUnconfirmed)
        );
        assert_eq!(compare(&p, Ok(vec![])), Ok(State::Absent));
        assert_eq!(compare(&p, Ok(vec![p.clone()])), Ok(State::Installed));
        for other in [
            Package {
                root: r"D:\other".into(),
                ..p.clone()
            },
            Package {
                manager: "other.exe".into(),
                ..p.clone()
            },
            Package {
                source: Source::Steam,
                ..p.clone()
            },
            Package {
                version: None,
                ..p.clone()
            },
            Package {
                id: "other".into(),
                ..p.clone()
            },
        ] {
            assert_eq!(compare(&p, Ok(vec![other.clone()])), Ok(State::Incomplete));
            assert_eq!(
                compare(&p, Ok(vec![p.clone(), other])),
                Ok(State::Incomplete)
            );
        }
    }
    #[test]
    fn steam_requires_both_registry_app_id_and_install_location() {
        let package = Package {
            source: Source::Steam,
            id: "42".into(),
            ..fixture()
        };
        let mut apps = Vec::new();
        merge(&mut apps, vec![package.clone()]);
        let registry = &mut apps[0];
        registry.primary_identifier = "Steam App 42".into();
        registry.source_identities[0].source = Source::WindowsRegistry;
        registry.uninstall_registration = None;
        let mut other_path = apps.clone();
        other_path[0].bundle_path = Some(r"D:\elsewhere".into());
        merge(&mut other_path, vec![package.clone()]);
        assert_eq!(other_path.len(), 2);
        merge(&mut apps, vec![package]);
        assert_eq!(apps.len(), 1);
        assert_eq!(apps[0].source_identities.len(), 2);
        assert!(matches!(
            apps[0].uninstall_registration,
            Some(Registration::Managed { .. })
        ));
    }

    #[test]
    fn same_name_is_not_an_identity_and_ambiguous_ids_are_view_only() {
        let mut apps = vec![];
        let p = fixture();
        merge(
            &mut apps,
            vec![
                p.clone(),
                p.clone(),
                Package {
                    source: Source::Steam,
                    ..p.clone()
                },
            ],
        );
        assert_eq!(apps.len(), 2);
        assert_ne!(apps[0].catalog_identifier, apps[1].catalog_identifier);
        apps.clear();
        merge(
            &mut apps,
            vec![
                p.clone(),
                Package {
                    root: r"D:\apps\example".into(),
                    ..p
                },
            ],
        );
        assert!(apps.iter().all(|a| a.uninstall_registration.is_none()));
    }
}
