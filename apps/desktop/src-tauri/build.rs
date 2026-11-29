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

fn main() {
    build_macos_obs_camera_bridge();
    tauri_build::build()
}
