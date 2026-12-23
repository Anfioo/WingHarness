use super::*;
use crate::{AgentPolicy::*, ServerErrorCode::*};
use std::sync::Arc;

#[test]
fn command_subset_and_precedence() {
    let mut p = prefs::defaults();
    for command in ["rm -rf /", "reboot", "shutdown now", "mkfs.ext4 /dev/test"] {
        assert_eq!(
            policy::evaluate(Full, &p, command).unwrap(),
            policy::Verdict::Allow
        );
        for mode in [Approval, Readonly] {
            assert_eq!(
                policy::evaluate(mode, &p, command)
                    .unwrap_err()
                    .detail
                    .unwrap()["reason"],
                "blacklist"
            );
        }
    }
    assert_eq!(
        policy::evaluate(Approval, &p, "pwd").unwrap(),
        policy::Verdict::NeedsApproval
    );
    for command in [" ", "a\0b"] {
        assert_eq!(
            policy::evaluate(Full, &p, command).unwrap_err().code,
            InvalidInput
        );
    }
    p.blacklist.clear();
    p.whitelist.extend(["sudo".into(), "sh".into()]);
    for command in [
        "ls -la",
        "pwd && uname -a; ls | wc -l",
        "ls || id",
        "ls | grep file",
    ] {
        assert_eq!(
            policy::evaluate(Readonly, &p, command).unwrap(),
            policy::Verdict::Allow
        );
    }
    for command in [
        "lsof",
        "ls > x",
        "ls < x",
        "ls $(id)",
        "ls `id`",
        "pwd\n",
        "ls &",
        "A=1 pwd",
        "ls | sh",
        "ls ||| pwd",
        "pwd;",
        "sudo id",
        "ls | xargs",
        "ls | sort -o file",
        "date -s now",
        "hostname new",
        "ls | uniq in out",
        "ls\t-la",
        "git diff",
        "less",
        "ls && sh",
    ] {
        assert_eq!(
            policy::evaluate(Readonly, &p, command).unwrap_err().code,
            PolicyDenied,
            "{command}"
        );
    }
}
fn create(registry: &AgentRegistry, profile: &str) -> Arc<Control> {
    let c = registry.create(
        None,
        profile.into(),
        "agent".into(),
        "name".into(),
        Approval,
    );
    c.register().unwrap();
    c
}
#[tokio::test]
async fn lifecycle_and_approval() {
    let registry = AgentRegistry::default();
    let c = create(&registry, "one");
    assert_eq!(c.snapshot().unwrap().title, "agent-name-1");
    assert_eq!(create(&registry, "one").snapshot().unwrap().seq, 2);
    assert_eq!(create(&registry, "two").snapshot().unwrap().seq, 1);
    let run = c.begin().unwrap();
    assert_eq!(c.begin().err().unwrap().code, SessionBusy);
    for allow in [true, false] {
        let (_, rx) = c.request(run.epoch, "pwd".into(), APPROVAL).unwrap();
        let id = c.snapshot().unwrap().pending_approval.unwrap().request_id;
        assert_eq!(c.approve("other", true).unwrap_err().code, NotFound);
        c.approve(&id, allow).unwrap();
        assert_eq!(c.approve(&id, true).unwrap_err().code, NotFound);
        let outcome = rx.await.unwrap();
        if allow {
            outcome.unwrap()
        } else {
            assert_eq!(outcome.unwrap_err().code, ApprovalDenied)
        }
    }
    let (_, rx) = c.request(run.epoch, "pwd".into(), Duration::ZERO).unwrap();
    let id = c.snapshot().unwrap().pending_approval.unwrap().request_id;
    assert_eq!(c.approve(&id, true).unwrap_err().code, NotFound);
    assert_eq!(rx.await.unwrap().unwrap_err().code, ApprovalTimeout);
    let (_, rx) = c.request(run.epoch, "pwd".into(), APPROVAL).unwrap();
    c.update(Some(true), None).unwrap();
    assert_eq!(rx.await.unwrap().unwrap_err().code, TakenOver);
    drop(run);
    assert_eq!(c.begin().err().unwrap().code, TakenOver);
    assert_eq!(c.interrupt().unwrap_err().code, TakenOver);
    c.update(Some(false), None).unwrap();
    let run = c.begin().unwrap();
    let (_, rx) = c.request(run.epoch, "pwd".into(), APPROVAL).unwrap();
    drop(run);
    assert!(rx.await.unwrap().is_err());
    assert!(c.snapshot().unwrap().pending_approval.is_none());
    c.close();
    c.close();
    assert!(registry.get(&c.id()).is_err());
}
#[tokio::test]
async fn takeover_freezes_output_and_invalidates_writes() {
    let registry = AgentRegistry::default();
    let c = create(&registry, "one");
    let run = c.begin().unwrap();
    assert!(c.manual_epoch().is_err());
    let start = Instant::now();
    let deadline = start + Duration::from_secs(1);
    c.inner.lock().unwrap().capture = Some((run.epoch, capture::SessionCapture::new("abc")));
    c.append(b"public");
    let write = c.guarded(run.epoch, false, deadline, std::future::pending::<()>());
    let transfer = async {
        c.update(Some(true), None).unwrap();
        c.append(b"private");
        let old = c.manual_epoch().unwrap();
        c.update(Some(false), None).unwrap();
        c.append(b"delayed");
        assert!(c
            .guarded(old, true, deadline, async { panic!() })
            .await
            .is_err());
    };
    let (outcome, _) = tokio::join!(write, transfer);
    assert_eq!(outcome.unwrap_err().code, TakenOver);
    let result = finish(&c, run.epoch, start, deadline).await.unwrap();
    assert!(result.taken_over);
    assert_eq!(result.output, "public");
}
#[tokio::test]
async fn timeout_and_split_boundary() {
    let registry = AgentRegistry::default();
    let c = create(&registry, "one");
    let run = c.begin().unwrap();
    {
        let mut s = c.inner.lock().unwrap();
        s.capture = Some((run.epoch, capture::SessionCapture::new("abc")));
        s.start_marker = Some(b"\0\x1eBEGINabc\x1f".to_vec());
    }
    c.append(b"private\x1eBEGIN");
    c.append(b"abc\x1fpublic");
    let result = finish(&c, run.epoch, Instant::now(), Instant::now())
        .await
        .unwrap();
    assert!(result.timed_out);
    assert_eq!(result.output, "public");
}

#[tokio::test]
async fn cancellation_revokes_pending_and_stale_writer() {
    let registry = AgentRegistry::default();
    let c = create(&registry, "one");
    c.ready();
    let run = c.begin().unwrap();
    wait_ready(&c, run.epoch).await.unwrap();
    let (_, reply) = c.request(run.epoch, "pwd".into(), APPROVAL).unwrap();
    c.window_lost();
    assert_eq!(reply.await.unwrap().unwrap_err().code, ApprovalDenied);
    assert!(wait_ready(&c, run.epoch).await.is_err());
    drop(run);
    let old = c.interrupt().unwrap();
    let next = c.begin().unwrap();
    let deadline = Instant::now() + Duration::from_secs(1);
    assert!(c
        .guarded(old, false, deadline, async { panic!() })
        .await
        .is_err());
    let (_, reply) = c.request(next.epoch, "pwd".into(), APPROVAL).unwrap();
    c.close();
    assert_eq!(reply.await.unwrap().unwrap_err().code, NotConnected);
    assert!(c
        .guarded(next.epoch, false, deadline, async { panic!() })
        .await
        .is_err());
}

#[test]
fn close_event_is_idempotent() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let count = Arc::new(AtomicUsize::new(0));
    let events_seen = count.clone();
    let registry = AgentRegistry::default();
    let c = registry.create(
        Some(Box::new(move |_, action| {
            if matches!(action, Some(events::AgentSessionAction::Closed)) {
                events_seen.fetch_add(1, Ordering::Relaxed);
            }
            Ok(())
        })),
        "one".into(),
        "agent".into(),
        "name".into(),
        Approval,
    );
    c.register().unwrap();
    c.close();
    c.close();
    assert_eq!(count.load(Ordering::Relaxed), 1);
    assert!(registry.list().is_empty());
}
