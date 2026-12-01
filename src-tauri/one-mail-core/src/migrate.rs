// Part of the one-mail module, adapted from OneMail
// (https://github.com/zhihui-hu/one-mail), AGPL-3.0-only.
// See `UPSTREAM.md` in this crate for the porting record.

//! One-shot migration of the plaintext `accounts.password` column into the
//! credential vault.
//!
//! A database written before the vault existed carries the password in the
//! `accounts` row. The schema is not versioned for this: the column stays, but
//! every migrated row is rewritten to the empty string. The migration is
//! idempotent — an account whose entry already exists in the vault counts as
//! skipped — and the column is only cleared after every password made it into
//! the vault, so a failure leaves the plaintext readable for the next attempt.

use sqlx::{Row, SqlitePool};
use zeroize::Zeroizing;

use vault_core::models::{ModuleMigration, VaultModule};

use crate::error::{OneMailError, OneMailResult};
use crate::vault_secrets;

/// Count the accounts whose password is still in the row.
pub async fn scan() -> OneMailResult<u32> {
    let pool = crate::store::connect().await?;
    scan_in(&pool).await
}

/// Move every plaintext password into the vault and clear the column.
pub async fn migrate_to_vault() -> OneMailResult<ModuleMigration> {
    let pool = crate::store::connect().await?;
    migrate_in(&pool).await
}

/// The same scan on a caller-provided pool; the tests use it.
pub(crate) async fn scan_in(pool: &SqlitePool) -> OneMailResult<u32> {
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM accounts WHERE password <> ''")
        .fetch_one(pool)
        .await
        .map_err(|error| {
            OneMailError::database(format!("Could not count the stored passwords: {error}"))
        })?;
    Ok(u32::try_from(count).unwrap_or(u32::MAX))
}

/// The same migration on a caller-provided pool.
pub(crate) async fn migrate_in(pool: &SqlitePool) -> OneMailResult<ModuleMigration> {
    let rows = sqlx::query(
        "SELECT account_id, email, account_label, password
         FROM accounts WHERE password <> ''",
    )
    .fetch_all(pool)
    .await
    .map_err(|error| {
        OneMailError::database(format!("Could not read the stored passwords: {error}"))
    })?;

    let mut report = ModuleMigration {
        module: VaultModule::Mail,
        found: u32::try_from(rows.len()).unwrap_or(u32::MAX),
        migrated: 0,
        skipped: 0,
        errors: Vec::new(),
    };
    let mut clear = Vec::with_capacity(rows.len());

    for row in &rows {
        let account_id: i64 = row.try_get("account_id").map_err(|error| {
            OneMailError::database(format!("Could not read an account id: {error}"))
        })?;
        let email: String = row.try_get("email").unwrap_or_default();
        let label: String = row.try_get("account_label").unwrap_or_default();
        let password = Zeroizing::new(row.try_get::<String, _>("password").map_err(|error| {
            OneMailError::database(format!("Could not read a stored password: {error}"))
        })?);
        if password.is_empty() {
            continue;
        }

        match vault_secrets::read(account_id)? {
            // An entry already in the vault is newer than the row's copy, so
            // it wins; the row is still cleared below.
            Some(_) => report.skipped += 1,
            None => {
                vault_secrets::write(account_id, &label, &email, &password)?;
                match vault_secrets::read(account_id)? {
                    Some(stored) if *stored == *password => report.migrated += 1,
                    _ => {
                        log::warn!(
                            "one_mail_migrate_read_back_failed account_id={account_id}"
                        );
                        return Err(OneMailError::internal(
                            "The migrated password could not be read back.",
                        ));
                    }
                }
            }
        }
        clear.push(account_id);
    }

    // Only now, with every value safely in the vault, is the plaintext dropped.
    if !clear.is_empty() {
        let mut transaction = pool.begin().await.map_err(|error| {
            OneMailError::database(format!("Could not start the migration transaction: {error}"))
        })?;
        for account_id in clear {
            sqlx::query("UPDATE accounts SET password = '' WHERE account_id = ?1")
                .bind(account_id)
                .execute(&mut *transaction)
                .await
                .map_err(|error| {
                    OneMailError::database(format!("Could not clear a stored password: {error}"))
                })?;
        }
        transaction.commit().await.map_err(|error| {
            OneMailError::database(format!("Could not commit the migration: {error}"))
        })?;
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::{migrate_in, scan_in};
    use crate::error::OneMailErrorCode;
    use crate::store;
    use crate::vault_secrets;
    use sqlx::SqlitePool;

    fn with_vault<R>(label: &str, run: impl FnOnce() -> R) -> R {
        let directory = std::env::temp_dir().join(format!(
            "one-mail-migrate-vault-{label}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).expect("vault directory");
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault_core::engine::test_support::with_engine(
                directory.clone(),
                "test-password",
                run,
            )
        }));
        let _ = std::fs::remove_dir_all(&directory);
        match outcome {
            Ok(value) => value,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    }

    fn block_on<T>(future: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("test runtime")
            .block_on(future)
    }

    /// A database with one legacy account whose password is still in the row.
    async fn pool_with_legacy_password(password: &str) -> (tempfile::TempDir, SqlitePool) {
        let directory = tempfile::tempdir().unwrap();
        let pool = store::open_at(&directory.path().join("onemail.db"))
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO accounts (account_id, provider_key, email, normalized_email,
               account_label, avatar_text, color_key, auth_type, imap_host, imap_port,
               imap_security, password, created_at, updated_at)
             VALUES (1, 'custom', 'owner@example.com', 'owner@example.com', 'Owner', 'O', 'blue',
               'password', 'imap.example.com', 993, 'ssl_tls', ?1, ?2, ?2)",
        )
        .bind(password)
        .bind("2026-01-01T00:00:00Z")
        .execute(&pool)
        .await
        .unwrap();
        (directory, pool)
    }

    #[test]
    fn scan_counts_the_rows_that_still_hold_a_password() {
        with_vault("scan", || {
            block_on(async {
                let (_directory, pool) = pool_with_legacy_password("secret").await;
                assert_eq!(scan_in(&pool).await.unwrap(), 1);

                sqlx::query("UPDATE accounts SET password = '' WHERE account_id = 1")
                    .execute(&pool)
                    .await
                    .unwrap();
                assert_eq!(scan_in(&pool).await.unwrap(), 0);
            })
        });
    }

    #[test]
    fn migrate_moves_the_password_into_the_vault_and_clears_the_column() {
        with_vault("migrate", || {
            block_on(async {
                let (_directory, pool) = pool_with_legacy_password("legacy-secret").await;

                let report = migrate_in(&pool).await.unwrap();
                assert_eq!(report.found, 1);
                assert_eq!(report.migrated, 1);
                assert_eq!(report.skipped, 0);
                assert!(report.errors.is_empty());

                let stored = vault_secrets::read(1).unwrap().expect("vault entry");
                assert_eq!(stored.as_str(), "legacy-secret");
                let column: String =
                    sqlx::query_scalar("SELECT password FROM accounts WHERE account_id = 1")
                        .fetch_one(&pool)
                        .await
                        .unwrap();
                assert_eq!(column, "");
            })
        });
    }

    #[test]
    fn a_second_run_skips_what_is_already_in_the_vault() {
        with_vault("idempotent", || {
            block_on(async {
                let (_directory, pool) = pool_with_legacy_password("legacy-secret").await;
                migrate_in(&pool).await.unwrap();

                // Simulate a retry that did not clear the column (a crash
                // between the vault write and the update).
                sqlx::query("UPDATE accounts SET password = 'legacy-secret' WHERE account_id = 1")
                    .execute(&pool)
                    .await
                    .unwrap();
                let report = migrate_in(&pool).await.unwrap();
                assert_eq!(report.found, 1);
                assert_eq!(report.migrated, 0);
                assert_eq!(report.skipped, 1);
            })
        });
    }

    #[test]
    fn an_existing_vault_entry_wins_over_the_row() {
        with_vault("precedence", || {
            block_on(async {
                let (_directory, pool) = pool_with_legacy_password("row-value").await;
                vault_secrets::write(1, "Owner", "owner@example.com", "vault-value").unwrap();

                let report = migrate_in(&pool).await.unwrap();
                assert_eq!(report.found, 1);
                assert_eq!(report.migrated, 0);
                assert_eq!(report.skipped, 1);

                // The row is still cleared, but the newer vault value stays.
                let stored = vault_secrets::read(1).unwrap().expect("vault entry");
                assert_eq!(stored.as_str(), "vault-value");
                let column: String =
                    sqlx::query_scalar("SELECT password FROM accounts WHERE account_id = 1")
                        .fetch_one(&pool)
                        .await
                        .unwrap();
                assert_eq!(column, "");
            })
        });
    }

    #[test]
    fn a_locked_vault_keeps_the_plaintext_column() {
        let directory = tempfile::tempdir().unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let pool = runtime.block_on(store::open_at(&directory.path().join("onemail.db"))).unwrap();
        runtime
            .block_on(sqlx::query(
                "INSERT INTO accounts (account_id, provider_key, email, normalized_email,
                   account_label, avatar_text, color_key, auth_type, imap_host, imap_port,
                   imap_security, password, created_at, updated_at)
                 VALUES (1, 'custom', 'owner@example.com', 'owner@example.com', 'Owner', 'O', 'blue',
                   'password', 'imap.example.com', 993, 'ssl_tls', 'legacy-secret', ?1, ?1)",
            )
            .bind("2026-01-01T00:00:00Z")
            .execute(&pool))
            .unwrap();

        let error = runtime.block_on(migrate_in(&pool)).unwrap_err();
        assert_eq!(error.code, OneMailErrorCode::VaultLocked);
        let column: String = runtime
            .block_on(
                sqlx::query_scalar("SELECT password FROM accounts WHERE account_id = 1")
                    .fetch_one(&pool),
            )
            .unwrap();
        assert_eq!(column, "legacy-secret", "a failed migration loses nothing");
    }
}
