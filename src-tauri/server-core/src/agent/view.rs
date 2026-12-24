//! The server-manager webview installs one private IPC channel for its lifetime.
//! App-wide event targets are routing hints, not a boundary for terminal data.

use super::{unavailable, Control};
use crate::{events, AgentShellSession, ServerError, ServerResult};
use std::sync::{Arc, Mutex, Weak};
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
    /// A proposed SFTP change waiting for the user's decision.
    Change(crate::models::SftpChange),
    /// A pending change was approved, denied, expired or cancelled.
    ChangeDone {
        #[serde(rename = "requestId")]
        request_id: String,
    },
}

#[derive(Default)]
pub(super) struct TerminalView {
    channel: Mutex<Option<Arc<Channel<TerminalMessage>>>>,
    pub(super) changed: Notify,
}

impl TerminalView {
    pub(super) fn attach(
        &self,
        channel: Channel<TerminalMessage>,
    ) -> Weak<Channel<TerminalMessage>> {
        let channel = Arc::new(channel);
        let subscription = Arc::downgrade(&channel);
        *self.channel.lock().unwrap() = Some(channel);
        self.changed.notify_waiters();
        subscription
    }

    pub(super) fn detach(&self, subscription: &Weak<Channel<TerminalMessage>>) {
        let mut slot = self.channel.lock().unwrap();
        if slot
            .as_ref()
            .is_some_and(|channel| Arc::as_ptr(channel) == subscription.as_ptr())
        {
            *slot = None;
            self.changed.notify_waiters();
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

    pub(super) async fn wait_channel(&self) -> Arc<Channel<TerminalMessage>> {
        loop {
            let connected = self.changed.notified();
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
    let subscription = view.attach(channel);
    let weak = Arc::downgrade(view);
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Some(view) = weak.upgrade() {
                view.detach(&subscription);
            }
        }
    });
    Ok(())
}

pub(super) struct Display {
    id: String,
    epoch: u64,
    shown: bool,
    subscription: Weak<Channel<TerminalMessage>>,
}

impl Display {
    // Keep subscription replacement serialized with the SSH enqueue poll.
    fn with_subscription<T>(
        &self,
        view: &TerminalView,
        poll: impl FnOnce() -> T,
    ) -> ServerResult<T> {
        let slot = view.channel.lock().unwrap();
        if !slot
            .as_ref()
            .is_some_and(|c| Arc::as_ptr(c) == self.subscription.as_ptr())
        {
            return Err(unavailable());
        }
        Ok(poll())
    }

    pub(super) fn with_confirmation<T>(
        &self,
        view: &TerminalView,
        epoch: u64,
        poll: impl FnOnce() -> T,
    ) -> ServerResult<T> {
        if self.epoch != epoch || !self.shown {
            return Err(unavailable());
        }
        self.with_subscription(view, poll)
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
            subscription: Weak::new(),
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
            let replaced = control.view.changed.notified();
            {
                let inner = control.inner.lock().unwrap();
                inner.check(self.epoch, false)?;
                let display = inner
                    .display
                    .as_ref()
                    .filter(|d| d.id == self.id)
                    .ok_or_else(unavailable)?;
                if sent && display.with_subscription(&control.view, || display.shown)? {
                    return Ok(());
                }
            }
            if sent {
                tokio::select! { _ = changed => {}, _ = replaced => {} }
            } else {
                tokio::select! {
                    _ = changed => continue,
                    channel = control.view.wait_channel() => {
                        let session = {
                            let mut inner = control.inner.lock().unwrap();
                            inner.check(self.epoch, false)?;
                            let display = inner.display.as_mut().filter(|d| d.id == self.id).ok_or_else(unavailable)?;
                            display.subscription = Arc::downgrade(&channel);
                            inner.session.clone()
                        };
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
