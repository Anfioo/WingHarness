//! Oh My Pi projection (B3).
//!
//! Additive: each provider is a node under `providers` in
//! `~/.omp/agent/models.yml`, using omp's native fields (`baseUrl`, `apiKey`,
//! `api`, `models`, `name`). Unknown native fields on the stored node are kept.

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{yaml_patch, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::Provider;

/// Additive apps have no global key: operations target the provider id exactly.
pub fn is_floor_path(_path: &[String]) -> bool {
    false
}

/// Projects the provider into `providers.<id>`.
pub fn project(provider: &Provider) -> Result<Vec<PatchOp>, String> {
    let node = provider
        .settings_config
        .as_object()
        .ok_or_else(|| "Oh My Pi provider config must be a JSON object".to_string())?
        .clone();
    Ok(vec![PatchOp::set(
        &["providers", provider.id.as_str()],
        Value::Object(node),
    )])
}

/// Removes the provider node from `providers`.
pub fn remove_provider(provider_id: &str) -> Result<(), String> {
    let file = paths::target_file(AppType::Omp, "models");
    remove_provider_at(&file, provider_id)
}

fn remove_provider_at(file: &Path, provider_id: &str) -> Result<(), String> {
    let existing = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Failed to read {}: {error}", file.display())),
    };
    let ops = vec![PatchOp::remove(&["providers", provider_id])];
    let content = yaml_patch::apply(&existing, &ops)?;
    crate::ccs::switch::atomic_write(file, &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_file(name: &str, contents: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ccs-omp-{}-{}", std::process::id(), name));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("models.yml");
        fs::write(&file, contents).unwrap();
        file
    }

    #[test]
    fn projects_the_provider_node() {
        let provider = Provider::new(
            "demo".into(),
            "Demo".into(),
            json!({
                "name": "Demo",
                "baseUrl": "https://x",
                "api": "openai-completions",
                "apiKey": "k",
                "models": [{ "id": "m1" }]
            }),
        );
        let ops = project(&provider).unwrap();
        assert_eq!(
            ops[0].path(),
            &["providers".to_string(), "demo".to_string()]
        );
        if let PatchOp::Set { value, .. } = &ops[0] {
            assert_eq!(value["baseUrl"], "https://x");
            assert_eq!(value["models"][0]["id"], "m1");
        }
    }

    #[test]
    fn removes_only_the_named_node() {
        let file = temp_file(
            "remove",
            "providers:\n  a:\n    api: openai-completions\n  b:\n    api: anthropic-messages\nother: true\n",
        );
        remove_provider_at(&file, "a").unwrap();
        let parsed: Value = serde_yml::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        assert!(parsed.pointer("/providers/a").is_none());
        assert_eq!(
            parsed.pointer("/providers/b/api").unwrap(),
            "anthropic-messages"
        );
        assert_eq!(parsed["other"], true);
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn a_broken_file_is_an_error_not_a_panic() {
        let file = temp_file("broken", "providers: [\n");
        assert!(remove_provider_at(&file, "a").is_err());
        let _ = fs::remove_dir_all(file.parent().unwrap());
    }
}
