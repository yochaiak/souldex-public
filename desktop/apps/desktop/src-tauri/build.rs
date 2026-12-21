#[cfg(target_os = "macos")]
mod build_node;

fn main() {
    for name in ["PATH", "SOULDEX_NODE", "NVM_BIN", "NVM_DIR", "HOME"] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    #[cfg(target_os = "macos")]
    let node = build_node::select().unwrap_or_else(|message| panic!("{message}"));
    #[cfg(not(target_os = "macos"))]
    let node = {
        let output = std::process::Command::new("node")
            .args(["-p", "process.execPath"])
            .output()
            .expect("Local Node is required for browser verification");
        assert!(output.status.success());
        std::path::PathBuf::from(String::from_utf8(output.stdout).unwrap().trim())
    };
    println!("cargo:rerun-if-changed=src/studio/checks.sb");
    println!("cargo:rerun-if-changed={}", node.display());
    println!("cargo:rustc-env=SOULDEX_NODE={}", node.display());
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let object =
            std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("vision.o");
        println!("cargo:rerun-if-changed=src/studio/vision.m");
        println!("cargo:rerun-if-changed=src/studio/vision_he.h");
        let compiled = std::process::Command::new("/usr/bin/xcrun")
            .args([
                "clang",
                "-fobjc-arc",
                "-I/opt/homebrew/include",
                "-mmacosx-version-min=13.0",
                "-O2",
                "-c",
                "src/studio/vision.m",
                "-o",
            ])
            .arg(&object)
            .status()
            .expect("A local Mac SDK is required to build the image reader");
        assert!(compiled.success(), "Image reader compilation failed");
        println!("cargo:rustc-link-arg={}", object.display());
        for framework in ["Foundation", "CoreGraphics", "ImageIO", "Vision"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
