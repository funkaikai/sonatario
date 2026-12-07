fn commit_hash() -> String {
    let output = std::process::Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .unwrap();
    String::from_utf8(output.stdout).unwrap()
}

fn main() {
    let hash = commit_hash();
    println!("cargo:rerun-if-env-changed=COMMIT_HASH");
    println!("cargo:rustc-env=COMMIT_HASH={}", hash);

    // Analytics
    println!("cargo:rerun-if-env-changed=APTABASE_KEY");

    // Preserve the official executable bytes, including the vendor's macOS signature.
    let target = std::env::var("TARGET").expect("Cargo target triple");
    let suffix = if target.contains("-windows-") { ".exe" } else { "" };
    let cli = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("Cargo manifest directory"))
        .join("binaries")
        .join(format!("sonatario-douyin-{target}{suffix}"));
    assert!(
        cli.is_file(),
        "Missing Douyin CLI for {target}. From the repository root run: uv run scripts/prepare_douyin_cli.py --target {target}"
    );
    println!("cargo:rerun-if-changed={}", cli.display());
    println!("cargo:rustc-env=SONATARIO_DOUYIN_CLI={}", cli.display());

    tauri_build::build();
}
