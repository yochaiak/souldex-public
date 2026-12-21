//! Complete, version-bound source ACL observations from a trusted connector.
//! Actor IDs have already been mapped to the provisioned identity namespace.
use super::*;

pub(crate) const MAX_GRANTS: usize = 100_000;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS enterprise_source_acl_observations(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, id TEXT NOT NULL,
 observed_at INTEGER NOT NULL CHECK(observed_at>0),
 snapshot_sha256 TEXT NOT NULL, applied_revision INTEGER NOT NULL CHECK(applied_revision>0),
 PRIMARY KEY(tenant,workspace,id),
 FOREIGN KEY(tenant,workspace,id) REFERENCES enterprise_sources(tenant,workspace,id));
";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceAclGrant {
    pub actor: String,
    pub read: bool,
    pub analyze: bool,
    pub export: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceAclSnapshot {
    pub expected_source: SourceRef,
    pub expected_policy_revision: u64,
    pub observed_at: u64,
    pub valid_until: u64,
    pub complete: bool,
    pub grants: Vec<SourceAclGrant>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourceAclStatus {
    pub tenant: String,
    pub workspace: String,
    pub source: SourceRef,
    pub valid_until: u64,
    pub active: bool,
    pub policy_revision: u64,
    pub grants: u64,
    pub last_observed_at: Option<u64>,
    pub last_snapshot_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourceAclImport {
    pub status: SourceAclStatus,
    pub snapshot_sha256: String,
    pub added: u64,
    pub removed: u64,
    pub changed: u64,
    pub replayed: bool,
}

fn valid_scope(tenant: &str, workspace: &str, source_id: &str) -> Result<()> {
    if !valid_id(tenant) || !valid_id(workspace) || !valid_id(source_id) {
        return Err(AuthError::Invalid);
    }
    Ok(())
}

fn validate_time(snapshot: &SourceAclSnapshot, now: u64) -> Result<()> {
    if !snapshot.complete
        || snapshot.expected_policy_revision == 0
        || snapshot.expected_policy_revision >= i64::MAX as u64
        || snapshot.observed_at == 0
        || snapshot.observed_at > now
        || snapshot.valid_until <= snapshot.observed_at
        || snapshot.valid_until > i64::MAX as u64
        || snapshot.valid_until - snapshot.observed_at > directory::MAX_DIRECTORY_FRESHNESS_SECONDS
    {
        return Err(AuthError::Invalid);
    }
    if snapshot.valid_until <= now {
        return Err(AuthError::Stale);
    }
    Ok(())
}

pub(super) fn canonical_grants(input: &[SourceAclGrant]) -> Result<Vec<&SourceAclGrant>> {
    if input.len() > MAX_GRANTS
        || input.iter().any(|grant| {
            !grant.read
                || grant.actor.len() != 64
                || !grant
                    .actor
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
    {
        return Err(AuthError::Invalid);
    }
    let mut grants: Vec<_> = input.iter().collect();
    grants.sort_unstable_by(|left, right| left.actor.cmp(&right.actor));
    if grants.windows(2).any(|pair| pair[0].actor == pair[1].actor) {
        return Err(AuthError::Invalid);
    }
    Ok(grants)
}

fn snapshot_digest(
    tenant: &str,
    workspace: &str,
    snapshot: &SourceAclSnapshot,
    grants: &[&SourceAclGrant],
) -> Result<String> {
    let bytes = serde_json::to_vec(&(
        "enterprise-source-acl-snapshot-v1",
        tenant,
        workspace,
        &snapshot.expected_source,
        snapshot.expected_policy_revision,
        snapshot.observed_at,
        snapshot.valid_until,
        grants,
    ))
    .map_err(|_| AuthError::Storage)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub(super) fn read_status(
    db: &Connection,
    tenant: &str,
    workspace: &str,
    source_id: &str,
    now: u64,
) -> Result<SourceAclStatus> {
    db.query_row(
        "SELECT s.version,s.acl_revision,s.acl_valid_until,t.revision,
                (SELECT count(*) FROM enterprise_grants g
                 WHERE g.tenant=s.tenant AND g.workspace=s.workspace AND g.id=s.id
                   AND g.version=s.version AND g.acl_revision=s.acl_revision AND g.can_read=1),
                o.observed_at,o.snapshot_sha256
         FROM enterprise_sources s JOIN enterprise_tenants t ON t.tenant=s.tenant
         LEFT JOIN enterprise_source_acl_observations o ON o.tenant=s.tenant AND o.workspace=s.workspace AND o.id=s.id
         WHERE s.tenant=?1 AND s.workspace=?2 AND s.id=?3",
        params![tenant, workspace, source_id],
        |row| {
            let valid_until: u64 = row.get(2)?;
            Ok(SourceAclStatus {
                tenant: tenant.into(),
                workspace: workspace.into(),
                source: SourceRef {
                    id: source_id.into(),
                    version: row.get(0)?,
                    acl_revision: row.get(1)?,
                },
                valid_until,
                active: valid_until > now,
                policy_revision: row.get(3)?,
                grants: row.get(4)?,
                last_observed_at: row.get(5)?,
                last_snapshot_sha256: row.get(6)?,
            })
        },
    )
    .optional()?
    .ok_or(AuthError::Denied)
}

pub(super) fn stage_grants(db:&Connection,tenant:&str,grants:&[&SourceAclGrant])->Result<()> {
    db.execute_batch(
        "CREATE TEMP TABLE source_acl_stage(
           actor TEXT PRIMARY KEY,can_analyze INTEGER NOT NULL,can_export INTEGER NOT NULL
         ) WITHOUT ROWID;",
    )?;
    {
        let mut insert = db.prepare("INSERT INTO temp.source_acl_stage VALUES(?1,?2,?3)")?;
        for grant in grants {
            insert.execute(params![grant.actor, grant.analyze, grant.export])?;
        }
    }
    let unknown: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM temp.source_acl_stage s
           WHERE NOT EXISTS(SELECT 1 FROM enterprise_accounts a WHERE a.tenant=?1 AND a.actor=s.actor))",
        [tenant], |row| row.get(0),
    )?;
    if unknown { return Err(AuthError::Denied); }
    Ok(())
}

pub(super) fn grant_delta(db:&Connection,tenant:&str,workspace:&str,id:&str,previous:Option<&SourceRef>)->Result<(u64,u64,u64)> {
    Ok(db.query_row(
        "WITH previous AS (
            SELECT actor,can_analyze,can_export FROM enterprise_grants
            WHERE tenant=?1 AND workspace=?2 AND id=?3 AND version=?4 AND acl_revision=?5 AND can_read=1
         ) SELECT
            (SELECT count(*) FROM temp.source_acl_stage s LEFT JOIN previous p ON p.actor=s.actor WHERE p.actor IS NULL),
            (SELECT count(*) FROM previous p LEFT JOIN temp.source_acl_stage s ON p.actor=s.actor WHERE s.actor IS NULL),
            (SELECT count(*) FROM previous p JOIN temp.source_acl_stage s ON p.actor=s.actor
              WHERE p.can_analyze!=s.can_analyze OR p.can_export!=s.can_export)",
        params![tenant,workspace,id,previous.map(|source|source.version.as_str()),previous.map(|source|source.acl_revision)],
        |row|Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    )?)
}

pub(super) fn replace_grants(db:&Connection,tenant:&str,workspace:&str,id:&str,source:Option<&SourceRef>)->Result<()> {
    db.execute("DELETE FROM enterprise_grants WHERE tenant=?1 AND workspace=?2 AND id=?3",params![tenant,workspace,id])?;
    if let Some(source)=source {
        db.execute(
            "INSERT INTO enterprise_grants(tenant,workspace,id,actor,version,acl_revision,can_read,can_analyze,can_export)
             SELECT ?1,?2,?3,actor,?4,?5,1,can_analyze,can_export FROM temp.source_acl_stage",
            params![tenant,workspace,source.id,source.version,source.acl_revision],
        )?;
    }
    db.execute_batch("DROP TABLE temp.source_acl_stage;")?;
    Ok(())
}

impl PolicyStore {
    /// Operator-only status for refreshing an exact registered ACL. This is
    /// the source and policy revision used as the next snapshot's CAS inputs.
    pub fn source_acl_status(
        &self,
        tenant: &str,
        workspace: &str,
        source_id: &str,
    ) -> Result<SourceAclStatus> {
        valid_scope(tenant, workspace, source_id)?;
        read_status(&self.db, tenant, workspace, source_id, now_seconds()?)
    }

    /// Apply a complete source observation atomically. An omitted actor loses
    /// the source grant. A retained actor still needs its independent account
    /// and workspace role authority. Renewals of an unchanged grant set keep
    /// the source ACL revision, while every new observation advances policy.
    pub fn import_source_acl(
        &mut self,
        tenant: &str,
        workspace: &str,
        snapshot: &SourceAclSnapshot,
    ) -> Result<SourceAclImport> {
        let expected = &snapshot.expected_source;
        expected.validate()?;
        valid_scope(tenant, workspace, &expected.id)?;
        validate_time(snapshot, now_seconds()?)?;
        let grants = canonical_grants(&snapshot.grants)?;
        let hash = snapshot_digest(tenant, workspace, snapshot, &grants)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now_seconds()?;
        validate_time(snapshot, now)?;
        let old = read_status(&tx, tenant, workspace, &expected.id, now)?;
        if super::source_sync::managed(&tx,tenant,workspace,&expected.id)? {
            return Err(AuthError::Denied);
        }
        if old.policy_revision != snapshot.expected_policy_revision {
            // A delivery retry can reproduce only the immediately accepted
            // snapshot. Any later policy mutation invalidates this authority.
            if old.policy_revision == snapshot.expected_policy_revision + 1
                && old.active
                && old.last_snapshot_sha256.as_deref() == Some(hash.as_str())
            {
                let applied: u64 = tx.query_row(
                    "SELECT applied_revision FROM enterprise_source_acl_observations
                     WHERE tenant=?1 AND workspace=?2 AND id=?3",
                    params![tenant, workspace, expected.id],
                    |row| row.get(0),
                )?;
                if applied == old.policy_revision {
                    tx.commit()?;
                    return Ok(SourceAclImport {
                        status: old,
                        snapshot_sha256: hash,
                        added: 0,
                        removed: 0,
                        changed: 0,
                        replayed: true,
                    });
                }
            }
            return Err(AuthError::Stale);
        }
        if old.source != *expected
            || old
                .last_observed_at
                .is_some_and(|time| snapshot.observed_at < time)
        {
            return Err(AuthError::Stale);
        }

        stage_grants(&tx,tenant,&grants)?;
        let (added,removed,changed)=grant_delta(&tx,tenant,workspace,&expected.id,Some(expected))?;
        let mut source = expected.clone();
        if added != 0 || removed != 0 || changed != 0 {
            source.acl_revision = source
                .acl_revision
                .checked_add(1)
                .ok_or(AuthError::Storage)?;
            source.validate()?;
        }
        Self::write_source(&tx, tenant, workspace, &source, snapshot.valid_until)?;
        replace_grants(&tx,tenant,workspace,&expected.id,Some(&source))?;
        let policy_revision = advance_policy_event(
            &tx,
            tenant,
            PolicyMutation::SourceAclSnapshotApplied {
                workspace: workspace.into(),
                previous: expected.clone(),
                source: source.clone(),
                observed_at: snapshot.observed_at,
                valid_until: snapshot.valid_until,
                snapshot_sha256: hash.clone(),
                grants: grants.len() as u64,
                added,
                removed,
                changed,
            },
        )?;
        tx.execute(
            "INSERT INTO enterprise_source_acl_observations VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(tenant,workspace,id) DO UPDATE SET observed_at=excluded.observed_at,
                snapshot_sha256=excluded.snapshot_sha256,applied_revision=excluded.applied_revision",
            params![tenant, workspace, source.id, snapshot.observed_at, hash, policy_revision],
        )?;
        let now = now_seconds()?;
        validate_time(snapshot, now)?;
        let status = read_status(&tx, tenant, workspace, &expected.id, now)?;
        tx.commit()?;
        Ok(SourceAclImport {
            status,
            snapshot_sha256: hash,
            added,
            removed,
            changed,
            replayed: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_audit_append_rolls_back_source_and_grants_and_allows_retry() {
        let mut store = PolicyStore::in_memory().unwrap();
        let actor = store
            .set_account("tenant", "issuer", "owner", true)
            .unwrap();
        let scope = Scope::new("tenant", actor, "workspace").unwrap();
        let principal = Principal::test("issuer", "owner");
        store.set_role(&scope, Role::Member, true).unwrap();
        let source = SourceRef {
            id: "ledger".into(),
            version: "a".repeat(64),
            acl_revision: 1,
        };
        let now = now_seconds().unwrap();
        store
            .set_source(&scope.tenant, &scope.workspace, &source, now + 600)
            .unwrap();
        store
            .set_source_access(
                &scope,
                &source,
                SourceAccess {
                    read: true,
                    analyze: true,
                    export: false,
                },
            )
            .unwrap();
        let access = store
            .authorize(
                &principal,
                &scope.tenant,
                &scope.workspace,
                Action::SubmitJob,
                std::slice::from_ref(&source),
            )
            .unwrap();
        let old = store
            .source_acl_status(&scope.tenant, &scope.workspace, &source.id)
            .unwrap();
        let events = store.policy_events(&scope.tenant, 0, 100).unwrap();
        let empty = SourceAclSnapshot {
            expected_source: source.clone(),
            expected_policy_revision: old.policy_revision,
            observed_at: now,
            valid_until: now + 300,
            complete: true,
            grants: vec![],
        };
        store
            .db
            .execute_batch(
                "CREATE TRIGGER fixture_deny_acl_audit BEFORE INSERT ON enterprise_policy_events
             BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END;",
            )
            .unwrap();
        assert_eq!(
            store.import_source_acl(&scope.tenant, &scope.workspace, &empty),
            Err(AuthError::Storage)
        );
        store.revalidate(&access).unwrap();
        assert_eq!(
            store
                .source_acl_status(&scope.tenant, &scope.workspace, &source.id)
                .unwrap(),
            old
        );
        assert_eq!(store.policy_events(&scope.tenant, 0, 100).unwrap(), events);

        store
            .db
            .execute_batch("DROP TRIGGER fixture_deny_acl_audit")
            .unwrap();
        let accepted = store
            .import_source_acl(&scope.tenant, &scope.workspace, &empty)
            .unwrap();
        assert_eq!(accepted.removed, 1);
        assert_eq!(accepted.status.policy_revision, old.policy_revision + 1);
        assert_eq!(accepted.status.source.acl_revision, source.acl_revision + 1);
        assert!(store.revalidate(&access).is_err());
    }
}
