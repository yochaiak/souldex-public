//! Policy checks using verified-principal stand-ins and disposable on-disk stores.
//! Token signature tests belong to identity. No live identity or source is used.
use crate::admission::{Admission, Budget, Demand};
use crate::auth::{
    actor_id, now_seconds, Action, AuthError, ExecutionContext, PolicyStore, Role, Scope,
    SourceAccess, SourceRef,
};
use crate::identity::Principal;
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::Duration};
use tempfile::TempDir;

const ISSUER: &str = "https://directory.example.invalid";
const SUBJECT: &str = "same-subject";
const WORK: &str = "project";
const READ: SourceAccess = SourceAccess {
    read: true,
    analyze: false,
    export: false,
};
const ANALYZE: SourceAccess = SourceAccess {
    analyze: true,
    ..READ
};
const FULL: SourceAccess = SourceAccess {
    export: true,
    ..ANALYZE
};

fn store() -> (TempDir, PolicyStore) {
    let dir = tempfile::tempdir().unwrap();
    let db = PolicyStore::open(&dir.path().join("policy.sqlite")).unwrap();
    (dir, db)
}

fn member(db: &mut PolicyStore, tenant: &str) -> Scope {
    let actor = db.set_account(tenant, ISSUER, SUBJECT, true).unwrap();
    let scope = Scope::new(tenant, actor, WORK).unwrap();
    db.set_role(&scope, Role::Member, true).unwrap();
    scope
}

fn note(dir: &Path, id: &str, bytes: &[u8], acl_revision: u64) -> SourceRef {
    let path = dir.join(id);
    fs::write(&path, bytes).unwrap();
    SourceRef {
        id: id.into(),
        version: format!("{:x}", Sha256::digest(fs::read(path).unwrap())),
        acl_revision,
    }
}

fn grant(
    db: &mut PolicyStore,
    scope: &Scope,
    source: &SourceRef,
    access: SourceAccess,
    until: u64,
) {
    db.set_source(&scope.tenant, &scope.workspace, source, until)
        .unwrap();
    db.set_source_access(scope, source, access).unwrap();
}

fn access(
    db: &PolicyStore,
    p: &Principal,
    scope: &Scope,
    action: Action,
    sources: &[SourceRef],
) -> Result<ExecutionContext, AuthError> {
    db.authorize(p, &scope.tenant, &scope.workspace, action, sources)
}

#[test]
fn actor_identity_is_stable_and_binds_both_issuer_and_subject() {
    let actor = actor_id(ISSUER, SUBJECT).unwrap();
    assert_eq!(actor, Principal::test(ISSUER, SUBJECT).actor());
    assert_eq!(actor.len(), 64);
    assert_ne!(
        actor,
        actor_id("https://other.example.invalid", SUBJECT).unwrap()
    );
    assert_ne!(actor, actor_id(ISSUER, "Same-subject").unwrap());
    // These pairs have identical concatenated bytes without length framing.
    assert_ne!(
        actor_id("https://id.test/a", "bc"),
        actor_id("https://id.test/ab", "c")
    );
    for (issuer, subject) in [
        ("", SUBJECT),
        (ISSUER, ""),
        (ISSUER, "id\0suffix"),
        ("id\n", SUBJECT),
    ] {
        assert_eq!(actor_id(issuer, subject), Err(AuthError::Invalid));
    }
}

#[test]
fn identical_subject_workspace_and_source_names_do_not_share_access_or_epochs() {
    let (dir, mut db) = store();
    let p = Principal::test(ISSUER, SUBJECT);
    let a = member(&mut db, "tenant-a");
    let b = member(&mut db, "tenant-b");
    let next = Scope::new(&a.tenant, p.actor(), "other-workspace").unwrap();
    let source = note(dir.path(), "terms", b"At least three days.", 1);
    let sources = std::slice::from_ref(&source);
    grant(&mut db, &a, &source, FULL, p.expires_at());
    let context = access(&db, &p, &a, Action::Export, sources).unwrap();
    assert_eq!(context.scope(), &a);
    assert_eq!(context.action(), Action::Export);
    assert_eq!(context.sources(), sources);
    assert_eq!(
        access(&db, &p, &b, Action::Read, sources).unwrap_err(),
        AuthError::Denied
    );
    grant(&mut db, &b, &source, READ, p.expires_at());
    assert!(access(&db, &p, &b, Action::Read, sources).is_ok());
    assert_eq!(
        access(&db, &p, &b, Action::Analyze, sources).unwrap_err(),
        AuthError::Denied
    );
    db.revoke_source(&b.tenant, WORK, &source.id).unwrap();
    db.revalidate(&context).unwrap();
    grant(&mut db, &next, &source, FULL, p.expires_at());
    assert_eq!(
        access(&db, &p, &next, Action::Read, sources).unwrap_err(),
        AuthError::Denied
    );
    assert_eq!(db.revalidate(&context), Err(AuthError::Stale));
    assert!(access(&db, &p, &a, Action::Export, sources).is_ok());
    for other in [
        Principal::test(ISSUER, "other"),
        Principal::test("https://other.test", SUBJECT),
    ] {
        assert_eq!(
            access(&db, &other, &a, Action::Read, sources).unwrap_err(),
            AuthError::Denied
        );
    }
}

#[test]
fn unrelated_workspace_roles_do_not_confer_data_or_management_rights() {
    let (dir, mut db) = store();
    let p = Principal::test(ISSUER, SUBJECT);
    let a = member(&mut db, "tenant");
    let b = Scope::new(&a.tenant, p.actor(), "another").unwrap();
    let source = note(dir.path(), "plan", b"Project outline.", 1);
    grant(&mut db, &b, &source, FULL, p.expires_at());
    let actions = [
        (Role::Member, Action::InspectJob),
        (Role::PolicyAdmin, Action::ManagePolicy),
        (Role::Auditor, Action::InspectAudit),
        (Role::Operator, Action::Operate),
    ];
    for (role, expected) in actions {
        db.set_role(&b, role, true).unwrap();
        for (_, action) in actions {
            assert_eq!(access(&db, &p, &b, action, &[]).is_ok(), action == expected);
            assert_eq!(
                access(&db, &p, &a, action, &[]).is_ok(),
                action == Action::InspectJob
            );
        }
        assert_eq!(
            access(&db, &p, &b, Action::Read, std::slice::from_ref(&source)).is_ok(),
            role == Role::Member
        );
        let context = access(&db, &p, &b, expected, &[]).unwrap();
        db.set_role(&b, role, false).unwrap();
        assert_eq!(db.revalidate(&context), Err(AuthError::Denied));
    }
}

#[test]
fn approval_roles_require_explicit_source_access_and_do_not_grant_execution() {
    let (dir, mut db) = store();
    let principal = Principal::test(ISSUER, SUBJECT);
    let actor = db.set_account("tenant", ISSUER, SUBJECT, true).unwrap();
    let scope = Scope::new("tenant", actor, WORK).unwrap();
    let source = note(dir.path(), "financial-source", b"confidential fixture", 1);
    let sources = std::slice::from_ref(&source);
    db.set_source(
        &scope.tenant,
        &scope.workspace,
        &source,
        principal.expires_at(),
    )
    .unwrap();
    for (role, action, other) in [
        (
            Role::Approver,
            Action::ApproveOperation,
            Action::ApproveMetric,
        ),
        (
            Role::MetricReviewer,
            Action::ApproveMetric,
            Action::ApproveOperation,
        ),
    ] {
        db.set_role(&scope, role, true).unwrap();
        assert_eq!(
            access(&db, &principal, &scope, action, &[]).unwrap_err(),
            AuthError::Invalid
        );
        assert_eq!(
            access(&db, &principal, &scope, action, sources).unwrap_err(),
            AuthError::Denied
        );
        db.set_source_access(&scope, &source, READ).unwrap();
        let allowed = access(&db, &principal, &scope, action, sources).unwrap();
        assert_eq!(
            access(&db, &principal, &scope, other, sources).unwrap_err(),
            AuthError::Denied
        );
        for denied in [
            Action::Read,
            Action::Analyze,
            Action::Export,
            Action::SubmitJob,
        ] {
            assert_eq!(
                access(&db, &principal, &scope, denied, sources).unwrap_err(),
                AuthError::Denied
            );
        }
        db.set_source_access(
            &scope,
            &source,
            SourceAccess {
                read: false,
                analyze: false,
                export: false,
            },
        )
        .unwrap();
        assert!(db.revalidate(&allowed).is_err());
        db.set_role(&scope, role, false).unwrap();
    }
}

#[test]
fn every_source_must_authorize_the_exact_action_and_the_earliest_expiry_wins() {
    let (dir, mut db) = store();
    let p = Principal::test(ISSUER, SUBJECT);
    let s = member(&mut db, "tenant");
    let first = note(dir.path(), "one", b"First", 1);
    let second = note(dir.path(), "two", b"Second", 1);
    let expiry = p.expires_at() - 300;
    grant(&mut db, &s, &first, FULL, p.expires_at() + 60);
    grant(&mut db, &s, &second, READ, expiry);
    let combined = [first.clone(), second.clone()];
    assert_eq!(
        access(&db, &p, &s, Action::Read, &combined[..1])
            .unwrap()
            .valid_until(),
        p.expires_at()
    );
    let reversed = [second.clone(), first];
    for docs in [&combined[..], &reversed[..]] {
        assert_eq!(
            access(&db, &p, &s, Action::Read, docs)
                .unwrap()
                .valid_until(),
            expiry
        );
        for action in [Action::Analyze, Action::SubmitJob, Action::Export] {
            assert_eq!(
                access(&db, &p, &s, action, docs).unwrap_err(),
                AuthError::Denied
            );
        }
    }
    db.set_source_access(&s, &second, ANALYZE).unwrap();
    assert!(access(&db, &p, &s, Action::SubmitJob, &combined).is_ok());
    assert_eq!(
        access(&db, &p, &s, Action::Export, &combined).unwrap_err(),
        AuthError::Denied
    );
    db.set_source_access(&s, &second, FULL).unwrap();
    let context = access(&db, &p, &s, Action::Export, &combined).unwrap();
    db.set_source(&s.tenant, WORK, &second, now_seconds().unwrap())
        .unwrap();
    assert!(db.revalidate(&context).is_err());
    assert!(access(&db, &p, &s, Action::Read, &combined).is_err());
    let now = now_seconds().unwrap();
    let expired = Principal::test_at(ISSUER, SUBJECT, now - 1, now);
    assert_eq!(
        access(&db, &expired, &s, Action::Read, &combined[..1]).unwrap_err(),
        AuthError::Stale
    );
}

#[test]
fn invalid_scope_and_unbounded_or_missing_inputs_never_authorize() {
    let (dir, mut db) = store();
    let p = Principal::test(ISSUER, SUBJECT);
    let s = member(&mut db, "tenant");
    let src = note(dir.path(), "one", b"test", 1);
    grant(&mut db, &s, &src, FULL, p.expires_at());
    for tenant in ["", "a/b", "a\0b"] {
        assert_eq!(
            db.authorize(&p, tenant, WORK, Action::InspectJob, &[])
                .unwrap_err(),
            AuthError::Invalid
        );
    }
    for action in [
        Action::Read,
        Action::Analyze,
        Action::SubmitJob,
        Action::Export,
    ] {
        assert_eq!(
            access(&db, &p, &s, action, &[]).unwrap_err(),
            AuthError::Invalid
        );
    }
    assert_eq!(
        access(&db, &p, &s, Action::InspectJob, std::slice::from_ref(&src)).unwrap_err(),
        AuthError::Invalid
    );
    assert_eq!(
        access(&db, &p, &s, Action::Read, &vec![src.clone(); 4097]).unwrap_err(),
        AuthError::Invalid
    );
    for rights in [
        SourceAccess {
            read: false,
            ..ANALYZE
        },
        SourceAccess {
            read: false,
            analyze: false,
            export: true,
        },
    ] {
        assert_eq!(
            db.set_source_access(&s, &src, rights),
            Err(AuthError::Invalid)
        );
    }
}

#[test]
fn acl_refresh_and_content_revision_each_require_a_new_bound_grant() {
    let (dir, mut db) = store();
    let p = Principal::test(ISSUER, SUBJECT);
    let s = member(&mut db, "tenant");
    let old = note(dir.path(), "policy", b"before", 1);
    let one = std::slice::from_ref(&old);
    grant(&mut db, &s, &old, FULL, p.expires_at());
    let first = access(&db, &p, &s, Action::Read, one).unwrap();

    let changed = note(dir.path(), "policy", b"after", 1);
    assert_ne!(old.version, changed.version);
    assert_eq!(
        db.set_source(&s.tenant, WORK, &changed, p.expires_at()),
        Err(AuthError::Stale)
    );
    db.revalidate(&first).unwrap(); // failed update did not commit
    let latest = SourceRef {
        acl_revision: 2,
        ..changed
    };
    db.set_source(&s.tenant, WORK, &latest, p.expires_at())
        .unwrap();
    assert!(db.revalidate(&first).is_err());
    assert_eq!(db.set_source_access(&s, &old, FULL), Err(AuthError::Stale));
    assert_eq!(
        db.set_source(&s.tenant, WORK, &old, p.expires_at()),
        Err(AuthError::Stale)
    );
    let two = std::slice::from_ref(&latest);
    assert_eq!(
        access(&db, &p, &s, Action::Read, two).unwrap_err(),
        AuthError::Denied
    );
    db.set_source_access(&s, &latest, ANALYZE).unwrap();
    let second = access(&db, &p, &s, Action::Analyze, two).unwrap();

    let refreshed = SourceRef {
        acl_revision: 3,
        ..latest
    };
    db.set_source(&s.tenant, WORK, &refreshed, p.expires_at())
        .unwrap();
    assert!(db.revalidate(&second).is_err());
    assert_eq!(
        access(&db, &p, &s, Action::Read, &[refreshed]).unwrap_err(),
        AuthError::Denied
    );
}

#[test]
fn no_issued_source_can_exhaust_its_own_revocation_counter() {
    let (dir, mut db) = store();
    let p = Principal::test(ISSUER, SUBJECT);
    let s = member(&mut db, "tenant");
    let last = note(dir.path(), "policy", b"last", i64::MAX as u64 - 1);
    for revision in [0, i64::MAX as u64, u64::MAX] {
        let invalid = SourceRef {
            acl_revision: revision,
            ..last.clone()
        };
        assert_eq!(
            db.set_source(&s.tenant, WORK, &invalid, p.expires_at()),
            Err(AuthError::Invalid)
        );
    }
    grant(&mut db, &s, &last, FULL, p.expires_at());
    let context = access(&db, &p, &s, Action::Read, std::slice::from_ref(&last)).unwrap();
    db.revoke_source(&s.tenant, WORK, &last.id).unwrap();
    assert!(db.revalidate(&context).is_err());
    assert_eq!(
        db.set_source(&s.tenant, WORK, &last, p.expires_at()),
        Err(AuthError::Stale)
    );
}

#[test]
fn equal_revisions_do_not_transfer_authority_across_distinct_policy_databases() {
    let (left_dir, mut left) = store();
    let (_right_dir, mut right) = store();
    let p = Principal::test(ISSUER, SUBJECT);
    let src = note(left_dir.path(), "same", b"matching bytes", 1);
    let issue = |db: &mut PolicyStore| {
        let s = member(db, "tenant");
        grant(db, &s, &src, ANALYZE, p.expires_at());
        access(db, &p, &s, Action::SubmitJob, std::slice::from_ref(&src)).unwrap()
    };
    let a = issue(&mut left);
    let b = issue(&mut right);
    assert_eq!(a.policy_revision(), b.policy_revision());
    assert_eq!(a.scope(), b.scope());
    assert_eq!(a.sources(), b.sources());
    left.revalidate(&a).unwrap();
    right.revalidate(&b).unwrap();
    assert_eq!(left.revalidate(&b), Err(AuthError::Stale));
    assert_eq!(right.revalidate(&a), Err(AuthError::Stale));
}

#[test]
fn queued_grants_must_be_rechecked_after_external_revocation_and_restart() {
    let (dir, mut db) = store();
    let path = dir.path().join("policy.sqlite");
    let p = Principal::test(ISSUER, SUBJECT);
    let s = member(&mut db, "tenant");
    let source = note(dir.path(), "policy", b"first", 1);
    let sources = std::slice::from_ref(&source);
    grant(&mut db, &s, &source, ANALYZE, p.expires_at());
    let context = access(&db, &p, &s, Action::SubmitJob, sources).unwrap();
    drop(db);
    let reopened = PolicyStore::open(&path).unwrap();
    reopened.revalidate(&context).unwrap();

    let limits = Budget {
        memory_bytes: 64 << 20,
        cpu_millis: 1000,
        threads: 1,
        jobs: 1,
    };
    let request = Demand {
        memory_bytes: limits.memory_bytes,
        cpu_millis: 1000,
        threads: 1,
    };
    let mut queue = Admission::new(limits, limits, 1, 1).unwrap();
    let job = queue
        .submit(context.scope().tenant.clone(), request)
        .unwrap();
    let mut connector = PolicyStore::open(&path).unwrap();
    connector
        .revoke_source(&s.tenant, WORK, &source.id)
        .unwrap();
    let slot = queue.next_ready().unwrap();
    assert_eq!(slot.id, job);
    assert_eq!(slot.tenant, s.tenant);
    assert_eq!(queue.used(), limits);
    // A reservation conveys no source authority. No worker may start here.
    assert!(reopened.revalidate(&context).is_err());
    queue.release(&slot.tenant, slot.id).unwrap();
    assert_eq!(queue.used(), Budget::default());
    drop(connector);
    drop(reopened);

    let mut latest = PolicyStore::open(&path).unwrap();
    assert!(latest.revalidate(&context).is_err());
    assert_eq!(
        access(&latest, &p, &s, Action::Read, sources).unwrap_err(),
        AuthError::Denied
    );
    assert_eq!(
        latest.set_source(&s.tenant, WORK, &source, p.expires_at()),
        Err(AuthError::Stale)
    );
}

#[test]
fn reenabling_an_account_requires_a_new_token_from_after_reactivation() {
    let (dir, mut db) = store();
    let p = Principal::test(ISSUER, SUBJECT);
    let s = member(&mut db, "tenant");
    let other = member(&mut db, "other");
    let previous = access(&db, &p, &s, Action::InspectJob, &[]).unwrap();
    db.set_account(&s.tenant, ISSUER, SUBJECT, false).unwrap();
    assert!(db.revalidate(&previous).is_err());
    // Ensure the test issuer mints tokens strictly after both second-resolution
    // cutoffs. Issuing all three in the same second would mask a missing check.
    std::thread::sleep(Duration::from_millis(1010));
    let disabled = Principal::test(ISSUER, SUBJECT);
    assert_eq!(
        access(&db, &disabled, &s, Action::InspectJob, &[]).unwrap_err(),
        AuthError::Denied
    );
    db.set_account(&s.tenant, ISSUER, SUBJECT, true).unwrap();
    drop(db);
    let mut db = PolicyStore::open(&dir.path().join("policy.sqlite")).unwrap();
    for token in [&p, &disabled] {
        assert_eq!(
            access(&db, token, &s, Action::InspectJob, &[]).unwrap_err(),
            AuthError::Denied
        );
        assert!(access(&db, token, &other, Action::InspectJob, &[]).is_ok());
    }
    std::thread::sleep(Duration::from_millis(1010));
    let fresh = Principal::test(ISSUER, SUBJECT);
    assert!(access(&db, &fresh, &s, Action::InspectJob, &[]).is_ok());
    db.set_account(&s.tenant, ISSUER, SUBJECT, true).unwrap();
    assert!(access(&db, &fresh, &s, Action::InspectJob, &[]).is_ok());
    assert!(db.revalidate(&previous).is_err());
}
