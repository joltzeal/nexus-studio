use super::browser::provider::{BrowserError, BrowserResult};
use super::database::open_database;
use super::workspace_paths::{active_space_root, database_path};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

const NAME_MAX: usize = 64;
const MAX_TAGS: usize = 64;
const MAX_EXTENSIONS: usize = 128;
const MAX_CAMERA_LABEL_CHARS: usize = 160;
const MAX_MEDIA_INPUTS: u16 = 32;

/// The reusable part of a Profile form. Identity and private data are
/// deliberately absent: a template names where settings come from, never the
/// fingerprint, cookies, notes or a password.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileTemplateSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timezone: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ui_language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub webrtc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub do_not_track: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise_canvas: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise_webgl: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise_audio: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise_client_rects: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise_sensors: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noise_fonts: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_ports: Option<Vec<u16>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geo_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geo_lat: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geo_lng: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geo_accuracy: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_audio_in: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_audio_out: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_video_in: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub media_video_labels: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shardbrowser_camera: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_rate: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_focus: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maximized: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extensions: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub android_media: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_launch_args: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveProfileTemplateInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub tag_ids: Vec<String>,
    #[serde(default)]
    pub source_preset_id: Option<String>,
    #[serde(default)]
    pub source_os: Option<String>,
    #[serde(default)]
    pub settings: ProfileTemplateSettings,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileTemplate {
    pub id: String,
    pub connection_id: String,
    pub name: String,
    pub is_default: bool,
    pub folder_id: Option<String>,
    pub tag_ids: Vec<String>,
    pub source_preset_id: Option<String>,
    pub source_os: Option<String>,
    pub settings: ProfileTemplateSettings,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredTemplate {
    folder_id: Option<String>,
    tag_ids: Vec<String>,
    source_preset_id: Option<String>,
    #[serde(default)]
    source_os: Option<String>,
    settings: ProfileTemplateSettings,
}

fn storage() -> BrowserError {
    BrowserError::new("storage_failed", "无法读写 Profile 模板，请重新读取后重试")
}

fn invalid(message: impl Into<String>) -> BrowserError {
    BrowserError::new("invalid_config", message)
}

fn clean_name(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(NAME_MAX)
        .collect()
}

fn clean_optional(value: Option<String>, max: usize) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty() && value.chars().count() <= max)
}

fn clean_id(value: Option<String>, max: usize) -> Option<String> {
    value.map(|value| value.trim().to_string()).filter(|value| {
        !value.is_empty()
            && value.len() <= max
            && !value.chars().any(|character| character.is_control())
    })
}

fn clean_source_os(value: Option<String>) -> BrowserResult<Option<String>> {
    let Some(value) = clean_optional(value, 32) else {
        return Ok(None);
    };
    match value.to_ascii_lowercase().as_str() {
        "macos" | "mac os" | "mac" | "osx" | "darwin" => Ok(Some("macOS".into())),
        "windows" | "win" => Ok(Some("Windows".into())),
        "linux" => Ok(Some("Linux".into())),
        "android" | "mobile" | "phone" => Ok(Some("Android".into())),
        _ => Err(invalid("Profile 模板的操作系统来源无效")),
    }
}

fn validate_choice(value: Option<String>, allowed: &[&str]) -> BrowserResult<Option<String>> {
    match value {
        Some(value) if allowed.contains(&value.as_str()) => Ok(Some(value)),
        Some(_) => Err(invalid("Profile 模板中的选项无效")),
        None => Ok(None),
    }
}

fn normalize_camera_labels(
    labels: Option<Vec<String>>,
    count: Option<u16>,
) -> BrowserResult<Option<Vec<String>>> {
    let Some(labels) = labels else {
        return Ok(None);
    };
    if labels.len() > usize::from(MAX_MEDIA_INPUTS) {
        return Err(invalid("Profile 模板的摄像头名称数量超出范围"));
    }
    let expected = count.map(usize::from).unwrap_or(labels.len());
    if labels.len() > expected {
        return Err(invalid("Profile 模板的摄像头名称数量不能超过摄像头数量"));
    }
    let normalized = (0..expected)
        .map(|index| {
            labels
                .get(index)
                .map_or("", String::as_str)
                .trim()
                .chars()
                .take(MAX_CAMERA_LABEL_CHARS)
                .collect::<String>()
        })
        .collect::<Vec<_>>();
    Ok(normalized
        .iter()
        .any(|label| !label.is_empty())
        .then_some(normalized))
}

fn normalize_settings(
    mut settings: ProfileTemplateSettings,
) -> BrowserResult<ProfileTemplateSettings> {
    settings.timezone = clean_optional(settings.timezone, 128);
    settings.language = clean_optional(settings.language, 64);
    settings.ui_language = validate_choice(settings.ui_language, &["system", "profile"])?;
    settings.webrtc = validate_choice(settings.webrtc, &["auto", "tcp_only", "block"])?;
    settings.geo_mode = validate_choice(settings.geo_mode, &["auto", "manual"])?;
    settings.shardbrowser_camera =
        validate_choice(settings.shardbrowser_camera, &["virtual", "obs", "host"])?;
    for value in [
        &mut settings.noise_canvas,
        &mut settings.noise_webgl,
        &mut settings.noise_audio,
        &mut settings.noise_client_rects,
        &mut settings.noise_sensors,
        &mut settings.noise_fonts,
    ] {
        *value = validate_choice(value.take(), &["real", "auto"])?;
    }

    if let Some(ports) = settings.blocked_ports.take() {
        let ports = ports.into_iter().collect::<BTreeSet<_>>();
        if ports.len() > 256 {
            return Err(invalid("Profile 模板的端口列表过长"));
        }
        settings.blocked_ports = Some(ports.into_iter().collect());
    }
    if let Some(latitude) = settings.geo_lat
        && !(-90.0..=90.0).contains(&latitude)
    {
        return Err(invalid("Profile 模板的纬度无效"));
    }
    if let Some(longitude) = settings.geo_lng
        && !(-180.0..=180.0).contains(&longitude)
    {
        return Err(invalid("Profile 模板的经度无效"));
    }
    if settings.geo_accuracy.is_some_and(|value| value > 100_000)
        || settings
            .media_audio_in
            .into_iter()
            .chain(settings.media_audio_out)
            .chain(settings.media_video_in)
            .any(|value| value > MAX_MEDIA_INPUTS)
        || settings
            .refresh_rate
            .is_some_and(|value| !(1..=1_000).contains(&value))
    {
        return Err(invalid("Profile 模板的数值超出范围"));
    }
    settings.media_video_labels =
        normalize_camera_labels(settings.media_video_labels, settings.media_video_in)?;
    if settings.media_video_labels.is_some() && settings.media_video_in.is_none() {
        settings.media_video_in = settings
            .media_video_labels
            .as_ref()
            .map(|labels| labels.len() as u16);
    }
    settings.proxy_id = clean_id(settings.proxy_id, 128);
    settings.color = clean_optional(settings.color, 7).map(|color| color.to_ascii_lowercase());
    if settings.color.as_deref().is_some_and(|color| {
        !(color.len() == 4 || color.len() == 7)
            || !color.starts_with('#')
            || !color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
    }) {
        return Err(invalid("Profile 模板的颜色无效"));
    }
    if let Some(extensions) = settings.extensions.take() {
        let mut seen = BTreeSet::new();
        let mut cleaned = Vec::new();
        for extension in extensions {
            let extension = extension.trim();
            if extension.is_empty()
                || extension.len() > 128
                || extension.chars().any(char::is_control)
                || !seen.insert(extension.to_string())
            {
                continue;
            }
            cleaned.push(extension.to_string());
        }
        if cleaned.len() > MAX_EXTENSIONS {
            return Err(invalid("Profile 模板的扩展列表过长"));
        }
        settings.extensions = Some(cleaned);
    }
    settings.extra_launch_args = clean_optional(settings.extra_launch_args, 8 * 1024);
    if let Some(raw) = settings.extra_launch_args.as_deref() {
        super::launch_args::parse(raw).map_err(invalid)?;
    }
    Ok(settings)
}

fn app_database_path(app: &AppHandle) -> BrowserResult<PathBuf> {
    let base = app.path().app_data_dir().map_err(|_| storage())?;
    let root = active_space_root(&base).map_err(|_| storage())?;
    Ok(database_path(&root))
}

fn ensure_connection(db: &Connection, connection_id: &str) -> BrowserResult<()> {
    let provider: Option<String> = db
        .query_row(
            "SELECT provider FROM browser_connections WHERE id=?1",
            [connection_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| storage())?;
    match provider.as_deref() {
        Some("\"shardbrowser\"") => Ok(()),
        Some(_) => Err(invalid("Profile 模板仅用于 ShardBrowser Workspace")),
        None => Err(BrowserError::new(
            "connection_missing",
            "Workspace 接入不存在",
        )),
    }
}

fn validate_folder(
    db: &Connection,
    connection_id: &str,
    folder_id: Option<&str>,
) -> BrowserResult<()> {
    let Some(folder_id) = folder_id else {
        return Ok(());
    };
    Uuid::parse_str(folder_id).map_err(|_| invalid("Profile 模板的 Folder 标识无效"))?;
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(
               SELECT 1 FROM groups
               WHERE id=?1 AND connection_id=?2 AND provider_id='shardbrowser'
             )",
            params![folder_id, connection_id],
            |row| row.get(0),
        )
        .map_err(|_| storage())?;
    if !exists {
        return Err(invalid("Profile 模板的 Folder 不属于当前 Workspace"));
    }
    Ok(())
}

fn validate_tags(db: &Connection, connection_id: &str, tag_ids: &[String]) -> BrowserResult<()> {
    if tag_ids.len() > MAX_TAGS {
        return Err(invalid("Profile 模板的标签过多"));
    }
    let mut seen = BTreeSet::new();
    for tag_id in tag_ids {
        if tag_id.is_empty()
            || tag_id.len() > 128
            || tag_id.chars().any(char::is_control)
            || !seen.insert(tag_id)
        {
            return Err(invalid("Profile 模板的标签标识无效"));
        }
        let exists: bool = db
            .query_row(
                "SELECT EXISTS(
                   SELECT 1 FROM browser_tags WHERE connection_id=?1 AND id=?2
                 )",
                params![connection_id, tag_id],
                |row| row.get(0),
            )
            .map_err(|_| storage())?;
        if !exists {
            return Err(invalid("Profile 模板的标签不属于当前 Workspace"));
        }
    }
    Ok(())
}

pub(crate) fn parse_plugin_proxy_id(proxy_id: &str) -> Option<(&'static str, Option<i64>)> {
    if !proxy_id.is_ascii() || proxy_id.chars().any(char::is_control) {
        return None;
    }
    if proxy_id == "plugin:studio.proxy-pool:default" {
        return Some(("studio.proxy-pool", None));
    }
    let endpoint = proxy_id.strip_prefix("plugin:studio.proxy-pool:")?;
    if endpoint.is_empty() || !endpoint.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let parsed = endpoint.parse::<i64>().ok().filter(|&value| value > 0)?;
    Some(("studio.proxy-pool", Some(parsed)))
}

fn validate_proxy(db: &Connection, proxy_id: Option<&str>) -> BrowserResult<()> {
    let Some(proxy_id) = proxy_id else {
        return Ok(());
    };
    if parse_plugin_proxy_id(proxy_id).is_some() {
        return Ok(());
    }
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM browser_proxy_library WHERE id=?1)",
            [proxy_id],
            |row| row.get(0),
        )
        .map_err(|_| storage())?;
    if !exists {
        return Err(invalid("Profile 模板绑定的代理不存在"));
    }
    Ok(())
}

fn clean_payload(
    db: &Connection,
    connection_id: &str,
    mut input: SaveProfileTemplateInput,
) -> BrowserResult<(String, String, bool, StoredTemplate)> {
    let name = clean_name(&input.name);
    if name.is_empty() {
        return Err(invalid("Profile 模板名称不能为空"));
    }
    let id = match clean_id(input.id.take(), 128) {
        Some(id) => {
            Uuid::parse_str(&id).map_err(|_| invalid("Profile 模板标识无效"))?;
            id
        }
        None => Uuid::new_v4().to_string(),
    };
    let folder_id = input
        .folder_id
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    validate_folder(db, connection_id, folder_id.as_deref())?;
    let tag_ids = input
        .tag_ids
        .iter()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect::<Vec<_>>();
    validate_tags(db, connection_id, &tag_ids)?;
    let source_preset_id = clean_id(input.source_preset_id.take(), 128);
    if source_preset_id.as_deref().is_some_and(|value| {
        !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    }) {
        return Err(invalid("Profile 模板的指纹来源标识无效"));
    }
    let source_os = clean_source_os(input.source_os.take())?;
    let settings = normalize_settings(input.settings)?;
    if let Some(raw) = settings.extra_launch_args.as_deref() {
        let policy = super::workbench_settings::read_from_connection(db)
            .map_err(|_| invalid("无法读取启动参数允许清单"))?
            .shardbrowser_launch_arg_allowlist;
        super::launch_args::parse_with_allowlist(raw, &policy).map_err(invalid)?;
    }
    validate_proxy(db, settings.proxy_id.as_deref())?;
    Ok((
        id,
        name,
        input.is_default,
        StoredTemplate {
            folder_id,
            tag_ids,
            source_preset_id,
            source_os,
            settings,
        },
    ))
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| i64::try_from(duration.as_secs()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

fn row_template(
    connection_id: &str,
    id: String,
    name: String,
    is_default: bool,
    record: String,
    updated_at: i64,
) -> BrowserResult<ProfileTemplate> {
    let record: StoredTemplate = serde_json::from_str(&record).map_err(|_| storage())?;
    Ok(ProfileTemplate {
        id,
        connection_id: connection_id.to_string(),
        name,
        is_default,
        folder_id: record.folder_id,
        tag_ids: record.tag_ids,
        source_preset_id: record.source_preset_id,
        source_os: record.source_os,
        settings: record.settings,
        updated_at,
    })
}

pub(crate) fn list_at(path: &Path, connection_id: &str) -> BrowserResult<Vec<ProfileTemplate>> {
    let db = open_database(path).map_err(|_| storage())?;
    ensure_connection(&db, connection_id)?;
    let mut statement = db
        .prepare(
            "SELECT id,name,is_default,record_json,updated_at
             FROM profile_templates WHERE connection_id=?1
             ORDER BY is_default DESC,name COLLATE NOCASE,id",
        )
        .map_err(|_| storage())?;
    statement
        .query_map([connection_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, bool>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|_| storage())?
        .map(|row| {
            let (id, name, is_default, record, updated_at) = row.map_err(|_| storage())?;
            row_template(connection_id, id, name, is_default, record, updated_at)
        })
        .collect()
}

pub(crate) fn get_at(path: &Path, connection_id: &str, id: &str) -> BrowserResult<ProfileTemplate> {
    Uuid::parse_str(id).map_err(|_| invalid("Profile 模板标识无效"))?;
    let db = open_database(path).map_err(|_| storage())?;
    ensure_connection(&db, connection_id)?;
    db.query_row(
        "SELECT id,name,is_default,record_json,updated_at
         FROM profile_templates WHERE connection_id=?1 AND id=?2",
        params![connection_id, id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, bool>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        },
    )
    .optional()
    .map_err(|_| storage())?
    .ok_or_else(|| BrowserError::new("template_missing", "Profile 模板不存在或已被删除"))
    .and_then(|(id, name, is_default, record, updated_at)| {
        row_template(connection_id, id, name, is_default, record, updated_at)
    })
}

fn object<'a>(config: &'a mut Value, key: &str) -> &'a mut serde_json::Map<String, Value> {
    if !config.get(key).is_some_and(Value::is_object) {
        config[key] = json!({});
    }
    config
        .get_mut(key)
        .and_then(Value::as_object_mut)
        .expect("object was just created")
}

fn apply_locale(config: &mut Value, locale: &str) {
    let base = locale.split('-').next().unwrap_or(locale);
    let languages = if base == locale {
        vec![locale]
    } else {
        vec![locale, base]
    };
    let accept_language = if base == locale {
        locale.to_string()
    } else {
        format!("{locale},{base};q=0.9")
    };
    let navigator = object(config, "navigator");
    navigator.insert("language".into(), json!(locale));
    navigator.insert("languages".into(), json!(languages));
    navigator.insert("accept_language".into(), json!(accept_language));
    config["icu_locale"] = json!(locale);
}

fn apply_noise(config: &mut Value, settings: &ProfileTemplateSettings) {
    let noise = object(config, "noise");
    for (key, mode) in [
        ("canvas", settings.noise_canvas.as_deref()),
        ("webgl", settings.noise_webgl.as_deref()),
        ("audio", settings.noise_audio.as_deref()),
        ("client_rects", settings.noise_client_rects.as_deref()),
        ("sensors", settings.noise_sensors.as_deref()),
        ("fonts", settings.noise_fonts.as_deref()),
    ] {
        let Some(mode) = mode else {
            continue;
        };
        let enabled = mode == "auto";
        let vector = noise
            .entry(key.to_owned())
            .or_insert_with(|| json!({"enabled": false, "seed": 0}));
        let Some(vector) = vector.as_object_mut() else {
            continue;
        };
        vector.insert("enabled".into(), json!(enabled));
        vector.insert("seed".into(), json!(0));
        if enabled && key == "webgl" {
            vector.insert("intensity".into(), json!(0.0005));
        }
        if enabled && key == "client_rects" {
            vector.insert("max_offset".into(), json!(1));
        }
    }
}

/// Apply the form-level template settings to a freshly generated fingerprint.
/// Identity fields remain the generated payload's responsibility; this only
/// writes the options the operator chose in the shared Profile form.
pub(crate) fn apply_settings(
    config: &mut Value,
    settings: &ProfileTemplateSettings,
) -> BrowserResult<()> {
    if let Some(timezone) = settings.timezone.as_deref() {
        config["timezone"] = json!(timezone);
    }
    if let Some(language) = settings.language.as_deref() {
        apply_locale(config, language);
    }
    if settings.ui_language.as_deref() == Some("profile") {
        config["ui_language"] = json!("profile");
    } else if settings.ui_language.is_some()
        && let Some(object) = config.as_object_mut()
    {
        object.remove("ui_language");
    }
    if let Some(webrtc) = settings.webrtc.as_deref() {
        config["webrtc"] = json!(webrtc);
    }
    if let Some(do_not_track) = settings.do_not_track {
        object(config, "navigator").insert(
            "do_not_track".into(),
            if do_not_track {
                json!("1")
            } else {
                Value::Null
            },
        );
    }
    apply_noise(config, settings);
    if let Some(ports) = settings.blocked_ports.as_ref() {
        config["blocked_ports"] = json!(ports);
    }
    if let Some(mode) = settings.geo_mode.as_deref() {
        config["geolocation"] = if mode == "manual" {
            json!({
                "mode": "manual",
                "latitude": settings.geo_lat,
                "longitude": settings.geo_lng,
                "accuracy": settings.geo_accuracy,
            })
        } else {
            json!({"mode": "auto"})
        };
    }
    if settings.media_audio_in.is_some()
        || settings.media_audio_out.is_some()
        || settings.media_video_in.is_some()
        || settings.media_video_labels.is_some()
    {
        let media = object(config, "media_devices");
        if let Some(value) = settings.media_audio_in {
            media.insert("audio_input_count".into(), json!(value));
        }
        if let Some(value) = settings.media_audio_out {
            media.insert("audio_output_count".into(), json!(value));
        }
        if let Some(value) = settings.media_video_in {
            media.insert("video_input_count".into(), json!(value));
        }
        if let Some(labels) =
            normalize_camera_labels(settings.media_video_labels.clone(), settings.media_video_in)?
        {
            media.insert("video_input_labels".into(), json!(labels));
        } else if settings.media_video_in == Some(0) {
            media.remove("video_input_labels");
        }
    }
    if let Some(refresh_rate) = settings.refresh_rate {
        if !(1..=1_000).contains(&refresh_rate) {
            return Err(invalid("Profile 模板的刷新率应为 1 至 1000 Hz"));
        }
        object(config, "screen").insert("refresh_rate".into(), json!(refresh_rate));
    }
    if settings.keep_focus == Some(true) || settings.maximized == Some(true) {
        let window = object(config, "window");
        if settings.keep_focus == Some(true) {
            window.insert("keep_focus".into(), json!(true));
        }
        if settings.maximized == Some(true) {
            window.insert("maximized".into(), json!(true));
        }
    }
    Ok(())
}

pub fn list(connection_id: &str, app: &AppHandle) -> BrowserResult<Vec<ProfileTemplate>> {
    list_at(&app_database_path(app)?, connection_id)
}

pub(crate) fn save_at(
    path: &Path,
    connection_id: &str,
    input: SaveProfileTemplateInput,
) -> BrowserResult<ProfileTemplate> {
    let mut db = open_database(path).map_err(|_| storage())?;
    ensure_connection(&db, connection_id)?;
    let (id, name, is_default, stored) = clean_payload(&db, connection_id, input)?;
    let record = serde_json::to_string(&stored).map_err(|_| storage())?;
    let updated_at = now();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| storage())?;
    ensure_connection(&tx, connection_id)?;
    let other_connection: Option<String> = tx
        .query_row(
            "SELECT connection_id FROM profile_templates WHERE id=?1",
            [&id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| storage())?;
    if other_connection
        .as_deref()
        .is_some_and(|current| current != connection_id)
    {
        return Err(invalid("Profile 模板标识已被其他 Workspace 使用"));
    }
    let clash: bool = tx
        .query_row(
            "SELECT EXISTS(
               SELECT 1 FROM profile_templates
               WHERE connection_id=?1 AND name=?2 COLLATE NOCASE AND id<>?3
             )",
            params![connection_id, name, id],
            |row| row.get(0),
        )
        .map_err(|_| storage())?;
    if clash {
        return Err(invalid("同名 Profile 模板已存在"));
    }
    if is_default {
        tx.execute(
            "UPDATE profile_templates SET is_default=0
             WHERE connection_id=?1 AND id<>?2",
            params![connection_id, id],
        )
        .map_err(|_| storage())?;
    }
    tx.execute(
        "INSERT INTO profile_templates(id,connection_id,name,is_default,record_json,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name,
           is_default=excluded.is_default,
           record_json=excluded.record_json,
           updated_at=excluded.updated_at
         WHERE profile_templates.connection_id=excluded.connection_id",
        params![id, connection_id, name, is_default, record, updated_at],
    )
    .map_err(|_| storage())?;
    tx.commit().map_err(|_| storage())?;
    Ok(ProfileTemplate {
        id,
        connection_id: connection_id.to_string(),
        name,
        is_default,
        folder_id: stored.folder_id,
        tag_ids: stored.tag_ids,
        source_preset_id: stored.source_preset_id,
        source_os: stored.source_os,
        settings: stored.settings,
        updated_at,
    })
}

pub fn save(
    connection_id: &str,
    input: SaveProfileTemplateInput,
    app: &AppHandle,
) -> BrowserResult<ProfileTemplate> {
    save_at(&app_database_path(app)?, connection_id, input)
}

pub(crate) fn delete_at(path: &Path, connection_id: &str, id: &str) -> BrowserResult<()> {
    if Uuid::parse_str(id).is_err() {
        return Err(invalid("Profile 模板标识无效"));
    }
    let db = open_database(path).map_err(|_| storage())?;
    ensure_connection(&db, connection_id)?;
    let changed = db
        .execute(
            "DELETE FROM profile_templates WHERE connection_id=?1 AND id=?2",
            params![connection_id, id],
        )
        .map_err(|_| storage())?;
    if changed == 0 {
        return Err(BrowserError::new(
            "template_missing",
            "Profile 模板不存在或已被删除",
        ));
    }
    Ok(())
}

pub fn delete(connection_id: &str, id: &str, app: &AppHandle) -> BrowserResult<()> {
    delete_at(&app_database_path(app)?, connection_id, id)
}

#[tauri::command]
pub async fn browser_profile_template_list(
    app: AppHandle,
    connection_id: String,
) -> BrowserResult<Vec<ProfileTemplate>> {
    tauri::async_runtime::spawn_blocking(move || list(&connection_id, &app))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "Profile 模板任务中断"))?
}

#[tauri::command]
pub async fn browser_profile_template_save(
    app: AppHandle,
    connection_id: String,
    template: SaveProfileTemplateInput,
) -> BrowserResult<ProfileTemplate> {
    tauri::async_runtime::spawn_blocking(move || save(&connection_id, template, &app))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "Profile 模板任务中断"))?
}

#[tauri::command]
pub async fn browser_profile_template_delete(
    app: AppHandle,
    connection_id: String,
    id: String,
) -> BrowserResult<()> {
    tauri::async_runtime::spawn_blocking(move || delete(&connection_id, &id, &app))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "Profile 模板任务中断"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_trimmed_collapsed_and_capped() {
        assert_eq!(clean_name("  Ads   base  "), "Ads base");
        assert_eq!(
            clean_name(&"x".repeat(NAME_MAX + 10)).chars().count(),
            NAME_MAX
        );
        assert!(clean_name("   ").is_empty());
    }

    #[test]
    fn template_settings_drop_private_or_unknown_shapes() {
        let settings = normalize_settings(ProfileTemplateSettings {
            timezone: Some("  Europe/Paris  ".into()),
            color: Some("#AABBCC".into()),
            extensions: Some(vec![" ext-one ".into(), "ext-one".into()]),
            extra_launch_args: Some(" --disable-background-timer-throttling ".into()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(settings.timezone.as_deref(), Some("Europe/Paris"));
        assert_eq!(settings.color.as_deref(), Some("#aabbcc"));
        assert_eq!(settings.extensions, Some(vec!["ext-one".into()]));
        assert_eq!(
            settings.extra_launch_args.as_deref(),
            Some("--disable-background-timer-throttling")
        );
        assert!(
            serde_json::to_value(ProfileTemplateSettings::default())
                .unwrap()
                .as_object()
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn invalid_modes_and_ranges_are_refused() {
        assert!(
            normalize_settings(ProfileTemplateSettings {
                webrtc: Some("sometimes".into()),
                ..Default::default()
            })
            .is_err()
        );
        assert!(
            normalize_settings(ProfileTemplateSettings {
                geo_lat: Some(91.0),
                ..Default::default()
            })
            .is_err()
        );
        assert!(
            normalize_settings(ProfileTemplateSettings {
                color: Some("blue".into()),
                ..Default::default()
            })
            .is_err()
        );
        assert!(
            normalize_settings(ProfileTemplateSettings {
                shardbrowser_camera: Some("camera".into()),
                ..Default::default()
            })
            .is_err()
        );
        assert!(
            normalize_settings(ProfileTemplateSettings {
                media_video_in: Some(1),
                media_video_labels: Some(vec!["one".into(), "two".into()]),
                ..Default::default()
            })
            .is_err()
        );
    }

    #[test]
    fn camera_labels_are_trimmed_padded_and_capped() {
        let normalized = normalize_camera_labels(
            Some(vec![
                "  ".into(),
                format!("  {}  ", "x".repeat(MAX_CAMERA_LABEL_CHARS + 20)),
            ]),
            Some(3),
        )
        .unwrap()
        .unwrap();
        assert_eq!(normalized.len(), 3);
        assert_eq!(normalized[0], "");
        assert_eq!(normalized[1].chars().count(), MAX_CAMERA_LABEL_CHARS);
        assert_eq!(normalized[2], "");
        assert_eq!(
            normalize_camera_labels(Some(vec!["".into(), "   ".into()]), None).unwrap(),
            None
        );
    }

    #[test]
    fn settings_apply_to_the_generated_fingerprint_shape() {
        let mut config = json!({
            "ui_language": "profile",
            "navigator": {"do_not_track": "1"}
        });
        apply_settings(
            &mut config,
            &ProfileTemplateSettings {
                timezone: Some("Europe/Paris".into()),
                language: Some("fr-FR".into()),
                ui_language: Some("system".into()),
                webrtc: Some("tcp_only".into()),
                do_not_track: Some(false),
                noise_canvas: Some("auto".into()),
                blocked_ports: Some(vec![9222, 3000]),
                geo_mode: Some("manual".into()),
                geo_lat: Some(48.8566),
                geo_lng: Some(2.3522),
                geo_accuracy: Some(25),
                media_audio_in: Some(2),
                media_video_in: Some(2),
                media_video_labels: Some(vec!["".into(), " Logitech HD Pro Webcam C920 ".into()]),
                refresh_rate: Some(120),
                keep_focus: Some(true),
                maximized: Some(true),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(config["timezone"], "Europe/Paris");
        assert!(config.get("ui_language").is_none());
        assert_eq!(config["webrtc"], "tcp_only");
        assert!(config["navigator"]["do_not_track"].is_null());
        assert_eq!(config["noise"]["canvas"]["enabled"], true);
        assert_eq!(config["navigator"]["language"], "fr-FR");
        assert_eq!(config["blocked_ports"], json!([9222, 3000]));
        assert_eq!(config["geolocation"]["latitude"], 48.8566);
        assert_eq!(config["media_devices"]["audio_input_count"], 2);
        assert_eq!(config["media_devices"]["video_input_count"], 2);
        assert_eq!(
            config["media_devices"]["video_input_labels"],
            json!(["", "Logitech HD Pro Webcam C920"])
        );
        assert_eq!(config["screen"]["refresh_rate"], 120);
        assert_eq!(config["window"]["keep_focus"], true);
        assert_eq!(config["window"]["maximized"], true);
    }

    #[test]
    fn source_os_is_canonical_and_rejects_free_form_values() {
        assert_eq!(
            clean_source_os(Some(" win ".into())).unwrap().as_deref(),
            Some("Windows")
        );
        assert_eq!(
            clean_source_os(Some("Mac OS".into())).unwrap().as_deref(),
            Some("macOS")
        );
        assert_eq!(
            clean_source_os(Some("phone".into())).unwrap().as_deref(),
            Some("Android")
        );
        assert_eq!(clean_source_os(Some("  ".into())).unwrap(), None);
        assert!(clean_source_os(Some("FreeBSD".into())).is_err());
    }
}
