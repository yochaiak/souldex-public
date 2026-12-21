use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::{
    io::{self, Read},
};
fn main() {
    unsafe {
        libc::umask(0o077);
    }
    if let Err(e) = run() {
        println!(
            "{}",
            json!({"ok":false,"error":e.to_string(),"tasks":[],"memory":[],"runtime":{"available":false,"guest":false,"model":souldex::MODEL}})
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
    let result = match op.as_str() {
        "ipc" => souldex::ipc(&souldex::runtime_layout::private()?.join("Sandbox"), &q)?,
        "attempt" => souldex::harness::attempt(&q)?,
        _ => anyhow::bail!("Expected ipc or attempt"),
    };
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}
