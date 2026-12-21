//! Operator-imported authoritative directory membership snapshots.
//! The identity token establishes the actor only. Manual accounts, manual
//! roles and source ACL grants remain independent of directory-derived roles.
use super::*;
use std::collections::BTreeMap;

pub const MAX_DIRECTORY_SNAPSHOT_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_DIRECTORY_SUBJECTS: usize = 100_000;
pub const MAX_DIRECTORY_MEMBERSHIPS: usize = 200_000;
pub const MAX_GROUPS_PER_SUBJECT: usize = 1024;
pub const MAX_GROUP_ID_BYTES: usize = 512;
pub const MAX_DIRECTORY_FRESHNESS_SECONDS: u64 = 3600;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS enterprise_directories(
 tenant TEXT NOT NULL, directory_id TEXT NOT NULL, issuer_sha256 TEXT NOT NULL,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 generation INTEGER NOT NULL CHECK(generation>=0),
 observed_at INTEGER NOT NULL CHECK(observed_at>=0),
 valid_until INTEGER NOT NULL CHECK(valid_until>=0),
 snapshot_sha256 TEXT, subjects INTEGER NOT NULL CHECK(subjects>=0),
 memberships INTEGER NOT NULL CHECK(memberships>=0),
 PRIMARY KEY(tenant,directory_id), FOREIGN KEY(tenant) REFERENCES enterprise_tenants(tenant),
 CHECK(valid_until=0 OR (enabled=1 AND observed_at>0 AND valid_until>observed_at)),
 CHECK((generation=0 AND observed_at=0 AND valid_until=0 AND snapshot_sha256 IS NULL
         AND subjects=0 AND memberships=0)
    OR (generation>0 AND observed_at>0 AND snapshot_sha256 IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS enterprise_directory_memberships(
 tenant TEXT NOT NULL, directory_id TEXT NOT NULL, group_sha256 TEXT NOT NULL, actor TEXT NOT NULL,
 PRIMARY KEY(tenant,directory_id,group_sha256,actor),
 FOREIGN KEY(tenant,directory_id) REFERENCES enterprise_directories(tenant,directory_id)
);
CREATE INDEX IF NOT EXISTS enterprise_directory_memberships_actor
 ON enterprise_directory_memberships(actor,tenant,directory_id,group_sha256);
CREATE TABLE IF NOT EXISTS enterprise_directory_role_mappings(
 tenant TEXT NOT NULL, directory_id TEXT NOT NULL, group_sha256 TEXT NOT NULL,
 workspace TEXT NOT NULL, role TEXT NOT NULL,
 PRIMARY KEY(tenant,directory_id,group_sha256,workspace,role),
 FOREIGN KEY(tenant,directory_id) REFERENCES enterprise_directories(tenant,directory_id)
);
-- Each row is one role origin. Consumers filter valid_until at their
-- trusted current time, aggregate MAX per applicable role, and independently
-- enforce the account token barrier and all exact source permissions.
CREATE VIEW IF NOT EXISTS enterprise_effective_roles AS
 SELECT r.tenant,r.actor,r.workspace,r.role,9223372036854775807 AS valid_until
 FROM enterprise_roles r JOIN enterprise_accounts a ON a.tenant=r.tenant AND a.actor=r.actor
 WHERE a.enabled=1
 UNION ALL
 SELECT m.tenant,m.actor,p.workspace,p.role,d.valid_until
 FROM enterprise_directory_memberships m
 JOIN enterprise_directory_role_mappings p
   ON p.tenant=m.tenant AND p.directory_id=m.directory_id AND p.group_sha256=m.group_sha256
 JOIN enterprise_directories d ON d.tenant=m.tenant AND d.directory_id=m.directory_id
 JOIN enterprise_accounts a ON a.tenant=m.tenant AND a.actor=m.actor
 WHERE a.enabled=1 AND d.enabled=1 AND d.generation>0 AND d.valid_until>0;
";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryConfig {
    pub directory_id: String,
    pub issuer: String,
    pub enabled: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryRoleMapping {
    pub directory_id: String,
    /// Stable opaque identifier supplied by the directory operator.
    pub group_id: String,
    pub workspace: String,
    pub role: Role,
    pub enabled: bool,
}

/// The subject must be the actual access-token subject for this exact
/// issuer, as resolved by a trusted directory operator or connector.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryMember {
    pub subject: String,
    pub groups: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DirectorySnapshot {
    pub directory_id: String,
    pub issuer: String,
    pub generation: u64,
    pub observed_at: u64,
    /// Exclusive UNIX seconds. The snapshot may expire before a token.
    pub valid_until: u64,
    /// A partial listing is never an authoritative replacement.
    pub complete: bool,
    pub members: Vec<DirectoryMember>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DirectoryStatus {
    pub tenant: String,
    pub directory_id: String,
    pub issuer_sha256: String,
    pub enabled: bool,
    pub active: bool,
    pub generation: u64,
    pub observed_at: u64,
    pub valid_until: u64,
    pub snapshot_sha256: Option<String>,
    pub subjects: u64,
    pub memberships: u64,
    pub policy_revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DirectoryMappingResult {
    pub directory_id: String,
    pub group_sha256: String,
    pub workspace: String,
    pub role: Role,
    pub enabled: bool,
    pub changed: bool,
    pub policy_revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DirectoryImportResult {
    pub directory: DirectoryStatus,
    pub added: u64,
    pub removed: u64,
    pub replayed: bool,
}

fn directory_id_valid(tenant: &str, directory: &str) -> Result<()> {
    if !valid_id(tenant) || !valid_id(directory) {
        return Err(AuthError::Invalid);
    }
    Ok(())
}

fn issuer_digest(issuer: &str) -> Result<String> {
    if issuer.len() > 2048 || issuer.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AuthError::Invalid);
    }
    let url = url::Url::parse(issuer).map_err(|_| AuthError::Invalid)?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(AuthError::Invalid);
    }
    // Bind the actual signed issuer spelling, rather than a normalized URL.
    Ok(format!("{:x}", Sha256::digest(issuer.as_bytes())))
}

fn frame(digest: &mut Sha256, value: &str) {
    digest.update((value.len() as u64).to_be_bytes());
    digest.update(value.as_bytes());
}
fn group_digest(tenant: &str, directory: &str, group: &str) -> Result<String> {
    // A connector's stable group identifier is an opaque Unicode string,
    // not a path or workspace ID. Preserve the exact bytes (no normalization,
    // case folding or trimming) and reject only empty/control/oversized IDs.
    if group.is_empty() || group.len() > MAX_GROUP_ID_BYTES || group.chars().any(char::is_control) {
        return Err(AuthError::Invalid);
    }
    let mut digest = Sha256::new();
    digest.update(b"enterprise-directory-group-v1");
    frame(&mut digest, tenant);
    frame(&mut digest, directory);
    frame(&mut digest, group);
    Ok(format!("{:x}", digest.finalize()))
}

fn read_directory(
    db: &Connection,
    tenant: &str,
    directory: &str,
    now: u64,
) -> Result<Option<DirectoryStatus>> {
    Ok(db
        .query_row(
            "SELECT d.tenant,d.directory_id,d.issuer_sha256,d.enabled,d.generation,d.observed_at,
                d.valid_until,d.snapshot_sha256,d.subjects,d.memberships,t.revision
         FROM enterprise_directories d JOIN enterprise_tenants t ON t.tenant=d.tenant
         WHERE d.tenant=?1 AND d.directory_id=?2",
            params![tenant, directory],
            |row| {
                let enabled: bool = row.get(3)?;
                let generation: u64 = row.get(4)?;
                let valid_until: u64 = row.get(6)?;
                Ok(DirectoryStatus {
                    tenant: row.get(0)?,
                    directory_id: row.get(1)?,
                    issuer_sha256: row.get(2)?,
                    enabled,
                    active: enabled && generation > 0 && valid_until > now,
                    generation,
                    observed_at: row.get(5)?,
                    valid_until,
                    snapshot_sha256: row.get(7)?,
                    subjects: row.get(8)?,
                    memberships: row.get(9)?,
                    policy_revision: row.get(10)?,
                })
            },
        )
        .optional()?)
}

struct CanonicalSnapshot {
    digest: String,
    subjects: BTreeMap<String, Vec<String>>,
    memberships: u64,
}

fn snapshot_time(snapshot: &DirectorySnapshot, now: u64) -> Result<()> {
    if !snapshot.complete
        || snapshot.generation == 0
        || snapshot.generation > i64::MAX as u64
        || snapshot.observed_at == 0
        || snapshot.observed_at > now
        || snapshot.valid_until <= snapshot.observed_at
        || snapshot.valid_until > i64::MAX as u64
        || snapshot.valid_until - snapshot.observed_at > MAX_DIRECTORY_FRESHNESS_SECONDS
    {
        return Err(AuthError::Invalid);
    }
    if snapshot.valid_until <= now {
        return Err(AuthError::Stale);
    }
    Ok(())
}

fn canonical_snapshot(
    tenant: &str,
    snapshot: &DirectorySnapshot,
    issuer_sha256: &str,
) -> Result<CanonicalSnapshot> {
    if snapshot.members.len() > MAX_DIRECTORY_SUBJECTS {
        return Err(AuthError::Invalid);
    }
    let mut subjects = BTreeMap::new();
    let mut memberships = 0usize;
    let mut input_bytes = tenant.len() + snapshot.directory_id.len() + snapshot.issuer.len();
    for member in &snapshot.members {
        if member.groups.len() > MAX_GROUPS_PER_SUBJECT
            || member.subject.is_empty()
            || member.subject.len() > 255
        {
            return Err(AuthError::Invalid);
        }
        memberships = memberships
            .checked_add(member.groups.len())
            .ok_or(AuthError::Invalid)?;
        if memberships > MAX_DIRECTORY_MEMBERSHIPS {
            return Err(AuthError::Invalid);
        }
        let actor = actor_id(&snapshot.issuer, &member.subject)?;
        let mut groups = Vec::with_capacity(member.groups.len());
        input_bytes = input_bytes
            .checked_add(member.subject.len())
            .ok_or(AuthError::Invalid)?;
        for group in &member.groups {
            input_bytes = input_bytes
                .checked_add(group.len())
                .ok_or(AuthError::Invalid)?;
            groups.push(group_digest(tenant, &snapshot.directory_id, group)?);
        }
        if input_bytes > MAX_DIRECTORY_SNAPSHOT_BYTES {
            return Err(AuthError::Invalid);
        }
        groups.sort_unstable();
        if groups.windows(2).any(|pair| pair[0] == pair[1])
            || subjects.insert(actor, groups).is_some()
        {
            return Err(AuthError::Invalid);
        }
    }

    // The digest is independent of feed order and JSON formatting. Each
    // length-prefixed actor and group is hashed with its exact namespace.
    // Members with no groups still contribute to the authoritative digest.
    let mut digest = Sha256::new();
    digest.update(b"enterprise-directory-snapshot-v1");
    frame(&mut digest, tenant);
    frame(&mut digest, &snapshot.directory_id);
    frame(&mut digest, issuer_sha256);
    digest.update(snapshot.generation.to_be_bytes());
    digest.update(snapshot.observed_at.to_be_bytes());
    digest.update(snapshot.valid_until.to_be_bytes());
    digest.update((subjects.len() as u64).to_be_bytes());
    digest.update((memberships as u64).to_be_bytes());
    for (actor, groups) in &subjects {
        frame(&mut digest, actor);
        digest.update((groups.len() as u64).to_be_bytes());
        for group in groups {
            frame(&mut digest, group);
        }
    }
    Ok(CanonicalSnapshot {
        digest: format!("{:x}", digest.finalize()),
        subjects,
        memberships: memberships as u64,
    })
}

impl PolicyStore {
    /// Local operator only. Once a directory ID is associated with an
    /// issuer, a different issuer requires a different directory ID.
    /// Disabling (and later reenabling) discards the entitlement lease, but
    /// never resets the generation barrier or changes manual authority.
    pub fn configure_directory(
        &mut self,
        tenant: &str,
        config: &DirectoryConfig,
    ) -> Result<DirectoryStatus> {
        directory_id_valid(tenant, &config.directory_id)?;
        let issuer_sha256 = issuer_digest(&config.issuer)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = read_directory(&tx, tenant, &config.directory_id, now_seconds()?)?;
        if let Some(current) = current {
            if current.issuer_sha256 != issuer_sha256 {
                return Err(AuthError::Denied);
            }
            if !config.enabled {
                crate::connector_schedule::suspend_directory(&tx,tenant,&config.directory_id)?;
            }
            if current.enabled == config.enabled {
                tx.commit()?;
                return Ok(current);
            }
            if tx.execute(
                "UPDATE enterprise_directories SET enabled=?1,valid_until=0
                 WHERE tenant=?2 AND directory_id=?3",
                params![config.enabled, tenant, config.directory_id],
            )? != 1
            {
                return Err(AuthError::Storage);
            }
        } else {
            tx.execute(
                "INSERT OR IGNORE INTO enterprise_tenants VALUES(?1,1)",
                [tenant],
            )?;
            tx.execute(
                "INSERT INTO enterprise_directories
                   (tenant,directory_id,issuer_sha256,enabled,generation,observed_at,valid_until,
                    snapshot_sha256,subjects,memberships)
                 VALUES(?1,?2,?3,?4,0,0,0,NULL,0,0)",
                params![tenant, config.directory_id, issuer_sha256, config.enabled],
            )?;
        }
        advance_policy_event(
            &tx,
            tenant,
            PolicyMutation::DirectoryConfigured {
                directory_id: config.directory_id.clone(),
                issuer_sha256,
                enabled: config.enabled,
            },
        )?;
        let current = read_directory(&tx, tenant, &config.directory_id, now_seconds()?)?
            .ok_or(AuthError::Storage)?;
        tx.commit()?;
        Ok(current)
    }

    /// A local operator explicitly associates one stable directory group
    /// with a workspace role. Group membership alone has no authority.
    pub fn set_directory_role(
        &mut self,
        tenant: &str,
        mapping: &DirectoryRoleMapping,
    ) -> Result<DirectoryMappingResult> {
        directory_id_valid(tenant, &mapping.directory_id)?;
        if !valid_id(&mapping.workspace) {
            return Err(AuthError::Invalid);
        }
        let group_sha256 = group_digest(tenant, &mapping.directory_id, &mapping.group_id)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let status = read_directory(&tx, tenant, &mapping.directory_id, now_seconds()?)?
            .ok_or(AuthError::Denied)?;
        let changed = if mapping.enabled {
            tx.execute(
                "INSERT OR IGNORE INTO enterprise_directory_role_mappings VALUES(?1,?2,?3,?4,?5)",
                params![
                    tenant,
                    mapping.directory_id,
                    group_sha256,
                    mapping.workspace,
                    mapping.role.value()
                ],
            )? != 0
        } else {
            tx.execute(
                "DELETE FROM enterprise_directory_role_mappings
                 WHERE tenant=?1 AND directory_id=?2 AND group_sha256=?3 AND workspace=?4 AND role=?5",
                params![tenant,mapping.directory_id,group_sha256,mapping.workspace,mapping.role.value()],
            )? != 0
        };
        let policy_revision = if changed {
            advance_policy_event(
                &tx,
                tenant,
                PolicyMutation::DirectoryRoleMappingChanged {
                    directory_id: mapping.directory_id.clone(),
                    group_sha256: group_sha256.clone(),
                    workspace: mapping.workspace.clone(),
                    role: mapping.role,
                    enabled: mapping.enabled,
                },
            )?
        } else {
            status.policy_revision
        };
        tx.commit()?;
        Ok(DirectoryMappingResult {
            directory_id: mapping.directory_id.clone(),
            group_sha256,
            workspace: mapping.workspace.clone(),
            role: mapping.role,
            enabled: mapping.enabled,
            changed,
            policy_revision,
        })
    }

    /// Replace one exact directory's authoritative membership set. Every
    /// rejection leaves the old memberships, generation and policy epoch
    /// unchanged. Exact active replays never extend the original deadline.
    pub fn import_directory_snapshot(
        &mut self,
        tenant: &str,
        snapshot: &DirectorySnapshot,
    ) -> Result<DirectoryImportResult> {
        self.import_directory_snapshot_inner(tenant, snapshot, None,None)
    }

    /// A connector captures this exact status before contacting its provider.
    /// An intervening directory or policy change invalidates the observation.
    pub(crate) fn import_directory_observation(
        &mut self,
        tenant: &str,
        snapshot: &DirectorySnapshot,
        expected: &DirectoryStatus,
        schedule:Option<&crate::connector_schedule::ScheduleFence>,
    ) -> Result<DirectoryImportResult> {
        self.import_directory_snapshot_inner(tenant, snapshot, Some(expected),schedule)
    }

    fn import_directory_snapshot_inner(
        &mut self,
        tenant: &str,
        snapshot: &DirectorySnapshot,
        expected: Option<&DirectoryStatus>,
        schedule:Option<&crate::connector_schedule::ScheduleFence>,
    ) -> Result<DirectoryImportResult> {
        directory_id_valid(tenant, &snapshot.directory_id)?;
        snapshot_time(snapshot, now_seconds()?)?;
        let issuer_sha256 = issuer_digest(&snapshot.issuer)?;
        let canonical = canonical_snapshot(tenant, snapshot, &issuer_sha256)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now_seconds()?;
        snapshot_time(snapshot, now)?;
        let old =
            read_directory(&tx, tenant, &snapshot.directory_id, now)?.ok_or(AuthError::Denied)?;
        if old.issuer_sha256 != issuer_sha256 || !old.enabled {
            return Err(AuthError::Denied);
        }
        if let Some(expected) = expected {
            // The active flag derives from the clock. Compare every durable
            // field while allowing the previous lease to expire naturally.
            let mut observed = old.clone();
            observed.active = expected.active;
            if &observed != expected {
                return Err(AuthError::Stale);
            }
        }
        if let Some(schedule)=schedule{schedule.check(&tx)?;}
        if snapshot.generation == old.generation
            && old.active
            && old.snapshot_sha256.as_deref() == Some(canonical.digest.as_str())
            && snapshot.observed_at == old.observed_at
            && snapshot.valid_until == old.valid_until
        {
            if schedule.is_some(){return Err(AuthError::Stale);}
            tx.commit()?;
            snapshot_time(snapshot, now_seconds()?)?;
            return Ok(DirectoryImportResult {
                directory: old,
                added: 0,
                removed: 0,
                replayed: true,
            });
        }
        if snapshot.generation <= old.generation || snapshot.observed_at < old.observed_at {
            return Err(AuthError::Stale);
        }

        // Stage the bounded, canonical set on this same transaction. Count
        // differences in SQL rather than copying the previous snapshot into
        // another Rust allocation.
        tx.execute_batch(
            "CREATE TEMP TABLE directory_snapshot_stage(
                group_sha256 TEXT NOT NULL, actor TEXT NOT NULL,
                PRIMARY KEY(group_sha256,actor)
             ) WITHOUT ROWID;",
        )?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO temp.directory_snapshot_stage(group_sha256,actor) VALUES(?1,?2)",
            )?;
            for (actor, groups) in &canonical.subjects {
                for group in groups {
                    insert.execute(params![group, actor])?;
                }
            }
        }
        let added: u64 = tx.query_row(
            "SELECT count(*) FROM temp.directory_snapshot_stage s
             WHERE NOT EXISTS(SELECT 1 FROM enterprise_directory_memberships m
                WHERE m.tenant=?1 AND m.directory_id=?2
                  AND m.group_sha256=s.group_sha256 AND m.actor=s.actor)",
            params![tenant, snapshot.directory_id],
            |row| row.get(0),
        )?;
        let removed: u64 = tx.query_row(
            "SELECT count(*) FROM enterprise_directory_memberships m
             WHERE m.tenant=?1 AND m.directory_id=?2
               AND NOT EXISTS(SELECT 1 FROM temp.directory_snapshot_stage s
                  WHERE s.group_sha256=m.group_sha256 AND s.actor=m.actor)",
            params![tenant, snapshot.directory_id],
            |row| row.get(0),
        )?;
        tx.execute(
            "DELETE FROM enterprise_directory_memberships WHERE tenant=?1 AND directory_id=?2",
            params![tenant, snapshot.directory_id],
        )?;
        let stored = tx.execute(
            "INSERT INTO enterprise_directory_memberships(tenant,directory_id,group_sha256,actor)
             SELECT ?1,?2,group_sha256,actor FROM temp.directory_snapshot_stage",
            params![tenant, snapshot.directory_id],
        )?;
        if stored as u64 != canonical.memberships {
            return Err(AuthError::Storage);
        }
        tx.execute_batch("DROP TABLE temp.directory_snapshot_stage;")?;
        let subjects = canonical.subjects.len() as u64;
        if tx.execute(
            "UPDATE enterprise_directories SET generation=?1,observed_at=?2,valid_until=?3,
                snapshot_sha256=?4,subjects=?5,memberships=?6
             WHERE tenant=?7 AND directory_id=?8 AND enabled=1 AND generation=?9",
            params![
                snapshot.generation,
                snapshot.observed_at,
                snapshot.valid_until,
                canonical.digest,
                subjects,
                canonical.memberships,
                tenant,
                snapshot.directory_id,
                old.generation
            ],
        )? != 1
        {
            return Err(AuthError::Storage);
        }
        advance_policy_event(
            &tx,
            tenant,
            PolicyMutation::DirectorySnapshotApplied {
                directory_id: snapshot.directory_id.clone(),
                generation: snapshot.generation,
                observed_at: snapshot.observed_at,
                valid_until: snapshot.valid_until,
                snapshot_sha256: canonical.digest,
                subjects,
                memberships: canonical.memberships,
                added,
                removed,
            },
        )?;
        let now = now_seconds()?;
        snapshot_time(snapshot, now)?;
        let mut directory =
            read_directory(&tx, tenant, &snapshot.directory_id, now)?.ok_or(AuthError::Storage)?;
        if let Some(schedule)=schedule{
            schedule.succeed(&tx,snapshot.observed_at,snapshot.valid_until,directory.policy_revision,directory.generation)?;
        }
        tx.commit()?;
        directory.active = directory.valid_until > now_seconds()?;
        Ok(DirectoryImportResult {
            directory,
            added,
            removed,
            replayed: false,
        })
    }

    /// Trusted local administration. No subject or group display attributes
    /// are returned by this metadata query.
    pub fn directory_status(&self, tenant: &str, directory_id: &str) -> Result<DirectoryStatus> {
        directory_id_valid(tenant, directory_id)?;
        read_directory(&self.db, tenant, directory_id, now_seconds()?)?.ok_or(AuthError::Denied)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ISSUER: &str = "https://private-directory.example.invalid";
    const ALICE: &str = "private-immutable-subject-alice";
    const BOB: &str = "private-immutable-subject-bob";
    const GROUP: &str = "private-directory-group-123";

    struct Fixture {
        _dir: tempfile::TempDir,
        path: std::path::PathBuf,
        store: PolicyStore,
        alice: Principal,
        bob: Principal,
    }

    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("policy.sqlite");
            let mut store = PolicyStore::open(&path).unwrap();
            let alice = Principal::test(ISSUER, ALICE);
            let bob = Principal::test(ISSUER, BOB);
            for tenant in ["tenant", "other"] {
                for subject in [ALICE, BOB] {
                    store.set_account(tenant, ISSUER, subject, true).unwrap();
                }
            }
            Self {
                _dir: dir,
                path,
                store,
                alice,
                bob,
            }
        }
        fn scope(&self, actor: &Principal, tenant: &str, workspace: &str) -> Scope {
            Scope::new(tenant, actor.actor(), workspace).unwrap()
        }
        fn config(&mut self, tenant: &str, directory: &str, enabled: bool) -> DirectoryStatus {
            self.store
                .configure_directory(
                    tenant,
                    &DirectoryConfig {
                        directory_id: directory.into(),
                        issuer: ISSUER.into(),
                        enabled,
                    },
                )
                .unwrap()
        }
        fn mapping(
            &mut self,
            tenant: &str,
            directory: &str,
            group: &str,
            workspace: &str,
            role: Role,
            enabled: bool,
        ) {
            self.store
                .set_directory_role(
                    tenant,
                    &DirectoryRoleMapping {
                        directory_id: directory.into(),
                        group_id: group.into(),
                        workspace: workspace.into(),
                        role,
                        enabled,
                    },
                )
                .unwrap();
        }
        fn snapshot(
            directory: &str,
            generation: u64,
            members: Vec<DirectoryMember>,
        ) -> DirectorySnapshot {
            let now = now_seconds().unwrap();
            DirectorySnapshot {
                directory_id: directory.into(),
                issuer: ISSUER.into(),
                generation,
                observed_at: now,
                valid_until: now + 300,
                complete: true,
                members,
            }
        }
        fn member(subject: &str, groups: &[&str]) -> DirectoryMember {
            DirectoryMember {
                subject: subject.into(),
                groups: groups.iter().map(|g| g.to_string()).collect(),
            }
        }
        fn horizons(&self, tenant: &str, actor: &str, workspace: &str, role: Role) -> Vec<u64> {
            let mut stmt = self
                .store
                .db
                .prepare(
                    "SELECT valid_until FROM enterprise_effective_roles
                 WHERE tenant=?1 AND actor=?2 AND workspace=?3 AND role=?4 ORDER BY valid_until",
                )
                .unwrap();
            stmt.query_map(params![tenant, actor, workspace, role.value()], |r| {
                r.get(0)
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
        }
    }

    #[test]
    fn directory_roles_are_separate_and_snapshot_removal_preserves_manual_grants() {
        let mut f = Fixture::new();
        let alice_scope = f.scope(&f.alice, "tenant", "work");
        f.store.set_role(&alice_scope, Role::Member, true).unwrap();
        let source = SourceRef {
            id: "source".into(),
            version: "v1".into(),
            acl_revision: 1,
        };
        f.store
            .set_source("tenant", "work", &source, now_seconds().unwrap() + 600)
            .unwrap();
        f.store
            .set_source_access(
                &alice_scope,
                &source,
                SourceAccess {
                    read: true,
                    analyze: true,
                    export: false,
                },
            )
            .unwrap();
        f.config("tenant", "alpha", true);
        f.config("tenant", "beta", true);
        f.config("other", "alpha", true);
        f.mapping("tenant", "alpha", GROUP, "work", Role::Member, true);
        f.mapping("tenant", "alpha", GROUP, "work", Role::Approver, true);
        f.mapping("tenant", "beta", GROUP, "work", Role::Approver, true);
        f.mapping("other", "alpha", GROUP, "work", Role::Auditor, true);
        let alpha = Fixture::snapshot(
            "alpha",
            1,
            vec![
                Fixture::member(ALICE, &[GROUP]),
                Fixture::member(BOB, &[GROUP]),
                Fixture::member("unprovisioned", &[GROUP]),
            ],
        );
        let beta = Fixture::snapshot("beta", 1, vec![Fixture::member(ALICE, &[GROUP])]);
        let other = Fixture::snapshot("alpha", 1, vec![Fixture::member(BOB, &[GROUP])]);
        let a = f.store.import_directory_snapshot("tenant", &alpha).unwrap();
        let b = f.store.import_directory_snapshot("tenant", &beta).unwrap();
        let o = f.store.import_directory_snapshot("other", &other).unwrap();
        assert_eq!(
            (
                a.added,
                a.removed,
                a.directory.subjects,
                a.directory.memberships
            ),
            (3, 0, 3, 3)
        );
        assert_eq!(
            f.horizons("tenant", f.alice.actor(), "work", Role::Member),
            [alpha.valid_until, i64::MAX as u64]
        );
        assert_eq!(
            f.horizons("tenant", f.alice.actor(), "work", Role::Approver),
            [alpha.valid_until, beta.valid_until]
        );
        assert_eq!(
            f.horizons("other", f.bob.actor(), "work", Role::Auditor),
            [o.directory.valid_until]
        );
        assert!(f
            .horizons("other", f.alice.actor(), "work", Role::Auditor)
            .is_empty());
        let unknown = actor_id(ISSUER, "unprovisioned").unwrap();
        assert!(f
            .horizons("tenant", &unknown, "work", Role::Member)
            .is_empty());
        // Master account disable removes all effective origins.
        f.store.set_account("tenant", ISSUER, BOB, false).unwrap();
        assert!(f
            .horizons("tenant", f.bob.actor(), "work", Role::Approver)
            .is_empty());
        let empty = Fixture::snapshot("alpha", 2, vec![]);
        let removed = f.store.import_directory_snapshot("tenant", &empty).unwrap();
        assert_eq!((removed.added, removed.removed), (0, 3));
        assert_eq!(
            f.horizons("tenant", f.alice.actor(), "work", Role::Member),
            [i64::MAX as u64]
        );
        assert_eq!(
            f.horizons("tenant", f.alice.actor(), "work", Role::Approver),
            [b.directory.valid_until]
        );
        f.mapping("tenant", "beta", GROUP, "work", Role::Approver, false);
        assert!(f
            .horizons("tenant", f.alice.actor(), "work", Role::Approver)
            .is_empty());
        assert!(f
            .store
            .authorize(
                &f.alice,
                "tenant",
                "work",
                Action::Analyze,
                std::slice::from_ref(&source)
            )
            .is_ok());
        assert_eq!(
            f.store
                .authorize(
                    &f.alice,
                    "tenant",
                    "work",
                    Action::ApproveOperation,
                    std::slice::from_ref(&source)
                )
                .unwrap_err(),
            AuthError::Denied
        );
        let grants: u64 = f
            .store
            .db
            .query_row(
                "SELECT count(*) FROM enterprise_grants WHERE tenant='tenant'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(grants, 1);
    }

    #[test]
    fn canonical_replay_and_revoked_highwater_do_not_restore_roles() {
        let mut f = Fixture::new();
        f.config("tenant", "directory", true);
        f.mapping("tenant", "directory", GROUP, "work", Role::Member, true);
        let mut current = Fixture::snapshot(
            "directory",
            5,
            vec![
                Fixture::member(ALICE, &[GROUP, "second-group"]),
                Fixture::member(BOB, &[]),
            ],
        );
        let first = f
            .store
            .import_directory_snapshot("tenant", &current)
            .unwrap();
        current.members.reverse();
        current.members[1].groups.reverse();
        let replay = f
            .store
            .import_directory_snapshot("tenant", &current)
            .unwrap();
        assert!(replay.replayed);
        assert_eq!(replay.directory, first.directory);
        assert_eq!((replay.added, replay.removed), (0, 0));
        let mut altered = current.clone();
        altered.members.clear();
        assert_eq!(
            f.store.import_directory_snapshot("tenant", &altered),
            Err(AuthError::Stale)
        );
        let mut old = current.clone();
        old.generation = 4;
        assert_eq!(
            f.store.import_directory_snapshot("tenant", &old),
            Err(AuthError::Stale)
        );
        let mut incomplete = current.clone();
        incomplete.generation = 6;
        incomplete.complete = false;
        assert_eq!(
            f.store.import_directory_snapshot("tenant", &incomplete),
            Err(AuthError::Invalid)
        );
        let mut duplicate = current.clone();
        duplicate.generation = 6;
        duplicate.members.push(duplicate.members[0].clone());
        assert_eq!(
            f.store.import_directory_snapshot("tenant", &duplicate),
            Err(AuthError::Invalid)
        );
        let mut duplicate_group = current.clone();
        duplicate_group.generation = 6;
        let repeated_group = duplicate_group.members[1].groups[0].clone();
        duplicate_group.members[1].groups.push(repeated_group);
        assert_eq!(
            f.store
                .import_directory_snapshot("tenant", &duplicate_group),
            Err(AuthError::Invalid)
        );
        let mut wrong_issuer = current.clone();
        wrong_issuer.generation = 6;
        wrong_issuer.issuer = "https://another.example.invalid".into();
        assert_eq!(
            f.store.import_directory_snapshot("tenant", &wrong_issuer),
            Err(AuthError::Denied)
        );
        let mut future = current.clone();
        future.generation = 6;
        future.observed_at = now_seconds().unwrap() + 60;
        assert_eq!(
            f.store.import_directory_snapshot("tenant", &future),
            Err(AuthError::Invalid)
        );
        assert_eq!(
            f.store.directory_status("tenant", "directory").unwrap(),
            first.directory
        );
        f.config("tenant", "directory", false);
        assert!(f
            .horizons("tenant", f.alice.actor(), "work", Role::Member)
            .is_empty());
        assert_eq!(
            f.store.import_directory_snapshot("tenant", &current),
            Err(AuthError::Denied)
        );
        let enabled = f.config("tenant", "directory", true);
        assert_eq!(enabled.generation, 5);
        assert_eq!(enabled.valid_until, 0);
        assert_eq!(
            f.store.import_directory_snapshot("tenant", &current),
            Err(AuthError::Stale)
        );
        assert_eq!(
            f.store.configure_directory(
                "tenant",
                &DirectoryConfig {
                    directory_id: "directory".into(),
                    issuer: "https://another.example.invalid".into(),
                    enabled: true
                }
            ),
            Err(AuthError::Denied)
        );
        let next = Fixture::snapshot("directory", 6, vec![Fixture::member(ALICE, &[GROUP])]);
        assert!(
            f.store
                .import_directory_snapshot("tenant", &next)
                .unwrap()
                .directory
                .active
        );
    }

    #[test]
    fn audit_abort_rolls_back_snapshot_and_reopen_retains_hashes_without_raw_subjects() {
        let mut f = Fixture::new();
        f.config("tenant", "directory", true);
        f.mapping(
            "tenant",
            "directory",
            GROUP,
            "work",
            Role::MetricReviewer,
            true,
        );
        let snapshot = Fixture::snapshot("directory", 1, vec![Fixture::member(ALICE, &[GROUP])]);
        let first = f
            .store
            .import_directory_snapshot("tenant", &snapshot)
            .unwrap();
        let empty = Fixture::snapshot("directory", 2, vec![]);
        f.store
            .db
            .execute_batch(
                "CREATE TRIGGER fixture_abort BEFORE INSERT ON enterprise_policy_events
             BEGIN SELECT RAISE(ABORT,'fixture'); END;",
            )
            .unwrap();
        assert!(f.store.import_directory_snapshot("tenant", &empty).is_err());
        assert_eq!(
            f.store.directory_status("tenant", "directory").unwrap(),
            first.directory
        );
        assert_eq!(
            f.horizons("tenant", f.alice.actor(), "work", Role::MetricReviewer),
            [snapshot.valid_until]
        );
        f.store
            .db
            .execute_batch("DROP TRIGGER fixture_abort;")
            .unwrap();
        let events = f.store.policy_events("tenant", 0, 100).unwrap();
        assert!(events.iter().any(|event|matches!(&event.mutation,
            PolicyMutation::DirectorySnapshotApplied{generation:1,snapshot_sha256,subjects:1,memberships:1,added:1,removed:0,..}
                 if Some(snapshot_sha256.as_str())==first.directory.snapshot_sha256.as_deref())));
        let audit = serde_json::to_string(&events).unwrap();
        let raw: String = f
            .store
            .db
            .query_row(
                "SELECT d.issuer_sha256||m.actor||m.group_sha256 FROM enterprise_directories d
             JOIN enterprise_directory_memberships m USING(tenant,directory_id)
             WHERE d.tenant='tenant' AND d.directory_id='directory'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        for forbidden in [ISSUER, ALICE, GROUP] {
            assert!(!audit.contains(forbidden));
            assert!(!raw.contains(forbidden));
        }
        let mut store = PolicyStore::open(&f.path).unwrap();
        assert_eq!(
            store.directory_status("tenant", "directory").unwrap(),
            first.directory
        );
        let second = store.import_directory_snapshot("tenant", &empty).unwrap();
        assert_eq!(second.removed, 1);
        assert_eq!(second.directory.generation, 2);
    }

    #[test]
    fn directory_role_context_deadline_and_revocation_use_existing_policy_store() {
        let mut f = Fixture::new();
        f.config("tenant", "directory", true);
        f.mapping("tenant", "directory", GROUP, "work", Role::Member, true);
        let source = SourceRef {
            id: "source".into(),
            version: "v1".into(),
            acl_revision: 1,
        };
        let scope = f.scope(&f.alice, "tenant", "work");
        f.store
            .set_source("tenant", "work", &source, now_seconds().unwrap() + 600)
            .unwrap();
        let mut snapshot =
            Fixture::snapshot("directory", 1, vec![Fixture::member(ALICE, &[GROUP])]);
        snapshot.valid_until = snapshot.observed_at + 120;
        let applied = f
            .store
            .import_directory_snapshot("tenant", &snapshot)
            .unwrap();
        // Directory membership alone never grants access to a source.
        assert_eq!(
            f.store
                .authorize(
                    &f.alice,
                    "tenant",
                    "work",
                    Action::SubmitJob,
                    std::slice::from_ref(&source)
                )
                .unwrap_err(),
            AuthError::Denied
        );
        f.store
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
        let context = f
            .store
            .authorize(
                &f.alice,
                "tenant",
                "work",
                Action::SubmitJob,
                std::slice::from_ref(&source),
            )
            .unwrap();
        assert_eq!(context.valid_until(), snapshot.valid_until);
        assert!(context.policy_revision() > applied.directory.policy_revision);
        let empty = Fixture::snapshot("directory", 2, vec![]);
        f.store.import_directory_snapshot("tenant", &empty).unwrap();
        assert!(f.store.revalidate(&context).is_err());
        assert_eq!(
            f.store
                .authorize(
                    &f.alice,
                    "tenant",
                    "work",
                    Action::SubmitJob,
                    std::slice::from_ref(&source)
                )
                .unwrap_err(),
            AuthError::Denied
        );
        // The explicit source ACL survives directory loss and becomes usable
        // only after a separate manual Member authorization.
        f.store.set_role(&scope, Role::Member, true).unwrap();
        assert!(f
            .store
            .authorize(
                &f.alice,
                "tenant",
                "work",
                Action::SubmitJob,
                std::slice::from_ref(&source)
            )
            .is_ok());
    }

    #[test]
    fn role_horizons_use_longest_independent_origin_and_discovery_earliest_role() {
        let mut f = Fixture::new();
        let source = SourceRef {
            id: "source".into(),
            version: "v1".into(),
            acl_revision: 1,
        };
        let scope = f.scope(&f.alice, "tenant", "work");
        f.store.set_role(&scope, Role::Member, true).unwrap();
        f.store
            .set_source("tenant", "work", &source, now_seconds().unwrap() + 1200)
            .unwrap();
        f.store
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
        for (directory, role, seconds) in [
            ("short", Role::Auditor, 120),
            ("long", Role::Auditor, 240),
            ("review", Role::Approver, 180),
        ] {
            f.config("tenant", directory, true);
            f.mapping("tenant", directory, GROUP, "work", role, true);
            let mut snapshot =
                Fixture::snapshot(directory, 1, vec![Fixture::member(ALICE, &[GROUP])]);
            snapshot.valid_until = snapshot.observed_at + seconds;
            f.store
                .import_directory_snapshot("tenant", &snapshot)
                .unwrap();
        }
        let short = f.store.directory_status("tenant", "short").unwrap();
        let long = f.store.directory_status("tenant", "long").unwrap();
        let review = f.store.directory_status("tenant", "review").unwrap();
        let read = f
            .store
            .authorize(
                &f.alice,
                "tenant",
                "work",
                Action::Read,
                std::slice::from_ref(&source),
            )
            .unwrap();
        assert_eq!(read.valid_until(), f.alice.expires_at());
        let auditor = f
            .store
            .authorize(&f.alice, "tenant", "work", Action::InspectAudit, &[])
            .unwrap();
        assert_eq!(auditor.valid_until(), long.valid_until);
        let reviewer = f
            .store
            .authorize(
                &f.alice,
                "tenant",
                "work",
                Action::ApproveOperation,
                std::slice::from_ref(&source),
            )
            .unwrap();
        assert_eq!(reviewer.valid_until(), review.valid_until);
        let member = f
            .store
            .memberships(&f.alice, None, 10)
            .unwrap()
            .memberships
            .remove(0);
        assert_eq!(member.roles, [Role::Approver, Role::Auditor, Role::Member]);
        assert_eq!(member.valid_until, review.valid_until);
        let sources = f
            .store
            .workspace_sources(&f.alice, "tenant", "work", member.policy_revision, None, 10)
            .unwrap();
        assert_eq!(sources.valid_until, review.valid_until);
        assert_eq!(sources.sources[0].valid_until, review.valid_until);
        let actions = &sources.sources[0].actions;
        assert!(
            actions.contains(&Action::Read)
                && actions.contains(&Action::SubmitJob)
                && actions.contains(&Action::ApproveOperation)
        );
        assert!(!actions.contains(&Action::Export));

        f.mapping("tenant", "long", GROUP, "work", Role::Auditor, false);
        assert!(f.store.revalidate(&auditor).is_err());
        let surviving = f
            .store
            .authorize(&f.alice, "tenant", "work", Action::InspectAudit, &[])
            .unwrap();
        assert_eq!(surviving.valid_until(), short.valid_until);
        let member = f
            .store
            .memberships(&f.alice, None, 10)
            .unwrap()
            .memberships
            .remove(0);
        assert_eq!(member.valid_until, short.valid_until);
        assert!(f
            .store
            .authorize(
                &f.alice,
                "tenant",
                "work",
                Action::Read,
                std::slice::from_ref(&source)
            )
            .is_ok());
    }

    #[test]
    fn directory_lease_expires_without_changing_policy_epoch() {
        let mut f = Fixture::new();
        f.config("tenant", "directory", true);
        f.mapping("tenant", "directory", GROUP, "work", Role::Member, true);
        let source = SourceRef {
            id: "source".into(),
            version: "v1".into(),
            acl_revision: 1,
        };
        let scope = f.scope(&f.alice, "tenant", "work");
        f.store
            .set_source("tenant", "work", &source, now_seconds().unwrap() + 600)
            .unwrap();
        f.store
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
        let mut snapshot =
            Fixture::snapshot("directory", 1, vec![Fixture::member(ALICE, &[GROUP])]);
        snapshot.valid_until = snapshot.observed_at + 3;
        let status = f
            .store
            .import_directory_snapshot("tenant", &snapshot)
            .unwrap()
            .directory;
        let context = f
            .store
            .authorize(
                &f.alice,
                "tenant",
                "work",
                Action::SubmitJob,
                std::slice::from_ref(&source),
            )
            .unwrap();
        assert_eq!(context.valid_until(), snapshot.valid_until);
        let member = f
            .store
            .memberships(&f.alice, None, 10)
            .unwrap()
            .memberships
            .remove(0);
        assert_eq!(member.valid_until, snapshot.valid_until);
        let listed = f
            .store
            .workspace_sources(&f.alice, "tenant", "work", status.policy_revision, None, 10)
            .unwrap();
        assert_eq!(listed.valid_until, snapshot.valid_until);
        assert_eq!(listed.sources[0].valid_until, snapshot.valid_until);
        let started = std::time::Instant::now();
        while now_seconds().unwrap() < snapshot.valid_until {
            assert!(started.elapsed() < std::time::Duration::from_secs(6));
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let inactive = f.store.directory_status("tenant", "directory").unwrap();
        assert!(!inactive.active);
        assert_eq!(inactive.policy_revision, status.policy_revision);
        assert_eq!(f.store.revalidate(&context), Err(AuthError::Stale));
        assert_eq!(
            f.store
                .authorize(
                    &f.alice,
                    "tenant",
                    "work",
                    Action::SubmitJob,
                    std::slice::from_ref(&source)
                )
                .unwrap_err(),
            AuthError::Denied
        );
        assert!(f
            .store
            .memberships(&f.alice, None, 10)
            .unwrap()
            .memberships
            .is_empty());
        assert_eq!(
            f.store
                .workspace_sources(&f.alice, "tenant", "work", status.policy_revision, None, 10),
            Err(AuthError::Denied)
        );
        assert_eq!(
            f.store.import_directory_snapshot("tenant", &snapshot),
            Err(AuthError::Stale)
        );
    }

    #[test]
    fn opaque_group_ids_preserve_unicode_and_namespace() {
        let group = "צוות נתונים / 東京 + CN=Finance";
        let digest = group_digest("tenant", "directory", group).unwrap();
        assert_ne!(digest, group_digest("other", "directory", group).unwrap());
        assert_ne!(digest, group_digest("tenant", "other", group).unwrap());
        assert_ne!(
            digest,
            group_digest("tenant", "directory", &format!("{group} ")).unwrap()
        );
        assert_eq!(
            group_digest("tenant", "directory", ""),
            Err(AuthError::Invalid)
        );
        assert_eq!(
            group_digest("tenant", "directory", "bad\nidentifier"),
            Err(AuthError::Invalid)
        );
        let mut f = Fixture::new();
        f.config("tenant", "directory", true);
        f.mapping("tenant", "directory", group, "work", Role::Member, true);
        let snapshot = Fixture::snapshot("directory", 1, vec![Fixture::member(ALICE, &[group])]);
        f.store
            .import_directory_snapshot("tenant", &snapshot)
            .unwrap();
        assert!(f
            .store
            .authorize(&f.alice, "tenant", "work", Action::DiscoverWorkspace, &[])
            .is_ok());
        let serialized =
            serde_json::to_string(&f.store.policy_events("tenant", 0, 100).unwrap()).unwrap();
        assert!(!serialized.contains(group));
    }
}
