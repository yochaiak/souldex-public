use super::*;

fn files() -> Value {
    json!({"text":"","locale":"he","demo":false,"no_model":true,"input":{
        "target":"price.ts","source":"// שלום\r\nfoo\r\n","test_name":"price.test.ts","test":"check",
        "dependencies":[{"name":"z.ts","text":"z"},{"name":"a.ts","text":"a"}]
    }})
}

fn save(expected: &str, content: &Value) -> Value {
    json!({"op":"composer_save","expected":expected,"content":content})
}

fn token(reply: &Value) -> &str {
    reply["composer"]["token"].as_str().unwrap()
}

#[test]
fn lazy_private_and_exact_with_two_competing_editors() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let send = |q: &Value| composer(dir, "local", q);
    let info = json!({"op":"composer_info"});
    let empty = json!({"ok":true,"composer":{"token":"","saved_at":0}});
    assert_eq!(send(&info)?, empty);
    let s = Store::open(dir)?;
    assert!(!exists(&s.db, "composer_v1")?);
    let first = send(&save("", &files()))?;
    assert_eq!(first, send(&info)?);
    assert_eq!(first.as_object().unwrap().len(), 2);
    assert!(hex(token(&first), 24));
    assert!(first["composer"]["saved_at"].as_u64().unwrap() > 0);
    let read = json!({"op":"composer_read","token":token(&first)});
    let mut expected = first.clone();
    expected["composer_content"] = files();
    assert_eq!(send(&read)?, expected);
    assert!(s.all()?.is_empty());
    for table in ["inputs", "facts", "search"] {
        let count: i64 =
            s.db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))?;
        assert_eq!(count, 0);
    }
    let edit = save(token(&first), &files());
    std::thread::scope(|scope| {
        let a = scope.spawn(|| send(&edit));
        let b = scope.spawn(|| send(&edit));
        assert_ne!(a.join().unwrap().is_ok(), b.join().unwrap().is_ok());
    });
    let next = send(&info)?;
    assert_ne!(token(&first), token(&next));
    for stale in [
        read,
        edit,
        save("", &files()),
        json!({"op":"composer_delete","token":token(&first)}),
    ] {
        assert!(send(&stale).is_err());
    }
    let delete = json!({"op":"composer_delete","token":token(&next)});
    assert_eq!(send(&delete)?, empty);
    assert_eq!(send(&info)?, empty);
    assert!(send(&delete).is_err());
    Ok(())
}

#[test]
fn concurrent_reader_sees_only_committed_bytes_then_corruption_is_deletable() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let send = |q: &Value| composer(tmp.path(), "local", q);
    let saved = send(&save("", &files()))?;
    let read = json!({"op":"composer_read","token":token(&saved)});
    let other = Store::open(tmp.path())?;
    let tx = other.db.unchecked_transaction()?;
    let mut changed = files();
    changed["text"] = json!("different but still valid");
    tx.execute("UPDATE composer_v1 SET content=?", [changed.to_string()])?;
    assert_eq!(send(&read)?["composer_content"], files());
    tx.commit()?;
    assert_eq!(send(&read).unwrap_err().to_string(), INVALID);
    assert_eq!(send(&json!({"op":"composer_info"}))?, saved);
    send(&json!({"op":"composer_delete","token":token(&saved)}))?;
    Ok(())
}

#[test]
fn timestamp_is_checked_for_range_and_bound_to_content() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let send = |q: &Value| composer(tmp.path(), "local", q);
    let saved = send(&save("", &files()))?;
    let key = token(&saved);
    let db = Store::open(tmp.path())?.db;
    let info = json!({"op":"composer_info"});
    for at in [0, MAX_TIME + 1, MAX_TIME] {
        db.execute("UPDATE composer_v1 SET saved_at=?", [at])?;
        assert_eq!(send(&info).is_ok(), at == MAX_TIME);
        assert!(send(&json!({"op":"composer_read","token":key})).is_err());
    }
    db.execute("UPDATE composer_v1 SET token=hex(zeroblob(32768))", [])?;
    assert!(send(&info).is_err());
    db.execute("UPDATE composer_v1 SET token=?", [key])?;
    send(&json!({"op":"composer_delete","token":key}))?;
    Ok(())
}

#[test]
fn stale_deletion_cannot_remove_a_concurrent_replacement() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let send = |q: &Value| composer(tmp.path(), "local", q);
    let saved = send(&save("", &files()))?;
    let delete = json!({"op":"composer_delete","token":token(&saved)});
    let mut updated = files();
    updated["text"] = json!("revised");
    let replace = save(token(&saved), &updated);
    let (removed, replaced) = std::thread::scope(|scope| {
        let a = scope.spawn(|| send(&delete));
        let b = scope.spawn(|| send(&replace));
        (a.join().unwrap(), b.join().unwrap())
    });
    assert_ne!(removed.is_ok(), replaced.is_ok());
    let current = send(&json!({"op":"composer_info"}))?;
    if let Ok(next) = replaced {
        assert_eq!(current, next);
        let read = json!({"op":"composer_read","token":token(&next)});
        assert_eq!(send(&read)?["composer_content"], updated);
    } else {
        assert_eq!(token(&current), "");
    }
    Ok(())
}

#[test]
fn swapping_project_identity_or_copying_a_row_cannot_disclose_content() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let s = Store::open(dir)?;
    let a = "a".repeat(24);
    let b = "b".repeat(24);
    s.db.execute(
        "CREATE TABLE workspace_identity(singleton INTEGER PRIMARY KEY, id TEXT)",
        [],
    )?;
    s.db.execute("INSERT INTO workspace_identity VALUES(1,?)", [&a])?;
    let saved = composer(dir, &a, &save("", &files()))?;
    let read = json!({"op":"composer_read","token":token(&saved)});
    assert_eq!(composer(dir, &a, &read)?["composer_content"], files());
    assert!(composer(dir, "local", &read).is_err());
    assert!(composer(dir, &b, &read).is_err());
    s.db.execute("UPDATE workspace_identity SET id=?", [&b])?;
    assert!(composer(dir, &a, &read).is_err());
    assert!(composer(dir, &b, &read).is_err());
    s.db.execute("UPDATE composer_v1 SET workspace=?", [&b])?;
    assert!(composer(dir, &b, &read).is_err());
    Ok(())
}

#[test]
fn revision_rechecks_input_scope_and_authority_on_both_paths() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();
    let send = |q: &Value| composer(dir, "local", q);
    let mut s = Store::open(dir)?;
    let mut content = files();
    s.request(&json!({"op":"create","goal":"Fix price","input":content["input"]}))?;
    let mut t = s.all()?.remove(0);
    content["revision"] = json!({"id":t.id,"digest":t.base,"state":t.state,"attempt":0});
    content["draft_id"] = json!("c".repeat(24));
    content["input"]["test"] = json!("new test");
    for (ptr, value) in [
        ("/revision/state", json!("review")),
        ("/revision/attempt", json!(1)),
        ("/input/source", json!("changed")),
        ("/draft_id", json!(t.id)),
    ] {
        let mut bad = content.clone();
        *bad.pointer_mut(ptr).unwrap() = value;
        assert!(send(&save("", &bad)).is_err());
    }
    let saved = send(&save("", &content))?;
    let read = json!({"op":"composer_read","token":token(&saved)});
    let mut expected = saved.clone();
    expected["composer_content"] = content.clone();
    assert_eq!(send(&read)?, expected);
    // Advance the source journal without launching an actual worker.
    t.attempt = 1;
    t.step("running", "Synthetic attempt");
    s.save(&t)?;
    assert!(send(&read).is_err());
    t.step("failed", "Synthetic failure");
    s.save(&t)?;
    expected["composer_detached"] = json!(true);
    assert_eq!(send(&read)?, expected);
    assert_eq!(send(&read)?, expected);
    assert_eq!(send(&json!({"op":"composer_info"}))?, saved);
    assert!(send(&save(token(&saved), &content)).is_err());
    s.request(&json!({"op":"cancel","id":t.id,"digest":t.base}))?;
    assert!(send(&read).is_err());
    assert!(send(&save(token(&saved), &content)).is_err());
    send(&json!({"op":"composer_delete","token":token(&saved)}))?;
    assert_eq!(s.all()?.len(), 1);
    Ok(())
}

#[test]
fn rejects_ambiguous_wire_shapes_and_counts_utf16_units() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let send = |q: &Value| composer(tmp.path(), "local", q);
    let text = json!({"text":"😀".repeat(500),"demo":false,"no_model":true,"locale":"en"});
    let saved = send(&save("", &text))?;
    let key = token(&saved);
    for invalid in [
        json!({"op":"composer_info","view":{}}),
        json!({"op":"composer_read","token":key,"content":text}),
        json!({"op":"composer_delete","token":key,"workspace":"local"}),
        json!({"op":"composer_save","token":key,"content":text}),
        json!({"op":"composer_save","expected":key,"content":text,"grant":true}),
    ] {
        assert!(send(&invalid).is_err());
    }
    for (field, value) in [
        ("text", json!(" ")),
        ("text", json!("a\0b")),
        ("text", json!("😀".repeat(501))),
        ("input", Value::Null),
        ("demo", json!(true)),
        ("locale", json!("EN")),
        ("grant", json!(true)),
        ("revision", Value::Null),
        ("draft_id", json!("a".repeat(24))),
    ] {
        let mut bad = text.clone();
        bad[field] = value;
        assert!(send(&save(key, &bad)).is_err(), "{field}");
    }
    for (field, value) in [
        ("replacement", Value::Null),
        ("replacement", json!("x")),
        ("test", json!("x".repeat(16385))),
        ("dependencies", json!([["d.ts", "d"]])),
        ("target", json!("../unsafe.ts")),
    ] {
        let mut bad = files();
        bad["input"][field] = value;
        assert!(send(&save(key, &bad)).is_err(), "{field}");
    }
    assert_eq!(send(&json!({"op":"composer_info"}))?, saved);
    send(&save(
        key,
        &json!({"text":"","demo":true,"no_model":false,"locale":"he"}),
    ))?;
    Ok(())
}
