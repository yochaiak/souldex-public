//! Atomic authoritative source/content and ACL observations from a pinned
//! connector. Its remote generation highwater survives deletion and refresh.
use super::{
    source_acl::{self, SourceAclGrant, SourceAclStatus},
    *,
};

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS enterprise_source_connectors(
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, id TEXT NOT NULL,
 binding_sha256 TEXT NOT NULL, provider_generation INTEGER NOT NULL CHECK(provider_generation>0),
 provider_snapshot_sha256 TEXT NOT NULL, observed_at INTEGER NOT NULL CHECK(observed_at>0),
 valid_until INTEGER NOT NULL CHECK(valid_until>observed_at), deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
 applied_revision INTEGER NOT NULL CHECK(applied_revision>0),
 PRIMARY KEY(tenant,workspace,id), FOREIGN KEY(tenant) REFERENCES enterprise_tenants(tenant)
);
CREATE TRIGGER IF NOT EXISTS enterprise_source_connector_no_delete BEFORE DELETE ON enterprise_source_connectors
 BEGIN SELECT RAISE(ABORT,'source_connector_highwater'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_source_connector_no_rebind BEFORE UPDATE ON enterprise_source_connectors
 WHEN OLD.binding_sha256<>NEW.binding_sha256 OR OLD.tenant<>NEW.tenant OR OLD.workspace<>NEW.workspace OR OLD.id<>NEW.id
 OR NEW.provider_generation<OLD.provider_generation
 OR (NEW.provider_generation=OLD.provider_generation AND NEW.provider_snapshot_sha256<>OLD.provider_snapshot_sha256)
 OR NEW.observed_at<OLD.observed_at OR NEW.applied_revision<=OLD.applied_revision
 BEGIN SELECT RAISE(ABORT,'source_connector_highwater'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_source_connector_no_replace BEFORE INSERT ON enterprise_source_connectors
 WHEN EXISTS(SELECT 1 FROM enterprise_source_connectors c WHERE c.tenant=NEW.tenant AND c.workspace=NEW.workspace AND c.id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'source_connector_highwater'); END;
";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConnectorBindingStatus {
    pub binding_sha256: String,
    pub provider_generation: u64,
    pub provider_snapshot_sha256: String,
    pub observed_at: u64,
    pub valid_until: u64,
    pub deleted: bool,
    pub applied_revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourceConnectorStatus {
    pub tenant: String,
    pub workspace: String,
    pub source_id: String,
    pub policy_revision: u64,
    pub source: Option<SourceAclStatus>,
    pub connector: Option<ConnectorBindingStatus>,
}

pub(crate) struct SourceObservation {
    pub binding_sha256: String,
    pub provider_generation: u64,
    pub provider_snapshot_sha256: String,
    pub version: Option<String>,
    pub bytes: Option<u64>,
    pub observed_at: u64,
    pub valid_until: u64,
    pub grants: Vec<SourceAclGrant>,
}

#[derive(Debug, Serialize)]
pub struct SourceConnectorImport {
    pub status: SourceConnectorStatus,
    pub snapshot_sha256: String,
    pub added: u64,
    pub removed: u64,
    pub changed: u64,
    pub object_published: bool,
    pub bytes: Option<u64>,
}

pub(super) fn managed(db: &Connection, tenant: &str, workspace: &str, id: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM enterprise_source_connectors WHERE tenant=?1 AND workspace=?2 AND id=?3)",
        params![tenant,workspace,id],|row|row.get(0))?)
}

fn digest_valid(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn read_status(
    db: &Connection,
    tenant: &str,
    workspace: &str,
    id: &str,
    now: u64,
) -> Result<SourceConnectorStatus> {
    if !valid_id(tenant) || !valid_id(workspace) || !valid_id(id) {
        return Err(AuthError::Invalid);
    }
    let revision = db
        .query_row(
            "SELECT revision FROM enterprise_tenants WHERE tenant=?1",
            [tenant],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(AuthError::Denied)?;
    let source = if PolicyStore::source_revision(db, tenant, workspace, id)?.is_some() {
        Some(source_acl::read_status(db, tenant, workspace, id, now)?)
    } else {
        None
    };
    let connector=db.query_row(
        "SELECT binding_sha256,provider_generation,provider_snapshot_sha256,observed_at,valid_until,deleted,applied_revision
         FROM enterprise_source_connectors WHERE tenant=?1 AND workspace=?2 AND id=?3",
        params![tenant,workspace,id],|row|Ok(ConnectorBindingStatus{
            binding_sha256:row.get(0)?,provider_generation:row.get(1)?,provider_snapshot_sha256:row.get(2)?,
            observed_at:row.get(3)?,valid_until:row.get(4)?,deleted:row.get(5)?,applied_revision:row.get(6)?,
        })).optional()?;
    Ok(SourceConnectorStatus {
        tenant: tenant.into(),
        workspace: workspace.into(),
        source_id: id.into(),
        policy_revision: revision,
        source,
        connector,
    })
}

fn validate_time(observation: &SourceObservation, now: u64) -> Result<()> {
    if observation.observed_at == 0
        || observation.observed_at > now
        || observation.valid_until <= observation.observed_at
        || observation.valid_until > i64::MAX as u64
        || observation.valid_until - observation.observed_at
            > directory::MAX_DIRECTORY_FRESHNESS_SECONDS
    {
        return Err(AuthError::Invalid);
    }
    if observation.valid_until <= now {
        return Err(AuthError::Stale);
    }
    Ok(())
}

impl PolicyStore {
    pub fn source_connector_status(
        &self,
        tenant: &str,
        workspace: &str,
        id: &str,
    ) -> Result<SourceConnectorStatus> {
        read_status(&self.db, tenant, workspace, id, now_seconds()?)
    }

    /// The source digest has already been independently verified. Publish its
    /// exact object under the import lock only after all current authorization,
    /// provider highwater and complete ACL checks pass inside the transaction.
    #[cfg(test)]
    pub(crate) fn import_source_observation(
        &mut self,
        expected: &SourceConnectorStatus,
        observation: &SourceObservation,
        publish: impl FnOnce() -> Result<bool>,
    ) -> Result<SourceConnectorImport> {
        self.import_source_observation_guarded(expected, observation, publish, None)
    }

    pub(crate) fn import_source_observation_guarded(
        &mut self,
        expected: &SourceConnectorStatus,
        observation: &SourceObservation,
        publish: impl FnOnce() -> Result<bool>,
        schedule: Option<&crate::connector_schedule::ScheduleFence>,
    ) -> Result<SourceConnectorImport> {
        validate_time(observation, now_seconds()?)?;
        let deleted = observation.version.is_none();
        if !digest_valid(&observation.binding_sha256)
            || !digest_valid(&observation.provider_snapshot_sha256)
            || observation.provider_generation == 0
            || observation.provider_generation > i64::MAX as u64
            || observation
                .version
                .as_deref()
                .is_some_and(|v| !digest_valid(v))
            || deleted != observation.bytes.is_none()
            || deleted && !observation.grants.is_empty()
        {
            return Err(AuthError::Invalid);
        }
        let grants = source_acl::canonical_grants(&observation.grants)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now_seconds()?;
        validate_time(observation, now)?;
        let tenant = &expected.tenant;
        let workspace = &expected.workspace;
        let id = &expected.source_id;
        let current = read_status(&tx, tenant, workspace, id, now)?;
        let mut comparable = current.clone();
        if let (Some(current), Some(expected)) = (&mut comparable.source, &expected.source) {
            current.active = expected.active; // Natural expiry is not a policy mutation.
        }
        if &comparable != expected {
            return Err(AuthError::Stale);
        }
        if let Some(schedule) = schedule {
            schedule.check(&tx)?;
        }
        if current.connector.as_ref().is_some_and(|old| {
            old.binding_sha256 != observation.binding_sha256
                || observation.provider_generation < old.provider_generation
                || (observation.provider_generation == old.provider_generation
                    && observation.provider_snapshot_sha256 != old.provider_snapshot_sha256)
                || observation.observed_at < old.observed_at
        }) || current
            .source
            .as_ref()
            .and_then(|source| source.last_observed_at)
            .is_some_and(|prior| observation.observed_at < prior)
        {
            return Err(AuthError::Stale);
        }
        source_acl::stage_grants(&tx, tenant, &grants)?;
        let previous = current.source.as_ref().map(|status| &status.source);
        let (added, removed, changed) =
            source_acl::grant_delta(&tx, tenant, workspace, id, previous)?;
        let acl_changed = added != 0 || removed != 0 || changed != 0;
        let prior_deleted = current
            .connector
            .as_ref()
            .is_some_and(|binding| binding.deleted);
        let source = match (&observation.version, previous) {
            (Some(version), None) => Some(SourceRef {
                id: id.clone(),
                version: version.clone(),
                acl_revision: 1,
            }),
            (Some(version), Some(previous)) => {
                let version_changed = version != &previous.version;
                Some(SourceRef {
                    id: id.clone(),
                    version: version.clone(),
                    acl_revision: previous
                        .acl_revision
                        .checked_add(u64::from(
                            version_changed
                                || acl_changed
                                || prior_deleted
                                || current
                                    .source
                                    .as_ref()
                                    .is_some_and(|status| status.valid_until == 0),
                        ))
                        .ok_or(AuthError::Storage)?,
                })
            }
            (None, Some(previous)) => {
                let revoke = acl_changed
                    || !prior_deleted
                    || current
                        .source
                        .as_ref()
                        .is_some_and(|status| status.valid_until != 0);
                Some(SourceRef {
                    id: id.clone(),
                    version: previous.version.clone(),
                    acl_revision: previous
                        .acl_revision
                        .checked_add(u64::from(revoke))
                        .ok_or(AuthError::Storage)?,
                })
            }
            (None, None) => None,
        };
        if let Some(source) = &source {
            source.validate()?
        }
        let object_published = if deleted { false } else { publish()? };
        validate_time(observation, now_seconds()?)?;
        if let Some(source) = &source {
            Self::write_source(
                &tx,
                tenant,
                workspace,
                source,
                if deleted { 0 } else { observation.valid_until },
            )?;
        }
        source_acl::replace_grants(
            &tx,
            tenant,
            workspace,
            id,
            if deleted { None } else { source.as_ref() },
        )?;
        let hash = format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&(
                    "enterprise-source-connector-observation-v1",
                    tenant,
                    workspace,
                    id,
                    &observation.binding_sha256,
                    observation.provider_generation,
                    &observation.provider_snapshot_sha256,
                    previous,
                    &source,
                    current.policy_revision,
                    observation.observed_at,
                    observation.valid_until,
                    &grants
                ))
                .map_err(|_| AuthError::Storage)?
            )
        );
        let revision = advance_policy_event(
            &tx,
            tenant,
            PolicyMutation::SourceConnectorSnapshotApplied {
                workspace: workspace.clone(),
                source_id: id.clone(),
                previous: previous.cloned(),
                source: source.clone(),
                binding_sha256: observation.binding_sha256.clone(),
                provider_generation: observation.provider_generation,
                provider_snapshot_sha256: observation.provider_snapshot_sha256.clone(),
                deleted,
                observed_at: observation.observed_at,
                valid_until: observation.valid_until,
                snapshot_sha256: hash.clone(),
                grants: grants.len() as u64,
                added,
                removed,
                changed,
                object_published,
                bytes: observation.bytes,
            },
        )?;
        if current.connector.is_some() {
            if tx.execute(
                "UPDATE enterprise_source_connectors SET provider_generation=?1,provider_snapshot_sha256=?2,
                  observed_at=?3,valid_until=?4,deleted=?5,applied_revision=?6
                 WHERE tenant=?7 AND workspace=?8 AND id=?9",
                params![observation.provider_generation,observation.provider_snapshot_sha256,
                    observation.observed_at,observation.valid_until,deleted,revision,tenant,workspace,id],
            )?!=1 {return Err(AuthError::Storage)}
        } else {
            tx.execute(
                "INSERT INTO enterprise_source_connectors VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                params![
                    tenant,
                    workspace,
                    id,
                    observation.binding_sha256,
                    observation.provider_generation,
                    observation.provider_snapshot_sha256,
                    observation.observed_at,
                    observation.valid_until,
                    deleted,
                    revision
                ],
            )?;
        }
        if source.is_some() {
            tx.execute(
                "INSERT INTO enterprise_source_acl_observations VALUES(?1,?2,?3,?4,?5,?6)
                 ON CONFLICT(tenant,workspace,id) DO UPDATE SET observed_at=excluded.observed_at,
                   snapshot_sha256=excluded.snapshot_sha256,applied_revision=excluded.applied_revision",
                params![tenant,workspace,id,observation.observed_at,hash,revision])?;
        }
        let now = now_seconds()?;
        validate_time(observation, now)?;
        let status = read_status(&tx, tenant, workspace, id, now)?;
        if let Some(schedule) = schedule {
            schedule.succeed(
                &tx,
                observation.observed_at,
                observation.valid_until,
                status.policy_revision,
                revision,
            )?;
        }
        tx.commit()?;
        Ok(SourceConnectorImport {
            status,
            snapshot_sha256: hash,
            added,
            removed,
            changed,
            object_published,
            bytes: observation.bytes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_connector_fences_generation_policy_and_audit_failure() {
        let mut store = PolicyStore::in_memory().unwrap();
        let actor = store
            .set_account("tenant", "https://issuer.invalid", "subject", true)
            .unwrap();
        let scope = Scope::new("tenant", actor.clone(), "workspace").unwrap();
        store.set_role(&scope, Role::Member, true).unwrap();
        let expected = store
            .source_connector_status("tenant", "workspace", "ledger")
            .unwrap();
        let now = now_seconds().unwrap();
        let mut observation = SourceObservation {
            binding_sha256: "a".repeat(64),
            provider_generation: 1,
            provider_snapshot_sha256: "b".repeat(64),
            version: Some("c".repeat(64)),
            bytes: Some(10),
            observed_at: now,
            valid_until: now + 300,
            grants: vec![SourceAclGrant {
                actor,
                read: true,
                analyze: true,
                export: false,
            }],
        };
        store
            .db
            .execute_batch(
                "CREATE TRIGGER reject_connector_audit BEFORE INSERT ON enterprise_policy_events
            BEGIN SELECT RAISE(ABORT,'fixture'); END;",
            )
            .unwrap();
        assert!(matches!(
            store.import_source_observation(&expected, &observation, || Ok(false)),
            Err(AuthError::Storage)
        ));
        assert_eq!(
            store
                .source_connector_status("tenant", "workspace", "ledger")
                .unwrap(),
            expected
        );
        store
            .db
            .execute_batch("DROP TRIGGER reject_connector_audit")
            .unwrap();
        let first = store
            .import_source_observation(&expected, &observation, || Ok(true))
            .unwrap();
        let source = first.status.source.as_ref().unwrap().source.clone();
        assert_eq!(source.acl_revision, 1);
        assert_eq!(first.added, 1);
        assert!(matches!(
            store.import_source_observation(&expected, &observation, || panic!(
                "stale CAS published"
            )),
            Err(AuthError::Stale)
        ));
        observation.provider_snapshot_sha256 = "d".repeat(64);
        assert!(matches!(
            store.import_source_observation(&first.status, &observation, || panic!(
                "generation rollback published"
            )),
            Err(AuthError::Stale)
        ));
        assert!(matches!(
            store.set_source("tenant", "workspace", &source, now + 600),
            Err(AuthError::Denied)
        ));
        let principal = Principal::test("https://issuer.invalid", "subject");
        let context = store
            .authorize(
                &principal,
                "tenant",
                "workspace",
                Action::SubmitJob,
                std::slice::from_ref(&source),
            )
            .unwrap();
        observation.provider_generation = 2;
        observation.version = None;
        observation.bytes = None;
        observation.grants.clear();
        let removed = store
            .import_source_observation(&first.status, &observation, || {
                panic!("deleted source published")
            })
            .unwrap();
        assert_eq!(removed.removed, 1);
        assert!(removed.status.connector.as_ref().unwrap().deleted);
        assert!(!removed.status.source.as_ref().unwrap().active);
        assert!(store.revalidate(&context).is_err());
        assert_eq!(removed.status.source.unwrap().source.acl_revision, 2);
    }
}
