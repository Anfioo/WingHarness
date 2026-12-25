//! Port-forward command layer: argument checks, then straight to the engine.

use crate::error::{ServerError, ServerResult};
use crate::models::{ForwardRule, ForwardRuleInput};
use crate::ServerState;

fn require_profile(profile_id: &str) -> ServerResult<&str> {
    let id = profile_id.trim();
    if id.is_empty() {
        Err(ServerError::not_found(profile_id))
    } else {
        Ok(id)
    }
}

fn require_rule(rule_id: &str) -> ServerResult<&str> {
    let id = rule_id.trim();
    if id.is_empty() {
        Err(ServerError::not_found(rule_id))
    } else {
        Ok(id)
    }
}

pub(crate) fn list(state: &ServerState, profile_id: &str) -> ServerResult<Vec<ForwardRule>> {
    let profile_id = require_profile(profile_id)?;
    state.connections.forwards().list(profile_id)
}

pub(crate) async fn add(
    state: &ServerState,
    profile_id: &str,
    input: ForwardRuleInput,
) -> ServerResult<ForwardRule> {
    let profile_id = require_profile(profile_id)?;
    state.connections.forwards().add(profile_id, input).await
}

pub(crate) async fn update(
    state: &ServerState,
    rule_id: &str,
    input: ForwardRuleInput,
) -> ServerResult<ForwardRule> {
    let rule_id = require_rule(rule_id)?;
    state.connections.forwards().update(rule_id, input).await
}

pub(crate) async fn remove(state: &ServerState, rule_id: &str) -> ServerResult<()> {
    let rule_id = require_rule(rule_id)?;
    state.connections.forwards().remove(rule_id).await
}

pub(crate) async fn start(state: &ServerState, rule_id: &str) -> ServerResult<ForwardRule> {
    let rule_id = require_rule(rule_id)?;
    state.connections.forwards().start(rule_id).await
}

pub(crate) async fn stop(state: &ServerState, rule_id: &str) -> ServerResult<ForwardRule> {
    let rule_id = require_rule(rule_id)?;
    state.connections.forwards().stop(rule_id).await
}

pub(crate) async fn set_persisted(
    state: &ServerState,
    rule_id: &str,
    persisted: bool,
) -> ServerResult<ForwardRule> {
    let rule_id = require_rule(rule_id)?;
    state
        .connections
        .forwards()
        .set_persisted(rule_id, persisted)
        .await
}

pub(crate) async fn ensure_auto(
    state: &ServerState,
    profile_id: &str,
    target_host: &str,
    target_port: u16,
    owner: &str,
) -> ServerResult<ForwardRule> {
    let profile_id = require_profile(profile_id)?;
    state
        .connections
        .forwards()
        .ensure_auto(profile_id, target_host, target_port, owner)
        .await
}

pub(crate) async fn release_auto(
    state: &ServerState,
    rule_id: &str,
    owner: &str,
) -> ServerResult<()> {
    let rule_id = require_rule(rule_id)?;
    state
        .connections
        .forwards()
        .release_auto(rule_id, owner)
        .await
}

