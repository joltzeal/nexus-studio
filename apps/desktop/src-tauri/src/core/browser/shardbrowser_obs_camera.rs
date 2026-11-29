use super::provider::{BrowserError, BrowserResult};
use serde_json::{Value, json};
use std::path::Path;
#[cfg(target_os = "macos")]
use std::{fs, path::PathBuf};

const MAX_CAMERA_LABEL_CHARS: usize = 160;

const WINDOWS_LAPTOP_CAMERAS: &[&str] = &[
    "Integrated Camera (04f2:b6d9)",
    "Integrated Camera (13d3:5a11)",
    "Integrated Camera (30c9:0093)",
    "HD WebCam (5986:2113)",
    "HP TrueVision HD Camera (05c8:0383)",
    "Lenovo EasyCamera (04f2:b5e6)",
    "USB2.0 HD UVC WebCam (0bda:58f4)",
];

const WINDOWS_DESKTOP_CAMERAS: &[&str] = &[
    "USB Camera (046d:0825)",
    "HD Pro Webcam C920 (046d:082d)",
    "Logitech BRIO (046d:086b)",
];

const MAC_DESKTOP_CAMERAS: &[&str] = &[
    "FaceTime HD Camera",
    "Studio Display Camera",
    "Logitech BRIO",
    "C922 Pro Stream Webcam",
];

const LINUX_CAMERAS: &[&str] = &[
    "Integrated_Webcam_HD: Integrate (0bda:5538)",
    "USB2.0 HD UVC WebCam: USB2.0 (0bda:58f4)",
    "Integrated Camera: Integrated C (04f2:b6d9)",
    "HD WebCam: HD WebCam (5986:2113)",
    "USB Camera: USB Camera (046d:0825)",
];

#[cfg(target_os = "macos")]
const BRIDGE_DYLIB_BYTES: &[u8] = include_bytes!(concat!(
    env!("OUT_DIR"),
    "/libraccoon_obs_camera_bridge.dylib"
));

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ObsCameraIdentity {
    pub label: String,
    pub model: String,
    pub position: Option<&'static str>,
}

fn fnv1a_seed(profile_id: &str, slot: &str) -> usize {
    let mut hash: u32 = 2_166_136_261;
    for byte in profile_id
        .bytes()
        .chain(b"::".iter().copied())
        .chain(slot.bytes())
    {
        hash = (hash ^ u32::from(byte)).wrapping_mul(16_777_619);
    }
    (if hash == 0 { 1 } else { hash }) as usize
}

fn sanitize_label(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(MAX_CAMERA_LABEL_CHARS)
        .collect();
    (!cleaned.is_empty()).then_some(cleaned)
}

fn configured_primary_label(config: &Value) -> Option<String> {
    let entries = config
        .pointer("/media_devices/video_input_labels")
        .and_then(Value::as_array)?;
    entries
        .iter()
        .filter_map(Value::as_str)
        .find_map(sanitize_label)
}

fn claims_android_mobile(config: &Value) -> bool {
    let ua = config
        .pointer("/navigator/user_agent")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    let platform = config
        .pointer("/navigator/platform")
        .or_else(|| config.pointer("/navigator/platform_value"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    ua.contains("android") || platform.contains("android") || platform.starts_with("linux arm")
}

fn fingerprint_os_family(config: &Value) -> &'static str {
    if claims_android_mobile(config) {
        return "android";
    }
    let platform = config
        .pointer("/navigator/platform")
        .or_else(|| config.pointer("/navigator/platform_value"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    let ua = config
        .pointer("/navigator/user_agent")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if platform.contains("mac") || ua.contains("macintosh") || ua.contains("mac os") {
        "macos"
    } else if platform.contains("linux") || ua.contains("x11; linux") {
        "linux"
    } else {
        "windows"
    }
}

pub fn resolve_camera_identity(profile_id: &str, config: &Value) -> ObsCameraIdentity {
    let os_family = fingerprint_os_family(config);
    let seed = fnv1a_seed(profile_id, "obs-camera");
    let is_laptop = config
        .pointer("/battery/laptop")
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let label = configured_primary_label(config).unwrap_or_else(|| match os_family {
        "android" => "camera 0, facing back".to_string(),
        "macos" => {
            if is_laptop {
                "FaceTime HD Camera".to_string()
            } else {
                MAC_DESKTOP_CAMERAS[seed % MAC_DESKTOP_CAMERAS.len()].to_string()
            }
        }
        "linux" => LINUX_CAMERAS[seed % LINUX_CAMERAS.len()].to_string(),
        _ => {
            let pool = if is_laptop {
                WINDOWS_LAPTOP_CAMERAS
            } else {
                WINDOWS_DESKTOP_CAMERAS
            };
            pool[seed % pool.len()].to_string()
        }
    });

    let position = if os_family == "android" {
        let lower = label.to_ascii_lowercase();
        if lower.contains("facing front") || lower.contains("front") {
            Some("front")
        } else {
            Some("back")
        }
    } else {
        None
    };

    ObsCameraIdentity {
        model: label.clone(),
        label,
        position,
    }
}

pub fn apply_obs_camera_config_and_env(
    dylib_path: &Path,
    profile_id: &str,
    config: &mut Value,
    options: &mut shardx::LaunchOptions,
) -> ObsCameraIdentity {
    let identity = resolve_camera_identity(profile_id, config);
    options.camera = false;

    if !config.get("media_devices").is_some_and(Value::is_object) {
        config["media_devices"] = json!({});
    }
    if let Some(media) = config
        .get_mut("media_devices")
        .and_then(Value::as_object_mut)
    {
        media.insert("video_input_count".into(), json!(1));
        media.insert("video_input_labels".into(), json!([identity.label]));
    }

    options.env.retain(|(key, _)| {
        !matches!(
            key.as_str(),
            "DYLD_INSERT_LIBRARIES"
                | "RACCOON_OBS_CAMERA_NAME"
                | "RACCOON_OBS_CAMERA_MODEL"
                | "RACCOON_OBS_CAMERA_POSITION"
        )
    });
    options.env.push((
        "DYLD_INSERT_LIBRARIES".into(),
        dylib_path.to_string_lossy().into_owned(),
    ));
    options
        .env
        .push(("RACCOON_OBS_CAMERA_NAME".into(), identity.label.clone()));
    options
        .env
        .push(("RACCOON_OBS_CAMERA_MODEL".into(), identity.model.clone()));
    if let Some(position) = identity.position {
        options
            .env
            .push(("RACCOON_OBS_CAMERA_POSITION".into(), position.to_string()));
    }
    identity
}

#[cfg(target_os = "macos")]
fn ensure_bridge_dylib(provider_root: &Path) -> BrowserResult<PathBuf> {
    use std::os::unix::fs::PermissionsExt;

    let dir = provider_root.join("obs-camera-bridge");
    fs::create_dir_all(&dir)
        .map_err(|_| BrowserError::new("unavailable", "无法准备 OBS 虚拟摄像头桥接目录"))?;
    let target = dir.join("libraccoon_obs_camera_bridge.dylib");
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err(BrowserError::new(
                "unavailable",
                "OBS 虚拟摄像头桥接库路径异常",
            ));
        }
        if meta.is_file() && fs::read(&target).is_ok_and(|existing| existing == BRIDGE_DYLIB_BYTES)
        {
            return std::path::absolute(&target).map_err(|error| {
                BrowserError::new(
                    "unavailable",
                    format!("无法解析 OBS 虚拟摄像头桥接库路径: {error}"),
                )
            });
        }
    }

    let staging = dir.join(format!(
        ".libraccoon_obs_camera_bridge.{}.tmp",
        uuid::Uuid::new_v4()
    ));
    fs::write(&staging, BRIDGE_DYLIB_BYTES)
        .map_err(|_| BrowserError::new("unavailable", "无法写入 OBS 虚拟摄像头桥接库"))?;
    if let Err(error) = fs::set_permissions(&staging, fs::Permissions::from_mode(0o755)) {
        let _ = fs::remove_file(&staging);
        return Err(BrowserError::new(
            "unavailable",
            format!("无法设置 OBS 虚拟摄像头桥接库权限: {error}"),
        ));
    }
    if let Err(error) = fs::rename(&staging, &target) {
        let _ = fs::remove_file(&staging);
        return Err(BrowserError::new(
            "unavailable",
            format!("无法启用 OBS 虚拟摄像头桥接库: {error}"),
        ));
    }
    std::path::absolute(&target).map_err(|error| {
        BrowserError::new(
            "unavailable",
            format!("无法解析 OBS 虚拟摄像头桥接库路径: {error}"),
        )
    })
}

pub fn prepare_obs_camera_launch(
    provider_root: &Path,
    profile_id: &str,
    config: &mut Value,
    options: &mut shardx::LaunchOptions,
) -> BrowserResult<ObsCameraIdentity> {
    #[cfg(target_os = "macos")]
    {
        let dylib = ensure_bridge_dylib(provider_root)?;
        Ok(apply_obs_camera_config_and_env(
            &dylib, profile_id, config, options,
        ))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (provider_root, profile_id, config, options);
        Err(BrowserError::unsupported(
            "当前系统暂未支持 OBS 虚拟摄像头指纹桥接，请改用其他摄像头来源",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn explicit_fingerprint_camera_label_wins_over_generated_default() {
        let config = json!({
            "navigator": { "platform": "Win32", "user_agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
            "media_devices": {
                "video_input_count": 2,
                "video_input_labels": ["  ", "  Logitech StreamCam (046d:0893) \n"]
            }
        });
        let identity = resolve_camera_identity("profile-1", &config);
        assert_eq!(identity.label, "Logitech StreamCam (046d:0893)");
        assert_eq!(identity.position, None);
    }

    #[test]
    fn generated_camera_identity_matches_os_and_stays_stable_per_profile() {
        let win_laptop = json!({
            "navigator": { "platform": "Win32", "user_agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
            "battery": { "laptop": true }
        });
        let first = resolve_camera_identity("profile-win-a", &win_laptop);
        let second = resolve_camera_identity("profile-win-a", &win_laptop);
        assert_eq!(first, second);
        assert!(WINDOWS_LAPTOP_CAMERAS.contains(&first.label.as_str()));
        assert_eq!(first.position, None);

        let mac_laptop = json!({
            "navigator": { "platform": "MacIntel", "user_agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
            "battery": { "laptop": true }
        });
        assert_eq!(
            resolve_camera_identity("profile-mac", &mac_laptop).label,
            "FaceTime HD Camera"
        );

        let android = json!({
            "navigator": { "platform": "Linux armv81", "user_agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8)" }
        });
        let mobile = resolve_camera_identity("profile-android", &android);
        assert_eq!(mobile.label, "camera 0, facing back");
        assert_eq!(mobile.position, Some("back"));
    }

    #[test]
    fn obs_launch_rewrites_transient_config_and_disables_engine_fake_camera() {
        let mut config = json!({
            "navigator": { "platform": "Win32" },
            "battery": { "laptop": false },
            "media_devices": { "audio_input_count": 1, "audio_output_count": 1, "video_input_count": 3 }
        });
        let mut options = shardx::LaunchOptions {
            camera: true,
            ..Default::default()
        };
        let dylib = PathBuf::from("/tmp/libraccoon_obs_camera_bridge.dylib");
        let identity =
            apply_obs_camera_config_and_env(&dylib, "profile-desktop", &mut config, &mut options);

        assert!(!options.camera);
        assert_eq!(config["media_devices"]["video_input_count"], json!(1));
        assert_eq!(
            config["media_devices"]["video_input_labels"],
            json!([identity.label])
        );
        assert!(WINDOWS_DESKTOP_CAMERAS.contains(&identity.label.as_str()));
        assert!(
            options
                .env
                .contains(&("RACCOON_OBS_CAMERA_NAME".into(), identity.label))
        );
        assert!(options.env.contains(&(
            "DYLD_INSERT_LIBRARIES".into(),
            "/tmp/libraccoon_obs_camera_bridge.dylib".into()
        )));
    }
}
