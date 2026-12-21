//! Durable signing-key leases. Removed or expired identities cannot be
//! revived by reusing a key ID, restoring a key, or restarting the gateway.
use crate::auth::{now_seconds, AuthError, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    time::Duration,
};

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS enterprise_identity_key_leases(
 lease_id TEXT PRIMARY KEY, trust_sha256 TEXT NOT NULL, key_sha256 TEXT NOT NULL,
 active INTEGER NOT NULL CHECK(active IN (0,1)),
 valid_until INTEGER NOT NULL CHECK(valid_until>0),
 tokens_after INTEGER NOT NULL CHECK(tokens_after>=0)
);
CREATE UNIQUE INDEX IF NOT EXISTS enterprise_identity_active_key
 ON enterprise_identity_key_leases(trust_sha256,key_sha256) WHERE active=1;
CREATE INDEX IF NOT EXISTS enterprise_identity_key_history ON enterprise_identity_key_leases(trust_sha256,key_sha256);
CREATE TRIGGER IF NOT EXISTS enterprise_identity_key_no_delete BEFORE DELETE ON enterprise_identity_key_leases
 BEGIN SELECT RAISE(ABORT,'identity_key_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_identity_key_no_replace BEFORE INSERT ON enterprise_identity_key_leases
 WHEN EXISTS(SELECT 1 FROM enterprise_identity_key_leases WHERE lease_id=NEW.lease_id)
 BEGIN SELECT RAISE(ABORT,'identity_key_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_identity_key_no_revival BEFORE UPDATE ON enterprise_identity_key_leases
 WHEN NEW.lease_id<>OLD.lease_id OR NEW.trust_sha256<>OLD.trust_sha256 OR NEW.key_sha256<>OLD.key_sha256 OR NEW.tokens_after<>OLD.tokens_after
 OR (OLD.active=0 AND (NEW.active<>0 OR NEW.valid_until<>OLD.valid_until))
 BEGIN SELECT RAISE(ABORT,'identity_key_history'); END;
CREATE TABLE IF NOT EXISTS enterprise_identity_key_observations(
 generation INTEGER PRIMARY KEY CHECK(generation>0), trust_sha256 TEXT NOT NULL,
 keyset_sha256 TEXT NOT NULL, dynamic INTEGER NOT NULL CHECK(dynamic IN (0,1)),
 observed_at INTEGER NOT NULL CHECK(observed_at>0),
 valid_until INTEGER NOT NULL CHECK(valid_until>observed_at),
 keys INTEGER NOT NULL CHECK(keys>=0), added INTEGER NOT NULL CHECK(added>=0),
 retained INTEGER NOT NULL CHECK(retained>=0), removed INTEGER NOT NULL CHECK(removed>=0)
);
CREATE TRIGGER IF NOT EXISTS enterprise_identity_observation_no_update BEFORE UPDATE ON enterprise_identity_key_observations
 BEGIN SELECT RAISE(ABORT,'identity_key_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_identity_observation_no_delete BEFORE DELETE ON enterprise_identity_key_observations
 BEGIN SELECT RAISE(ABORT,'identity_key_history'); END;
CREATE TRIGGER IF NOT EXISTS enterprise_identity_observation_no_replace BEFORE INSERT ON enterprise_identity_key_observations
 WHEN EXISTS(SELECT 1 FROM enterprise_identity_key_observations WHERE generation=NEW.generation)
 BEGIN SELECT RAISE(ABORT,'identity_key_history'); END;
";

#[derive(Debug, Serialize)]
pub struct IdentityKeysStatus {
    pub generation: u64,
    pub trust_sha256: String,
    pub keyset_sha256: String,
    pub dynamic: bool,
    pub observed_at: u64,
    pub valid_until: u64,
    pub keys: u64,
    pub added: u64,
    pub retained: u64,
    pub removed: u64,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LeaseBinding {
    pub id: String,
    pub tokens_after: u64,
}

pub(crate) fn lease_live(db: &Connection, lease: &str, now_seconds: u64) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM enterprise_identity_key_leases
         WHERE lease_id=?1 AND active=1 AND valid_until>?2)",
        params![lease, now_seconds],
        |row| row.get(0),
    )
}

pub struct IdentityKeyStore {
    db: Connection,
}
impl IdentityKeyStore {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.pragma_update(None, "synchronous", "FULL")?;
        db.execute_batch(SCHEMA)?;
        Ok(Self { db })
    }

    pub fn status(&self) -> Result<Option<IdentityKeysStatus>> {
        let now = now_seconds()?;
        Ok(self.db.query_row(
            "SELECT generation,trust_sha256,keyset_sha256,dynamic,observed_at,valid_until,keys,added,retained,removed
             FROM enterprise_identity_key_observations ORDER BY generation DESC LIMIT 1",
            [], |row| {
                let valid_until: u64 = row.get(5)?;
                let keys: u64 = row.get(6)?;
                Ok(IdentityKeysStatus {
                    generation:row.get(0)?,trust_sha256:row.get(1)?,keyset_sha256:row.get(2)?,
                    dynamic:row.get(3)?,observed_at:row.get(4)?,valid_until,keys,
                    added:row.get(7)?,retained:row.get(8)?,removed:row.get(9)?,
                    active:valid_until>now && keys>0,
                })
            },
        ).optional()?)
    }

    /// Install a previously validated *complete* keyset in one transaction.
    /// Every retained mathematical key must have the same trust namespace,
    /// fingerprint and unexpired continuous lease. Gaps and removals create
    /// new lease IDs even if the same key is subsequently observed.
    pub(crate) fn install(
        &mut self,
        trust: &str,
        keys: &BTreeSet<String>,
        observed_at: u64,
        valid_until: u64,
        dynamic: bool,
    ) -> Result<BTreeMap<String, LeaseBinding>> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = now_seconds()?;
        if observed_at == 0
            || observed_at > now
            || valid_until <= now
            || valid_until > i64::MAX as u64
        {
            return Err(AuthError::Stale);
        }
        let previous: Option<(u64, u64)> = tx.query_row(
            "SELECT generation,observed_at FROM enterprise_identity_key_observations ORDER BY generation DESC LIMIT 1",
            [], |row| Ok((row.get(0)?,row.get(1)?)),
        ).optional()?;
        if previous.is_some_and(|(_, prior)| observed_at < prior) {
            return Err(AuthError::Stale);
        }
        let generation = previous
            .map_or(0, |(generation, _)| generation)
            .checked_add(1)
            .ok_or(AuthError::Storage)?;
        let old = {
            let mut stmt=tx.prepare("SELECT lease_id,trust_sha256,key_sha256,valid_until,tokens_after FROM enterprise_identity_key_leases WHERE active=1")?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, u64>(3)?,
                    row.get::<_, u64>(4)?,
                ))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut leases = BTreeMap::new();
        let mut removed = 0usize;
        for (lease, namespace, fingerprint, deadline, tokens_after) in old {
            if namespace == trust && deadline > now && keys.contains(&fingerprint) {
                if tx.execute("UPDATE enterprise_identity_key_leases SET valid_until=?1 WHERE lease_id=?2 AND active=1",
                    params![valid_until,lease])?!=1 || leases.insert(fingerprint,LeaseBinding{id:lease,tokens_after}).is_some() {
                    return Err(AuthError::Storage);
                }
            } else {
                if tx.execute("UPDATE enterprise_identity_key_leases SET active=0 WHERE lease_id=?1 AND active=1",[lease])?!=1 {
                    return Err(AuthError::Storage);
                }
                removed += 1;
            }
        }
        let retained = leases.len();
        for fingerprint in keys {
            if leases.contains_key(fingerprint) {
                continue;
            }
            let mut random = [0u8; 32];
            getrandom::fill(&mut random).map_err(|_| AuthError::Storage)?;
            let lease = format!("{:x}", Sha256::digest(random));
            let previously_observed:bool=tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM enterprise_identity_key_leases WHERE trust_sha256=?1 AND key_sha256=?2)",
                params![trust,fingerprint],|row|row.get(0))?;
            // A restored mathematical key establishes a new issuance era.
            // Signed access tokens predating the restored lease stay denied.
            let tokens_after = if previously_observed { now } else { 0 };
            tx.execute(
                "INSERT INTO enterprise_identity_key_leases VALUES(?1,?2,?3,1,?4,?5)",
                params![lease, trust, fingerprint, valid_until, tokens_after],
            )?;
            leases.insert(
                fingerprint.clone(),
                LeaseBinding {
                    id: lease,
                    tokens_after,
                },
            );
        }
        let mut digest = Sha256::new();
        digest.update(b"enterprise-keyset-v1");
        for fingerprint in keys {
            digest.update(fingerprint.as_bytes());
        }
        let keyset_sha256 = format!("{:x}", digest.finalize());
        tx.execute(
            "INSERT INTO enterprise_identity_key_observations VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![generation,trust,keyset_sha256,dynamic,observed_at,valid_until,keys.len(),keys.len()-retained,retained,removed],
        )?;
        if valid_until <= now_seconds()? {
            return Err(AuthError::Stale);
        }
        tx.commit()?;
        Ok(leases)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn continuous_leases_survive_renewal_and_removed_keys_get_new_leases() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("keys.sqlite");
        let mut store = IdentityKeyStore::open(&path).unwrap();
        let now = now_seconds().unwrap();
        let a = "a".repeat(64);
        let b = "b".repeat(64);
        let c = "c".repeat(64);
        let first = store
            .install(
                "trust",
                &BTreeSet::from([a.clone(), b.clone()]),
                now,
                now + 60,
                true,
            )
            .unwrap();
        let next = store
            .install(
                "trust",
                &BTreeSet::from([a.clone(), c.clone()]),
                now,
                now + 70,
                true,
            )
            .unwrap();
        assert_eq!(first[&a], next[&a]);
        assert!(!lease_live(&store.db, &first[&b].id, now).unwrap());
        drop(store);
        let mut store = IdentityKeyStore::open(&path).unwrap();
        let restored = store
            .install(
                "trust",
                &BTreeSet::from([a.clone(), b.clone()]),
                now,
                now + 80,
                true,
            )
            .unwrap();
        assert_eq!(first[&a], restored[&a]);
        assert_ne!(first[&b], restored[&b]);
        assert!(restored[&b].tokens_after >= now);
        assert!(!lease_live(&store.db, &first[&b].id, now).unwrap());
        assert!(!lease_live(&store.db, &next[&c].id, now).unwrap());
        assert!(lease_live(&store.db, &restored[&b].id, now).unwrap());

        // A storage failure after lease changes rolls the entire update
        // back, including removal and the observation's audit entry.
        store.db.execute_batch("CREATE TRIGGER reject_key_observation BEFORE INSERT ON enterprise_identity_key_observations
             BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
        assert!(store
            .install("trust", &BTreeSet::from([c.clone()]), now, now + 90, true)
            .is_err());
        assert!(lease_live(&store.db, &restored[&a].id, now).unwrap());
        assert!(lease_live(&store.db, &restored[&b].id, now).unwrap());
        assert_eq!(store.status().unwrap().unwrap().generation, 3);
    }
}
