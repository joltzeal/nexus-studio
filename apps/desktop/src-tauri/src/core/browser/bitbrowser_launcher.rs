use super::provider::{BITBROWSER_ENDPOINT, BrowserError, BrowserResult};
use serde_json::Value;
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

pub const CANDIDATE_PORTS: &[u16] = &[54345, 54346, 54347, 54348, 54442];
const MAX_CONFIG_BYTES: u64 = 1024 * 1024;

fn run(program: &str, args: &[&str]) -> bool {
    Command::new(program)
        .args(args)
        .spawn()
        .map(|mut child| child.wait().is_ok_and(|status| status.success()))
        .unwrap_or(false)
}

fn valid_local_port(port: u64) -> Option<u16> {
    u16::try_from(port).ok().filter(|port| *port >= 1024)
}

fn port_from_value(value: &Value) -> Option<u16> {
    if let Some(port) = value.as_u64().and_then(valid_local_port) {
        return Some(port);
    }
    let text = value.as_str()?.trim();
    if let Ok(port) = text.parse::<u64>() {
        return valid_local_port(port);
    }
    if let Ok(url) = url::Url::parse(text)
        && let Some(port) = url.port()
    {
        return valid_local_port(u64::from(port));
    }
    if let Some((_, port_str)) = text.rsplit_once(':')
        && let Ok(port) = port_str.parse::<u64>()
    {
        return valid_local_port(port);
    }
    None
}

pub(crate) fn extract_port_from_config(config: &Value) -> Option<u16> {
    let object = config.as_object()?;
    for key in [
        "port",
        "localServerPort",
        "apiPort",
        "serverPort",
        "localServerAddress",
        "apiUrl",
        "serverUrl",
    ] {
        if let Some(port) = object.get(key).and_then(port_from_value) {
            return Some(port);
        }
    }
    for nested_key in ["localApi", "api", "server", "settings"] {
        if let Some(nested) = object.get(nested_key).and_then(Value::as_object) {
            for key in ["port", "localServerPort", "apiPort", "url", "endpoint"] {
                if let Some(port) = nested.get(key).and_then(port_from_value) {
                    return Some(port);
                }
            }
        }
    }
    None
}

fn config_candidates() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        let support = PathBuf::from(home)
            .join("Library")
            .join("Application Support");
        for dir in ["bitbrowser", "BitBrowser"] {
            paths.push(support.join(dir).join("config.json"));
        }
    }
    #[cfg(target_os = "windows")]
    for env_key in ["APPDATA", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(env_key) {
            let base = PathBuf::from(base);
            for dir in ["bitbrowser", "BitBrowser"] {
                paths.push(base.join(dir).join("config.json"));
            }
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME") {
            let base = PathBuf::from(xdg);
            for dir in ["bitbrowser", "BitBrowser"] {
                paths.push(base.join(dir).join("config.json"));
            }
        }
        if let Some(home) = std::env::var_os("HOME") {
            let base = PathBuf::from(home).join(".config");
            for dir in ["bitbrowser", "BitBrowser"] {
                paths.push(base.join(dir).join("config.json"));
            }
        }
    }
    paths
}

fn read_port_from_file(path: &Path) -> Option<u16> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > MAX_CONFIG_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let json: Value = serde_json::from_slice(&bytes).ok()?;
    extract_port_from_config(&json)
}

pub fn configured_port() -> Option<u16> {
    config_candidates()
        .into_iter()
        .find_map(|path| read_port_from_file(&path))
}

pub fn candidate_endpoints(current: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut push = |endpoint: String| {
        let normalized = endpoint.trim().trim_end_matches('/').to_owned();
        if !normalized.is_empty() && !out.contains(&normalized) {
            out.push(normalized);
        }
    };
    if let Some(port) = configured_port() {
        push(format!("http://127.0.0.1:{port}"));
    }
    if !current.trim().is_empty() {
        push(current.to_owned());
    }
    push(BITBROWSER_ENDPOINT.to_owned());
    for port in CANDIDATE_PORTS {
        push(format!("http://127.0.0.1:{port}"));
    }
    out
}

pub fn tcp_reachable(endpoint: &str, timeout: Duration) -> bool {
    let Ok(url) = url::Url::parse(endpoint.trim()) else {
        return false;
    };
    let Some(port) = url.port_or_known_default().filter(|port| *port != 0) else {
        return false;
    };
    let addrs: Vec<SocketAddr> = match url.host() {
        Some(url::Host::Ipv4(ip)) if ip.is_loopback() => {
            vec![SocketAddr::new(IpAddr::V4(ip), port)]
        }
        Some(url::Host::Ipv6(ip)) if ip.is_loopback() => {
            vec![SocketAddr::new(IpAddr::V6(ip), port)]
        }
        Some(url::Host::Domain(host)) if host.eq_ignore_ascii_case("localhost") => vec![
            SocketAddr::from(([127, 0, 0, 1], port)),
            SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port)),
        ],
        _ => return false,
    };
    addrs
        .into_iter()
        .any(|addr| TcpStream::connect_timeout(&addr, timeout).is_ok())
}

#[cfg(target_os = "macos")]
fn open_installed_app() -> BrowserResult<()> {
    for name in ["BitBrowser", "比特浏览器", "Bit Browser"] {
        if run("open", &["-a", name]) {
            return Ok(());
        }
    }
    Err(BrowserError::new(
        "unavailable",
        "未找到比特浏览器，请先安装后重试",
    ))
}

#[cfg(target_os = "windows")]
fn open_installed_app() -> BrowserResult<()> {
    use std::path::PathBuf;
    let mut candidates: Vec<PathBuf> = Vec::new();
    for root in [
        std::env::var_os("LOCALAPPDATA"),
        std::env::var_os("ProgramFiles"),
        std::env::var_os("ProgramFiles(x86)"),
    ]
    .into_iter()
    .flatten()
    {
        let root = PathBuf::from(root);
        for name in ["BitBrowser", "比特浏览器"] {
            candidates.push(root.join(name).join("BitBrowser.exe"));
            candidates.push(root.join(name).join(format!("{name}.exe")));
        }
        candidates.push(
            root.join("Programs")
                .join("BitBrowser")
                .join("BitBrowser.exe"),
        );
    }
    for path in candidates.into_iter().filter(|path| path.is_file()) {
        if run("cmd", &["/C", "start", "", &path.to_string_lossy()]) {
            return Ok(());
        }
    }
    Err(BrowserError::new(
        "unavailable",
        "未找到比特浏览器，请先安装后重试",
    ))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn open_installed_app() -> BrowserResult<()> {
    if run("xdg-open", &["bitbrowser://"]) {
        return Ok(());
    }
    Err(BrowserError::new(
        "unavailable",
        "请手动启动比特浏览器后重试",
    ))
}

pub fn launch() -> BrowserResult<()> {
    open_installed_app()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extracts_port_from_flat_and_nested_bitbrowser_configs() {
        assert_eq!(
            extract_port_from_config(&json!({"port": 54346})),
            Some(54346)
        );
        assert_eq!(
            extract_port_from_config(&json!({"localServerPort": "54347"})),
            Some(54347)
        );
        assert_eq!(
            extract_port_from_config(&json!({"localServerAddress": "http://127.0.0.1:54348"})),
            Some(54348)
        );
        assert_eq!(
            extract_port_from_config(&json!({"localApi": {"port": 54442}})),
            Some(54442)
        );
        assert_eq!(extract_port_from_config(&json!({"port": 80})), None);
        assert_eq!(extract_port_from_config(&json!({"port": 70000})), None);
    }

    #[test]
    fn candidate_endpoints_keep_current_and_known_fallback_ports() {
        let list = candidate_endpoints("http://127.0.0.1:54346/");
        assert!(list.contains(&"http://127.0.0.1:54346".to_string()));
        assert!(list.contains(&"http://127.0.0.1:54345".to_string()));
    }
}
