//! Actor-scoped discovery for an authenticated session. Pages are advisory
//! snapshots; every selected operation still requires a fresh authorization.
use super::*;

const MAX_PAGE: u32 = 100;
const SOURCE_ACTIONS: [Action; 6] = [
    Action::Read,
    Action::Analyze,
    Action::SubmitJob,
    Action::Export,
    Action::ApproveOperation,
    Action::ApproveMetric,
];

/// Shared by the authorization query and discovery projection.
impl Action {
    pub(super) fn required_source_access(self) -> SourceAccess {
        SourceAccess {
            read: self.requires_sources(),
            analyze: matches!(self, Action::Analyze | Action::SubmitJob | Action::PreviewPlan | Action::CancelPlan | Action::SubmitTask | Action::ResumeTask | Action::InspectTask | Action::CancelTask),
            export: self == Action::Export,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MembershipCursor {
    pub tenant: String,
    pub workspace: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WorkspaceMembership {
    pub tenant: String,
    pub workspace: String,
    pub roles: Vec<Role>,
    pub policy_revision: u64,
    /// Exclusive Unix seconds. Membership can change earlier.
    pub valid_until: u64,
    /// Currently implemented standalone workspace operations. Job and
    /// source capabilities require the separately scoped source query.
    pub workspace_actions: Vec<Action>,
    #[serde(default,skip_serializing_if="Vec::is_empty")]
    pub directory_refresh:Vec<crate::connector_schedule::RefreshSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MembershipPage {
    pub actor: String,
    pub memberships: Vec<WorkspaceMembership>,
    pub next: Option<MembershipCursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourceCapability {
    pub source: SourceRef,
    pub actions: Vec<Action>,
    /// Earliest of token/key validity, displayed role validity and the catalog ACL deadline.
    pub valid_until: u64,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub connector_refresh:Option<crate::connector_schedule::RefreshSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourcePage {
    pub tenant: String,
    pub workspace: String,
    pub policy_revision: u64,
    /// Earliest validity deadline of this page's returned information.
    pub valid_until: u64,
    pub sources: Vec<SourceCapability>,
    pub next: Option<String>,
}

fn validate_page(limit: u32) -> Result<()> {
    if !(1..=MAX_PAGE).contains(&limit) {
        return Err(AuthError::Invalid);
    }
    Ok(())
}

fn check_principal(principal: &Principal) -> Result<u64> {
    let now = now_seconds()?;
    if principal.expires_at() <= now {
        return Err(AuthError::Stale);
    }
    Ok(now)
}

fn role_from_code(value: &str) -> Result<Role> {
    match value {
        "member" => Ok(Role::Member),
        "policy_admin" => Ok(Role::PolicyAdmin),
        "auditor" => Ok(Role::Auditor),
        "operator" => Ok(Role::Operator),
        "approver" => Ok(Role::Approver),
        "metric_reviewer" => Ok(Role::MetricReviewer),
        _ => Err(AuthError::Storage),
    }
}

fn roles_in_workspace(
    db: &Connection,
    principal: &Principal,
    tenant: &str,
    workspace: &str,
    now: u64,
) -> Result<(Vec<Role>, u64)> {
    let mut statement = db.prepare(
        "SELECT role,MAX(valid_until) FROM enterprise_effective_roles
         WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND valid_until>?4
         GROUP BY role ORDER BY role",
    )?;
    let mut rows = statement.query(params![tenant, principal.actor(), workspace, now])?;
    let mut roles = Vec::new();
    let mut valid_until = principal.expires_at();
    while let Some(row) = rows.next()? {
        roles.push(role_from_code(&row.get::<_, String>(0)?)?);
        // Multiple origins can grant the same role independently. The role
        // survives until its longest currently valid origin expires, while
        // the displayed set is bounded by the earliest role deadline.
        valid_until = valid_until.min(row.get::<_, u64>(1)?);
    }
    Ok((roles, valid_until))
}

fn source_actions(roles: &[Role], grant: SourceAccess) -> Vec<Action> {
    SOURCE_ACTIONS
        .into_iter()
        .filter(|action| {
            let required = action.required_source_access();
            roles.contains(&action.role())
                && (!required.read || grant.read)
                && (!required.analyze || grant.analyze)
                && (!required.export || grant.export)
        })
        .collect()
}

impl PolicyStore {
    /// List only actual workspace role assignments of the signed principal.
    /// The cursor is a position in that actor's authorized keys, not a scope
    /// selector or proof of access. Every page uses a fresh policy snapshot.
    pub fn memberships(
        &self,
        principal: &Principal,
        after: Option<&MembershipCursor>,
        limit: u32,
    ) -> Result<MembershipPage> {
        validate_page(limit)?;
        if after.is_some_and(|cursor| !valid_id(&cursor.tenant) || !valid_id(&cursor.workspace)) {
            return Err(AuthError::Invalid);
        }
        check_principal(principal)?;
        let tx = rusqlite::Transaction::new_unchecked(&self.db, TransactionBehavior::Immediate)?;
        let now = check_principal(principal)?;
        let mut membership_keys = {
            let mut stmt = tx.prepare(
                "SELECT r.tenant,r.workspace,t.revision FROM enterprise_effective_roles r
                 JOIN enterprise_accounts a ON a.tenant=r.tenant AND a.actor=r.actor
                 JOIN enterprise_tenants t ON t.tenant=r.tenant
                 WHERE r.actor=?1 AND a.enabled=1 AND a.tokens_after<=?2
                   AND (?3 IS NULL OR (r.tenant,r.workspace)>(?3,?4))
                   AND r.valid_until>?6
                 GROUP BY r.tenant,r.workspace,t.revision
                 ORDER BY r.tenant,r.workspace LIMIT ?5",
            )?;
            let rows = stmt.query_map(
                params![
                    principal.actor(),
                    principal.issued_at(),
                    after.map(|cursor| cursor.tenant.as_str()),
                    after.map(|cursor| cursor.workspace.as_str()),
                    limit + 1,
                    now,
                ],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, u64>(2)?,
                    ))
                },
            )?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let has_next = membership_keys.len() > limit as usize;
        membership_keys.truncate(limit as usize);
        let mut memberships = Vec::with_capacity(membership_keys.len());
        for (tenant, workspace, policy_revision) in membership_keys {
            let (roles, valid_until) = roles_in_workspace(&tx, principal, &tenant, &workspace, now)?;
            if roles.is_empty() {
                return Err(AuthError::Storage);
            }
            let workspace_actions = [Action::InspectAudit]
                .into_iter()
                .filter(|action| roles.contains(&action.role()))
                .collect();
            memberships.push(WorkspaceMembership {
                tenant,
                workspace,
                roles,
                policy_revision,
                valid_until,
                workspace_actions,
                directory_refresh:Vec::new(),
            });
        }
        let next = if has_next {
            let last = memberships.last().ok_or(AuthError::Storage)?;
            Some(MembershipCursor {
                tenant: last.tenant.clone(),
                workspace: last.workspace.clone(),
            })
        } else {
            None
        };
        check_principal(principal)?;
        tx.commit()?;
        let now = check_principal(principal)?;
        if memberships.iter().any(|membership| membership.valid_until <= now) {
            return Err(AuthError::Stale);
        }
        Ok(MembershipPage {
            actor: principal.actor().into(),
            memberships,
            next,
        })
    }

    /// Enumerate currently usable exact source versions in the selected
    /// tenant/workspace. A change to that tenant's policy revision invalidates
    /// the cursor and requires the caller to refresh its membership.
    pub fn workspace_sources(
        &self,
        principal: &Principal,
        tenant: &str,
        workspace: &str,
        expected_revision: u64,
        after: Option<&str>,
        limit: u32,
    ) -> Result<SourcePage> {
        validate_page(limit)?;
        if !valid_id(tenant)
            || !valid_id(workspace)
            || after.is_some_and(|id| !valid_id(id))
            || expected_revision == 0
            || expected_revision > i64::MAX as u64
        {
            return Err(AuthError::Invalid);
        }
        check_principal(principal)?;
        let tx = rusqlite::Transaction::new_unchecked(&self.db, TransactionBehavior::Immediate)?;
        let now = check_principal(principal)?;
        let revision: Option<u64> = tx
            .query_row(
                "SELECT t.revision FROM enterprise_tenants t
             JOIN enterprise_accounts a ON a.tenant=t.tenant
             WHERE t.tenant=?1 AND a.actor=?2 AND a.enabled=1 AND a.tokens_after<=?3
               AND EXISTS(SELECT 1 FROM enterprise_effective_roles r WHERE r.tenant=t.tenant
                   AND r.actor=a.actor AND r.workspace=?4 AND r.valid_until>?5)",
                params![tenant, principal.actor(), principal.issued_at(), workspace, now],
                |row| row.get(0),
            )
            .optional()?;
        let policy_revision = revision.ok_or(AuthError::Denied)?;
        if policy_revision != expected_revision {
            return Err(AuthError::Stale);
        }
        let (roles, role_valid_until) = roles_in_workspace(&tx, principal, tenant, workspace, now)?;
        let mut sources = Vec::new();
        // If a role permits a source action at all, an exact live read grant
        // suffices for at least one such action (Read or Approve).
        if !source_actions(
            &roles,
            SourceAccess {
                read: true,
                analyze: false,
                export: false,
            },
        )
        .is_empty()
        {
            let mut stmt = tx.prepare(
                "SELECT s.id,s.version,s.acl_revision,s.acl_valid_until,g.can_read,g.can_analyze,g.can_export
                 FROM enterprise_grants g JOIN enterprise_sources s
                   ON s.tenant=g.tenant AND s.workspace=g.workspace AND s.id=g.id
                   AND s.version=g.version AND s.acl_revision=g.acl_revision
                 WHERE g.tenant=?1 AND g.workspace=?2 AND g.actor=?3 AND g.can_read=1
                   AND s.acl_valid_until>?4 AND (?5 IS NULL OR s.id>?5)
                 ORDER BY s.id LIMIT ?6",
            )?;
            let mut rows = stmt.query(params![
                tenant,
                workspace,
                principal.actor(),
                now,
                after,
                limit + 1
            ])?;
            while let Some(row) = rows.next()? {
                let source = SourceRef {
                    id: row.get(0)?,
                    version: row.get(1)?,
                    acl_revision: row.get(2)?,
                };
                source.validate()?;
                let grant = SourceAccess {
                    read: row.get(4)?,
                    analyze: row.get(5)?,
                    export: row.get(6)?,
                };
                grant.validate()?;
                let actions = source_actions(&roles, grant);
                if actions.is_empty() {
                    return Err(AuthError::Storage);
                }
                sources.push(SourceCapability {
                    source,
                    actions,
                    valid_until: role_valid_until.min(row.get::<_, u64>(3)?),
                    connector_refresh:None,
                });
            }
        }
        let has_next = sources.len() > limit as usize;
        sources.truncate(limit as usize);
        let next = if has_next {
            Some(sources.last().ok_or(AuthError::Storage)?.source.id.clone())
        } else {
            None
        };
        check_principal(principal)?;
        tx.commit()?;
        let now = check_principal(principal)?;
        let valid_until = sources
            .iter()
            .map(|entry| entry.valid_until)
            .min()
            .unwrap_or(role_valid_until);
        if valid_until <= now {
            return Err(AuthError::Stale);
        }
        Ok(SourcePage {
            tenant: tenant.into(),
            workspace: workspace.into(),
            policy_revision,
            valid_until,
            sources,
            next,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ISSUER: &str = "https://directory.example.invalid";
    const READ: SourceAccess = SourceAccess {
        read: true,
        analyze: false,
        export: false,
    };
    const FULL: SourceAccess = SourceAccess {
        read: true,
        analyze: true,
        export: true,
    };

    struct Fixture {
        _dir: tempfile::TempDir,
        policy: PolicyStore,
        alice: Principal,
        bob: Principal,
    }
    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let policy = PolicyStore::open(&dir.path().join("policy.sqlite")).unwrap();
            let alice = Principal::test(ISSUER, "alice");
            let bob = Principal::test(ISSUER, "bob");
            Self {
                _dir: dir,
                policy,
                alice,
                bob,
            }
        }
        fn member(
            &mut self,
            tenant: &str,
            workspace: &str,
            subject: &str,
            roles: &[Role],
        ) -> Scope {
            let actor = self
                .policy
                .set_account(tenant, ISSUER, subject, true)
                .unwrap();
            let scope = Scope::new(tenant, actor, workspace).unwrap();
            for role in roles {
                self.policy.set_role(&scope, *role, true).unwrap();
            }
            scope
        }
        fn source(id: &str) -> SourceRef {
            SourceRef {
                id: id.into(),
                version: "v1".into(),
                acl_revision: 1,
            }
        }
        fn register(
            &mut self,
            scope: &Scope,
            source: &SourceRef,
            access: SourceAccess,
            expires: u64,
        ) {
            self.policy
                .set_source(&scope.tenant, &scope.workspace, source, expires)
                .unwrap();
            self.policy
                .set_source_access(scope, source, access)
                .unwrap();
        }
        fn revision(&self, principal: &Principal, scope: &Scope) -> u64 {
            self.policy
                .memberships(principal, None, 100)
                .unwrap()
                .memberships
                .into_iter()
                .find(|membership| {
                    membership.tenant == scope.tenant && membership.workspace == scope.workspace
                })
                .unwrap()
                .policy_revision
        }
    }

    #[test]
    fn workspace_pages_group_actual_roles_and_do_not_leak_other_memberships() {
        let mut f = Fixture::new();
        f.member("alpha", "first", "alice", &[Role::Member, Role::Auditor]);
        f.member("alpha", "second", "alice", &[Role::Approver]);
        f.member("beta", "first", "alice", &[Role::MetricReviewer]);
        f.member("hidden", "first", "bob", &[Role::Member]);
        f.member("hidden", "also-hidden", "alice", &[]);
        f.member("disabled", "private", "alice", &[Role::Member]);
        f.policy
            .set_account("disabled", ISSUER, "alice", false)
            .unwrap();
        f.member("reactivated", "private", "alice", &[Role::Member]);
        f.policy
            .set_account("reactivated", ISSUER, "alice", false)
            .unwrap();
        f.policy
            .set_account("reactivated", ISSUER, "alice", true)
            .unwrap();

        let first = f.policy.memberships(&f.alice, None, 1).unwrap();
        assert_eq!(first.actor, f.alice.actor());
        assert_eq!(first.memberships.len(), 1);
        assert_eq!(first.memberships[0].tenant, "alpha");
        assert_eq!(first.memberships[0].workspace, "first");
        assert_eq!(first.memberships[0].roles, [Role::Auditor, Role::Member]);
        assert_eq!(
            first.memberships[0].workspace_actions,
            [Action::InspectAudit]
        );
        let second = f
            .policy
            .memberships(&f.alice, first.next.as_ref(), 1)
            .unwrap();
        assert_eq!(second.memberships[0].workspace, "second");
        let third = f
            .policy
            .memberships(&f.alice, second.next.as_ref(), 1)
            .unwrap();
        assert_eq!(third.memberships[0].tenant, "beta");
        assert!(third.next.is_none());
        let all = f.policy.memberships(&f.alice, None, 100).unwrap();
        assert_eq!(all.memberships.len(), 3);
        let serialized = serde_json::to_string(&all).unwrap();
        for forbidden in [
            "hidden",
            "disabled",
            "reactivated",
            "private",
            "also-hidden",
            ISSUER,
        ] {
            assert!(!serialized.contains(forbidden));
        }
        assert_eq!(
            f.policy
                .memberships(&f.bob, None, 100)
                .unwrap()
                .memberships
                .len(),
            1
        );
        assert_eq!(
            f.policy.memberships(&f.alice, None, 0),
            Err(AuthError::Invalid)
        );
        assert_eq!(
            f.policy.memberships(
                &f.alice,
                Some(&MembershipCursor {
                    tenant: "bad cursor".into(),
                    workspace: "first".into()
                }),
                3
            ),
            Err(AuthError::Invalid)
        );
        let expired = Principal::test_at(ISSUER, "alice", 0, 1);
        assert_eq!(
            f.policy.memberships(&expired, None, 3),
            Err(AuthError::Stale)
        );
    }

    #[test]
    fn source_pages_match_direct_authorization_and_omit_stale_and_other_grants() {
        let mut f = Fixture::new();
        let scope = f.member("alpha", "work", "alice", &[Role::Member]);
        let other = f.member("alpha", "other", "alice", &[Role::Member]);
        let peer = f.member("alpha", "work", "bob", &[Role::Member]);
        let now = now_seconds().unwrap();
        f.register(&scope, &Fixture::source("a-read"), READ, now + 600);
        f.register(&scope, &Fixture::source("b-full"), FULL, now + 600);
        f.register(
            &scope,
            &Fixture::source("c-analyze"),
            SourceAccess {
                analyze: true,
                ..READ
            },
            now + 600,
        );
        f.register(&scope, &Fixture::source("d-expired"), FULL, now);
        let stale = Fixture::source("e-stale");
        f.register(&scope, &stale, FULL, now + 600);
        f.policy
            .set_source(
                "alpha",
                "work",
                &SourceRef {
                    version: "v2".into(),
                    acl_revision: 2,
                    ..stale
                },
                now + 600,
            )
            .unwrap();
        f.register(&peer, &Fixture::source("f-peer-only"), FULL, now + 600);
        f.register(
            &other,
            &Fixture::source("g-other-workspace"),
            FULL,
            now + 600,
        );
        let revoked = Fixture::source("h-revoked");
        f.register(&scope, &revoked, FULL, now + 600);
        f.policy
            .revoke_source("alpha", "work", &revoked.id)
            .unwrap();

        let revision = f.revision(&f.alice, &scope);
        let page = f
            .policy
            .workspace_sources(&f.alice, "alpha", "work", revision, None, 2)
            .unwrap();
        assert_eq!(
            page.sources
                .iter()
                .map(|entry| entry.source.id.as_str())
                .collect::<Vec<_>>(),
            ["a-read", "b-full"]
        );
        assert_eq!(page.next.as_deref(), Some("b-full"));
        let next = f
            .policy
            .workspace_sources(&f.alice, "alpha", "work", revision, page.next.as_deref(), 2)
            .unwrap();
        assert_eq!(next.sources.len(), 1);
        assert_eq!(next.sources[0].source.id, "c-analyze");
        assert!(next.next.is_none());
        for entry in page.sources.iter().chain(next.sources.iter()) {
            for action in SOURCE_ACTIONS {
                let direct = f.policy.authorize(
                    &f.alice,
                    "alpha",
                    "work",
                    action,
                    std::slice::from_ref(&entry.source),
                );
                assert_eq!(
                    direct.is_ok(),
                    entry.actions.contains(&action),
                    "{} {action:?}",
                    entry.source.id
                );
                if let Ok(context) = direct {
                    assert_eq!(context.valid_until(), entry.valid_until);
                }
            }
        }
        assert_eq!(page.sources[0].actions, [Action::Read]);
        assert_eq!(
            page.sources[1].actions,
            [
                Action::Read,
                Action::Analyze,
                Action::SubmitJob,
                Action::Export
            ]
        );
        assert_eq!(
            next.sources[0].actions,
            [Action::Read, Action::Analyze, Action::SubmitJob]
        );
        assert_eq!(
            f.policy
                .workspace_sources(&f.alice, "alpha", "missing", revision, None, 10),
            Err(AuthError::Denied)
        );
        assert_eq!(
            f.policy
                .workspace_sources(&f.alice, "missing", "work", revision, None, 10),
            Err(AuthError::Denied)
        );
        // Changing only ACL expiry still advances the policy revision. The
        // second page using the previous cursor must fail closed.
        f.policy
            .set_source("alpha", "work", &Fixture::source("a-read"), now + 700)
            .unwrap();
        assert_eq!(
            f.policy.workspace_sources(
                &f.alice,
                "alpha",
                "work",
                revision,
                page.next.as_deref(),
                2
            ),
            Err(AuthError::Stale)
        );
        let fresh = f.revision(&f.alice, &scope);
        let refreshed = f
            .policy
            .workspace_sources(&f.alice, "alpha", "work", fresh, None, 10)
            .unwrap();
        assert_eq!(refreshed.sources.len(), 3);
    }

    #[test]
    fn review_roles_require_exact_grants_and_auditor_role_alone_does_not_disclose_sources() {
        let mut f = Fixture::new();
        let reviewer = f.member(
            "alpha",
            "work",
            "alice",
            &[Role::Approver, Role::MetricReviewer],
        );
        let auditor = f.member(
            "alpha",
            "work",
            "bob",
            &[Role::Auditor, Role::Operator, Role::PolicyAdmin],
        );
        let now = now_seconds().unwrap();
        let exact = Fixture::source("source");
        f.register(&reviewer, &exact, READ, now + 600);
        f.policy.set_source_access(&auditor, &exact, FULL).unwrap();
        let revision = f.revision(&f.alice, &reviewer);
        let review = f
            .policy
            .workspace_sources(&f.alice, "alpha", "work", revision, None, 10)
            .unwrap();
        assert_eq!(review.sources.len(), 1);
        assert_eq!(
            review.sources[0].actions,
            [Action::ApproveOperation, Action::ApproveMetric]
        );
        assert!(f
            .policy
            .workspace_sources(&f.bob, "alpha", "work", revision, None, 10)
            .unwrap()
            .sources
            .is_empty());
        for action in SOURCE_ACTIONS {
            assert_eq!(
                f.policy
                    .authorize(
                        &f.alice,
                        "alpha",
                        "work",
                        action,
                        std::slice::from_ref(&exact)
                    )
                    .is_ok(),
                review.sources[0].actions.contains(&action)
            );
        }
        f.policy
            .set_source_access(
                &reviewer,
                &exact,
                SourceAccess {
                    read: false,
                    analyze: false,
                    export: false,
                },
            )
            .unwrap();
        assert_eq!(
            f.policy
                .workspace_sources(&f.alice, "alpha", "work", revision, None, 10),
            Err(AuthError::Stale)
        );
        let fresh = f.revision(&f.alice, &reviewer);
        assert!(f
            .policy
            .workspace_sources(&f.alice, "alpha", "work", fresh, None, 10)
            .unwrap()
            .sources
            .is_empty());
        f.policy.set_role(&reviewer, Role::Approver, false).unwrap();
        f.policy
            .set_role(&reviewer, Role::MetricReviewer, false)
            .unwrap();
        assert_eq!(
            f.policy
                .workspace_sources(&f.alice, "alpha", "work", fresh, None, 10),
            Err(AuthError::Denied)
        );
    }

    #[test]
    fn discovery_actions_authorize_only_current_exact_membership_without_sources() {
        let mut f = Fixture::new();
        let reviewer = f.member("alpha", "work", "alice", &[Role::Approver]);
        let source = Fixture::source("private");
        f.register(&reviewer, &source, FULL, now_seconds().unwrap() + 600);
        let empty = f.member("beta", "work", "alice", &[]);
        assert_ne!(empty.tenant, reviewer.tenant);
        for action in [Action::DiscoverWorkspace, Action::DiscoverSources] {
            let context = f
                .policy
                .authorize(&f.alice, "alpha", "work", action, &[])
                .unwrap();
            assert_eq!(context.action(), action);
            assert!(context.sources().is_empty());
            assert_eq!(context.scope(), &reviewer);
            assert!(f.policy.revalidate(&context).is_ok());
            assert_eq!(
                f.policy
                    .authorize(
                        &f.alice,
                        "alpha",
                        "work",
                        action,
                        std::slice::from_ref(&source)
                    )
                    .unwrap_err(),
                AuthError::Invalid
            );
            assert_eq!(
                f.policy
                    .authorize(&f.alice, "beta", "work", action, &[])
                    .unwrap_err(),
                AuthError::Denied
            );
            assert_eq!(
                f.policy
                    .authorize(&f.alice, "alpha", "missing", action, &[])
                    .unwrap_err(),
                AuthError::Denied
            );
        }
        // The discovery authority and even a full source grant do not make
        // an Approver a Member or an auditor/operator.
        for action in [
            Action::Read,
            Action::Analyze,
            Action::SubmitJob,
            Action::Export,
        ] {
            assert_eq!(
                f.policy
                    .authorize(
                        &f.alice,
                        "alpha",
                        "work",
                        action,
                        std::slice::from_ref(&source)
                    )
                    .unwrap_err(),
                AuthError::Denied
            );
        }
        assert_eq!(
            f.policy
                .authorize(&f.alice, "alpha", "work", Action::InspectAudit, &[])
                .unwrap_err(),
            AuthError::Denied
        );
        let prior = f
            .policy
            .authorize(&f.alice, "alpha", "work", Action::DiscoverSources, &[])
            .unwrap();
        f.policy.set_role(&reviewer, Role::Approver, false).unwrap();
        assert!(f.policy.revalidate(&prior).is_err());
        assert_eq!(
            f.policy
                .authorize(&f.alice, "alpha", "work", Action::DiscoverSources, &[])
                .unwrap_err(),
            AuthError::Denied
        );
    }
}
