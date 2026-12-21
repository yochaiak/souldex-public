use souldex_workbench::host;
mod projects;
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    path::Path,
};
fn main() {
    unsafe {
        libc::umask(0o077);
    }
    if let Err(e) = run() {
        println!(
            "{}",
            json!({"ok":false,"error":e.to_string(),"tasks":[],"memory":[],"runtime":{"available":false,"guest":false,"model":souldex_workbench::MODEL}})
        );
        std::process::exit(1)
    }
}
fn run() -> Result<()> {
    let op = std::env::args().nth(1).unwrap_or_default();
    let mut input = String::new();
    io::stdin().take(524289).read_to_string(&mut input)?;
    ensure!(input.len() <= 524288, "request too large");
    let q: Value = serde_json::from_str(&input)?;
    let mut result = match op.as_str() {
        "ipc" => projects::route(
            &souldex::runtime_layout::Layout::current(Path::new(souldex_workbench::ROOT))?
                .journal(souldex::runtime_layout::Journal::Workbench)?,
            &q,
        )?,
        _ => anyhow::bail!("Expected ipc"),
    };
    if let Some(runtime) = result.get_mut("runtime") {
        runtime["host"] = host::snapshot();
    }
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}
