//! Cross-check against the A1 Python repair script.
//!
//! The script writes `vault.whv` with its own implementation of format v1. This
//! test opens that file with the production Rust reader, so a drift in the
//! header, the AAD recipe or the entry JSON fails here instead of on the user's
//! machine. It is ignored by default because the fixture lives outside the
//! repository: set `WH_VAULT_TEST_FILE`, `WH_VAULT_TEST_PASSWORD` and
//! `WH_VAULT_TEST_EXPECT` (a JSON object of `id -> value`) and run
//! `cargo test -p vault-core --test python_script_vault -- --ignored`.

use std::collections::HashMap;
use std::path::Path;

#[test]
#[ignore = "needs a vault written by .dev/Plans/vault/migrate_current_data.py"]
fn opens_a_vault_written_by_the_python_script() {
    let file = std::env::var("WH_VAULT_TEST_FILE").expect("WH_VAULT_TEST_FILE");
    let password = std::env::var("WH_VAULT_TEST_PASSWORD").expect("WH_VAULT_TEST_PASSWORD");
    let expect_path = std::env::var("WH_VAULT_TEST_EXPECT").expect("WH_VAULT_TEST_EXPECT");

    let expected: HashMap<String, String> =
        serde_json::from_str(&std::fs::read_to_string(expect_path).expect("expected JSON"))
            .expect("expected JSON");

    let stored = vault_core::store::load(Path::new(&file))
        .expect("load the vault")
        .expect("the vault file exists");
    let key = vault_core::crypto::verify_password(&stored.header, password.as_bytes())
        .expect("the password unlocks the Python-written vault");
    let entries = vault_core::crypto::open_entries(&key, &stored.header, &stored.entries)
        .expect("every entry opens");

    let mut found = HashMap::new();
    for entry in entries {
        found.insert(entry.id.clone(), entry.value.as_str().to_string());
    }
    assert_eq!(found, expected);
}
