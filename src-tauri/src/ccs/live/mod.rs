//! Per-app live configuration readers.
//!
//! Each app exposes:
//! - `read_live()`: every provider currently present in the app's own config.
//!   Switch-style apps return at most one `default` entry; additive apps return one
//!   entry per live provider.
//! - `read_live_default()`: a single provider for switch-style apps.
//!
//! A0 ships compile-safe stubs; the B tracks fill in the real readers.

pub mod agy;
pub mod claude;
pub mod claude_desktop;
pub mod codebuddy;
pub mod codex;
pub mod copilot;
pub mod dsh;
pub mod gemini;
pub mod grok;
pub mod hermes;
pub mod kimi;
pub mod mcode;
pub mod omp;
pub mod openclaw;
pub mod opencode;
pub mod pi;
pub mod qoder;
pub mod workbuddy;
pub mod zcode;

use super::app_type::AppType;
use super::provider::Provider;

pub use super::project::LiveProvider;

/// Reads every live provider of an app.
pub fn read_live(app: AppType) -> Result<Vec<LiveProvider>, String> {
    match app {
        AppType::Claude => claude::read_live(),
        AppType::ClaudeDesktop => claude_desktop::read_live(),
        AppType::Codex => codex::read_live(),
        AppType::Gemini => gemini::read_live(),
        AppType::GrokBuild => grok::read_live(),
        AppType::OpenCode => opencode::read_live(),
        AppType::OpenClaw => openclaw::read_live(),
        AppType::Hermes => hermes::read_live(),
        AppType::Pi => pi::read_live(),
        AppType::Mcode => mcode::read_live(),
        AppType::Kimi => kimi::read_live(),
        AppType::Dsh => dsh::read_live(),
        AppType::Agy => agy::read_live(),
        AppType::Omp => omp::read_live(),
        AppType::Copilot => copilot::read_live(),
        AppType::WorkBuddy => workbuddy::read_live(),
        AppType::Codebuddy => codebuddy::read_live(),
        AppType::ZCode => zcode::read_live(),
        AppType::Qoder => qoder::read_live(),
    }
}

/// Reads one live provider for switch-style apps.
pub fn read_live_default(app: AppType) -> Result<Option<Provider>, String> {
    match app {
        AppType::Claude => claude::read_live_default(),
        AppType::ClaudeDesktop => claude_desktop::read_live_default(),
        AppType::Codex => codex::read_live_default(),
        AppType::Gemini => gemini::read_live_default(),
        AppType::GrokBuild => grok::read_live_default(),
        AppType::OpenCode => opencode::read_live_default(),
        AppType::OpenClaw => openclaw::read_live_default(),
        AppType::Hermes => hermes::read_live_default(),
        AppType::Pi => pi::read_live_default(),
        AppType::Mcode => mcode::read_live_default(),
        AppType::Kimi => kimi::read_live_default(),
        AppType::Dsh => dsh::read_live_default(),
        AppType::Agy => agy::read_live_default(),
        AppType::Omp => omp::read_live_default(),
        AppType::Copilot => copilot::read_live_default(),
        AppType::WorkBuddy => workbuddy::read_live_default(),
        AppType::Codebuddy => codebuddy::read_live_default(),
        AppType::ZCode => zcode::read_live_default(),
        AppType::Qoder => qoder::read_live_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stubs_return_empty_results() {
        for app in AppType::ALL {
            assert!(read_live(app).unwrap().is_empty(), "{}", app.as_str());
            assert!(read_live_default(app).unwrap().is_none(), "{}", app.as_str());
        }
    }
}
