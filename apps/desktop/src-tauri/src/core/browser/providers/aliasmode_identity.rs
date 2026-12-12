use crate::core::browser::provider::{BrowserError, BrowserResult};
use crate::core::window_store::{ALIASMODE_GPU_ANCHORS, WindowSettings};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
#[cfg(any(
    all(target_os = "macos", target_arch = "x86_64"),
    target_os = "windows"
))]
use std::process::Command;
use std::sync::OnceLock;

const CHROMIUM_HOST_GPU_ANCHOR: &str = "host";

/// Official AliasMode Firefox `DROPPED_LAUNCH_KEYS`: must never be sent in `CAMOU_CONFIG_n`.
pub const DROPPED_FIREFOX_LAUNCH_KEYS: &[&str] = &[
    "canvas:seed",
    "fonts:spacing_seed",
    "window.screenX",
    "window.screenY",
    "navigator.globalPrivacyControl",
    "audio:seed",
];

/// GPU families measured in AliasMode Chromium 159.
const CHROMIUM_GPU_ANCHORS_BY_KEY: &[(&str, &str)] = &[
    ("windows-intel", "windows-d3d11-intel-79dfeb5b4f99"),
    ("windows-nvidia", "windows-d3d11-nvidia-0947761dfbe9"),
    ("windows-qualcomm", "windows-d3d11-qualcomm-6388f9914f3f"),
    ("macos-apple", "macos-metal-apple-850a91233555"),
    ("linux-nvidia", "linux-vulkan-nvidia-adf287b8f0ee"),
];

const CHROMIUM_HOST_GPU_FAMILIES: &[&str] = &[
    "windows-amd",
    "linux-intel",
    "linux-amd",
    "macos-intel",
    "macos-amd",
];

const REQUIRED_SCHEMA_KEYS: &[&str] = &[
    "navigator.userAgent",
    "navigator.platform",
    "screen.width",
    "screen.height",
    "webGl:vendor",
    "webGl:renderer",
    "timezone",
];

/// Built-in fallback schema mirroring `aliasmode/aliasmode-firefox` (`engine/159-port` `browser/settings/properties.json`)
/// for archives or legacy installs that do not ship `properties.json` beside the binary.
const BUILTIN_FIREFOX_PROPERTIES_JSON: &str = r#"[
  {"property": "navigator.userAgent", "type": "str"},
  {"property": "navigator.appVersion", "type": "str"},
  {"property": "navigator.platform", "type": "str"},
  {"property": "navigator.oscpu", "type": "str"},
  {"property": "navigator.language", "type": "str"},
  {"property": "navigator.hardwareConcurrency", "type": "uint"},
  {"property": "navigator.maxTouchPoints", "type": "uint"},
  {"property": "navigator.doNotTrack", "type": "str"},
  {"property": "headers.User-Agent", "type": "str"},
  {"property": "screen.width", "type": "uint"},
  {"property": "screen.height", "type": "uint"},
  {"property": "screen.availLeft", "type": "int"},
  {"property": "screen.availTop", "type": "int"},
  {"property": "screen.availWidth", "type": "uint"},
  {"property": "screen.availHeight", "type": "uint"},
  {"property": "screen.colorDepth", "type": "uint"},
  {"property": "screen.pixelDepth", "type": "uint"},
  {"property": "window.outerWidth", "type": "uint"},
  {"property": "window.outerHeight", "type": "uint"},
  {"property": "window.innerWidth", "type": "uint"},
  {"property": "window.innerHeight", "type": "uint"},
  {"property": "window.devicePixelRatio", "type": "double"},
  {"property": "webGl:vendor", "type": "str"},
  {"property": "webGl:renderer", "type": "str"},
  {"property": "timezone", "type": "str"},
  {"property": "locale:language", "type": "str"},
  {"property": "locale:region", "type": "str"},
  {"property": "locale:script", "type": "str"},
  {"property": "locale:all", "type": "str"},
  {"property": "geolocation:latitude", "type": "double"},
  {"property": "geolocation:longitude", "type": "double"},
  {"property": "geolocation:accuracy", "type": "double"},
  {"property": "webrtc:ipv4", "type": "str"},
  {"property": "webrtc:ipv6", "type": "str"},
  {"property": "fonts", "type": "array"},
  {"property": "voices", "type": "array"},
  {"property": "voices:blockIfNotDefined", "type": "bool"},
  {"property": "mediaDevices:enabled", "type": "bool"},
  {"property": "mediaDevices:micros", "type": "uint"},
  {"property": "mediaDevices:webcams", "type": "uint"},
  {"property": "mediaDevices:speakers", "type": "uint"},
  {"property": "mediaDevices:microphoneLabels", "type": "array"},
  {"property": "mediaDevices:microphoneGroups", "type": "array"},
  {"property": "mediaDevices:webcamLabels", "type": "array"},
  {"property": "mediaDevices:webcamGroups", "type": "array"},
  {"property": "mediaDevices:speakerLabels", "type": "array"},
  {"property": "mediaDevices:speakerGroups", "type": "array"},
  {"property": "aliasmode:canvasSeed", "type": "uint"},
  {"property": "aliasmode:textSeed", "type": "uint"},
  {"property": "aliasmode:windowLabel", "type": "str"},
  {"property": "aliasmode:fontsDir", "type": "str"},
  {"property": "aliasmode:webrtcFakeIce", "type": "bool"},
  {"property": "network:ipv4Only", "type": "bool"}
]"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PropertyKind {
    Str,
    Bool,
    Int,
    Uint,
    Double,
    Array,
    Dict,
}

impl PropertyKind {
    fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "str" | "string" => Some(Self::Str),
            "bool" | "boolean" => Some(Self::Bool),
            "int" | "int32" | "int64" => Some(Self::Int),
            "uint" | "uint32" | "uint64" => Some(Self::Uint),
            "double" | "float" | "number" => Some(Self::Double),
            "array" | "list" => Some(Self::Array),
            "dict" | "object" | "map" => Some(Self::Dict),
            _ => None,
        }
    }

    fn matches(self, value: &Value) -> bool {
        match self {
            Self::Str => value.is_string(),
            Self::Bool => value.is_boolean(),
            Self::Int => value.as_i64().is_some(),
            Self::Uint => value.as_u64().is_some(),
            Self::Double => value.is_number(),
            Self::Array => value.is_array(),
            Self::Dict => value.is_object(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct PropertySchema {
    properties: HashMap<String, PropertyKind>,
}

pub fn validate_properties_file(path: &Path) -> Result<(), String> {
    PropertySchema::from_file(path).map(|_| ())
}

impl PropertySchema {
    pub fn builtin_default() -> Self {
        Self::from_bytes(BUILTIN_FIREFOX_PROPERTIES_JSON.as_bytes())
            .expect("builtin AliasMode Firefox properties schema must be valid")
    }

    pub fn from_file(path: &Path) -> Result<Self, String> {
        let meta = fs::symlink_metadata(path).map_err(|_| "无法读取 properties.json")?;
        if !meta.is_file() || meta.len() == 0 || meta.len() > 2 * 1024 * 1024 {
            return Err("properties.json 大小或类型无效".into());
        }
        let bytes = fs::read(path).map_err(|_| "无法读取 properties.json")?;
        Self::from_bytes(&bytes)
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
        let parsed: Value =
            serde_json::from_slice(bytes).map_err(|_| "properties.json 不是有效的 JSON")?;
        let mut properties = HashMap::new();
        match parsed {
            Value::Array(items) => {
                for item in items {
                    let Some(obj) = item.as_object() else {
                        continue;
                    };
                    // AliasMode Firefox 159 properties.json marks deprecated entries with `"removed"`.
                    if obj.get("removed").is_some_and(|value| !value.is_null()) {
                        continue;
                    }
                    let Some(name) = obj.get("property").and_then(Value::as_str) else {
                        continue;
                    };
                    let Some(kind_raw) = obj.get("type").and_then(Value::as_str) else {
                        continue;
                    };
                    let kind = PropertyKind::parse(kind_raw)
                        .ok_or_else(|| format!("properties.json 包含未知属性类型: {kind_raw}"))?;
                    properties.insert(name.to_string(), kind);
                }
            }
            Value::Object(entries) => {
                for (name, spec) in entries {
                    if spec.get("removed").is_some_and(|value| !value.is_null()) {
                        continue;
                    }
                    let kind_raw = spec
                        .as_str()
                        .or_else(|| spec.get("type").and_then(Value::as_str))
                        .ok_or("properties.json 条目缺少 type 字段")?;
                    let kind = PropertyKind::parse(kind_raw)
                        .ok_or_else(|| format!("properties.json 包含未知属性类型: {kind_raw}"))?;
                    properties.insert(name, kind);
                }
            }
            _ => return Err("properties.json 顶层结构无效".into()),
        }
        for &required in REQUIRED_SCHEMA_KEYS {
            if !properties.contains_key(required) {
                return Err(format!("properties.json 缺少核心指纹字段: {required}"));
            }
        }
        Ok(Self { properties })
    }

    pub fn insert_checked(
        &self,
        map: &mut Map<String, Value>,
        key: &str,
        value: Value,
        mandatory: bool,
    ) -> BrowserResult<()> {
        if DROPPED_FIREFOX_LAUNCH_KEYS.contains(&key) {
            return Ok(());
        }
        let Some(&kind) = self.properties.get(key) else {
            if mandatory {
                return Err(BrowserError::new(
                    "invalid_config",
                    format!("当前 AliasMode Firefox 内核不支持必需的指纹属性: {key}"),
                ));
            }
            return Ok(());
        };
        let coerced = match kind {
            PropertyKind::Double => match &value {
                Value::Number(num) => {
                    let float = num.as_f64().ok_or_else(|| {
                        BrowserError::new("invalid_config", format!("指纹属性数值无效: {key}"))
                    })?;
                    json!(float)
                }
                _ => value,
            },
            _ => value,
        };
        if !kind.matches(&coerced) {
            return Err(BrowserError::new(
                "invalid_config",
                format!("AliasMode Firefox 指纹属性类型与内核契约不匹配: {key}"),
            ));
        }
        map.insert(key.to_string(), coerced);
        Ok(())
    }
}

/// Frozen GPU / media-table decision for an AliasMode Chromium profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenChromiumIdentity {
    pub target_os: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gpu_vendor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gpu_anchor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_catalogue: Option<u8>,
}

/// Frozen coherent identity for an AliasMode Firefox profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenFirefoxIdentity {
    pub target_os: String,
    pub firefox_major: u32,
    pub user_agent: String,
    pub app_version: String,
    pub platform: String,
    pub oscpu: String,
    pub hardware_concurrency: u8,
    pub max_touch_points: u8,
    pub webgl_vendor: String,
    pub webgl_renderer: String,
    pub fonts: Vec<String>,
    pub canvas_seed: u32,
    pub text_seed: u32,
    pub media_micros: Vec<(String, String)>,
    pub media_webcams: Vec<(String, String)>,
    pub media_speakers: Vec<(String, String)>,
}

#[derive(Debug, Clone)]
pub struct ResolvedGeoIp {
    pub ip: String,
    pub timezone: String,
    pub country_code: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

pub fn host_os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

pub fn host_arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else if cfg!(target_arch = "x86_64") {
        "x64"
    } else {
        "unknown"
    }
}

pub fn host_cores() -> u8 {
    std::thread::available_parallelism()
        .map(|n| n.get().min(64) as u8)
        .unwrap_or(4)
}

pub fn resolve_target_os(configured: &str) -> BrowserResult<&'static str> {
    match configured {
        "host" => Ok(host_os()),
        "windows" => Ok("windows"),
        "macos" => Ok("macos"),
        "linux" => Ok("linux"),
        _ => Err(BrowserError::new(
            "invalid_config",
            "不支持的操作系统伪装目标",
        )),
    }
}

/// Whether this host's AliasMode Chromium build supports `--fingerprint-geolocation`,
/// `--aliasmode-closed-loopback-ports`, and `--fingerprint-media-catalogue`.
pub fn chromium_has_exit_switches() -> bool {
    cfg!(any(target_os = "windows", target_os = "linux"))
}

/// Mulberry32 fraction in `[0, 1)`, matching upstream `fingerprint.ts`.
pub fn seed_fraction(seed: u32) -> f64 {
    let mut mixed = seed.wrapping_add(0x6D2B_79F5);
    mixed = (mixed ^ (mixed >> 15)).wrapping_mul(mixed | 1);
    mixed ^= mixed.wrapping_add((mixed ^ (mixed >> 7)).wrapping_mul(mixed | 61));
    let out = mixed ^ (mixed >> 14);
    (out as f64) / 4_294_967_296.0
}

struct MulberryStream {
    state: u32,
}

impl MulberryStream {
    fn new(seed: u32) -> Self {
        Self { state: seed }
    }

    fn next_f64(&mut self) -> f64 {
        let value = seed_fraction(self.state);
        self.state = self.state.wrapping_add(0x6D2B_79F5);
        value
    }

    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        let idx = ((self.next_f64() * items.len() as f64) as usize).min(items.len() - 1);
        &items[idx]
    }
}

static HOST_GPU_CACHE: OnceLock<Option<String>> = OnceLock::new();

pub fn detect_host_gpu_vendor() -> Option<&'static str> {
    HOST_GPU_CACHE
        .get_or_init(detect_host_gpu_vendor_uncached)
        .as_deref()
        .and_then(|s| match s {
            "apple" => Some("apple"),
            "intel" => Some("intel"),
            "nvidia" => Some("nvidia"),
            "amd" => Some("amd"),
            "qualcomm" => Some("qualcomm"),
            _ => None,
        })
}

fn detect_host_gpu_vendor_uncached() -> Option<String> {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        Some("apple".into())
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        let output = Command::new("/usr/sbin/system_profiler")
            .args(["SPDisplaysDataType", "-json"])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
        if text.contains("radeon") || text.contains("amd") || text.contains("ati") {
            return Some("amd".into());
        }
        if text.contains("intel") {
            return Some("intel".into());
        }
        None
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let powershell = Path::new(&system_root)
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        let output = Command::new(powershell)
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-CimInstance Win32_VideoController -ErrorAction Stop | Select-Object PNPDeviceID, CurrentHorizontalResolution | ConvertTo-Json -Compress",
            ])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        parse_windows_gpu_vendor(&String::from_utf8_lossy(&output.stdout))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        None
    }
}

#[cfg(any(target_os = "windows", test))]
fn parse_windows_gpu_vendor(raw: &str) -> Option<String> {
    let parsed: Value = serde_json::from_str(raw.trim()).ok()?;
    let adapters: Vec<&Value> = match &parsed {
        Value::Array(items) => items.iter().collect(),
        Value::Object(_) => vec![&parsed],
        _ => return None,
    };
    let vendor_of = |adapter: &Value| -> Option<&'static str> {
        let id = adapter.get("PNPDeviceID")?.as_str()?.to_ascii_uppercase();
        if id.starts_with("ACPI\\QCOM") {
            return Some("qualcomm");
        }
        let rest = id.strip_prefix("PCI\\VEN_")?;
        let ven = rest.get(..4)?.to_ascii_lowercase();
        match ven.as_str() {
            "10de" => Some("nvidia"),
            "8086" => Some("intel"),
            "1002" | "1022" => Some("amd"),
            "5143" => Some("qualcomm"),
            _ => None,
        }
    };
    let known: Vec<(&Value, &'static str)> = adapters
        .into_iter()
        .filter_map(|adapter| vendor_of(adapter).map(|v| (adapter, v)))
        .collect();
    if let Some((_, vendor)) = known.iter().find(|(adapter, _)| {
        adapter
            .get("CurrentHorizontalResolution")
            .and_then(Value::as_u64)
            .is_some_and(|w| w > 0)
    }) {
        return Some((*vendor).to_string());
    }
    known.first().map(|(_, v)| (*v).to_string())
}

pub fn generate_frozen_chromium_identity(
    settings: &WindowSettings,
) -> BrowserResult<FrozenChromiumIdentity> {
    let target_os = resolve_target_os(&settings.operating_system)?;
    if host_os() == "windows" && target_os == "macos" {
        return Err(BrowserError::new(
            "invalid_config",
            "Windows 主机上的 AliasMode Chromium 不支持伪装为 macOS（官方限制：会导致命令行超限与 GPU 崩溃）",
        ));
    }

    let alias = settings.aliasmode.as_ref();
    let media_catalogue = chromium_has_exit_switches().then_some(2_u8);

    if alias.and_then(|c| c.native_fingerprint) == Some(true) {
        return Ok(FrozenChromiumIdentity {
            target_os: target_os.into(),
            gpu_vendor: None,
            gpu_anchor: None,
            media_catalogue,
        });
    }

    let gpu_mode = alias.and_then(|c| c.gpu_mode.as_deref()).unwrap_or("auto");
    let (gpu_vendor, gpu_anchor) = match gpu_mode {
        "host" => (
            detect_host_gpu_vendor().map(str::to_string),
            Some(CHROMIUM_HOST_GPU_ANCHOR.to_string()),
        ),
        "anchor" => {
            let anchor = alias
                .and_then(|c| c.gpu_anchor.as_deref())
                .filter(|a| ALIASMODE_GPU_ANCHORS.contains(a))
                .ok_or_else(|| {
                    BrowserError::new("invalid_config", "GPU 锚点模式需要选择有效的 GPU 锚点")
                })?;
            if !anchor.starts_with(&format!("{target_os}-")) {
                return Err(BrowserError::new(
                    "invalid_config",
                    "所选 GPU 锚点与目标操作系统不匹配",
                ));
            }
            (None, Some(anchor.to_string()))
        }
        _ => {
            // Auto GPU-family rule matching upstream `newProfileGpuIdentity`.
            let detected = detect_host_gpu_vendor();
            if target_os == "macos" && host_os() == "macos" && host_arch() == "x64" {
                (
                    Some(detected.unwrap_or("unknown").to_string()),
                    Some(CHROMIUM_HOST_GPU_ANCHOR.to_string()),
                )
            } else if target_os == host_os() {
                if let Some(vendor) = detected {
                    let key = format!("{target_os}-{vendor}");
                    if let Some((_, anchor)) =
                        CHROMIUM_GPU_ANCHORS_BY_KEY.iter().find(|(k, _)| *k == key)
                    {
                        (Some(vendor.to_string()), Some((*anchor).to_string()))
                    } else if CHROMIUM_HOST_GPU_FAMILIES.contains(&key.as_str()) {
                        (
                            Some(vendor.to_string()),
                            Some(CHROMIUM_HOST_GPU_ANCHOR.to_string()),
                        )
                    } else {
                        (None, None)
                    }
                } else {
                    (None, None)
                }
            } else {
                (None, None)
            }
        }
    };

    Ok(FrozenChromiumIdentity {
        target_os: target_os.into(),
        gpu_vendor,
        gpu_anchor,
        media_catalogue,
    })
}

pub fn chromium_gpu_args(
    frozen: &FrozenChromiumIdentity,
    settings: &WindowSettings,
) -> Vec<String> {
    if settings
        .aliasmode
        .as_ref()
        .and_then(|c| c.native_fingerprint)
        == Some(true)
    {
        return Vec::new();
    }
    let Some(anchor) = frozen.gpu_anchor.as_deref() else {
        return Vec::new();
    };
    if anchor == CHROMIUM_HOST_GPU_ANCHOR {
        return if frozen.target_os == host_os() {
            vec!["--fingerprint-gpu-host".into()]
        } else {
            Vec::new()
        };
    }
    if anchor.starts_with(&format!("{}-", frozen.target_os)) {
        vec![format!("--fingerprint-anchor={anchor}")]
    } else {
        Vec::new()
    }
}

pub fn chromium_media_args(frozen: &FrozenChromiumIdentity) -> Vec<String> {
    if frozen.media_catalogue == Some(2) && chromium_has_exit_switches() {
        vec!["--fingerprint-media-catalogue=2".into()]
    } else {
        Vec::new()
    }
}

/// Minimum width 1024px prevents iphey from misclassifying Chrome as Naver Whale;
/// clamped so window never exceeds the virtual screen.
pub fn launch_window_size(screen_width: u16, screen_height: u16) -> (u16, u16) {
    let w = ((screen_width as f64) * 0.65).round() as u16;
    let h = ((screen_height as f64) * 0.90).round() as u16;
    (screen_width.min(w.max(1024)), screen_height.min(h.max(480)))
}

/// Deterministic 1-5 km offset around GeoIP coordinates so profiles behind the same proxy
/// do not sit at identical city-center coordinates.
pub fn profile_geolocation(seed: u32, lat: f64, lon: f64) -> (f64, f64, f64) {
    let angle = seed_fraction(seed ^ 0xA24B_AED4) * std::f64::consts::TAU;
    let km = 1.0 + seed_fraction(seed ^ 0x9E37_79B9) * 4.0;
    let dlat = (km * angle.cos()) / 111.32;
    let cos_lat = lat.to_radians().cos().abs().max(0.1);
    let dlon = (km * angle.sin()) / (111.32 * cos_lat);
    let final_lat = (lat + dlat).clamp(-89.9, 89.9);
    let final_lon = (lon + dlon).clamp(-179.9, 179.9);
    let accuracy = 20.0 + (seed_fraction(seed ^ 0x517C_C1B7) * 60.0).round();
    (
        (final_lat * 1_000_000.0).round() / 1_000_000.0,
        (final_lon * 1_000_000.0).round() / 1_000_000.0,
        accuracy,
    )
}

pub fn default_locale_for_country(country_code: &str) -> Option<&'static str> {
    match country_code.to_ascii_uppercase().as_str() {
        "US" => Some("en-US"),
        "GB" | "UK" => Some("en-GB"),
        "CA" => Some("en-CA"),
        "AU" => Some("en-AU"),
        "NZ" => Some("en-NZ"),
        "IE" => Some("en-IE"),
        "DE" => Some("de-DE"),
        "AT" => Some("de-AT"),
        "CH" => Some("de-CH"),
        "FR" => Some("fr-FR"),
        "BE" => Some("fr-BE"),
        "ES" => Some("es-ES"),
        "MX" => Some("es-MX"),
        "AR" => Some("es-AR"),
        "IT" => Some("it-IT"),
        "NL" => Some("nl-NL"),
        "PL" => Some("pl-PL"),
        "PT" => Some("pt-PT"),
        "BR" => Some("pt-BR"),
        "JP" => Some("ja-JP"),
        "KR" => Some("ko-KR"),
        "CN" => Some("zh-CN"),
        "TW" => Some("zh-TW"),
        "HK" => Some("zh-HK"),
        "SG" => Some("en-SG"),
        "RU" => Some("ru-RU"),
        "TR" => Some("tr-TR"),
        "SE" => Some("sv-SE"),
        "NO" => Some("nb-NO"),
        "DK" => Some("da-DK"),
        "FI" => Some("fi-FI"),
        "CZ" => Some("cs-CZ"),
        "LT" => Some("lt-LT"),
        "RO" => Some("ro-RO"),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// AliasMode Firefox 159 coherent identity, voices, media devices & prefs
// ---------------------------------------------------------------------------

const WINDOWS_WEBGL: &[(&str, &str)] = &[
    (
        "Google Inc. (NVIDIA)",
        "ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar",
    ),
    (
        "Google Inc. (Intel)",
        "ANGLE (Intel, Intel(R) HD Graphics 400 Direct3D11 vs_5_0 ps_5_0), or similar",
    ),
    (
        "Google Inc. (Intel)",
        "ANGLE (Intel, Intel(R) HD Graphics Direct3D11 vs_5_0 ps_5_0), or similar",
    ),
    (
        "Google Inc. (AMD)",
        "ANGLE (AMD, Radeon R9 200 Series Direct3D11 vs_5_0 ps_5_0), or similar",
    ),
];

const MACOS_APPLE_WEBGL: &[(&str, &str)] = &[("Apple", "Apple M1, or similar")];

const MACOS_INTEL_WEBGL: &[(&str, &str)] = &[
    (
        "Intel Inc.",
        "Intel(R) Iris(TM) Plus Graphics OpenGL Engine",
    ),
    (
        "ATI Technologies Inc.",
        "AMD Radeon Pro 5300M OpenGL Engine",
    ),
];

const LINUX_WEBGL: &[(&str, &str)] = &[
    ("Mesa", "Intel(R) UHD Graphics (ADL-S GT1)"),
    ("NVIDIA Corporation", "GeForce GTX 980/PCIe/SSE2"),
    (
        "AMD",
        "AMD Radeon Graphics (radeonsi, renoir, LLVM 15.0.7, DRM 3.54)",
    ),
];

const WINDOWS_FONTS: &[&str] = &[
    "Arial",
    "Arial Black",
    "Bahnschrift",
    "Calibri",
    "Cambria",
    "Cambria Math",
    "Candara",
    "Comic Sans MS",
    "Consolas",
    "Constantia",
    "Corbel",
    "Courier New",
    "Ebrima",
    "Franklin Gothic Medium",
    "Gabriola",
    "Gadugi",
    "Georgia",
    "Impact",
    "Ink Free",
    "Javanese Text",
    "Leelawadee UI",
    "Lucida Console",
    "Lucida Sans Unicode",
    "Malgun Gothic",
    "Marlett",
    "Microsoft Himalaya",
    "Microsoft JhengHei",
    "Microsoft New Tai Lue",
    "Microsoft PhagsPa",
    "Microsoft Sans Serif",
    "Microsoft Tai Le",
    "Microsoft YaHei",
    "Microsoft Yi Baiti",
    "MingLiU-ExtB",
    "Mongolian Baiti",
    "MS Gothic",
    "MV Boli",
    "Myanmar Text",
    "Nirmala UI",
    "Palatino Linotype",
    "Segoe MDL2 Assets",
    "Segoe Print",
    "Segoe Script",
    "Segoe UI",
    "Segoe UI Emoji",
    "Segoe UI Historic",
    "Segoe UI Symbol",
    "SimSun",
    "Sitka Text",
    "Sylfaen",
    "Symbol",
    "Tahoma",
    "Times New Roman",
    "Trebuchet MS",
    "Verdana",
    "Webdings",
    "Wingdings",
    "Yu Gothic",
];

const MACOS_FONTS: &[&str] = &[
    "American Typewriter",
    "Andale Mono",
    "Arial",
    "Arial Black",
    "Arial Narrow",
    "Arial Rounded MT Bold",
    "Avenir",
    "Avenir Next",
    "Baskerville",
    "Big Caslon",
    "Brush Script MT",
    "Chalkboard",
    "Chalkboard SE",
    "Chalkduster",
    "Charter",
    "Cochin",
    "Comic Sans MS",
    "Copperplate",
    "Courier",
    "Courier New",
    "Didot",
    "Futura",
    "Geneva",
    "Georgia",
    "Gill Sans",
    "Helvetica",
    "Helvetica Neue",
    "Herculanum",
    "Hiragino Sans",
    "Hoefler Text",
    "Impact",
    "Lucida Grande",
    "Luminari",
    "Marker Felt",
    "Menlo",
    "Monaco",
    "Noteworthy",
    "Optima",
    "Palatino",
    "Papyrus",
    "Phosphate",
    "PingFang SC",
    "Rockwell",
    "Savoye LET",
    "SignPainter",
    "Skia",
    "Snell Roundhand",
    "STIX Two Math",
    "STIX Two Text",
    "Tahoma",
    "Times",
    "Times New Roman",
    "Trebuchet MS",
    "Verdana",
    "Zapfino",
];

const LINUX_FONTS: &[&str] = &[
    "Arimo",
    "Arial",
    "Cantarell",
    "Courier New",
    "Cousine",
    "DejaVu Sans",
    "DejaVu Sans Mono",
    "DejaVu Serif",
    "Droid Sans Fallback",
    "FreeMono",
    "FreeSans",
    "FreeSerif",
    "Liberation Mono",
    "Liberation Sans",
    "Liberation Serif",
    "Noto Color Emoji",
    "Noto Mono",
    "Noto Sans",
    "Noto Sans CJK SC",
    "Noto Sans JP",
    "Noto Sans KR",
    "Noto Sans SC",
    "Noto Sans TC",
    "Noto Serif",
    "Times New Roman",
    "Tinos",
    "Ubuntu",
    "Ubuntu Mono",
];

type FirefoxMediaDeviceList = Vec<(String, String)>;
type FirefoxMediaDeviceSet = (
    FirefoxMediaDeviceList,
    FirefoxMediaDeviceList,
    FirefoxMediaDeviceList,
);

fn pick_firefox_media_devices(target_os: &str, rng: &mut MulberryStream) -> FirefoxMediaDeviceSet {
    match target_os {
        "macos" => {
            let built_in_mics = [
                "MacBook Pro Microphone",
                "MacBook Air Microphone",
                "Built-in Microphone",
            ];
            let built_in_outs = [
                "MacBook Pro Speakers",
                "MacBook Air Speakers",
                "Built-in Output",
            ];
            let cams = ["FaceTime HD Camera", "FaceTime HD Camera (Built-in)"];
            let mic = (*rng.pick(&built_in_mics)).to_string();
            let out = (*rng.pick(&built_in_outs)).to_string();
            let cam = (*rng.pick(&cams)).to_string();
            (
                vec![(mic, "hw-1".into())],
                vec![(cam, "hw-2".into())],
                vec![(out, "hw-1".into())],
            )
        }
        "linux" => {
            let mics = [
                "Built-in Audio Analog Stereo",
                "HDA Intel PCH Analog Stereo",
            ];
            let outs = [
                "Built-in Audio Analog Stereo",
                "Built-in Audio Digital Stereo (HDMI)",
            ];
            let cams = ["Integrated Camera", "HD WebCam"];
            let out = (*rng.pick(&outs)).to_string();
            let mic = (*rng.pick(&mics)).to_string();
            let mut m = vec![
                (mic, "hw-1".into()),
                (format!("Monitor of {out}"), "hw-1".into()),
            ];
            if rng.next_f64() < 0.25 {
                m.truncate(1);
            }
            let c = if rng.next_f64() < 0.55 {
                vec![((*rng.pick(&cams)).to_string(), "hw-2".into())]
            } else {
                Vec::new()
            };
            (m, c, vec![(out, "hw-1".into())])
        }
        _ => {
            let mics = [
                "Microphone Array (Realtek(R) Audio)",
                "Microphone (Realtek High Definition Audio)",
                "Microphone Array (Intel® Smart Sound Technology for Digital Microphones)",
            ];
            let outs = [
                "Speakers (Realtek(R) Audio)",
                "Speakers (Realtek High Definition Audio)",
                "Headphones (Realtek(R) Audio)",
            ];
            let cams = [
                "Integrated Webcam",
                "HP TrueVision HD Camera",
                "HD User Facing",
                "Logitech HD Webcam C270",
            ];
            let mic = (*rng.pick(&mics)).to_string();
            let out = (*rng.pick(&outs)).to_string();
            let cams_vec = if rng.next_f64() < 0.78 {
                vec![((*rng.pick(&cams)).to_string(), "hw-2".into())]
            } else {
                Vec::new()
            };
            (
                vec![(mic, "hw-1".into())],
                cams_vec,
                vec![(out, "hw-1".into())],
            )
        }
    }
}

fn firefox_voices_for(target_os: &str, locale: &str) -> Vec<Value> {
    let lang_lower = locale.to_ascii_lowercase();
    match target_os {
        "macos" => {
            let mut list: Vec<(&str, &str, &str)> = vec![
                (
                    "Samantha",
                    "en-US",
                    "com.apple.voice.compact.en-US.Samantha",
                ),
                ("Daniel", "en-GB", "com.apple.voice.compact.en-GB.Daniel"),
                ("Anna", "de-DE", "com.apple.voice.compact.de-DE.Anna"),
                ("Thomas", "fr-FR", "com.apple.voice.compact.fr-FR.Thomas"),
                ("Monica", "es-ES", "com.apple.voice.compact.es-ES.Monica"),
                ("Alice", "it-IT", "com.apple.voice.compact.it-IT.Alice"),
                ("Kyoko", "ja-JP", "com.apple.voice.compact.ja-JP.Kyoko"),
                (
                    "Tingting",
                    "zh-CN",
                    "com.apple.voice.compact.zh-CN.Tingting",
                ),
                ("Yuna", "ko-KR", "com.apple.voice.compact.ko-KR.Yuna"),
                ("Milena", "ru-RU", "com.apple.voice.compact.ru-RU.Milena"),
            ];
            let primary = lang_lower.split('-').next().unwrap_or("en");
            let default_idx = list
                .iter()
                .position(|(_, l, _)| l.eq_ignore_ascii_case(locale))
                .or_else(|| {
                    list.iter()
                        .position(|(_, l, _)| l.to_ascii_lowercase().starts_with(primary))
                })
                .unwrap_or(0);
            let default_entry = list.remove(default_idx);
            list.insert(0, default_entry);
            list.into_iter()
                .enumerate()
                .map(|(idx, (name, lang, id))| {
                    json!({
                        "name": name,
                        "lang": lang,
                        "voiceUri": format!("urn:moz-tts:osx:{id}"),
                        "isDefault": idx == 0,
                        "isLocalService": true,
                    })
                })
                .collect()
        }
        "linux" => vec![
            json!({
                "name": "English (America)",
                "lang": "en-US",
                "voiceUri": "urn:moz-tts:speechd:English%20(America)?en-US",
                "isDefault": false,
                "isLocalService": true,
            }),
            json!({
                "name": "English (Great Britain)",
                "lang": "en-GB",
                "voiceUri": "urn:moz-tts:speechd:English%20(Great%20Britain)?en-GB",
                "isDefault": false,
                "isLocalService": true,
            }),
        ],
        _ => {
            let mut entries: Vec<(&str, &str)> = vec![
                ("Microsoft David - English (United States)", "en-US"),
                ("Microsoft Zira - English (United States)", "en-US"),
                ("Microsoft Mark - English (United States)", "en-US"),
            ];
            if lang_lower.starts_with("zh") {
                entries.push(("Microsoft Huihui - Chinese (Simplified, PRC)", "zh-CN"));
                entries.push(("Microsoft Yaoyao - Chinese (Simplified, PRC)", "zh-CN"));
            } else if lang_lower.starts_with("de") {
                entries.push(("Microsoft Hedda - German (Germany)", "de-DE"));
            } else if lang_lower.starts_with("fr") {
                entries.push(("Microsoft Hortense - French (France)", "fr-FR"));
            } else if lang_lower.starts_with("ja") {
                entries.push(("Microsoft Haruka - Japanese (Japan)", "ja-JP"));
            } else if lang_lower.starts_with("ru") {
                entries.push(("Microsoft Irina - Russian (Russia)", "ru-RU"));
            }
            entries
                .into_iter()
                .map(|(name, lang)| {
                    json!({
                        "name": name,
                        "lang": lang,
                        "voiceUri": format!("urn:moz-tts:sapi:{name}?{lang}"),
                        "isDefault": false,
                        "isLocalService": true,
                    })
                })
                .collect()
        }
    }
}

pub fn generate_frozen_firefox_identity(
    seed: u32,
    firefox_major: u32,
    settings: &WindowSettings,
) -> BrowserResult<FrozenFirefoxIdentity> {
    let target_os = resolve_target_os(&settings.operating_system)?;
    let mut rng = MulberryStream::new(seed ^ 0x9E37_79B9);

    let (user_agent, app_version, platform, oscpu, fonts_slice) = match target_os {
        "macos" => (
            format!(
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:{firefox_major}.0) Gecko/20100101 Firefox/{firefox_major}.0"
            ),
            "5.0 (Macintosh)".to_string(),
            "MacIntel".to_string(),
            "Intel Mac OS X 10.15".to_string(),
            MACOS_FONTS,
        ),
        "linux" => (
            format!(
                "Mozilla/5.0 (X11; Linux x86_64; rv:{firefox_major}.0) Gecko/20100101 Firefox/{firefox_major}.0"
            ),
            "5.0 (X11)".to_string(),
            "Linux x86_64".to_string(),
            "Linux x86_64".to_string(),
            LINUX_FONTS,
        ),
        _ => (
            format!(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:{firefox_major}.0) Gecko/20100101 Firefox/{firefox_major}.0"
            ),
            "5.0 (Windows)".to_string(),
            "Win32".to_string(),
            "Windows NT 10.0; Win64; x64".to_string(),
            WINDOWS_FONTS,
        ),
    };

    let alias = settings.aliasmode.as_ref();
    let (webgl_vendor, webgl_renderer) = match (
        alias.and_then(|c| c.webgl_vendor.as_deref()),
        alias.and_then(|c| c.webgl_renderer.as_deref()),
    ) {
        (Some(v), Some(r)) => (v.trim().to_string(), r.trim().to_string()),
        _ => {
            let host_vendor = detect_host_gpu_vendor();
            let pool: &[(&str, &str)] = match target_os {
                "macos" => {
                    if host_os() == "macos" && host_arch() == "x64" {
                        MACOS_INTEL_WEBGL
                    } else {
                        MACOS_APPLE_WEBGL
                    }
                }
                "linux" => LINUX_WEBGL,
                _ => WINDOWS_WEBGL,
            };
            let matched: Vec<&(&str, &str)> = host_vendor
                .filter(|_| target_os == host_os())
                .map(|vendor| {
                    pool.iter()
                        .filter(|(v, r)| {
                            let combined = format!("{v} {r}").to_ascii_lowercase();
                            match vendor {
                                "nvidia" => {
                                    combined.contains("nvidia") || combined.contains("geforce")
                                }
                                "intel" => combined.contains("intel"),
                                "amd" => {
                                    combined.contains("amd")
                                        || combined.contains("radeon")
                                        || combined.contains("ati")
                                }
                                "apple" => combined.contains("apple"),
                                _ => false,
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();
            let chosen = if !matched.is_empty() {
                **rng.pick(&matched)
            } else {
                *rng.pick(pool)
            };
            (chosen.0.to_string(), chosen.1.to_string())
        }
    };

    let default_cores: &[u8] = if target_os == "macos" {
        &[8, 8, 10, 12]
    } else {
        &[4, 8, 8, 12, 16]
    };
    let hardware_concurrency = settings
        .cpu_cores
        .unwrap_or_else(|| *rng.pick(default_cores))
        .clamp(1, 64);

    let (media_micros, media_webcams, media_speakers) =
        pick_firefox_media_devices(target_os, &mut rng);

    let canvas_seed = seed.max(1);
    let text_seed = seed.wrapping_mul(2_654_435_761).max(1);

    Ok(FrozenFirefoxIdentity {
        target_os: target_os.into(),
        firefox_major,
        user_agent,
        app_version,
        platform,
        oscpu,
        hardware_concurrency,
        max_touch_points: 0,
        webgl_vendor,
        webgl_renderer,
        fonts: fonts_slice.iter().map(|s| (*s).to_string()).collect(),
        canvas_seed,
        text_seed,
        media_micros,
        media_webcams,
        media_speakers,
    })
}

pub fn resolve_screen_dimensions(settings: &WindowSettings) -> (u16, u16) {
    if let Some(alias) = settings.aliasmode.as_ref()
        && let (Some(w), Some(h)) = (alias.screen_width, alias.screen_height)
    {
        return (w, h);
    }
    match settings.viewport.as_str() {
        "1440x900" => (1440, 900),
        "1920x1080" => (1920, 1080),
        _ => (1440, 900),
    }
}

pub fn effective_locale(settings: &WindowSettings, geo: Option<&ResolvedGeoIp>) -> String {
    if !settings.locale.trim().is_empty() {
        return settings.locale.trim().to_string();
    }
    if let Some(country) = geo.and_then(|g| g.country_code.as_deref())
        && let Some(locale) = default_locale_for_country(country)
    {
        return locale.to_string();
    }
    "en-US".to_string()
}

pub fn effective_timezone(
    settings: &WindowSettings,
    geo: Option<&ResolvedGeoIp>,
) -> Option<String> {
    if !settings.timezone.trim().is_empty() {
        return Some(settings.timezone.trim().to_string());
    }
    if let Some(g) = geo
        && !g.timezone.is_empty()
    {
        return Some(g.timezone.clone());
    }
    None
}

pub fn build_aliasmode_firefox_config(
    identity: &FrozenFirefoxIdentity,
    settings: &WindowSettings,
    geo: Option<&ResolvedGeoIp>,
    fonts_dir: Option<&Path>,
    schema: &PropertySchema,
) -> BrowserResult<Value> {
    let mut map = Map::new();
    let (width, height) = resolve_screen_dimensions(settings);
    let (avail_top, chrome_h) = match identity.target_os.as_str() {
        "macos" => (25_u16, 76_u16),
        "windows" => (0_u16, 48_u16),
        _ => (0_u16, 32_u16),
    };
    let avail_height = height.saturating_sub(chrome_h).max(480);
    let (outer_w, outer_h) = launch_window_size(width, height);
    let inner_w = outer_w.saturating_sub(16).max(800);
    let inner_h = outer_h.saturating_sub(88).max(400);

    schema.insert_checked(
        &mut map,
        "navigator.userAgent",
        json!(identity.user_agent),
        true,
    )?;
    schema.insert_checked(
        &mut map,
        "headers.User-Agent",
        json!(identity.user_agent),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "navigator.appVersion",
        json!(identity.app_version),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "navigator.platform",
        json!(identity.platform),
        true,
    )?;
    schema.insert_checked(&mut map, "navigator.oscpu", json!(identity.oscpu), false)?;
    schema.insert_checked(
        &mut map,
        "navigator.hardwareConcurrency",
        json!(identity.hardware_concurrency.min(host_cores())),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "navigator.maxTouchPoints",
        json!(identity.max_touch_points),
        false,
    )?;

    schema.insert_checked(&mut map, "screen.width", json!(width), true)?;
    schema.insert_checked(&mut map, "screen.height", json!(height), true)?;
    schema.insert_checked(&mut map, "screen.availLeft", json!(0), false)?;
    schema.insert_checked(&mut map, "screen.availTop", json!(avail_top), false)?;
    schema.insert_checked(&mut map, "screen.availWidth", json!(width), false)?;
    schema.insert_checked(&mut map, "screen.availHeight", json!(avail_height), false)?;
    schema.insert_checked(&mut map, "screen.colorDepth", json!(24), false)?;
    schema.insert_checked(&mut map, "screen.pixelDepth", json!(24), false)?;
    schema.insert_checked(&mut map, "window.outerWidth", json!(outer_w), false)?;
    schema.insert_checked(&mut map, "window.outerHeight", json!(outer_h), false)?;
    schema.insert_checked(&mut map, "window.innerWidth", json!(inner_w), false)?;
    schema.insert_checked(&mut map, "window.innerHeight", json!(inner_h), false)?;

    let alias = settings.aliasmode.as_ref();
    if let Some(dpr_raw) = alias.and_then(|c| c.device_pixel_ratio.as_deref())
        && let Ok(dpr) = dpr_raw.parse::<f64>()
    {
        schema.insert_checked(&mut map, "window.devicePixelRatio", json!(dpr), false)?;
    }

    schema.insert_checked(&mut map, "webGl:vendor", json!(identity.webgl_vendor), true)?;
    schema.insert_checked(
        &mut map,
        "webGl:renderer",
        json!(identity.webgl_renderer),
        true,
    )?;

    // AliasMode Firefox 159 deterministic canvas/text noise seeds.
    schema.insert_checked(
        &mut map,
        "aliasmode:canvasSeed",
        json!(identity.canvas_seed),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "aliasmode:textSeed",
        json!(identity.text_seed),
        false,
    )?;

    if let Some(label) = alias
        .and_then(|c| c.window_label.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        schema.insert_checked(&mut map, "aliasmode:windowLabel", json!(label), false)?;
    }

    if let Some(dir) = fonts_dir
        && let Some(dir_str) = dir.to_str()
    {
        schema.insert_checked(&mut map, "aliasmode:fontsDir", json!(dir_str), false)?;
    }

    if let Some(tz) = effective_timezone(settings, geo) {
        schema.insert_checked(&mut map, "timezone", json!(tz), true)?;
    }

    let locale = effective_locale(settings, geo);
    let mut parts = locale.split(['-', '_']);
    let language = parts.next().unwrap_or("en").to_ascii_lowercase();
    let region = parts
        .next()
        .filter(|part| part.len() == 2)
        .map(|part| part.to_ascii_uppercase());
    schema.insert_checked(&mut map, "locale:language", json!(language), false)?;
    if let Some(reg) = region {
        schema.insert_checked(&mut map, "locale:region", json!(reg), false)?;
    }
    schema.insert_checked(&mut map, "navigator.language", json!(locale), false)?;
    let locale_all = if locale.eq_ignore_ascii_case(&language) {
        locale.clone()
    } else {
        format!("{locale}, {language}")
    };
    schema.insert_checked(&mut map, "locale:all", json!(locale_all), false)?;

    // Geolocation: explicit user coordinates take precedence, else GeoIP with deterministic jitter.
    if let (Some(lat_raw), Some(lon_raw)) = (
        alias.and_then(|c| c.latitude.as_deref()),
        alias.and_then(|c| c.longitude.as_deref()),
    ) {
        if let (Ok(lat), Ok(lon)) = (lat_raw.parse::<f64>(), lon_raw.parse::<f64>()) {
            let acc = alias.and_then(|c| c.accuracy).unwrap_or(50) as f64;
            schema.insert_checked(&mut map, "geolocation:latitude", json!(lat), false)?;
            schema.insert_checked(&mut map, "geolocation:longitude", json!(lon), false)?;
            schema.insert_checked(&mut map, "geolocation:accuracy", json!(acc), false)?;
        }
    } else if let Some(g) = geo
        && let (Some(lat), Some(lon)) = (g.latitude, g.longitude)
    {
        let (jlat, jlon, jacc) = profile_geolocation(identity.canvas_seed, lat, lon);
        schema.insert_checked(&mut map, "geolocation:latitude", json!(jlat), false)?;
        schema.insert_checked(&mut map, "geolocation:longitude", json!(jlon), false)?;
        schema.insert_checked(&mut map, "geolocation:accuracy", json!(jacc), false)?;
    }

    // WebRTC exit IP spoofing when behind proxy and not blocked.
    let webrtc_blocked = alias.and_then(|c| c.webrtc.as_deref()) == Some("block");
    if !webrtc_blocked && let Some(g) = geo {
        let key = if g.ip.contains(':') {
            "webrtc:ipv6"
        } else {
            "webrtc:ipv4"
        };
        schema.insert_checked(&mut map, key, json!(g.ip), false)?;
        schema.insert_checked(&mut map, "aliasmode:webrtcFakeIce", json!(true), false)?;
    }

    if alias.and_then(|c| c.do_not_track) == Some(true) {
        schema.insert_checked(&mut map, "navigator.doNotTrack", json!("1"), false)?;
    }

    schema.insert_checked(&mut map, "fonts", json!(identity.fonts), false)?;
    schema.insert_checked(
        &mut map,
        "voices",
        json!(firefox_voices_for(&identity.target_os, &locale)),
        false,
    )?;
    schema.insert_checked(&mut map, "voices:blockIfNotDefined", json!(true), false)?;

    // Media devices
    schema.insert_checked(&mut map, "mediaDevices:enabled", json!(true), false)?;
    schema.insert_checked(
        &mut map,
        "mediaDevices:micros",
        json!(identity.media_micros.len()),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "mediaDevices:webcams",
        json!(identity.media_webcams.len()),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "mediaDevices:speakers",
        json!(identity.media_speakers.len()),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "mediaDevices:microphoneLabels",
        json!(
            identity
                .media_micros
                .iter()
                .map(|(l, _)| l)
                .collect::<Vec<_>>()
        ),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "mediaDevices:microphoneGroups",
        json!(
            identity
                .media_micros
                .iter()
                .map(|(_, g)| g)
                .collect::<Vec<_>>()
        ),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "mediaDevices:webcamLabels",
        json!(
            identity
                .media_webcams
                .iter()
                .map(|(l, _)| l)
                .collect::<Vec<_>>()
        ),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "mediaDevices:webcamGroups",
        json!(
            identity
                .media_webcams
                .iter()
                .map(|(_, g)| g)
                .collect::<Vec<_>>()
        ),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "mediaDevices:speakerLabels",
        json!(
            identity
                .media_speakers
                .iter()
                .map(|(l, _)| l)
                .collect::<Vec<_>>()
        ),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "mediaDevices:speakerGroups",
        json!(
            identity
                .media_speakers
                .iter()
                .map(|(_, g)| g)
                .collect::<Vec<_>>()
        ),
        false,
    )?;

    Ok(Value::Object(map))
}

fn insert_persona_os_prefs(prefs: &mut Map<String, Value>, target_os: &str) {
    let linux = target_os == "linux";
    prefs.insert(
        "font.minimum-size.th".into(),
        json!(if linux { 13 } else { 10 }),
    );
    for group in ["ar", "el", "he", "x-cyrillic", "x-unicode", "x-western"] {
        prefs.insert(
            format!("font.size.monospace.{group}"),
            json!(if linux { 12 } else { 13 }),
        );
    }
    match target_os {
        "windows" => {
            prefs.insert(
                "font.name-list.emoji".into(),
                json!("Segoe UI Emoji, Twemoji Mozilla"),
            );
            prefs.insert(
                "font.name-list.serif.x-western".into(),
                json!("Times New Roman"),
            );
            prefs.insert("font.name-list.sans-serif.x-western".into(), json!("Arial"));
            prefs.insert(
                "font.name-list.monospace.x-western".into(),
                json!("Consolas"),
            );
            prefs.insert(
                "font.name-list.cursive.x-western".into(),
                json!("Comic Sans MS"),
            );
            prefs.insert("font.name-list.fantasy.x-western".into(), json!("Arial"));
            prefs.insert(
                "font.name-list.sans-serif.zh-CN".into(),
                json!("Microsoft YaHei, SimHei, Noto Sans CJK SC, Noto Sans SC"),
            );
            prefs.insert(
                "font.name-list.serif.zh-CN".into(),
                json!("SimSun, MS Song, SimSun-ExtB, Noto Serif CJK SC, Noto Serif SC"),
            );
            prefs.insert("ui.highlight".into(), json!("#0078d7"));
            prefs.insert("ui.selecteditem".into(), json!("#0078d7"));
            prefs.insert("ui.accentcolor".into(), json!("#0060df"));
            prefs.insert("ui.-moz-dialog".into(), json!("#ffffff"));
            prefs.insert("ui.-moz-dialogtext".into(), json!("#000000"));
            prefs.insert("ui.-moz_menuhover".into(), json!("#e0e0e6"));
        }
        "macos" => {
            prefs.insert("font.name-list.emoji".into(), json!("Apple Color Emoji"));
            prefs.insert(
                "font.name-list.serif.x-western".into(),
                json!("Times, Times New Roman"),
            );
            prefs.insert(
                "font.name-list.sans-serif.x-western".into(),
                json!("Helvetica, Arial"),
            );
            prefs.insert("font.name-list.monospace.x-western".into(), json!("Menlo"));
            prefs.insert(
                "font.name-list.cursive.x-western".into(),
                json!("Apple Chancery"),
            );
            prefs.insert("font.name-list.fantasy.x-western".into(), json!("Papyrus"));
            prefs.insert(
                "font.name-list.sans-serif.zh-CN".into(),
                json!("Arial, PingFang SC, STHeiti, Heiti SC"),
            );
            prefs.insert(
                "font.name-list.serif.zh-CN".into(),
                json!("Times New Roman, Songti SC, STSong, Heiti SC"),
            );
        }
        "linux" => {
            prefs.insert(
                "font.name-list.emoji".into(),
                json!("Noto Color Emoji, Twemoji Mozilla"),
            );
            for group in [
                "x-western",
                "x-unicode",
                "x-cyrillic",
                "el",
                "ar",
                "he",
                "th",
            ] {
                prefs.insert(format!("font.name-list.serif.{group}"), json!("Tinos"));
                prefs.insert(format!("font.name-list.sans-serif.{group}"), json!("Arimo"));
                prefs.insert(
                    format!("font.name-list.monospace.{group}"),
                    json!("Cousine"),
                );
                prefs.insert(format!("font.name-list.cursive.{group}"), json!("Arimo"));
                prefs.insert(format!("font.name-list.fantasy.{group}"), json!("Arimo"));
            }
            prefs.insert(
                "font.name-list.sans-serif.zh-CN".into(),
                json!("Noto Sans SC"),
            );
            prefs.insert(
                "widget.non-native-theme.use-theme-accent".into(),
                json!(true),
            );
            prefs.insert("ui.highlight".into(), json!("#3584e4"));
            prefs.insert("ui.selecteditem".into(), json!("#3584e4"));
            prefs.insert("ui.accentcolor".into(), json!("#3584e4"));
            prefs.insert("ui.-moz-dialog".into(), json!("#fafafb"));
            prefs.insert("ui.-moz-dialogtext".into(), json!("#323237"));
            prefs.insert("ui.-moz_menuhover".into(), json!("#3584e4"));
            prefs.insert("ui.-moz_menuhovertext".into(), json!("#ffffff"));
            prefs.insert("ui.-moz_menubarhovertext".into(), json!("#000000"));
            prefs.insert("ui.-moz-cellhighlight".into(), json!("#e1e1e1"));
            prefs.insert("ui.-moz_oddtreerow".into(), json!("rgba(1, 0, 0, 0)"));
            prefs.insert("ui.useOverlayScrollbars".into(), json!(1));
        }
        _ => {}
    }
}

pub fn build_aliasmode_firefox_prefs(
    identity: &FrozenFirefoxIdentity,
    settings: &WindowSettings,
    geo: Option<&ResolvedGeoIp>,
    proxy_port: Option<u16>,
    fonts_dir: Option<&Path>,
    has_geolocation: bool,
) -> Value {
    let mut prefs = Map::new();
    let locale = effective_locale(settings, geo);
    let apple_silicon = cfg!(all(target_os = "macos", target_arch = "aarch64"));
    let apple_graphics = identity.webgl_renderer.starts_with("Apple");
    let webgpu =
        identity.target_os == "windows" || (identity.target_os == "macos" && apple_graphics);

    // Official AliasMode Firefox startup prefs (from `firefox-config.ts`)
    prefs.insert("intl.locale.requested".into(), json!(locale));
    prefs.insert("dom.webgpu.enabled".into(), json!(webgpu));
    prefs.insert("dom.webgpu.service-workers.enabled".into(), json!(webgpu));
    if !(identity.target_os == "macos" && apple_silicon) {
        prefs.insert("gfx.blacklist.webgpu".into(), json!(4));
    }
    prefs.insert(
        "browser.startup.couldRestoreSession.count".into(),
        json!(-1),
    );
    prefs.insert("gfx.font_rendering.fallback.async".into(), json!(false));
    prefs.insert("browser.newtabpage.enabled".into(), json!(true));
    prefs.insert("browser.cache.disk.smart_size.enabled".into(), json!(false));
    prefs.insert("browser.cache.disk.capacity".into(), json!(35_840));
    prefs.insert("browser.sessionstore.privacy_level".into(), json!(0));
    prefs.insert("browser.shell.checkDefaultBrowser".into(), json!(false));
    prefs.insert("browser.aboutwelcome.enabled".into(), json!(false));
    prefs.insert(
        "browser.startup.homepage_override.mstone".into(),
        json!("ignore"),
    );
    prefs.insert(
        "datareporting.healthreport.uploadEnabled".into(),
        json!(false),
    );
    prefs.insert(
        "datareporting.policy.dataSubmissionEnabled".into(),
        json!(false),
    );
    prefs.insert("toolkit.telemetry.enabled".into(), json!(false));
    prefs.insert("app.shield.optoutstudies.enabled".into(), json!(false));
    // Never reveal real host geolocation via OS providers
    prefs.insert("geo.provider.use_corelocation".into(), json!(false));
    prefs.insert("geo.provider.ms-windows-location".into(), json!(false));
    prefs.insert("geo.provider.use_geoclue".into(), json!(false));
    prefs.insert("geo.provider.network.url".into(), json!(""));
    if has_geolocation {
        prefs.insert("geo.enabled".into(), json!(true));
    }

    if host_os() != identity.target_os {
        insert_persona_os_prefs(&mut prefs, &identity.target_os);
    }

    // Content process sandbox read whitelist for cross-OS font pack
    if let Some(dir) = fonts_dir
        && let Some(dir_str) = dir.to_str()
    {
        #[cfg(target_os = "macos")]
        {
            prefs.insert(
                "security.sandbox.content.mac.testing_read_path1".into(),
                json!(dir_str),
            );
        }
        #[cfg(target_os = "windows")]
        {
            prefs.insert(
                "security.sandbox.content.read_path_whitelist".into(),
                json!(format!("{dir_str},{dir_str}\\")),
            );
        }
        #[cfg(target_os = "linux")]
        {
            prefs.insert(
                "security.sandbox.content.read_path_whitelist".into(),
                json!(format!("{dir_str}/")),
            );
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        {
            let _ = dir_str;
        }
    }

    let alias = settings.aliasmode.as_ref();
    prefs.insert(
        "privacy.donottrackheader.enabled".into(),
        json!(alias.and_then(|c| c.do_not_track).unwrap_or(false)),
    );
    if alias.and_then(|c| c.block_media) == Some(true) {
        prefs.insert("permissions.default.image".into(), json!(2));
        prefs.insert("media.autoplay.default".into(), json!(5));
    }

    // Proxy leak prevention
    if let Some(port) = proxy_port {
        prefs.insert("network.proxy.type".into(), json!(1));
        prefs.insert("network.proxy.http".into(), json!("127.0.0.1"));
        prefs.insert("network.proxy.http_port".into(), json!(port));
        prefs.insert("network.proxy.ssl".into(), json!("127.0.0.1"));
        prefs.insert("network.proxy.ssl_port".into(), json!(port));
        prefs.insert("network.proxy.socks_remote_dns".into(), json!(true));
        prefs.insert("network.proxy.no_proxies_on".into(), json!(""));
        prefs.insert("network.proxy.failover_direct".into(), json!(false));
        prefs.insert("network.trr.mode".into(), json!(5));
        prefs.insert("network.dns.disablePrefetch".into(), json!(true));
        prefs.insert("network.predictor.enabled".into(), json!(false));
        prefs.insert("network.prefetch-next".into(), json!(false));
    } else {
        prefs.insert("network.proxy.type".into(), json!(0));
        prefs.insert("network.proxy.http".into(), json!(""));
        prefs.insert("network.proxy.http_port".into(), json!(0));
        prefs.insert("network.proxy.ssl".into(), json!(""));
        prefs.insert("network.proxy.ssl_port".into(), json!(0));
    }

    let webrtc_mode = alias.and_then(|c| c.webrtc.as_deref()).unwrap_or("auto");
    if webrtc_mode == "block" {
        prefs.insert("media.peerconnection.enabled".into(), json!(false));
        prefs.insert("media.peerconnection.ice.proxy_only".into(), json!(true));
        prefs.insert(
            "media.peerconnection.ice.default_address_only".into(),
            json!(true),
        );
        prefs.insert("media.peerconnection.ice.no_host".into(), json!(true));
    } else if proxy_port.is_some() {
        prefs.insert("media.peerconnection.enabled".into(), json!(true));
        prefs.insert("media.peerconnection.ice.proxy_only".into(), json!(true));
        prefs.insert(
            "media.peerconnection.ice.default_address_only".into(),
            json!(true),
        );
        prefs.insert("media.peerconnection.ice.no_host".into(), json!(true));
    } else {
        prefs.insert("media.peerconnection.enabled".into(), json!(true));
        prefs.insert("media.peerconnection.ice.proxy_only".into(), json!(false));
        prefs.insert(
            "media.peerconnection.ice.default_address_only".into(),
            json!(true),
        );
        prefs.insert("media.peerconnection.ice.no_host".into(), json!(false));
    }

    Value::Object(prefs)
}

/// Serialize JSON escaping all non-ASCII characters as `\uXXXX` so `CAMOU_CONFIG_n` and
/// `CAMOU_PREFS_n` remain pure 7-bit ASCII across macOS and Windows ANSI codepages.
pub fn escape_ascii_json(value: &Value) -> BrowserResult<String> {
    let raw = serde_json::to_string(value)
        .map_err(|_| BrowserError::new("unavailable", "无法序列化浏览器配置"))?;
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii() {
            out.push(ch);
        } else {
            let mut buf = [0_u16; 2];
            for unit in ch.encode_utf16(&mut buf) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::window_store::AliasModeFingerprintConfig;

    #[test]
    fn property_schema_skips_removed_entries() {
        let raw = br#"[
            {"property": "navigator.userAgent", "type": "str"},
            {"property": "navigator.platform", "type": "str"},
            {"property": "screen.width", "type": "uint"},
            {"property": "screen.height", "type": "uint"},
            {"property": "webGl:vendor", "type": "str"},
            {"property": "webGl:renderer", "type": "str"},
            {"property": "timezone", "type": "str"},
            {"property": "canvas:seed", "type": "uint", "removed": "v159"},
            {"property": "aliasmode:windowLabel", "type": "str"}
        ]"#;
        let schema = PropertySchema::from_bytes(raw).unwrap();
        let mut map = Map::new();
        schema
            .insert_checked(&mut map, "canvas:seed", json!(123), false)
            .unwrap();
        assert!(!map.contains_key("canvas:seed"));
        schema
            .insert_checked(&mut map, "aliasmode:windowLabel", json!("Work #1"), false)
            .unwrap();
        assert_eq!(map["aliasmode:windowLabel"], "Work #1");
    }

    #[test]
    fn escape_ascii_json_encodes_non_ascii_safely() {
        let encoded = escape_ascii_json(&json!({"label": "测试窗口"})).unwrap();
        assert!(encoded.is_ascii());
        let decoded: Value = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded["label"], "测试窗口");
    }

    #[test]
    fn launch_window_size_enforces_iphey_floor_and_screen_clamp() {
        assert_eq!(launch_window_size(1920, 1080), (1248, 972));
        assert_eq!(launch_window_size(1440, 900), (1024, 810));
        assert_eq!(launch_window_size(900, 600), (900, 540));
    }

    #[test]
    fn parses_windows_gpu_vendor_preferring_active_display() {
        let json = r#"[
            {"PNPDeviceID": "PCI\\VEN_10DE&DEV_2684", "CurrentHorizontalResolution": null},
            {"PNPDeviceID": "PCI\\VEN_8086&DEV_A780", "CurrentHorizontalResolution": 2560}
        ]"#;
        assert_eq!(parse_windows_gpu_vendor(json).as_deref(), Some("intel"));
    }

    #[test]
    fn generates_firefox_config_and_prefs_with_cross_os_fonts() {
        let settings = WindowSettings {
            operating_system: "windows".into(),
            alias_engine: Some("firefox".into()),
            locale: "de-DE".into(),
            timezone: "Europe/Berlin".into(),
            viewport: "1920x1080".into(),
            aliasmode: Some(AliasModeFingerprintConfig {
                window_label: Some("工作 #1".into()),
                block_media: Some(true),
                do_not_track: Some(true),
                ..Default::default()
            }),
            ..WindowSettings::default()
        };
        let identity = generate_frozen_firefox_identity(998877, 159, &settings).unwrap();
        let schema = PropertySchema::builtin_default();
        let config = build_aliasmode_firefox_config(
            &identity,
            &settings,
            None,
            Some(Path::new("/tmp/fonts")),
            &schema,
        )
        .unwrap();
        assert_eq!(config["navigator.platform"], "Win32");
        assert_eq!(config["aliasmode:windowLabel"], "工作 #1");
        assert_eq!(config["aliasmode:fontsDir"], "/tmp/fonts");
        assert_eq!(config["navigator.doNotTrack"], "1");
        assert!(config.get("canvas:seed").is_none());
        assert!(config.get("aliasmode:canvasSeed").is_some());

        let prefs = build_aliasmode_firefox_prefs(
            &identity,
            &settings,
            None,
            Some(8899),
            Some(Path::new("/tmp/fonts")),
            false,
        );
        assert_eq!(prefs["intl.locale.requested"], "de-DE");
        assert_eq!(prefs["permissions.default.image"], 2);
        assert_eq!(prefs["media.autoplay.default"], 5);
        assert_eq!(prefs["network.proxy.http_port"], 8899);
        assert_eq!(prefs["network.proxy.failover_direct"], false);
    }
}
