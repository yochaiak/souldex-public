//! Durable, operator-configured connector scheduling. Network work is
//! serialized separately from user requests and successful observations
//! record their run and next deadline in the same authority transaction.
use crate::{
    auth::{now_seconds, valid_id, AuthError, PolicyStore},
    connector_transport::read_protected_file,
    scim_directory::{self, ScimConfig},
    source_connector::{self, SourceConnectorConfig},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    time::Duration,
};

pub(crate) const SCHEMA:&str="
CREATE TABLE IF NOT EXISTS enterprise_connector_schedules(
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('scim','source')),
 tenant TEXT NOT NULL, workspace TEXT NOT NULL, resource_id TEXT NOT NULL, target_sha256 TEXT NOT NULL UNIQUE,
 config_file TEXT NOT NULL, config_sha256 TEXT NOT NULL,
 generation INTEGER NOT NULL CHECK(generation>0), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 interval_seconds INTEGER NOT NULL CHECK(interval_seconds>0), retry_seconds INTEGER NOT NULL CHECK(retry_seconds>0),
 freshness_seconds INTEGER NOT NULL CHECK(freshness_seconds>interval_seconds AND interval_seconds>=retry_seconds),
 next_due_at INTEGER NOT NULL CHECK(next_due_at>=0),
 active_run TEXT, last_run TEXT, last_success_at INTEGER, last_authority_marker INTEGER NOT NULL CHECK(last_authority_marker>=0),
 disabled_reason TEXT,
 FOREIGN KEY(tenant) REFERENCES enterprise_tenants(tenant),
 CHECK((enabled=1 AND next_due_at>0 AND disabled_reason IS NULL) OR (enabled=0 AND next_due_at=0))
);
CREATE TABLE IF NOT EXISTS enterprise_connector_runs(
 id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, config_generation INTEGER NOT NULL CHECK(config_generation>0),
 started_at INTEGER NOT NULL CHECK(started_at>0), finished_at INTEGER,
 outcome TEXT CHECK(outcome IN ('succeeded','failed','interrupted','superseded')),
 reason TEXT, observed_at INTEGER, valid_until INTEGER, policy_revision INTEGER,
 FOREIGN KEY(schedule_id) REFERENCES enterprise_connector_schedules(id),
 CHECK((finished_at IS NULL AND outcome IS NULL AND reason IS NULL) OR
       (finished_at IS NOT NULL AND finished_at>=started_at AND outcome IS NOT NULL)),
 CHECK((outcome='succeeded' AND reason IS NULL AND observed_at IS NOT NULL AND observed_at>0
         AND valid_until IS NOT NULL AND valid_until>observed_at AND policy_revision IS NOT NULL AND policy_revision>0) OR
       ((outcome IS NULL OR outcome<>'succeeded') AND observed_at IS NULL AND valid_until IS NULL AND policy_revision IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS enterprise_connector_running ON enterprise_connector_runs(schedule_id) WHERE finished_at IS NULL;
CREATE INDEX IF NOT EXISTS enterprise_connector_due ON enterprise_connector_schedules(enabled,next_due_at,id);
CREATE TRIGGER IF NOT EXISTS enterprise_schedule_no_delete BEFORE DELETE ON enterprise_connector_schedules
 BEGIN SELECT RAISE(ABORT,'schedule_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_schedule_no_replace BEFORE INSERT ON enterprise_connector_schedules
 WHEN EXISTS(SELECT 1 FROM enterprise_connector_schedules WHERE id=NEW.id OR target_sha256=NEW.target_sha256)
 BEGIN SELECT RAISE(ABORT,'schedule_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_schedule_no_rebind BEFORE UPDATE ON enterprise_connector_schedules
 WHEN NEW.id<>OLD.id OR NEW.kind<>OLD.kind OR NEW.tenant<>OLD.tenant OR NEW.workspace<>OLD.workspace
 OR NEW.resource_id<>OLD.resource_id OR NEW.target_sha256<>OLD.target_sha256 OR NEW.generation<OLD.generation
 BEGIN SELECT RAISE(ABORT,'schedule_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_connector_run_no_delete BEFORE DELETE ON enterprise_connector_runs
 BEGIN SELECT RAISE(ABORT,'connector_run_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_connector_run_no_replace BEFORE INSERT ON enterprise_connector_runs
 WHEN EXISTS(SELECT 1 FROM enterprise_connector_runs WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'connector_run_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_connector_run_finish_only BEFORE UPDATE ON enterprise_connector_runs
 WHEN OLD.finished_at IS NOT NULL OR NEW.finished_at IS NULL OR NEW.id<>OLD.id OR NEW.schedule_id<>OLD.schedule_id
 OR NEW.config_generation<>OLD.config_generation OR NEW.started_at<>OLD.started_at
 BEGIN SELECT RAISE(ABORT,'connector_run_history'); END;
";
const MAX_SCHEDULES: u64 = 256;
const TICK_SECONDS: u64 = 1;

/// A single execution lock covers the gateway poller and both explicit
/// connector CLI operations on this private service root.
pub(crate) struct SyncLock {
    _file: File,
}
impl SyncLock {
    pub(crate) fn try_acquire(root: &Path) -> Result<Option<Self>, AuthError> {
        let root = root.canonicalize().map_err(|_| AuthError::Storage)?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(root.join("connector-sync.lock"))
            .map_err(|_| AuthError::Storage)?;
        let meta = file.metadata().map_err(|_| AuthError::Storage)?;
        if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
            return Err(AuthError::Denied);
        }
        // SAFETY: an owned descriptor is held until the synchronization exits.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::WouldBlock {
                return Ok(None);
            }
            return Err(AuthError::Storage);
        }
        Ok(Some(Self { _file: file }))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorKind {
    Scim,
    Source,
}
impl ConnectorKind {
    fn value(self) -> &'static str {
        match self {
            Self::Scim => "scim",
            Self::Source => "source",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConnectorTarget {
    pub kind: ConnectorKind,
    pub tenant: String,
    pub workspace: Option<String>,
    pub resource_id: String,
}
impl ConnectorTarget {
    fn workspace_value(&self) -> &str {
        self.workspace.as_deref().unwrap_or("")
    }
    fn digest(&self) -> Result<String, AuthError> {
        Ok(format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(self).map_err(|_| AuthError::Storage)?)
        ))
    }
    fn valid(&self) -> bool {
        valid_id(&self.tenant)
            && valid_id(&self.resource_id)
            && match self.kind {
                ConnectorKind::Scim => self.workspace.is_none(),
                ConnectorKind::Source => self.workspace.as_deref().is_some_and(valid_id),
            }
    }
}

enum ConfiguredConnector {
    Scim(ScimConfig),
    Source(SourceConnectorConfig),
}
impl ConfiguredConnector {
    fn target(&self) -> ConnectorTarget {
        match self {
            Self::Scim(config) => ConnectorTarget {
                kind: ConnectorKind::Scim,
                tenant: config.tenant.clone(),
                workspace: None,
                resource_id: config.directory_id.clone(),
            },
            Self::Source(config) => ConnectorTarget {
                kind: ConnectorKind::Source,
                tenant: config.tenant.clone(),
                workspace: Some(config.workspace.clone()),
                resource_id: config.source_id.clone(),
            },
        }
    }
    fn freshness(&self) -> u64 {
        match self {
            Self::Scim(config) => config.freshness_seconds,
            Self::Source(config) => config.freshness_seconds,
        }
    }
    fn validate(&self) -> Result<(), AuthError> {
        match self {
            Self::Scim(config) => {
                scim_directory::validate_config(config).map_err(|_| AuthError::Invalid)
            }
            Self::Source(config) => {
                source_connector::validate_config(config).map_err(|_| AuthError::Invalid)
            }
        }
    }
}

fn load_file(kind: ConnectorKind, path: &Path) -> Result<(ConfiguredConnector, String), AuthError> {
    if path
        .to_str()
        .is_none_or(|value| value.len() > 4096 || value.chars().any(char::is_control))
    {
        return Err(AuthError::Invalid);
    }
    let bytes = read_protected_file(path, 64 * 1024, false).map_err(|_| AuthError::Invalid)?;
    let config = match kind {
        ConnectorKind::Scim => ConfiguredConnector::Scim(
            serde_json::from_slice(&bytes).map_err(|_| AuthError::Invalid)?,
        ),
        ConnectorKind::Source => ConfiguredConnector::Source(
            serde_json::from_slice(&bytes).map_err(|_| AuthError::Invalid)?,
        ),
    };
    Ok((config, format!("{:x}", Sha256::digest(bytes))))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScheduleConfig {
    pub id: String,
    pub kind: ConnectorKind,
    pub config_file: PathBuf,
    pub enabled: bool,
    pub interval_seconds: u64,
    pub retry_seconds: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthorityStatus {
    pub observed_at: u64,
    pub valid_until: u64,
    pub active: bool,
    pub marker: u64,
}

fn authority(
    db: &Connection,
    target: &ConnectorTarget,
    now: u64,
) -> Result<Option<AuthorityStatus>, AuthError> {
    let status=match target.kind{
        ConnectorKind::Scim=>db.query_row(
            "SELECT observed_at,valid_until,enabled,generation FROM enterprise_directories WHERE tenant=?1 AND directory_id=?2 AND generation>0",
            params![target.tenant,target.resource_id],|row|{
                let valid_until:u64=row.get(1)?;
                Ok(AuthorityStatus{observed_at:row.get(0)?,valid_until,active:row.get::<_,bool>(2)?&&valid_until>now,marker:row.get(3)?})
            }).optional()?,
        ConnectorKind::Source=>db.query_row(
            "SELECT c.observed_at,c.valid_until,c.deleted,c.applied_revision,s.acl_valid_until
             FROM enterprise_source_connectors c LEFT JOIN enterprise_sources s
             ON s.tenant=c.tenant AND s.workspace=c.workspace AND s.id=c.id
             WHERE c.tenant=?1 AND c.workspace=?2 AND c.id=?3",
            params![target.tenant,target.workspace_value(),target.resource_id],|row|{
                let valid_until:u64=row.get(1)?;
                let local:Option<u64>=row.get(4)?;
                Ok(AuthorityStatus{observed_at:row.get(0)?,valid_until,active:!row.get::<_,bool>(2)?&&local.is_some_and(|lease|lease>now),marker:row.get(3)?})
            }).optional()?,
    };
    Ok(status)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RunStatus {
    pub id: String,
    pub config_generation: u64,
    pub started_at: u64,
    pub finished_at: Option<u64>,
    pub outcome: Option<String>,
    pub reason: Option<String>,
    pub observed_at: Option<u64>,
    pub valid_until: Option<u64>,
    pub policy_revision: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScheduleStatus {
    pub id: String,
    pub target: ConnectorTarget,
    pub config_sha256: String,
    pub generation: u64,
    pub enabled: bool,
    pub interval_seconds: u64,
    pub retry_seconds: u64,
    pub freshness_seconds: u64,
    pub next_due_at: Option<u64>,
    pub disabled_reason: Option<String>,
    pub last_run: Option<RunStatus>,
    pub last_success_at: Option<u64>,
    pub authority: Option<AuthorityStatus>,
}

#[derive(Debug, Serialize)]
pub struct SchedulePage {
    pub schedules: Vec<ScheduleStatus>,
    pub next_after: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RunCursor {
    pub started_at: u64,
    pub id: String,
}
#[derive(Debug, Serialize)]
pub struct RunPage {
    pub runs: Vec<RunStatus>,
    pub next_after: Option<RunCursor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RefreshSummary {
    pub enabled: bool,
    pub state: String,
    pub next_due_at: Option<u64>,
    pub last_success_at: Option<u64>,
    pub authority: Option<AuthorityStatus>,
}
impl From<ScheduleStatus> for RefreshSummary {
    fn from(status: ScheduleStatus) -> Self {
        let state = if !status.enabled {
            "disabled".into()
        } else if let Some(run) = &status.last_run {
            run.outcome.clone().unwrap_or_else(|| "running".into())
        } else {
            "pending".into()
        };
        Self {
            enabled: status.enabled,
            state,
            next_due_at: status.next_due_at,
            last_success_at: status.last_success_at,
            authority: status.authority,
        }
    }
}

struct ScheduleRow {
    id: String,
    target: ConnectorTarget,
    target_sha256: String,
    config_file: PathBuf,
    config_sha256: String,
    generation: u64,
    enabled: bool,
    interval_seconds: u64,
    retry_seconds: u64,
    freshness_seconds: u64,
    next_due_at: u64,
    active_run: Option<String>,
    last_run: Option<String>,
    last_success_at: Option<u64>,
    last_authority_marker: u64,
    disabled_reason: Option<String>,
}
const ROW_FIELDS:&str="id,kind,tenant,workspace,resource_id,target_sha256,config_file,config_sha256,generation,enabled,
 interval_seconds,retry_seconds,freshness_seconds,next_due_at,active_run,last_run,last_success_at,last_authority_marker,disabled_reason";
fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ScheduleRow> {
    let kind = match row.get::<_, String>(1)?.as_str() {
        "scim" => ConnectorKind::Scim,
        "source" => ConnectorKind::Source,
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    let workspace: String = row.get(3)?;
    Ok(ScheduleRow {
        id: row.get(0)?,
        target: ConnectorTarget {
            kind,
            tenant: row.get(2)?,
            workspace: (!workspace.is_empty()).then_some(workspace),
            resource_id: row.get(4)?,
        },
        target_sha256: row.get(5)?,
        config_file: PathBuf::from(row.get::<_, String>(6)?),
        config_sha256: row.get(7)?,
        generation: row.get(8)?,
        enabled: row.get(9)?,
        interval_seconds: row.get(10)?,
        retry_seconds: row.get(11)?,
        freshness_seconds: row.get(12)?,
        next_due_at: row.get(13)?,
        active_run: row.get(14)?,
        last_run: row.get(15)?,
        last_success_at: row.get(16)?,
        last_authority_marker: row.get(17)?,
        disabled_reason: row.get(18)?,
    })
}
fn load(db: &Connection, id: &str) -> Result<Option<ScheduleRow>, AuthError> {
    Ok(db
        .query_row(
            &format!("SELECT {ROW_FIELDS} FROM enterprise_connector_schedules WHERE id=?1"),
            [id],
            row,
        )
        .optional()?)
}
fn read_run(db: &Connection, id: &str) -> Result<Option<RunStatus>, AuthError> {
    Ok(db.query_row(
        "SELECT id,config_generation,started_at,finished_at,outcome,reason,observed_at,valid_until,policy_revision FROM enterprise_connector_runs WHERE id=?1",
        [id],|row|Ok(RunStatus{id:row.get(0)?,config_generation:row.get(1)?,started_at:row.get(2)?,finished_at:row.get(3)?,
            outcome:row.get(4)?,reason:row.get(5)?,observed_at:row.get(6)?,valid_until:row.get(7)?,policy_revision:row.get(8)?})).optional()?)
}
fn status(db: &Connection, schedule: ScheduleRow, now: u64) -> Result<ScheduleStatus, AuthError> {
    let authority = authority(db, &schedule.target, now)?;
    let last_run = schedule
        .last_run
        .as_deref()
        .map(|id| read_run(db, id)?.ok_or(AuthError::Storage))
        .transpose()?;
    Ok(ScheduleStatus {
        id: schedule.id,
        target: schedule.target,
        config_sha256: schedule.config_sha256,
        generation: schedule.generation,
        enabled: schedule.enabled,
        interval_seconds: schedule.interval_seconds,
        retry_seconds: schedule.retry_seconds,
        freshness_seconds: schedule.freshness_seconds,
        next_due_at: schedule.enabled.then_some(schedule.next_due_at),
        disabled_reason: schedule.disabled_reason,
        last_run,
        last_success_at: schedule.last_success_at,
        authority,
    })
}

pub struct ScheduleStore {
    db: Connection,
}
impl ScheduleStore {
    pub fn open(path: &Path) -> Result<Self, AuthError> {
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;")?;
        Ok(Self { db })
    }
    pub fn configure(&mut self, request: ScheduleConfig) -> Result<ScheduleStatus, AuthError> {
        if !valid_id(&request.id)
            || !(1..=1800).contains(&request.interval_seconds)
            || !(1..=300).contains(&request.retry_seconds)
            || request.retry_seconds > request.interval_seconds
        {
            return Err(AuthError::Invalid);
        }
        let (config, config_sha256) = load_file(request.kind, &request.config_file)?;
        let target = config.target();
        let freshness = config.freshness();
        if !target.valid() || freshness <= request.interval_seconds {
            return Err(AuthError::Invalid);
        }
        config.validate()?;
        let target_sha256 = target.digest()?;
        let config_file = request.config_file.to_str().ok_or(AuthError::Invalid)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now_seconds()?;
        let tenant: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM enterprise_tenants WHERE tenant=?1)",
            [&target.tenant],
            |row| row.get(0),
        )?;
        if !tenant {
            return Err(AuthError::Denied);
        }
        if target.kind == ConnectorKind::Scim {
            let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM enterprise_directories WHERE tenant=?1 AND directory_id=?2)",
                params![target.tenant,target.resource_id],|row|row.get(0))?;
            if !exists {
                return Err(AuthError::Denied);
            }
        }
        let old = load(&tx, &request.id)?;
        if let Some(existing) = &old {
            if existing.target != target || existing.target_sha256 != target_sha256 {
                return Err(AuthError::Denied);
            }
            if existing.config_file == request.config_file
                && existing.config_sha256 == config_sha256
                && existing.enabled == request.enabled
                && existing.interval_seconds == request.interval_seconds
                && existing.retry_seconds == request.retry_seconds
                && existing.freshness_seconds == freshness
            {
                let result = status(&tx, load(&tx, &request.id)?.ok_or(AuthError::Storage)?, now)?;
                tx.commit()?;
                return Ok(result);
            }
            if tx.execute(
                "UPDATE enterprise_connector_schedules SET config_file=?1,config_sha256=?2,generation=generation+1,
                 enabled=?3,interval_seconds=?4,retry_seconds=?5,freshness_seconds=?6,next_due_at=?7,disabled_reason=?8
                 WHERE id=?9",
                params![config_file,config_sha256,request.enabled,request.interval_seconds,request.retry_seconds,
                    freshness,if request.enabled{now}else{0},(!request.enabled).then_some("operator_disabled"),request.id])?!=1{
                return Err(AuthError::Storage)
            }
        } else {
            let count: u64 = tx.query_row(
                "SELECT count(*) FROM enterprise_connector_schedules",
                [],
                |row| row.get(0),
            )?;
            if count >= MAX_SCHEDULES {
                return Err(AuthError::Invalid);
            }
            let duplicate:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM enterprise_connector_schedules WHERE target_sha256=?1)",
                [&target_sha256],|row|row.get(0))?;
            if duplicate {
                return Err(AuthError::Denied);
            }
            tx.execute(
                "INSERT INTO enterprise_connector_schedules VALUES(?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?10,?11,?12,?13,NULL,NULL,NULL,0,?14)",
                params![request.id,target.kind.value(),target.tenant,target.workspace_value(),target.resource_id,target_sha256,
                    config_file,config_sha256,request.enabled,request.interval_seconds,request.retry_seconds,freshness,
                    if request.enabled{now}else{0},(!request.enabled).then_some("operator_disabled")])?;
        }
        let result = status(&tx, load(&tx, &request.id)?.ok_or(AuthError::Storage)?, now)?;
        tx.commit()?;
        Ok(result)
    }

    pub fn disable(&mut self, id: &str) -> Result<ScheduleStatus, AuthError> {
        if !valid_id(id) {
            return Err(AuthError::Invalid);
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let old = load(&tx, id)?.ok_or(AuthError::Denied)?;
        if old.enabled {
            tx.execute("UPDATE enterprise_connector_schedules SET enabled=0,generation=generation+1,next_due_at=0,disabled_reason='operator_disabled' WHERE id=?1",[id])?;
        }
        let result = status(
            &tx,
            load(&tx, id)?.ok_or(AuthError::Storage)?,
            now_seconds()?,
        )?;
        tx.commit()?;
        Ok(result)
    }

    pub fn page(&self, after: Option<&str>, limit: u32) -> Result<SchedulePage, AuthError> {
        if !(1..=100).contains(&limit) || after.is_some_and(|value| !valid_id(value)) {
            return Err(AuthError::Invalid);
        }
        let tx = self.db.unchecked_transaction()?;
        let mut rows = {
            let mut statement=tx.prepare(&format!("SELECT {ROW_FIELDS} FROM enterprise_connector_schedules WHERE id>?1 ORDER BY id LIMIT ?2"))?;
            let queried = statement.query_map(params![after.unwrap_or(""), limit + 1], row)?;
            queried.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let next_after = if rows.len() > limit as usize {
            rows.pop();
            rows.last().map(|last| last.id.clone())
        } else {
            None
        };
        let now = now_seconds()?;
        let schedules = rows
            .into_iter()
            .map(|item| status(&tx, item, now))
            .collect::<Result<Vec<_>, _>>()?;
        tx.commit()?;
        Ok(SchedulePage {
            schedules,
            next_after,
        })
    }
    pub fn runs(
        &self,
        id: &str,
        after: Option<&RunCursor>,
        limit: u32,
    ) -> Result<RunPage, AuthError> {
        if !valid_id(id)
            || !(1..=100).contains(&limit)
            || after.is_some_and(|cursor| {
                cursor.started_at == 0
                    || cursor.started_at > i64::MAX as u64
                    || !valid_id(&cursor.id)
            })
        {
            return Err(AuthError::Invalid);
        }
        let tx = self.db.unchecked_transaction()?;
        if load(&tx, id)?.is_none() {
            return Err(AuthError::Denied);
        }
        let mut ids = {
            let mut statement = tx.prepare(
                "SELECT id FROM enterprise_connector_runs WHERE schedule_id=?1
                AND (started_at>?2 OR (started_at=?2 AND id>?3)) ORDER BY started_at,id LIMIT ?4",
            )?;
            let rows = statement.query_map(
                params![
                    id,
                    after.map_or(0, |cursor| cursor.started_at),
                    after.map_or("", |cursor| cursor.id.as_str()),
                    limit + 1
                ],
                |row| row.get::<_, String>(0),
            )?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let has_next = ids.len() > limit as usize;
        if has_next {
            ids.pop();
        }
        let runs = ids
            .into_iter()
            .map(|id| read_run(&tx, &id)?.ok_or(AuthError::Storage))
            .collect::<Result<Vec<_>, _>>()?;
        let next_after = if has_next {
            runs.last().map(|run| RunCursor {
                started_at: run.started_at,
                id: run.id.clone(),
            })
        } else {
            None
        };
        tx.commit()?;
        Ok(RunPage { runs, next_after })
    }
    fn has_work(&self) -> Result<bool, AuthError> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM enterprise_connector_schedules WHERE enabled=1 AND next_due_at<=?1)
                 OR EXISTS(SELECT 1 FROM enterprise_connector_runs WHERE finished_at IS NULL)",
            [now_seconds()?],|row|row.get(0))?)
    }

    pub(crate) fn source_summary(
        &self,
        tenant: &str,
        workspace: &str,
        source_id: &str,
    ) -> Result<Option<RefreshSummary>, AuthError> {
        let row = self
            .db
            .query_row(
                &format!(
                    "SELECT {ROW_FIELDS} FROM enterprise_connector_schedules
            WHERE kind='source' AND tenant=?1 AND workspace=?2 AND resource_id=?3"
                ),
                params![tenant, workspace, source_id],
                row,
            )
            .optional()?;
        row.map(|schedule| status(&self.db, schedule, now_seconds()?).map(Into::into))
            .transpose()
    }

    pub(crate) fn directory_summaries(
        &self,
        tenant: &str,
        workspace: &str,
        actor: &str,
    ) -> Result<Vec<RefreshSummary>, AuthError> {
        let now = now_seconds()?;
        let query=format!("SELECT {ROW_FIELDS} FROM enterprise_connector_schedules s WHERE s.kind='scim' AND s.tenant=?1
          AND EXISTS(SELECT 1 FROM enterprise_directories d
             JOIN enterprise_directory_memberships m ON d.tenant=m.tenant AND d.directory_id=m.directory_id
             JOIN enterprise_directory_role_mappings p ON m.tenant=p.tenant AND m.directory_id=p.directory_id AND m.group_sha256=p.group_sha256
             WHERE d.tenant=s.tenant AND d.directory_id=s.resource_id AND d.enabled=1 AND d.valid_until>?4
               AND m.actor=?2 AND p.workspace=?3) ORDER BY id LIMIT 256");
        let mut statement = self.db.prepare(&query)?;
        let rows = statement
            .query_map(params![tenant, actor, workspace, now], row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows.into_iter()
            .map(|schedule| status(&self.db, schedule, now).map(Into::into))
            .collect()
    }

    /// Called only while holding the host connector lock. Any unfinished
    /// claim is therefore from an interrupted previous scheduler invocation.
    fn recover(&mut self) -> Result<(), AuthError> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now_seconds()?;
        let runs = {
            let mut statement=tx.prepare("SELECT id,schedule_id,config_generation FROM enterprise_connector_runs WHERE finished_at IS NULL")?;
            let queried = statement.query_map([], |row| {
                Ok(ScheduleFence {
                    run_id: row.get(0)?,
                    schedule_id: row.get(1)?,
                    generation: row.get(2)?,
                })
            })?;
            queried.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for fence in runs {
            finish_failure(&tx, &fence, "interrupted", "service_interrupted", now)?;
        }
        tx.commit()?;
        Ok(())
    }

    fn claim(&mut self) -> Result<Option<Claim>, AuthError> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now_seconds()?;
        for _ in 0..MAX_SCHEDULES {
            let due=tx.query_row(&format!("SELECT {ROW_FIELDS} FROM enterprise_connector_schedules
                WHERE enabled=1 AND active_run IS NULL AND next_due_at<=?1 ORDER BY next_due_at,id LIMIT 1"),[now],row).optional()?;
            let Some(schedule) = due else {
                tx.commit()?;
                return Ok(None);
            };
            // A completed manual sync of this same target is already a
            // verified observation. Avoid an immediate redundant refresh.
            if let Some(current) = authority(&tx, &schedule.target, now)? {
                let due = current
                    .observed_at
                    .saturating_add(schedule.interval_seconds);
                if current.marker > schedule.last_authority_marker
                    && current.valid_until > now
                    && due > now
                {
                    tx.execute("UPDATE enterprise_connector_schedules SET next_due_at=?1,last_authority_marker=?2 WHERE id=?3",
                        params![due,current.marker,schedule.id])?;
                    continue;
                }
            }
            let mut random = [0u8; 32];
            getrandom::fill(&mut random).map_err(|_| AuthError::Storage)?;
            let fence = ScheduleFence {
                schedule_id: schedule.id.clone(),
                generation: schedule.generation,
                run_id: format!("{:x}", Sha256::digest(random)),
            };
            tx.execute("INSERT INTO enterprise_connector_runs VALUES(?1,?2,?3,?4,NULL,NULL,NULL,NULL,NULL,NULL)",
                params![fence.run_id,fence.schedule_id,fence.generation,now])?;
            tx.execute(
                "UPDATE enterprise_connector_schedules SET active_run=?1,last_run=?1 WHERE id=?2",
                params![fence.run_id, schedule.id],
            )?;
            tx.commit()?;
            return Ok(Some(Claim { schedule, fence }));
        }
        tx.commit()?;
        Ok(None)
    }

    fn fail(&mut self, fence: &ScheduleFence, reason: &'static str) -> Result<(), AuthError> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        finish_failure(&tx, fence, "failed", reason, now_seconds()?)?;
        tx.commit()?;
        Ok(())
    }
}

struct Claim {
    schedule: ScheduleRow,
    fence: ScheduleFence,
}
pub(crate) struct ScheduleFence {
    schedule_id: String,
    run_id: String,
    generation: u64,
}
impl ScheduleFence {
    pub(crate) fn check(&self, db: &Connection) -> Result<(), AuthError> {
        let current:bool=db.query_row(
            "SELECT EXISTS(SELECT 1 FROM enterprise_connector_schedules s JOIN enterprise_connector_runs r ON r.id=s.active_run
             WHERE s.id=?1 AND s.generation=?2 AND s.enabled=1 AND r.id=?3 AND r.schedule_id=s.id AND r.config_generation=s.generation
               AND r.finished_at IS NULL)",
            params![self.schedule_id,self.generation,self.run_id],|row|row.get(0))?;
        if !current {
            return Err(AuthError::Stale);
        }
        Ok(())
    }

    /// Executed within the same immediate transaction as directory/source
    /// policy publication. Recovery never retries a successfully committed run.
    pub(crate) fn succeed(
        &self,
        db: &Connection,
        observed_at: u64,
        valid_until: u64,
        policy_revision: u64,
        marker: u64,
    ) -> Result<(), AuthError> {
        self.check(db)?;
        let now = now_seconds()?;
        if observed_at > now || valid_until <= now || marker == 0 {
            return Err(AuthError::Stale);
        }
        let schedule = load(db, &self.schedule_id)?.ok_or(AuthError::Storage)?;
        let due = observed_at
            .saturating_add(schedule.interval_seconds)
            .max(now.saturating_add(1));
        if db.execute(
            "UPDATE enterprise_connector_runs SET finished_at=?1,outcome='succeeded',observed_at=?2,valid_until=?3,policy_revision=?4
             WHERE id=?5 AND finished_at IS NULL",params![now,observed_at,valid_until,policy_revision,self.run_id])?!=1{
            return Err(AuthError::Storage)
        }
        if db.execute("UPDATE enterprise_connector_schedules SET active_run=NULL,next_due_at=?1,last_success_at=?2,last_authority_marker=?3
                       WHERE id=?4 AND active_run=?5",params![due,now,marker,self.schedule_id,self.run_id])?!=1{
            return Err(AuthError::Storage)
        }
        Ok(())
    }
}

fn finish_failure(
    db: &Connection,
    fence: &ScheduleFence,
    outcome: &str,
    reason: &str,
    now: u64,
) -> Result<(), AuthError> {
    let schedule = load(db, &fence.schedule_id)?.ok_or(AuthError::Storage)?;
    if schedule.active_run.as_deref() != Some(fence.run_id.as_str()) {
        // A successful observation committed the run before its caller exited.
        return Ok(());
    }
    let same = schedule.enabled && schedule.generation == fence.generation;
    let (outcome, reason) = if same {
        (outcome, reason)
    } else {
        ("superseded", "schedule_changed")
    };
    if db.execute("UPDATE enterprise_connector_runs SET finished_at=MAX(started_at,?1),outcome=?2,reason=?3 WHERE id=?4 AND finished_at IS NULL",
        params![now,outcome,reason,fence.run_id])?!=1{return Err(AuthError::Storage)}
    let due = if same {
        now.saturating_add(schedule.retry_seconds)
    } else {
        schedule.next_due_at
    };
    db.execute("UPDATE enterprise_connector_schedules SET active_run=NULL,next_due_at=?1 WHERE id=?2 AND active_run=?3",
        params![due,fence.schedule_id,fence.run_id])?;
    Ok(())
}

/// A local emergency revoke disables automatic refresh of that target. The
/// same policy transaction fences an in-flight schedule until an operator
/// explicitly re-enables it.
pub(crate) fn suspend_source(
    db: &Connection,
    tenant: &str,
    workspace: &str,
    id: &str,
) -> Result<(), AuthError> {
    db.execute("UPDATE enterprise_connector_schedules SET enabled=0,generation=generation+1,next_due_at=0,disabled_reason='local_source_revoked'
        WHERE kind='source' AND tenant=?1 AND workspace=?2 AND resource_id=?3 AND enabled=1",params![tenant,workspace,id])?;
    Ok(())
}
pub(crate) fn suspend_directory(db: &Connection, tenant: &str, id: &str) -> Result<(), AuthError> {
    db.execute("UPDATE enterprise_connector_schedules SET enabled=0,generation=generation+1,next_due_at=0,disabled_reason='local_directory_disabled'
        WHERE kind='scim' AND tenant=?1 AND resource_id=?2 AND enabled=1",params![tenant,id])?;
    Ok(())
}

async fn execute_claim(
    root: &Path,
    db: &Path,
    claim: &Claim,
) -> std::result::Result<(), &'static str> {
    let (config, digest) = load_file(claim.schedule.target.kind, &claim.schedule.config_file)
        .map_err(|_| "configuration_unavailable")?;
    if digest != claim.schedule.config_sha256 || config.target() != claim.schedule.target {
        return Err("configuration_changed");
    }
    let mut policy = PolicyStore::open(db).map_err(|_| "storage_unavailable")?;
    // Check the claim immediately before any network request, and again in
    // the connector's authority transaction before publication.
    let schedule = ScheduleStore::open(db).map_err(|_| "storage_unavailable")?;
    claim
        .fence
        .check(&schedule.db)
        .map_err(|_| "schedule_changed")?;
    match config {
        ConfiguredConnector::Scim(config) => {
            scim_directory::synchronize_guarded(&mut policy, config, Some(&claim.fence))
                .await
                .map(|_| ())
                .map_err(scim_directory::ScimError::schedule_reason)
        }
        ConfiguredConnector::Source(config) => {
            source_connector::synchronize_guarded(root, &mut policy, config, Some(&claim.fence))
                .await
                .map(|_| ())
                .map_err(source_connector::SourceConnectorError::schedule_reason)
        }
    }
}

async fn run_once(root: &Path, db: &Path) -> Result<(), AuthError> {
    let mut schedules = ScheduleStore::open(db)?;
    if !schedules.has_work()? {
        return Ok(());
    }
    let Some(_lock) = SyncLock::try_acquire(root)? else {
        return Ok(());
    };
    schedules.recover()?;
    if let Some(claim) = schedules.claim()? {
        if let Err(reason) = execute_claim(root, db, &claim).await {
            schedules.fail(&claim.fence, reason)?;
        }
    }
    Ok(())
}

/// A sequential poller schedules one isolated blocking executor at a time,
/// keeping local file hashing and SQLite operations off HTTP service threads.
pub async fn run_scheduler(root: PathBuf, db: PathBuf) {
    loop {
        let root = root.clone();
        let db = db.clone();
        let _ = tokio::task::spawn_blocking(move || {
            tokio::runtime::Handle::current().block_on(run_once(&root, &db))
        })
        .await;
        tokio::time::sleep(Duration::from_secs(TICK_SECONDS)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, ScheduleStore) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("policy.sqlite");
        let mut policy = PolicyStore::open(&path).unwrap();
        policy
            .set_account("tenant", "https://identity.example.invalid", "actor", true)
            .unwrap();
        let store = ScheduleStore::open(&path).unwrap();
        let target = ConnectorTarget {
            kind: ConnectorKind::Source,
            tenant: "tenant".into(),
            workspace: Some("work".into()),
            resource_id: "source".into(),
        };
        store.db.execute(
            "INSERT INTO enterprise_connector_schedules VALUES('scheduled','source','tenant','work','source',?1,
             '/protected/config.json','fixture',1,1,5,1,13,?2,NULL,NULL,NULL,0,NULL)",
            params![target.digest().unwrap(), now_seconds().unwrap()],
        ).unwrap();
        (dir, store)
    }

    #[test]
    fn generation_change_fences_inflight_publication() {
        let (_dir, mut store) = fixture();
        let claim = store.claim().unwrap().unwrap();
        claim.fence.check(&store.db).unwrap();
        let disabled = store.disable("scheduled").unwrap();
        assert_eq!(disabled.generation, claim.fence.generation + 1);
        assert!(matches!(
            claim.fence.check(&store.db),
            Err(AuthError::Stale)
        ));
        store.recover().unwrap();
        let finished = store.page(None, 10).unwrap().schedules.pop().unwrap();
        let run = finished.last_run.unwrap();
        assert_eq!(run.outcome.as_deref(), Some("superseded"));
        assert_eq!(run.reason.as_deref(), Some("schedule_changed"));
        assert!(run.observed_at.is_none() && finished.last_success_at.is_none());
        assert!(store.claim().unwrap().is_none());
    }

    #[test]
    fn schedule_success_and_policy_publication_share_transaction_boundary() {
        let (_dir, mut store) = fixture();
        let claim = store.claim().unwrap().unwrap();
        let now = now_seconds().unwrap();
        {
            let tx = store.db.transaction().unwrap();
            claim.fence.succeed(&tx, now, now + 13, 2, 2).unwrap();
            tx.rollback().unwrap();
        }
        claim.fence.check(&store.db).unwrap();
        let unfinished = read_run(&store.db, &claim.fence.run_id).unwrap().unwrap();
        assert!(unfinished.outcome.is_none());
        {
            let tx = store.db.transaction().unwrap();
            claim.fence.succeed(&tx, now, now + 13, 2, 2).unwrap();
            tx.commit().unwrap();
        }
        store.recover().unwrap();
        let committed = store.page(None, 10).unwrap().schedules.pop().unwrap();
        let run = committed.last_run.unwrap();
        assert_eq!(run.outcome.as_deref(), Some("succeeded"));
        assert_eq!(run.policy_revision, Some(2));
        assert_eq!(run.valid_until, Some(now + 13));
        assert!(committed.last_success_at.is_some());
        assert!(matches!(
            claim.fence.check(&store.db),
            Err(AuthError::Stale)
        ));
        assert_eq!(store.runs("scheduled", None, 10).unwrap().runs.len(), 1);
    }
}
