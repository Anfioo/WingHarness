//! The server-manager webview installs one private IPC channel for its lifetime.
//! App-wide event targets are routing hints, not a boundary for terminal data.

use super::{unavailable, Control};
use crate::{events, AgentShellSession, ServerError, ServerResult};
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tokio::sync::Notify;

#[derive(serde::Serialize)]
#[serde(tag = "kind", content = "payload", rename_all = "camelCase")]
pub enum TerminalMessage {
    Session(events::AgentSessionEvent),
    State(AgentShellSession),
    Output(events::OutputEvent),
    Exit(events::ExitEvent),
    Focus {
        #[serde(rename = "profileId")]
        profile_id: String,
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "displayId")]
        display_id: String,
    },
}

#[derive(Default)]
pub(super) struct TerminalView {
    channel: Mutex<Option<Channel<TerminalMessage>>>,
    connected: Notify,
}

impl TerminalView {
    pub(super) fn attach(&self, channel: Channel<TerminalMessage>) {
        *self.channel.lock().unwrap() = Some(channel);
        self.connected.notify_waiters();
    }

    pub(super) fn detach(&self, id: u32) {
        let mut slot = self.channel.lock().unwrap();
        if slot.as_ref().is_some_and(|channel| channel.id() == id) {
            *slot = None;
        }
    }

    pub(super) fn send(&self, message: TerminalMessage) -> ServerResult<()> {
        let channel = self.channel.lock().unwrap().clone();
        // On cold start the window restores live sessions from its guarded snapshot.
        if let Some(channel) = channel {
            channel.send(message).map_err(|_| unavailable())?;
        }
        Ok(())
    }

    async fn wait_channel(&self) -> Channel<TerminalMessage> {
        loop {
            let connected = self.connected.notified();
            if let Some(channel) = self.channel.lock().unwrap().clone() {
                return channel;
            }
            connected.await;
        }
    }
}

pub(crate) fn subscribe(
    state: &crate::ServerState,
    window: tauri::WebviewWindow,
    channel: Channel<TerminalMessage>,
) -> ServerResult<()> {
    // The invoke guard also checks the originating webview and its host window.
    if window.label() != super::WINDOW {
        return Err(unavailable());
    }
    let view = &state.agents.view;
    let id = channel.id();
    let weak = Arc::downgrade(view);
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Some(view) = weak.upgrade() {
                view.detach(id);
            }
        }
    });
    view.attach(channel);
    Ok(())
}

pub(super) struct Display {
    id: String,
    epoch: u64,
    shown: bool,
}

impl Display {
    pub(super) fn confirmed(&self, epoch: u64) -> bool {
        self.epoch == epoch && self.shown
    }
}

/// Binds exactly one input to a fresh render, including while SSH is backpressured.
pub(super) struct Presentation<'a> {
    control: &'a Control,
    id: String,
    epoch: u64,
}

impl Control {
    pub(super) fn presentation(&self, epoch: u64) -> ServerResult<Presentation<'_>> {
        let mut inner = self.inner.lock().unwrap();
        inner.check(epoch, false)?;
        let id = uuid::Uuid::new_v4().to_string();
        inner.display = Some(Display {
            id: id.clone(),
            epoch,
            shown: false,
        });
        self.changed.notify_waiters();
        Ok(Presentation {
            control: self,
            id,
            epoch,
        })
    }

    pub(super) fn set_presented(&self, display_id: &str, visible: bool) {
        let mut inner = self.inner.lock().unwrap();
        let epoch = inner.epoch;
        if let Some(display) = inner.display.as_mut() {
            if display.id != display_id || display.epoch != epoch {
                return;
            }
            if visible {
                display.shown = true;
            } else {
                inner.display = None;
            }
            self.changed.notify_waiters();
        }
    }
}

impl Presentation<'_> {
    pub(super) async fn wait(&self) -> ServerResult<()> {
        let control = self.control;
        let mut sent = false;
        loop {
            let changed = control.changed.notified();
            {
                let inner = control.inner.lock().unwrap();
                inner.check(self.epoch, false)?;
                let display = inner
                    .display
                    .as_ref()
                    .filter(|d| d.id == self.id)
                    .ok_or_else(unavailable)?;
                if sent && display.confirmed(self.epoch) {
                    return Ok(());
                }
            }
            if sent {
                changed.await;
            } else {
                tokio::select! {
                    _ = changed => continue,
                    channel = control.view.wait_channel() => {
                        let session = control.snapshot()?;
                        channel.send(TerminalMessage::Focus {
                            profile_id: session.profile_id,
                            session_id: session.session_id,
                            display_id: self.id.clone(),
                        }).map_err(|_| unavailable())?;
                        sent = true;
                    }
                }
            }
        }
    }
}

impl Drop for Presentation<'_> {
    fn drop(&mut self) {
        // A cancelled/expired waiter must not erase a newer interrupt's request.
        self.control.set_presented(&self.id, false);
    }
}

pub(crate) fn presented(
    state: &crate::ServerState,
    session_id: String,
    display_id: String,
    visible: bool,
) -> ServerResult<()> {
    if display_id.is_empty() {
        return Err(ServerError::invalid_input("Missing display request."));
    }
    // Cleanup from a pane that has just closed is harmless.
    if let Ok(control) = state.agents.get(&session_id) {
        control.set_presented(&display_id, visible);
    }
    Ok(())
}
