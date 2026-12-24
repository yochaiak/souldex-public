use std::{env, path::PathBuf, process::Command};
fn main() {
    let root = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("../..");
    // The development repository keeps the edition's own copies here. Published source has no such folder.
    let edition = root.join("crates/enterprise/edition");
    let list = root.join("releases/enterprise-files.txt");
    for name in std::fs::read_to_string(&list)
        .expect("source manifest")
        .lines()
    {
        let own = edition.join(name);
        let path = if own.exists() { own } else { root.join(name) };
        println!("cargo:rerun-if-changed={}", path.display());
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("source.zip");
    let ok = Command::new("python3")
        .current_dir(root)
        .args(["-IBS", "tools/source_offer.py"])
        .arg(out)
        .status()
        .expect("Python 3.9+ required");
    assert!(ok.success(), "cannot embed Enterprise source offer");
}
