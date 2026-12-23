use super::capture::SessionCapture;
use super::view::{Display, TerminalMessage, TerminalView};
use crate::{
    events, AgentPendingApproval, AgentPolicy, AgentShellSession, ServerError, ServerResult,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::{oneshot, Notify},
    time::Instant,
};

type Sessions = Mutex<HashMap<String, Arc<Control>>>;
#[derive(Default)]
pub struct AgentRegistry {
    pub(super) view: Arc<TerminalView>,
    sessions: Arc<Sessions>,
    sequences: Mutex<HashMap<String, u32>>,
}

pub(super) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

impl AgentRegistry {
    pub(super) fn create(
        &self,
        profile_id: String,
        agent: String,
        name: String,
        policy: AgentPolicy,
    ) -> Arc<Control> {
        let mut sequences = self.sequences.lock().unwrap();
        let seq = sequences.entry(profile_id.clone()).or_default();
        *seq += 1;
        let session = AgentShellSession {
            session_id: uuid::Uuid::new_v4().to_string(),
            profile_id,
            title: format!("{agent}-{name}-{seq}"),
            agent,
            name,
            seq: *seq,
            policy,
            takeover: false,
            pending_approval: None,
            started_at: now(),
        };
        Arc::new(Control {
            view: self.view.clone(),
            registry: Arc::downgrade(&self.sessions),
            run_lock: Default::default(),
            changed: Notify::new(),
            inner: Mutex::new(Inner {
                session,
                closed: false,
                display: None,
                window_bound: false,
                epoch: 0,
                last_takeover: 0,
                pending: None,
                capture: None,
                manual: false,
                start_marker: None,
            }),
        })
    }
    pub(super) fn get(&self, id: &str) -> ServerResult<Arc<Control>> {
        self.sessions
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| ServerError::not_found(id))
    }
    pub(super) fn list(&self) -> Vec<AgentShellSession> {
        let sessions: Vec<_> = self.sessions.lock().unwrap().values().cloned().collect();
        sessions.iter().filter_map(|c| c.snapshot().ok()).collect()
    }
}

pub(crate) struct Control {
    pub(super) view: Arc<TerminalView>,
    registry: Weak<Sessions>,
    pub(super) inner: Mutex<Inner>,
    pub(super) changed: Notify,
    run_lock: tokio::sync::Mutex<()>,
}
struct Pending {
    deadline: Instant,
    reply: oneshot::Sender<ServerResult<()>>,
}
pub(super) struct Inner {
    pub session: AgentShellSession,
    closed: bool,
    pub display: Option<Display>,
    pub window_bound: bool,
    pub epoch: u64,
    pub last_takeover: u64,
    pending: Option<Pending>,
    pub capture: Option<(u64, SessionCapture)>,
    pub manual: bool,
    pub start_marker: Option<Vec<u8>>,
}
impl Inner {
    pub fn check(&self, epoch: u64, manual: bool) -> ServerResult<()> {
        if self.closed {
            return Err(ServerError::not_connected());
        }
        if self.epoch != epoch || self.session.takeover != manual {
            return Err(ServerError::taken_over());
        }
        Ok(())
    }
    fn resolve(&mut self, result: ServerResult<()>) {
        self.session.pending_approval = None;
        if let Some(pending) = self.pending.take() {
            let _ = pending.reply.send(result);
        }
    }
}

impl Control {
    pub(crate) fn id(&self) -> String {
        self.inner.lock().unwrap().session.session_id.clone()
    }
    pub(super) fn snapshot(&self) -> ServerResult<AgentShellSession> {
        let s = self.inner.lock().unwrap();
        if s.closed {
            return Err(ServerError::not_connected());
        }
        Ok(s.session.clone())
    }
    pub(super) fn register(self: &Arc<Self>) -> ServerResult<()> {
        let s = self.inner.lock().unwrap();
        s.check(0, false)?;
        self.registry
            .upgrade()
            .ok_or_else(ServerError::not_connected)?
            .lock()
            .unwrap()
            .insert(s.session.session_id.clone(), self.clone());
        self.event(&s, events::AgentSessionAction::Opened)
    }
    fn event(&self, s: &Inner, action: events::AgentSessionAction) -> ServerResult<()> {
        self.view
            .send(TerminalMessage::Session(events::AgentSessionEvent {
                session: s.session.clone(),
                action,
            }))
    }
    fn emit(&self, s: &Inner) -> ServerResult<()> {
        self.view.send(TerminalMessage::State(s.session.clone()))
    }
    pub(crate) fn output(&self, output: events::OutputEvent) {
        if self.view.send(TerminalMessage::Output(output)).is_err() {
            self.window_lost();
        }
    }
    pub(crate) fn exit(&self, reason: Option<String>) {
        let _ = self.view.send(TerminalMessage::Exit(events::ExitEvent {
            session_id: self.id(),
            reason,
        }));
        self.close();
    }
    pub(crate) fn close(&self) {
        let mut s = self.inner.lock().unwrap();
        if s.closed {
            return;
        }
        s.closed = true;
        s.resolve(Err(ServerError::not_connected()));
        self.changed.notify_waiters();
        if let Some(map) = self.registry.upgrade() {
            let removed = map.lock().unwrap().remove(&s.session.session_id);
            if removed.is_some() {
                let _ = self.event(&s, events::AgentSessionAction::Closed);
            }
        }
    }
    pub(super) fn window_lost(&self) {
        let mut s = self.inner.lock().unwrap();
        s.display = None;
        s.session.takeover = false;
        s.window_bound = false;
        s.epoch += 1;
        s.resolve(Err(ServerError::approval_denied()));
        self.changed.notify_waiters();
    }
    pub(crate) fn append(&self, bytes: &[u8]) {
        let mut s = self.inner.lock().unwrap();
        if !s.closed && !s.session.takeover {
            let mut bytes = bytes;
            // Discard delayed PTY echo from the manual owner through a fresh
            // marker. The marker itself cannot occur in the echoed input.
            if let Some(marker) = s.start_marker.as_mut() {
                let mut matched = marker[0] as usize;
                for (index, &byte) in bytes.iter().enumerate() {
                    matched = if marker[matched + 1] == byte {
                        matched + 1
                    } else {
                        usize::from(byte == marker[1])
                    };
                    if matched + 1 == marker.len() {
                        bytes = &bytes[index + 1..];
                        break;
                    }
                }
                if matched + 1 != marker.len() {
                    marker[0] = matched as u8;
                    return;
                }
                s.start_marker = None;
            }
            let current = s.epoch;
            if let Some((_, capture)) = s.capture.as_mut().filter(|(epoch, _)| *epoch == current) {
                capture.append(bytes);
                self.changed.notify_waiters();
            }
        }
    }
    pub(super) fn begin(&self) -> ServerResult<Run<'_>> {
        let lock = self
            .run_lock
            .try_lock()
            .map_err(|_| ServerError::session_busy())?;
        let mut s = self.inner.lock().unwrap();
        s.check(s.epoch, false)?;
        // A late interrupt must not reach a subsequent command.
        s.epoch += 1;
        self.changed.notify_waiters();
        Ok(Run {
            control: self,
            _lock: lock,
            epoch: s.epoch,
            session: s.session.clone(),
        })
    }
    pub(super) fn update(
        &self,
        takeover: Option<bool>,
        policy: Option<AgentPolicy>,
    ) -> ServerResult<AgentShellSession> {
        let mut s = self.inner.lock().unwrap();
        if s.closed {
            return Err(ServerError::not_connected());
        }
        let mut changed = false;
        if let Some(v) = takeover {
            if v != s.session.takeover {
                s.epoch += 1;
                s.session.takeover = v;
                if v {
                    s.last_takeover = s.epoch;
                }
                let user = s.session.takeover;
                s.resolve(Err(if user {
                    ServerError::taken_over()
                } else {
                    ServerError::approval_denied()
                }));
                self.changed.notify_waiters();
                changed = true;
            }
        }
        // A policy change applies only to subsequent commands: the in-flight
        // run (and any pending approval) keeps the policy it was evaluated
        // under, so its epoch and capture stay valid.
        if let Some(v) = policy {
            if v != s.session.policy {
                s.session.policy = v;
                changed = true;
            }
        }
        if changed {
            self.emit(&s)?;
        }
        Ok(s.session.clone())
    }
    pub(super) fn request(
        &self,
        epoch: u64,
        command: String,
        ttl: Duration,
    ) -> ServerResult<(Instant, oneshot::Receiver<ServerResult<()>>)> {
        let mut s = self.inner.lock().unwrap();
        s.check(epoch, false)?;
        let (reply, rx) = oneshot::channel();
        let requested_at = now();
        let deadline = Instant::now() + ttl;
        s.session.pending_approval = Some(AgentPendingApproval {
            request_id: uuid::Uuid::new_v4().to_string(),
            command,
            requested_at,
            expires_at: requested_at + ttl.as_millis() as i64,
        });
        s.pending = Some(Pending { deadline, reply });
        self.emit(&s)?;
        Ok((deadline, rx))
    }
    pub(super) fn approve(&self, id: &str, allow: bool) -> ServerResult<()> {
        let mut s = self.inner.lock().unwrap();
        let current = s
            .session
            .pending_approval
            .as_ref()
            .filter(|p| p.request_id == id)
            .ok_or_else(|| ServerError::not_found(id))?;
        let pending = s
            .pending
            .as_ref()
            .ok_or_else(|| ServerError::not_found(id))?;
        if Instant::now() >= pending.deadline
            || now() >= current.expires_at
            || pending.reply.is_closed()
        {
            s.resolve(Err(ServerError::approval_timeout()));
            let _ = self.emit(&s);
            return Err(ServerError::not_found(id));
        }
        s.session.pending_approval = None;
        let pending = s.pending.take().unwrap();
        self.emit(&s)?;
        pending
            .reply
            .send(if allow {
                Ok(())
            } else {
                Err(ServerError::approval_denied())
            })
            .map_err(|_| ServerError::not_found(id))
    }
    pub(super) fn interrupt(&self) -> ServerResult<u64> {
        let mut s = self.inner.lock().unwrap();
        s.check(s.epoch, false)?;
        {
            s.epoch += 1;
            s.resolve(Err(ServerError::approval_denied()));
            self.changed.notify_waiters();
            self.emit(&s)?;
        }
        Ok(s.epoch)
    }
    pub(crate) fn manual_epoch(&self) -> ServerResult<u64> {
        let s = self.inner.lock().unwrap();
        s.check(s.epoch, true)?;
        Ok(s.epoch)
    }
    // Revalidate on every poll, including after waiting for SSH flow control.
    // A state transition cannot interleave with enqueueing a packet.
    pub(crate) async fn guarded<T>(
        &self,
        epoch: u64,
        manual: bool,
        deadline: Instant,
        write: impl std::future::Future<Output = T>,
    ) -> ServerResult<T> {
        let mut write = std::pin::pin!(write);
        loop {
            let changed = self.changed.notified();
            let replaced = self.view.changed.notified();
            let poll = std::future::poll_fn(|cx| {
                let mut s = self.inner.lock().unwrap();
                s.check(epoch, manual)?;
                if Instant::now() >= deadline {
                    return std::task::Poll::Ready(Err(ServerError::connect_timeout()));
                }
                if manual {
                    s.manual = true;
                    return write.as_mut().poll(cx).map(Ok);
                }
                s.display
                    .as_ref()
                    .ok_or_else(super::unavailable)?
                    .with_confirmation(&self.view, epoch, || write.as_mut().poll(cx).map(Ok))?
            });
            tokio::select! {
                biased;
                result = poll => return result,
                _ = changed => {},
                _ = replaced, if !manual => {},
                _ = tokio::time::sleep_until(deadline) => return Err(ServerError::connect_timeout()),
            }
        }
    }
}
pub(super) struct Run<'a> {
    control: &'a Control,
    _lock: tokio::sync::MutexGuard<'a, ()>,
    pub epoch: u64,
    pub session: AgentShellSession,
}
impl Drop for Run<'_> {
    fn drop(&mut self) {
        let mut s = self.control.inner.lock().unwrap();
        s.capture = None;
        s.start_marker = None;
        if s.pending.is_some() {
            s.resolve(Err(ServerError::approval_denied()));
            let _ = self.control.emit(&s);
        }
    }
}
