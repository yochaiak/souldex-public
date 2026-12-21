//! The legacy database stays in Workbench. Each named workspace has one
//! private directory. Its own SQLite registration is the catalog entry.
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Component, Path},
};

const LOCAL: &str = "local";

#[derive(Serialize)]
struct Project {
    id: String,
    name: String,
}

fn checked_name(raw: &str) -> Result<&str> {
    let clean = raw.trim();
    ensure!(
        raw.len() <= 80
            && !matches!(clean, "" | "." | "..")
            && !raw.chars().any(|c| c.is_control()
                || matches!(c,
            '/'|'\\'|'\u{061c}'|'\u{200b}'..='\u{200f}'|'\u{2028}'..='\u{202e}'
            |'\u{2060}'..='\u{206f}'|'\u{feff}')),
        "Use a project name of 1 to 80 UTF-8 bytes without path or control characters."
    );
    ensure!(
        !clean.eq_ignore_ascii_case("Local workspace") && clean != "סביבת עבודה מקומית",
        "This workspace name is reserved."
    );
    Ok(clean)
}

fn valid_id(id: &str) -> bool {
    id.len() == 24
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn fresh_id() -> Result<String> {
    let mut bytes = [0_u8; 16];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(souldex_workbench::hash(bytes)[..24].to_owned())
}

fn directory(path: &Path, create: bool) -> Result<()> {
    if create {
        fs::DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(path)?;
    }
    souldex::runtime_layout::check_owner_directory(path).context("Invalid project directory")?;
    Ok(())
}

fn check_database(dir: &Path) -> Result<()> {
    souldex::runtime_layout::check_database(dir, "project.sqlite")
        .context("Invalid project database")
}

fn lock_file(path: &Path) -> Result<File> {
    let f = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let metadata = f.metadata()?;
    ensure!(
        metadata.is_file() && metadata.nlink() == 1,
        "Invalid workspace lock"
    );
    Ok(f)
}

fn registration(projects: &Path, id: &str) -> Result<Project> {
    ensure!(valid_id(id), "Invalid workspace ID");
    directory(projects, false)?;
    let dir = projects.join(id);
    directory(&dir, false).context("Unknown workspace")?;
    check_database(&dir)?;
    // No CREATE flag. A missing or swapped database is never replaced with an
    // empty project and a client-supplied identifier is never registered here.
    let db = Connection::open_with_flags(
        dir.join("project.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let project = db.query_row(
        "SELECT id,name FROM workspace_identity WHERE singleton=1",
        [],
        |r| {
            Ok(Project {
                id: r.get(0)?,
                name: r.get(1)?,
            })
        },
    )?;
    ensure!(
        project.id == id && checked_name(&project.name)? == project.name,
        "Workspace identity mismatch"
    );
    Ok(project)
}

fn catalog(projects: &Path) -> Result<Vec<Project>> {
    let mut rows = Vec::new();
    for entry in fs::read_dir(projects)? {
        let name = entry?.file_name();
        if let Some(id) = name.to_str().filter(|x| valid_id(x)) {
            rows.push(registration(projects, id)?);
        }
    }
    rows.sort_by_cached_key(|row| row.name.to_ascii_lowercase());
    Ok(rows)
}

fn create(projects: &Path, raw: &str) -> Result<Value> {
    let name = checked_name(raw)?;
    directory(projects, true)?;
    let lock = lock_file(&projects.join("catalog.lock"))?;
    lock.lock()?;
    let mut rows = catalog(projects)?;
    ensure!(
        !rows.iter().any(|p| p.name.eq_ignore_ascii_case(name)),
        "Project name already exists."
    );
    let id = fresh_id()?;
    let dest = projects.join(&id);
    ensure!(
        matches!(fs::symlink_metadata(&dest),Err(e) if e.kind()==ErrorKind::NotFound),
        "Project ID conflict"
    );
    // A crash before rename leaves only an unpublished, non-routable staging
    // directory. The catalog lock serializes the duplicate-name decision.
    let stage = tempfile::Builder::new()
        .prefix(".creating-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(projects)?;
    {
        let store = souldex_workbench::Store::open(stage.path())?;
        store.db.execute_batch(
            "CREATE TABLE workspace_identity(
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL, name TEXT NOT NULL
        )",
        )?;
        store.db.execute(
            "INSERT INTO workspace_identity VALUES(1,?,?)",
            [id.as_str(), name],
        )?;
    }
    File::open(stage.path())?.sync_all()?;
    fs::rename(stage.path(), &dest)?;
    let _ = stage.keep();
    File::open(projects)?.sync_all()?;
    rows.push(Project {
        id: id.clone(),
        name: name.to_owned(),
    });
    rows.sort_by_cached_key(|row| row.name.to_ascii_lowercase());
    Ok(json!({"ok":true,"created_id":id,"projects":rows}))
}

pub fn route(root: &Path, q: &Value) -> Result<Value> {
    let op = q["op"].as_str().context("Missing operation")?;
    let id = match q.get("workspace") {
        None => LOCAL,
        Some(v) => v.as_str().context("Invalid workspace ID")?,
    };
    let local = id == LOCAL;
    ensure!(local || valid_id(id), "Invalid workspace ID");
    if local
        && matches!(
            op,
            "recall"
                | "reuse"
                | "compare"
                | "conflicts"
                | "conflict_status"
                | "filename_hint"
                | "list_hint"
        )
    {
        bail!("Choose a named project before using project memory.");
    }
    ensure!(
        !root.components().any(|c| matches!(c, Component::ParentDir))
            && !root.parent().is_some_and(Path::is_symlink),
        "Invalid workspace root"
    );
    directory(root, true)?;
    let root = root.canonicalize()?;
    let projects = root.join("projects");
    if !local {
        registration(&projects, id)?;
    }
    if matches!(op, "projects" | "new_project") {
        ensure!(
            q.as_object().is_some_and(|o| o.keys().all(|k| matches!(
                k.as_str(),
                "op" | "workspace"
            ) || (op == "new_project"
                && k == "name"))),
            "Unexpected catalog fields"
        );
        if op == "new_project" {
            return create(
                &projects,
                q["name"].as_str().context("Missing project name")?,
            );
        }
        if matches!(fs::symlink_metadata(&projects),Err(e) if e.kind()==ErrorKind::NotFound) {
            return Ok(json!({"ok":true,"projects":[]}));
        }
        directory(&projects, false)?;
        return Ok(json!({"ok":true,"projects":catalog(&projects)?}));
    }
    let dir = if local {
        check_database(&root)?;
        root.clone()
    } else {
        projects.join(id)
    };
    // The legacy engine already takes root/runner.lock. Named runs acquire
    // that same slot before the engine takes its per-project runner lock.
    let _slot = if !local && matches!(op, "run" | "resume") {
        let slot = lock_file(&root.join("runner.lock"))?;
        slot.try_lock().context("a job is already active")?;
        Some(slot)
    } else {
        None
    };
    let mut request = q.clone();
    request
        .as_object_mut()
        .context("Invalid request")?
        .remove("workspace");
    let mut result = if matches!(
        op,
        "composer_info" | "composer_save" | "composer_read" | "composer_delete"
    ) {
        // Resolve the directory and verify its identity before any draft read.
        // This route cannot reach task creation, inference, or the runner slot.
        souldex_workbench::composer::composer(&dir, id, &request)?
    } else {
        souldex_workbench::ipc(&dir, &request)?
    };
    result["workspace"] = json!(id);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    mod choices;

    fn private_tempdir() -> std::io::Result<tempfile::TempDir> {
        tempfile::Builder::new()
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir()
    }

    fn add(root: &Path, name: &str) -> Result<String> {
        let response = route(root, &json!({"op":"new_project","name":name}))?;
        assert_eq!(response["ok"], true);
        assert_eq!(response.as_object().unwrap().len(), 3);
        let id = response["created_id"].as_str().unwrap();
        assert!(valid_id(id));
        assert!(response["projects"]
            .as_array()
            .unwrap()
            .iter()
            .any(|project| project == &json!({"id":id,"name":name.trim()})));
        Ok(id.to_owned())
    }

    #[test]
    fn composer_routes_are_private_to_one_registered_project() -> Result<()> {
        let tmp = private_tempdir()?;
        let root = tmp.path();
        let a = add(root, "סדנה")?;
        let b = add(root, "Studio")?;
        let content =
            json!({"text":"DRAFT-ONLY-MARKER","demo":false,"no_model":true,"locale":"he"});
        let request = json!({"op":"composer_save","expected":"","content":content,"workspace":a});
        let saved = route(root, &request)?;
        let token = &saved["composer"]["token"];
        assert_eq!(saved["workspace"], a);
        assert!(!saved.to_string().contains("DRAFT-ONLY"));
        for id in [a.as_str(), b.as_str(), LOCAL] {
            let info = route(root, &json!({"op":"composer_info","workspace":id}))?;
            assert_eq!(info["workspace"], id);
            assert_eq!(info["composer"]["token"] == *token, id == a);
            let tasks = route(
                root,
                &json!({"op":"list","workspace":id,"view":{"focus":""}}),
            )?;
            assert_eq!(tasks["tasks"], json!([]));
            assert_eq!(tasks["memory"], json!([]));
            assert!(!tasks.to_string().contains("DRAFT-ONLY"));
            assert!(tasks.get("composer").is_none() && tasks.get("composer_content").is_none());
            if id != a {
                for op in ["composer_read", "composer_delete"] {
                    assert!(route(root, &json!({"op":op,"token":token,"workspace":id})).is_err());
                }
            }
        }
        let read = json!({"op":"composer_read","token":token,"workspace":a});
        let mut with_view = read.clone();
        with_view["view"] = json!({"focus":""});
        assert!(route(root, &with_view).is_err());
        let mut foreign = read.clone();
        foreign["workspace"] = json!("f".repeat(24));
        assert!(route(root, &foreign).is_err());
        assert_eq!(route(root, &read)?["composer_content"], content);
        route(
            root,
            &json!({"op":"composer_delete","token":token,"workspace":a}),
        )?;
        assert!(route(root, &read).is_err());
        Ok(())
    }

    #[test]
    fn catalog_is_atomic_and_rejects_ambiguous_names() -> Result<()> {
        let tmp = private_tempdir()?;
        let root = tmp.path();
        let list = json!({"op":"projects"});
        assert_eq!(route(root, &list)?, json!({"ok":true,"projects":[]}));
        let name = add(root, "  Demo  ")?;
        add(root, &"א".repeat(40))?;
        for bad in [
            "",
            "  ",
            "..",
            ".",
            "../outside",
            "test\\name",
            "x\t",
            "line\nbreak",
            "a\0b",
            "x\u{061c}y",
            "x\u{202e}y",
            "x\u{2067}y",
            "\u{200b}",
            "LOCAL workspace",
            "סביבת עבודה מקומית",
            "demo",
            "  DEMO  ",
            &"א".repeat(41),
        ] {
            assert!(add(root, bad).is_err(), "name accepted: {bad:?}");
        }
        assert!(route(root, &json!({"op":"projects","path":"arbitrary"})).is_err());
        // A staging directory interrupted before publication is never visible.
        fs::create_dir(root.join("projects/.creating-unpublished"))?;
        let after = route(root, &json!({"op":"projects","workspace":name}))?;
        assert_eq!(after.as_object().unwrap().len(), 2);
        assert_eq!(after["projects"].as_array().unwrap().len(), 2);
        assert!(!root.join("project.sqlite").exists());
        Ok(())
    }

    #[test]
    fn concurrent_duplicate_creation_publishes_one_store() -> Result<()> {
        let tmp = private_tempdir()?;
        let root = tmp.path();
        std::thread::scope(|scope| {
            let a = scope.spawn(|| add(root, "Alpha"));
            let b = scope.spawn(|| add(root, "alpha"));
            assert_ne!(a.join().unwrap().is_ok(), b.join().unwrap().is_ok());
        });
        let reply = route(root, &json!({"op":"projects"}))?;
        assert_eq!(reply["projects"].as_array().unwrap().len(), 1);
        Ok(())
    }

    #[test]
    fn tasks_notes_sources_and_edits_are_scoped_even_with_valid_ids() -> Result<()> {
        let tmp = private_tempdir()?;
        let root = tmp.path();
        let old = souldex_workbench::ipc(root, &json!({"op":"remember","text":"legacy-only"}))?;
        let a = add(root, "First")?;
        let b = add(root, "שני")?;
        let created = route(
            root,
            &json!({"op":"create","workspace":a,"locale":"en","goal":"private-task","input":{
                "target":"price.ts","test_name":"price.test.ts","source":"private-source","test":"private-test"
            }}),
        )?;
        let t = &created["tasks"][0];
        assert_eq!(t["id"], created["created_id"]);
        let note = route(
            root,
            &json!({"op":"remember","workspace":a,"text":"private-note"}),
        )?;
        let fact = &note["memory"][0]["id"];
        let source = json!({"op":"source","workspace":a,"id":t["id"],"digest":t["base"]});
        assert_eq!(
            route(root, &source)?["editable"]["source"],
            "private-source"
        );
        let mut branch = source.clone();
        branch["op"] = json!("branch");
        branch["replacement"] = json!("new-source");
        for workspace in [&b, LOCAL] {
            let mut read = source.clone();
            read["workspace"] = json!(workspace);
            let mut write = branch.clone();
            write["workspace"] = json!(workspace);
            for request in [
                read,
                write,
                json!({"op":"forget","workspace":workspace,"id":fact}),
            ] {
                let response = route(root, &request)?;
                assert_eq!(response["ok"], false);
                assert_eq!(response["workspace"], workspace);
                assert!(!response.to_string().contains("private-"));
                assert!(response.get("editable").is_none());
            }
        }
        assert_eq!(route(root, &branch)?["ok"], true);
        let local = route(root, &json!({"op":"list"}))?;
        assert_eq!(local["workspace"], LOCAL);
        assert_eq!(local["memory"], old["memory"]);
        assert_eq!(local["tasks"], json!([]));
        let private = route(root, &json!({"op":"list","workspace":a}))?;
        assert_eq!(private["tasks"].as_array().unwrap().len(), 2);
        assert_eq!(private["memory"][0]["id"], *fact);
        let other = route(root, &json!({"op":"list","workspace":b}))?;
        assert_eq!(other["memory"], json!([]));
        assert_eq!(other["tasks"], json!([]));
        for op in [
            "recall",
            "reuse",
            "compare",
            "conflicts",
            "conflict_status",
            "filename_hint",
            "list_hint",
        ] {
            assert!(route(root, &json!({"op":op})).is_err());
            assert!(route(root, &json!({"op":op,"workspace":"local"})).is_err());
        }
        Ok(())
    }

    #[test]
    fn invalid_ids_paths_links_and_swapped_databases_fail_closed() -> Result<()> {
        let tmp = private_tempdir()?;
        let root = tmp.path().join("Workbench");
        let project = add(&root, "Example")?;
        let area = root.join("projects");
        let real = area.join(&project);
        let unknown = "a".repeat(24);
        let list = |id: &str| route(&root, &json!({"op":"list","workspace":id}));
        for id in [
            "",
            "local/../",
            "../../outside",
            ".",
            "..",
            "projects",
            "LOCAL",
            "xyz",
            &unknown,
            &"A".repeat(24),
        ] {
            assert!(list(id).is_err(), "accepted workspace {id}");
        }
        assert!(!area.join(&unknown).exists());
        assert!(route(&root, &json!({"op":"list","workspace":null})).is_err());
        let alias = tmp.path().join("link");
        symlink(&root, &alias)?;
        assert!(route(&alias, &json!({"op":"list"})).is_err());
        symlink(&real, area.join(&unknown))?;
        assert!(list(&unknown).is_err());
        fs::remove_file(area.join(&unknown))?;
        fs::rename(&real, area.join(&unknown))?;
        assert!(list(&unknown).is_err());
        fs::rename(area.join(&unknown), &real)?;
        let database = real.join("project.sqlite");
        let saved = real.join("stored");
        fs::rename(&database, &saved)?;
        symlink(&saved, &database)?;
        assert!(list(&project).is_err());
        fs::remove_file(&database)?;
        fs::hard_link(&saved, &database)?;
        assert!(list(&project).is_err());
        fs::remove_file(&database)?;
        fs::rename(&saved, &database)?;
        symlink(&database, real.join("project.sqlite-journal"))?;
        assert!(list(&project).is_err());
        Ok(())
    }

    #[test]
    fn shared_slot_blocks_only_named_run_and_resume() -> Result<()> {
        let tmp = private_tempdir()?;
        let root = tmp.path();
        let id = add(root, "Example")?;
        let lock = lock_file(&root.join("runner.lock"))?;
        lock.try_lock()?;
        for op in ["run", "resume"] {
            let err = route(root, &json!({"op":op,"workspace":id})).unwrap_err();
            assert_eq!(err.to_string(), "a job is already active");
        }
        assert_eq!(
            route(root, &json!({"op":"list","workspace":id}))?["ok"],
            true
        );
        assert_eq!(
            route(
                root,
                &json!({"op":"remember","workspace":id,"text":"still editable"})
            )?["ok"],
            true
        );
        assert_eq!(
            route(root, &json!({"op":"run"}))?["error"],
            "a job is already active"
        );
        Ok(())
    }
}
