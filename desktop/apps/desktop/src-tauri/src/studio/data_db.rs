//! Table-level grants. Only the fixed loopback connector receives a password.
//! The offline worker sees private, short-lived Parquet files and public labels.
use super::{check, key, token, tree, worker, Connection, Reply, Result, DISK, EXPIRED, INVALID};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{ffi::c_void, path::Path, ptr, sync::atomic::AtomicBool};

const CREDENTIALS: &str = "data_credentials";
const KEYCHAIN: &str = "data_keychain";
const SERVICE: &[u8] = b"ai.souldex.local.analytics";

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    fn SecKeychainAddGenericPassword(
        keychain: *const c_void,
        service_len: u32,
        service: *const u8,
        account_len: u32,
        account: *const u8,
        data_len: u32,
        data: *const u8,
        item: *mut *mut c_void,
    ) -> i32;
    fn SecKeychainFindGenericPassword(
        keychain: *const c_void,
        service_len: u32,
        service: *const u8,
        account_len: u32,
        account: *const u8,
        data_len: *mut u32,
        data: *mut *mut c_void,
        item: *mut *mut c_void,
    ) -> i32;
    fn SecKeychainItemFreeContent(attrs: *const c_void, data: *mut c_void) -> i32;
    fn SecKeychainItemDelete(item: *const c_void) -> i32;
}
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(item: *const c_void);
}

fn store(account: &str, cfg: &Value) -> Result<()> {
    let raw = serde_json::to_vec(cfg).map_err(|_| CREDENTIALS)?;
    // SAFETY: all byte pointers are valid for the indicated lengths. We
    // request no retained item. A duplicate key is an error, never updated.
    let rc = unsafe {
        SecKeychainAddGenericPassword(
            ptr::null(),
            SERVICE.len() as u32,
            SERVICE.as_ptr(),
            account.len() as u32,
            account.as_ptr(),
            raw.len() as u32,
            raw.as_ptr(),
            ptr::null_mut(),
        )
    };
    if rc != 0 {
        return Err(KEYCHAIN);
    }
    Ok(())
}

fn credential(account: &str, remove: bool) -> Reply {
    let (mut data, mut item) = (ptr::null_mut(), ptr::null_mut());
    let mut len = 0;
    // SAFETY: account and service are live byte strings. On success the OS
    // returns one retained item, plus one allocated buffer for reads only.
    unsafe {
        let rc = SecKeychainFindGenericPassword(
            ptr::null(),
            SERVICE.len() as u32,
            SERVICE.as_ptr(),
            account.len() as u32,
            account.as_ptr(),
            if remove { ptr::null_mut() } else { &mut len },
            if remove { ptr::null_mut() } else { &mut data },
            &mut item,
        );
        if rc == -25300 && remove {
            return Ok(Value::Null);
        }
        if rc != 0 || item.is_null() {
            return Err(KEYCHAIN);
        }
        let result = if remove {
            if SecKeychainItemDelete(item) == 0 {
                Ok(Value::Null)
            } else {
                Err(KEYCHAIN)
            }
        } else if data.is_null() || len == 0 || len > 16384 {
            Err(KEYCHAIN)
        } else {
            let raw = std::slice::from_raw_parts(data.cast::<u8>(), len as usize);
            serde_json::from_slice(raw).map_err(|_| KEYCHAIN)
        };
        if !data.is_null() {
            SecKeychainItemFreeContent(ptr::null(), data);
        }
        CFRelease(item);
        result
    }
}

fn config(q: &Value) -> Reply {
    let get = |k: &str| {
        q[k].as_str()
            .filter(|s| !s.is_empty() && s.len() <= 255 && !s.chars().any(char::is_control))
            .ok_or(CREDENTIALS)
    };
    let driver = get("driver")?;
    if !matches!(driver, "postgres" | "mysql") || q.get("host").is_some() {
        return Err(CREDENTIALS);
    }
    let port = q["port"]
        .as_u64()
        .filter(|p| *p > 0 && *p <= 65535)
        .ok_or(CREDENTIALS)?;
    let user = get("user")?;
    let database = get("database")?;
    if database.contains('=') || database.contains("://") {
        return Err(CREDENTIALS);
    }
    let table = get("table")?;
    let schema = if driver == "mysql" {
        database
    } else if q["schema"].is_null() || q["schema"] == "" {
        "public"
    } else {
        get("schema")?
    };
    let password = q["password"]
        .as_str()
        .filter(|p| p.len() <= 2048 && !p.contains('\0'))
        .ok_or(CREDENTIALS)?;
    Ok(
        json!({"driver":driver,"user":user,"port":port,"database":database,"table":table,
        "schema":schema,"password":password}),
    )
}

fn run(cfg: &Value, mut request: Value, scratch: &Path, cancelled: &AtomicBool) -> Reply {
    let port = cfg["port"]
        .as_u64()
        .filter(|p| *p > 0 && *p <= 65535)
        .ok_or(CREDENTIALS)? as u16;
    request["config"] = cfg.clone();
    let bytes = serde_json::to_vec(&request).map_err(|_| INVALID)?;
    check(cancelled)?;
    worker::run_connector(port, scratch, bytes, cancelled)
}

fn grant(id: &str, label: &str, signature: &str) -> Value {
    // Two grants with identical columns do not share plan history.
    let version = format!("{:x}", Sha256::digest(format!("{id}:{signature}")));
    json!({"id":id,"name":label,"version":version,"files":1,"bytes":0,"skipped":0,"live":true})
}

pub(super) fn connect(conn: &Connection, q: &Value, cancelled: &AtomicBool) -> Reply {
    let owner = key(&q["owner"])?;
    let cfg = config(q)?;
    let database = cfg["database"].as_str().ok_or(CREDENTIALS)?;
    let table = cfg["table"].as_str().ok_or(CREDENTIALS)?;
    let schema = cfg["schema"].as_str().ok_or(CREDENTIALS)?;
    let label = if cfg["driver"] == "postgres" {
        format!("PostgreSQL · {database}.{schema}.{table}")
    } else {
        format!("MySQL · {database}.{table}")
    };
    let scratch = tree::Scratch::new(Path::new("/private/tmp"))?;
    let result = run(&cfg, json!({"op":"probe"}), &scratch.0, cancelled)?;
    let signature = result["signature"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or(INVALID)?;
    let id = token();
    let account = format!("{owner}/{id}");
    check(cancelled)?;
    store(&account, &cfg)?;
    if let Err(error) = check(cancelled) {
        let _ = credential(&account, true);
        return Err(error);
    }
    if conn
        .execute(
            "INSERT INTO data_servers(token,owner,label,signature) VALUES(?1,?2,?3,?4)",
            params![id, owner, label, signature],
        )
        .is_err()
    {
        let _ = credential(&account, true);
        return Err(DISK);
    }
    Ok(Value::Array(vec![grant(&id, &label, signature)]))
}

pub(super) fn lookup(conn: &Connection, owner: &str, id: &str) -> Result<Option<Value>> {
    conn.query_row(
        "SELECT label,signature FROM data_servers WHERE owner=?1 AND token=?2",
        params![owner, id],
        |r| Ok(grant(id, &r.get::<_, String>(0)?, &r.get::<_, String>(1)?)),
    )
    .optional()
    .map_err(|_| DISK)
}

pub(super) fn revoke(conn: &Connection, owner: &str, id: Option<&str>) -> Result<()> {
    let mut stmt = conn
        .prepare("SELECT token FROM data_servers WHERE owner=?1 AND (?2 IS NULL OR token=?2)")
        .map_err(|_| DISK)?;
    let ids = stmt
        .query_map(params![owner, id], |r| r.get::<_, String>(0))
        .map_err(|_| DISK)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| DISK)?;
    for token in ids {
        credential(&format!("{owner}/{token}"), true)?;
        conn.execute(
            "DELETE FROM data_servers WHERE owner=?1 AND token=?2",
            params![owner, token],
        )
        .map_err(|_| DISK)?;
    }
    Ok(())
}

pub(super) fn prepare(
    conn: &Connection,
    q: &Value,
    ids: &[String],
    scratch: &Path,
    cancelled: &AtomicBool,
) -> Result<Vec<Value>> {
    let owner = key(&q["owner"])?;
    let mut result = Vec::new();
    for (i, id) in ids.iter().enumerate() {
        check(cancelled)?;
        let grant = lookup(conn, owner, id)?.ok_or(EXPIRED)?;
        let cfg = config(&credential(&format!("{owner}/{id}"), false)?)?;
        let index = q["dbIndices"][i].as_u64().ok_or(INVALID)?;
        let path = scratch.join(format!("{}.parquet", token()));
        let signature: String = conn
            .query_row(
                "SELECT signature FROM data_servers WHERE owner=?1 AND token=?2",
                params![owner, id],
                |r| r.get(0),
            )
            .map_err(|_| EXPIRED)?;
        let payload =
            json!({"index":index,"op":q["op"],"plan":q["plan"],"path":path,"signature":signature});
        let detail = run(&cfg, payload, scratch, cancelled)?;
        if detail["signature"] != signature {
            return Err("data_changed");
        }
        let meta = super::metadata(&path)?;
        if !meta.is_file() || meta.len() == 0 {
            return Err(INVALID);
        }
        let label = grant["name"].as_str().ok_or(INVALID)?;
        result.push(json!({"id":id,"live":true,"version":grant["version"],
                       "name":format!("{label}.parquet"),"path":path,"bytes":meta.len(),
                       "summary":detail["summary"], "liveRows":detail["liveRows"]}));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn connection_scope_is_explicit_and_loopback_only() {
        let mut q = json!({"driver":"postgres","port":5432,"database":"fixture",
                         "user":"analyst","password":"test","table":"sales"});
        assert_eq!(config(&q).unwrap()["schema"], "public");
        for (name, val) in [
            ("driver", json!("other")),
            ("port", json!(65536)),
            ("database", json!("host=other")),
            ("host", json!("other")),
        ] {
            let mut bad = q.clone();
            bad[name] = val;
            assert_eq!(config(&bad), Err(CREDENTIALS));
        }
        q["driver"] = json!("mysql");
        assert_eq!(config(&q).unwrap()["schema"], "fixture");
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(super::super::SCHEMA).unwrap();
        conn.execute(
            "INSERT INTO data_servers VALUES ('id','original','name','schema')",
            [],
        )
        .unwrap();
        let grant = lookup(&conn, "original", "id").unwrap().unwrap();
        assert!(grant["live"].as_bool().unwrap());
        assert!(grant.get("password").is_none());
        assert!(lookup(&conn, "copy", "id").unwrap().is_none());
        revoke(&conn, "copy", None).unwrap();
        assert_eq!(lookup(&conn, "original", "id").unwrap(), Some(grant));
    }

    #[test]
    #[ignore = "uses a disposable synthetic entry in the local macOS Keychain"]
    fn temporary_keychain_round_trip() {
        // No inspection of other entries. Failure to create our own fresh
        // item must never trigger deletion of an existing account.
        let account = format!("souldex-test-{}", token());
        let fixture = json!({"user":"synthetic","password":token()});
        store(&account, &fixture).expect("create synthetic Keychain entry");
        let read = credential(&account, false);
        credential(&account, true).expect("remove synthetic Keychain entry");
        assert!(read.is_ok_and(|value| value == fixture));
        assert!(credential(&account, false).is_err());
    }

    // qa/workbench/test_data_database.py starts disposable loopback instances
    // with fresh credentials. Skip the user's Keychain for ephemeral fixtures.
    #[test]
    #[ignore]
    fn loopback_fixtures() {
        let cancelled = AtomicBool::new(false);
        let scratch = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        for (driver, port) in [
            ("postgres", "SOULDEX_TEST_PG"),
            ("mysql", "SOULDEX_TEST_MYSQL"),
        ] {
            let q = json!({"driver":driver,"port":std::env::var(port).unwrap().parse::<u16>().unwrap(),
                "database":"fixture","user":"analyst","password":std::env::var("SOULDEX_TEST_PASS").unwrap(),"table":"sales"});
            let cfg = config(&q).unwrap();
            let probe = run(&cfg, json!({"op":"probe"}), &scratch.0, &cancelled).unwrap();
            let path = scratch.0.join(format!("{driver}.parquet"));
            let out = run(
                &cfg,
                json!({"op":"query","signature":probe["signature"],
                "plan":{"kind":"query","table":"t0","metrics":[{"op":"sum","column":"amount"}]},
                "index":0,"path":path}),
                &scratch.0,
                &cancelled,
            )
            .unwrap();
            assert!(path.is_file());
            assert_eq!(out["summary"]["rows"], json!([["0.30"]]));
        }
    }
}
