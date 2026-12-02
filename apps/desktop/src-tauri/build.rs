use std::env;
use std::path::PathBuf;
use std::process::Command;

fn build_macos_obs_camera_bridge() {
    println!("cargo:rerun-if-changed=macos/obs_camera_bridge.m");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR is set by Cargo"));
    let output = out_dir.join("libraccoon_obs_camera_bridge.dylib");
    let status = Command::new("xcrun")
        .args([
            "clang",
            "-arch",
            "arm64",
            "-arch",
            "x86_64",
            "-O2",
            "-mmacosx-version-min=13.0",
            "-fobjc-arc",
            "-dynamiclib",
            "-install_name",
            "@rpath/libraccoon_obs_camera_bridge.dylib",
            "macos/obs_camera_bridge.m",
            "-o",
        ])
        .arg(&output)
        .args(["-framework", "Foundation", "-framework", "AVFoundation"])
        .status()
        .expect("xcrun clang is required to compile macOS OBS camera bridge");
    assert!(
        status.success(),
        "failed to compile macos/obs_camera_bridge.m"
    );

    let sign_status = Command::new("codesign")
        .args(["--force", "--sign", "-"])
        .arg(&output)
        .status()
        .expect("codesign is required on macOS");
    assert!(
        sign_status.success(),
        "failed to ad-hoc sign libraccoon_obs_camera_bridge.dylib"
    );
}

fn embed_windows_test_manifest() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows")
        || env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("msvc")
    {
        return;
    }
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR is set by Cargo"));
    let manifest = out_dir.join("windows-test.manifest");
    std::fs::write(
        &manifest,
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
</assembly>
"#,
    )
    .expect("failed to write Windows test manifest");

    // Unit-test executables do not receive tauri-winres's `rustc-link-arg-bins`
    // resource archive, which causes STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139) when
    // Windows resolves Common Controls v6 imports linked through Tauri.
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
}

fn main() {
    for var in [
        "RACCOON_MARKET_SALT",
        "RACCOON_OFFICIAL_CATALOG_URL",
        "RACCOON_PLUGIN_GATE_BASE_URL",
        "RACCOON_LAB_GATE_BASE_URL",
        "RACCOON_LAB_GATE_PUBLIC_KEY",
    ] {
        println!("cargo:rerun-if-env-changed={var}");
    }
    build_macos_obs_camera_bridge();
    tauri_build::build();
    embed_windows_test_manifest();
}
