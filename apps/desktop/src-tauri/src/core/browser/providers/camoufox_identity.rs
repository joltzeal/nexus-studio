use crate::core::browser::provider::{BrowserError, BrowserResult};
use crate::core::window_store::WindowSettings;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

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

const REQUIRED_SCHEMA_KEYS: &[&str] = &[
    "navigator.userAgent",
    "navigator.platform",
    "screen.width",
    "screen.height",
    "webGl:vendor",
    "webGl:renderer",
    "timezone",
];

impl PropertySchema {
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

    pub fn contains(&self, key: &str) -> bool {
        self.properties.contains_key(key)
    }

    fn insert_checked(
        &self,
        map: &mut Map<String, Value>,
        key: &str,
        value: Value,
        mandatory: bool,
    ) -> BrowserResult<()> {
        let Some(&kind) = self.properties.get(key) else {
            if mandatory {
                return Err(BrowserError::new(
                    "invalid_config",
                    format!("当前 Camoufox 内核不支持必需的指纹属性: {key}"),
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
                format!("Camoufox 指纹属性类型与内核契约不匹配: {key}"),
            ));
        }
        map.insert(key.to_string(), coerced);
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenIdentity {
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
    pub audio_sample_rate: u32,
    pub audio_max_channels: u32,
    pub audio_output_latency_micros: u32,
    pub fonts: Vec<String>,
    pub font_spacing_seed: u32,
    pub canvas_aa_offset: i32,
    pub canvas_aa_cap_offset: bool,
}

#[derive(Debug, Clone)]
pub struct ResolvedGeoIp {
    pub ip: String,
    pub timezone: String,
    pub country_code: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u32) -> Self {
        Self {
            state: (seed as u64) ^ 0x9E37_79B9_7F4A_7C15,
        }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        let index = (self.next_u64() as usize) % items.len();
        &items[index]
    }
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

pub fn resolve_target_os(configured: &str) -> BrowserResult<&'static str> {
    match configured {
        "host" => Ok(host_os()),
        "windows" => Ok("windows"),
        "macos" => Ok("macos"),
        "linux" => Ok("linux"),
        _ => Err(BrowserError::new("invalid_config", "操作系统指纹选项无效")),
    }
}

const WINDOWS_GPUS: &[(&str, &str)] = &[
    (
        "Google Inc. (Intel)",
        "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)",
    ),
    (
        "Google Inc. (Intel)",
        "ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    ),
    (
        "Google Inc. (NVIDIA)",
        "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    ),
    (
        "Google Inc. (NVIDIA)",
        "ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0, D3D11)",
    ),
    (
        "Google Inc. (AMD)",
        "ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)",
    ),
];

const MACOS_GPUS: &[(&str, &str)] = &[
    ("Apple", "Apple M1"),
    ("Apple", "Apple M2"),
    ("Apple", "Apple M3"),
    ("Apple", "Apple M1 Pro"),
    ("Apple", "Apple M2 Pro"),
];

const LINUX_GPUS: &[(&str, &str)] = &[
    ("Intel", "Mesa Intel(R) Xe Graphics (TGL GT2)"),
    ("Intel", "Mesa Intel(R) UHD Graphics 620 (KBL GT2)"),
    (
        "AMD",
        "AMD Radeon RX 6600 (navi23, LLVM 15.0.7, DRM 3.49, 6.1.0-18-amd64)",
    ),
    ("NVIDIA Corporation", "NVIDIA GeForce RTX 3060/PCIe/SSE2"),
];

const WINDOWS_BASE_FONTS: &[&str] = &[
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

const WINDOWS_OPTIONAL_FONTS: &[&str] = &[
    "Cascadia Code",
    "Cascadia Mono",
    "Century Gothic",
    "Garamond",
    "Book Antiqua",
    "Franklin Gothic Book",
];

const MACOS_BASE_FONTS: &[&str] = &[
    "American Typewriter",
    "Andale Mono",
    "Apple Braille",
    "Apple Chancery",
    "Apple Color Emoji",
    "Apple SD Gothic Neo",
    "Apple Symbols",
    "AppleGothic",
    "AppleMyungjo",
    "Arial",
    "Arial Black",
    "Avenir",
    "Avenir Next",
    "Baskerville",
    "Big Caslon",
    "Brush Script MT",
    "Chalkboard",
    "Chalkboard SE",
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
    "Hiragino Maru Gothic ProN",
    "Hiragino Mincho ProN",
    "Hiragino Sans",
    "Hoefler Text",
    "Impact",
    "Kefa",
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
    "PingFang HK",
    "PingFang SC",
    "PingFang TC",
    "PT Mono",
    "PT Sans",
    "PT Serif",
    "Rockwell",
    "Savoye LET",
    "SignPainter",
    "Skia",
    "Snell Roundhand",
    "STSong",
    "Tahoma",
    "Times",
    "Times New Roman",
    "Trattatello",
    "Trebuchet MS",
    "Verdana",
    "Zapfino",
];

const MACOS_OPTIONAL_FONTS: &[&str] = &["SF Mono", "Charter", "DIN Alternate", "DIN Condensed"];

const LINUX_BASE_FONTS: &[&str] = &[
    "DejaVu Sans",
    "DejaVu Sans Mono",
    "DejaVu Serif",
    "Droid Sans Fallback",
    "FreeMono",
    "FreeSans",
    "FreeSerif",
    "Liberation Mono",
    "Liberation Sans",
    "Liberation Sans Narrow",
    "Liberation Serif",
    "Nimbus Mono PS",
    "Nimbus Roman",
    "Nimbus Sans",
    "Noto Color Emoji",
    "Noto Mono",
    "Noto Sans",
    "Noto Sans CJK JP",
    "Noto Sans CJK KR",
    "Noto Sans CJK SC",
    "Noto Sans CJK TC",
    "Noto Serif",
    "Ubuntu",
    "Ubuntu Condensed",
    "Ubuntu Mono",
    "URW Bookman",
    "URW Gothic",
];

const LINUX_OPTIONAL_FONTS: &[&str] = &["Cantarell", "Fira Sans", "Hack", "Source Code Pro"];

pub fn generate_frozen_identity(
    seed: u32,
    firefox_major: u32,
    settings: &WindowSettings,
) -> BrowserResult<FrozenIdentity> {
    if seed == 0 {
        return Err(BrowserError::new("invalid_config", "指纹种子无效"));
    }
    let target_os = resolve_target_os(&settings.operating_system)?;
    let mut rng = SplitMix64::new(seed);

    let (user_agent, app_version, platform, oscpu, gpus, base_fonts, opt_fonts, core_pool) =
        match target_os {
            "windows" => (
                format!(
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:{firefox_major}.0) Gecko/20100101 Firefox/{firefox_major}.0"
                ),
                "5.0 (Windows)".to_string(),
                "Win32".to_string(),
                "Windows NT 10.0; Win64; x64".to_string(),
                WINDOWS_GPUS,
                WINDOWS_BASE_FONTS,
                WINDOWS_OPTIONAL_FONTS,
                &[4_u8, 8, 8, 12, 16][..],
            ),
            "macos" => (
                format!(
                    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:{firefox_major}.0) Gecko/20100101 Firefox/{firefox_major}.0"
                ),
                "5.0 (Macintosh)".to_string(),
                "MacIntel".to_string(),
                "Intel Mac OS X 10.15".to_string(),
                MACOS_GPUS,
                MACOS_BASE_FONTS,
                MACOS_OPTIONAL_FONTS,
                &[8_u8, 8, 10, 12][..],
            ),
            _ => (
                format!(
                    "Mozilla/5.0 (X11; Linux x86_64; rv:{firefox_major}.0) Gecko/20100101 Firefox/{firefox_major}.0"
                ),
                "5.0 (X11)".to_string(),
                "Linux x86_64".to_string(),
                "Linux x86_64".to_string(),
                LINUX_GPUS,
                LINUX_BASE_FONTS,
                LINUX_OPTIONAL_FONTS,
                &[4_u8, 8, 8, 12, 16][..],
            ),
        };

    let default_gpu = rng.pick(gpus);
    let custom_gpu = settings
        .camoufox
        .as_ref()
        .and_then(|cfg| Some((cfg.webgl_vendor.as_deref()?, cfg.webgl_renderer.as_deref()?)));
    let (webgl_vendor, webgl_renderer) = match custom_gpu {
        Some((vendor, renderer)) => (vendor.trim().to_string(), renderer.trim().to_string()),
        None => (default_gpu.0.to_string(), default_gpu.1.to_string()),
    };

    let picked_cores = *rng.pick(core_pool);
    let hardware_concurrency = settings.cpu_cores.unwrap_or(picked_cores);
    let audio_sample_rate = if target_os == "macos" {
        *rng.pick(&[44_100_u32, 48_000])
    } else {
        48_000
    };
    let audio_output_latency_micros = match target_os {
        "macos" => *rng.pick(&[10_000_u32, 11_600, 13_300]),
        "windows" => *rng.pick(&[10_000_u32, 20_000]),
        _ => *rng.pick(&[12_000_u32, 20_000]),
    };

    let mut fonts: Vec<String> = base_fonts.iter().map(|item| (*item).to_string()).collect();
    for &extra in opt_fonts {
        if (rng.next_u64() & 1) == 1 {
            fonts.push(extra.to_string());
        }
    }

    let font_spacing_seed = ((rng.next_u64() as u32) & 0x7FFF_FFFF).max(1);
    let offset_mag = ((rng.next_u64() % 12) as i32) + 1;
    let canvas_aa_offset = if (rng.next_u64() & 1) == 0 {
        offset_mag
    } else {
        -offset_mag
    };
    let canvas_aa_cap_offset = (rng.next_u64() & 1) == 1;

    Ok(FrozenIdentity {
        target_os: target_os.to_string(),
        firefox_major,
        user_agent,
        app_version,
        platform,
        oscpu,
        hardware_concurrency,
        max_touch_points: 0,
        webgl_vendor,
        webgl_renderer,
        audio_sample_rate,
        audio_max_channels: 2,
        audio_output_latency_micros,
        fonts,
        font_spacing_seed,
        canvas_aa_offset,
        canvas_aa_cap_offset,
    })
}

fn locale_from_country(country_code: &str) -> (&'static str, &'static str, &'static str) {
    match country_code.trim().to_ascii_uppercase().as_str() {
        "GB" => ("en", "GB", "en-GB"),
        "AU" => ("en", "AU", "en-AU"),
        "CA" => ("en", "CA", "en-CA"),
        "DE" => ("de", "DE", "de-DE"),
        "AT" => ("de", "AT", "de-AT"),
        "CH" => ("de", "CH", "de-CH"),
        "FR" => ("fr", "FR", "fr-FR"),
        "ES" => ("es", "ES", "es-ES"),
        "MX" => ("es", "MX", "es-MX"),
        "IT" => ("it", "IT", "it-IT"),
        "NL" => ("nl", "NL", "nl-NL"),
        "PL" => ("pl", "PL", "pl-PL"),
        "PT" => ("pt", "PT", "pt-PT"),
        "BR" => ("pt", "BR", "pt-BR"),
        "RU" => ("ru", "RU", "ru-RU"),
        "UA" => ("uk", "UA", "uk-UA"),
        "TR" => ("tr", "TR", "tr-TR"),
        "JP" => ("ja", "JP", "ja-JP"),
        "KR" => ("ko", "KR", "ko-KR"),
        "CN" => ("zh", "CN", "zh-CN"),
        "TW" => ("zh", "TW", "zh-TW"),
        "HK" => ("zh", "HK", "zh-HK"),
        "SG" => ("en", "SG", "en-SG"),
        _ => ("en", "US", "en-US"),
    }
}

fn parse_locale_tag(raw: &str) -> (String, String, String) {
    let trimmed = raw.trim();
    if let Some((lang, rest)) = trimmed.split_once('-') {
        let region = rest.split('-').next().unwrap_or("US");
        let lang_clean = lang.to_ascii_lowercase();
        let region_clean = region.to_ascii_uppercase();
        let full = format!("{lang_clean}-{region_clean}");
        (lang_clean, region_clean, full)
    } else {
        let lang_clean = trimmed.to_ascii_lowercase();
        let region = match lang_clean.as_str() {
            "zh" => "CN",
            "ja" => "JP",
            "ko" => "KR",
            "de" => "DE",
            "fr" => "FR",
            "es" => "ES",
            "ru" => "RU",
            "pt" => "BR",
            _ => "US",
        };
        let full = format!("{lang_clean}-{region}");
        (lang_clean, region.to_string(), full)
    }
}

pub fn build_camou_config(
    identity: &FrozenIdentity,
    settings: &WindowSettings,
    geo: Option<&ResolvedGeoIp>,
    schema: &PropertySchema,
) -> BrowserResult<Value> {
    let camoufox = settings.camoufox.as_ref();
    let mut map = Map::new();

    // 1. Core frozen OS & navigator identity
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
        json!(u64::from(identity.hardware_concurrency)),
        true,
    )?;
    schema.insert_checked(
        &mut map,
        "navigator.maxTouchPoints",
        json!(u64::from(identity.max_touch_points)),
        false,
    )?;

    // 2. WebGL & Audio & Fonts
    schema.insert_checked(&mut map, "webGl:vendor", json!(identity.webgl_vendor), true)?;
    schema.insert_checked(
        &mut map,
        "webGl:renderer",
        json!(identity.webgl_renderer),
        true,
    )?;
    schema.insert_checked(
        &mut map,
        "AudioContext:sampleRate",
        json!(u64::from(identity.audio_sample_rate)),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "AudioContext:maxChannelCount",
        json!(u64::from(identity.audio_max_channels)),
        false,
    )?;
    schema.insert_checked(
        &mut map,
        "AudioContext:outputLatency",
        json!(f64::from(identity.audio_output_latency_micros) / 1_000_000.0),
        false,
    )?;
    schema.insert_checked(&mut map, "fonts", json!(identity.fonts), false)?;

    // 3. Screen & Window geometry
    let (width, height) = if let Some((w, h)) =
        camoufox.and_then(|cfg| Some((u32::from(cfg.screen_width?), u32::from(cfg.screen_height?))))
    {
        (w, h)
    } else {
        match settings.viewport.as_str() {
            "1440x900" => (1440, 900),
            "1920x1080" => (1920, 1080),
            _ if identity.target_os == "macos" => (1440, 900),
            _ => (1920, 1080),
        }
    };
    let avail_top: u32 = if identity.target_os == "macos" { 25 } else { 0 };
    let reserved_vertical: u32 = match identity.target_os.as_str() {
        "macos" => 76,
        "windows" => 48,
        _ => 32,
    };
    let avail_height = height.saturating_sub(reserved_vertical).max(480);
    let outer_width = width.min(1440).max(800);
    let outer_height = avail_height.min(900).max(560);
    let inner_width = outer_width;
    let inner_height = outer_height.saturating_sub(82).max(480);
    let dpr = match camoufox.and_then(|cfg| cfg.device_pixel_ratio.as_deref()) {
        Some("1") => 1.0,
        Some("1.5") => 1.5,
        Some("2") => 2.0,
        Some(_) => {
            return Err(BrowserError::new("invalid_config", "设备像素比配置无效"));
        }
        None if identity.target_os == "macos" => 2.0,
        None => 1.0,
    };

    schema.insert_checked(&mut map, "screen.width", json!(width), true)?;
    schema.insert_checked(&mut map, "screen.height", json!(height), true)?;
    schema.insert_checked(&mut map, "screen.availLeft", json!(0_u32), false)?;
    schema.insert_checked(&mut map, "screen.availTop", json!(avail_top), false)?;
    schema.insert_checked(&mut map, "screen.availWidth", json!(width), false)?;
    schema.insert_checked(&mut map, "screen.availHeight", json!(avail_height), false)?;
    schema.insert_checked(&mut map, "screen.colorDepth", json!(24_u32), false)?;
    schema.insert_checked(&mut map, "screen.pixelDepth", json!(24_u32), false)?;
    schema.insert_checked(&mut map, "window.outerWidth", json!(outer_width), false)?;
    schema.insert_checked(&mut map, "window.outerHeight", json!(outer_height), false)?;
    schema.insert_checked(&mut map, "window.innerWidth", json!(inner_width), false)?;
    schema.insert_checked(&mut map, "window.innerHeight", json!(inner_height), false)?;
    schema.insert_checked(&mut map, "window.screenX", json!(24_i32), false)?;
    schema.insert_checked(
        &mut map,
        "window.screenY",
        json!(avail_top as i32 + 16),
        false,
    )?;
    schema.insert_checked(&mut map, "window.devicePixelRatio", json!(dpr), false)?;

    // 4. Canvas anti-fingerprinting & Font spacing seed
    let canvas_mode = camoufox
        .and_then(|cfg| cfg.canvas_noise.as_deref())
        .unwrap_or("auto");
    let enable_canvas_noise = match canvas_mode {
        "on" => true,
        "off" => false,
        "auto" => identity.target_os != host_os(),
        _ => return Err(BrowserError::new("invalid_config", "Canvas 噪声策略无效")),
    };
    if enable_canvas_noise {
        schema.insert_checked(
            &mut map,
            "canvas:aaOffset",
            json!(identity.canvas_aa_offset),
            false,
        )?;
        schema.insert_checked(
            &mut map,
            "canvas:aaCapOffset",
            json!(identity.canvas_aa_cap_offset),
            false,
        )?;
    }
    if camoufox
        .and_then(|cfg| cfg.font_spacing_seed)
        .unwrap_or(true)
    {
        schema.insert_checked(
            &mut map,
            "fonts:spacing_seed",
            json!(identity.font_spacing_seed),
            false,
        )?;
    }

    // 5. Privacy headers / signals
    if camoufox.and_then(|cfg| cfg.do_not_track) == Some(true) {
        schema.insert_checked(&mut map, "navigator.doNotTrack", json!("1"), false)?;
    }
    if camoufox.and_then(|cfg| cfg.global_privacy_control) == Some(true) {
        schema.insert_checked(
            &mut map,
            "navigator.globalPrivacyControl",
            json!(true),
            false,
        )?;
    }

    // 6. Timezone & Locale
    let effective_timezone = if settings.geoip
        && let Some(resolved) = geo
    {
        Some(resolved.timezone.as_str())
    } else if !settings.timezone.is_empty() {
        Some(settings.timezone.as_str())
    } else {
        None
    };
    if let Some(tz) = effective_timezone {
        schema.insert_checked(&mut map, "timezone", json!(tz), true)?;
    }

    let locale_parts = if !settings.locale.is_empty() {
        Some(parse_locale_tag(&settings.locale))
    } else if settings.geoip
        && let Some(code) = geo.and_then(|resolved| resolved.country_code.as_deref())
    {
        let (lang, reg, full) = locale_from_country(code);
        Some((lang.to_string(), reg.to_string(), full.to_string()))
    } else {
        None
    };
    if let Some((lang, region, full)) = locale_parts {
        let accept_lang = if full == lang {
            format!("{lang};q=0.9")
        } else {
            format!("{full},{lang};q=0.9")
        };
        schema.insert_checked(&mut map, "locale:language", json!(lang), false)?;
        schema.insert_checked(&mut map, "locale:region", json!(region), false)?;
        schema.insert_checked(&mut map, "locale:all", json!(full), false)?;
        schema.insert_checked(&mut map, "navigator.language", json!(full), false)?;
        schema.insert_checked(
            &mut map,
            "navigator.languages",
            json!(vec![full, lang]),
            false,
        )?;
        schema.insert_checked(
            &mut map,
            "headers.Accept-Language",
            json!(accept_lang),
            false,
        )?;
    }

    // 7. Geolocation
    if let Some((lat_str, lng_str)) =
        camoufox.and_then(|cfg| Some((cfg.latitude.as_deref()?, cfg.longitude.as_deref()?)))
    {
        let lat: f64 = lat_str
            .parse()
            .map_err(|_| BrowserError::new("invalid_config", "纬度格式无效"))?;
        let lng: f64 = lng_str
            .parse()
            .map_err(|_| BrowserError::new("invalid_config", "经度格式无效"))?;
        let accuracy = camoufox
            .and_then(|cfg| cfg.accuracy)
            .map(f64::from)
            .unwrap_or(50.0);
        schema.insert_checked(&mut map, "geolocation:latitude", json!(lat), true)?;
        schema.insert_checked(&mut map, "geolocation:longitude", json!(lng), true)?;
        schema.insert_checked(&mut map, "geolocation:accuracy", json!(accuracy), false)?;
    } else if settings.geoip
        && let Some((lat, lng)) =
            geo.and_then(|resolved| Some((resolved.latitude?, resolved.longitude?)))
    {
        schema.insert_checked(&mut map, "geolocation:latitude", json!(lat), false)?;
        schema.insert_checked(&mut map, "geolocation:longitude", json!(lng), false)?;
        schema.insert_checked(&mut map, "geolocation:accuracy", json!(100.0_f64), false)?;
    }

    // 8. WebRTC IP spoofing
    let webrtc_mode = camoufox
        .and_then(|cfg| cfg.webrtc.as_deref())
        .unwrap_or("auto");
    if webrtc_mode != "block"
        && let Some(ip) = geo.map(|resolved| resolved.ip.as_str())
    {
        let key = if ip.contains(':') {
            "webrtc:ipv6"
        } else {
            "webrtc:ipv4"
        };
        schema.insert_checked(&mut map, key, json!(ip), true)?;
    }

    Ok(Value::Object(map))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::window_store::{CamoufoxFingerprintConfig, WindowSettings};

    fn sample_schema() -> PropertySchema {
        let raw = br#"[
            {"property": "navigator.userAgent", "type": "str"},
            {"property": "headers.User-Agent", "type": "str"},
            {"property": "navigator.appVersion", "type": "str"},
            {"property": "navigator.platform", "type": "str"},
            {"property": "navigator.oscpu", "type": "str"},
            {"property": "navigator.hardwareConcurrency", "type": "uint"},
            {"property": "navigator.maxTouchPoints", "type": "uint"},
            {"property": "navigator.doNotTrack", "type": "str"},
            {"property": "navigator.globalPrivacyControl", "type": "bool"},
            {"property": "navigator.language", "type": "str"},
            {"property": "navigator.languages", "type": "array"},
            {"property": "locale:language", "type": "str"},
            {"property": "locale:region", "type": "str"},
            {"property": "locale:all", "type": "str"},
            {"property": "headers.Accept-Language", "type": "str"},
            {"property": "timezone", "type": "str"},
            {"property": "geolocation:latitude", "type": "double"},
            {"property": "geolocation:longitude", "type": "double"},
            {"property": "geolocation:accuracy", "type": "double"},
            {"property": "webrtc:ipv4", "type": "str"},
            {"property": "webrtc:ipv6", "type": "str"},
            {"property": "screen.width", "type": "uint"},
            {"property": "screen.height", "type": "uint"},
            {"property": "screen.availLeft", "type": "uint"},
            {"property": "screen.availTop", "type": "uint"},
            {"property": "screen.availWidth", "type": "uint"},
            {"property": "screen.availHeight", "type": "uint"},
            {"property": "screen.colorDepth", "type": "uint"},
            {"property": "screen.pixelDepth", "type": "uint"},
            {"property": "window.outerWidth", "type": "uint"},
            {"property": "window.outerHeight", "type": "uint"},
            {"property": "window.innerWidth", "type": "uint"},
            {"property": "window.innerHeight", "type": "uint"},
            {"property": "window.screenX", "type": "int"},
            {"property": "window.screenY", "type": "int"},
            {"property": "window.devicePixelRatio", "type": "double"},
            {"property": "webGl:vendor", "type": "str"},
            {"property": "webGl:renderer", "type": "str"},
            {"property": "canvas:aaOffset", "type": "int"},
            {"property": "canvas:aaCapOffset", "type": "bool"},
            {"property": "fonts", "type": "array"},
            {"property": "fonts:spacing_seed", "type": "uint"},
            {"property": "AudioContext:sampleRate", "type": "uint"},
            {"property": "AudioContext:maxChannelCount", "type": "uint"},
            {"property": "AudioContext:outputLatency", "type": "double"}
        ]"#;
        PropertySchema::from_bytes(raw).unwrap()
    }

    #[test]
    fn generates_deterministic_coherent_identity_and_validates_against_schema() {
        let mut settings = WindowSettings {
            operating_system: "windows".into(),
            timezone: "America/New_York".into(),
            locale: "en-US".into(),
            viewport: "1920x1080".into(),
            camoufox: Some(CamoufoxFingerprintConfig {
                canvas_noise: Some("on".into()),
                latitude: Some("40.7128".into()),
                longitude: Some("-74.0060".into()),
                accuracy: Some(25),
                ..Default::default()
            }),
            ..WindowSettings::default()
        };
        let first = generate_frozen_identity(424242, 135, &settings).unwrap();
        let second = generate_frozen_identity(424242, 135, &settings).unwrap();
        assert_eq!(first, second);
        assert_eq!(first.platform, "Win32");
        assert!(
            first.user_agent.contains("Windows NT 10.0")
                && first.user_agent.contains("Firefox/135.0")
        );

        let schema = sample_schema();
        let config = build_camou_config(&first, &settings, None, &schema).unwrap();
        assert_eq!(config["navigator.platform"], "Win32");
        assert_eq!(config["timezone"], "America/New_York");
        assert_eq!(config["geolocation:latitude"], 40.7128);
        assert_eq!(config["screen.width"], 1920);
        assert!(config.get("canvas:aaOffset").is_some());

        settings.camoufox.as_mut().unwrap().canvas_noise = Some("off".into());
        let no_canvas = build_camou_config(&first, &settings, None, &schema).unwrap();
        assert!(no_canvas.get("canvas:aaOffset").is_none());
    }
}
