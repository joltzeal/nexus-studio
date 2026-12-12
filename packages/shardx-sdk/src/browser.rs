//! Browser launch + lifecycle. Spawns the ShardX engine with the same
//! spoofing flags the desktop launcher uses, plus pre-launch auto-resolve,
//! screen strategy, and UDP probe.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;

use crate::auto_resolve::{has_auto_fields, resolve_auto_fields_with};
use crate::geo::{geo_check_via, GeoInfo};
use crate::profile::{ensure_profile_stopped, user_data_dir, Profile, ProfileLock};
use crate::proxy::{
    host_can_send_stun_udp_with_stun, parse_proxy, probe_udp_detailed_with_stun, proxy_to_arg,
    ParsedProxy, ProxyScheme, UdpProbeOutcome,
};
use crate::runtime::Runtime;
use crate::screen::{apply_screen_strategy, default_screen_mode_for, ScreenStrategy};

pub const RACCOON_START_PAGE: &str = "chrome://raccoon";

/// Deterministic non-zero 32-bit FNV-1a of `<id>::<slot>`.
fn noise_seed(id: &str, slot: &str) -> u32 {
    let mut h: u32 = 2166136261;
    for b in format!("{id}::{slot}").bytes() {
        h = (h ^ b as u32).wrapping_mul(16777619);
    }
    if h == 0 {
        1
    } else {
        h
    }
}

/// Add the default noise block when absent, then fill any seed-0 vector with a
/// stable per-profile value — without it every profile shares seed 0 and gets
/// an identical canvas/audio/WebGL fingerprint.
fn apply_noise_seeds(config: &mut serde_json::Value, id: &str) {
    let Some(obj) = config.as_object_mut() else {
        return;
    };
    obj.entry("noise").or_insert_with(|| {
        serde_json::json!({
            "canvas":       { "enabled": false, "seed": 0 },
            "webgl":        { "enabled": false, "seed": 0, "intensity": 0 },
            "audio":        { "enabled": false, "seed": 0 },
            "client_rects": { "enabled": false, "seed": 0, "max_offset": 0 },
            "sensors":      { "enabled": false, "seed": 0 },
            "fonts":        { "enabled": false, "seed": 0 }
        })
    });
    if let Some(noise) = obj.get_mut("noise").and_then(|n| n.as_object_mut()) {
        for (slot, block) in noise.iter_mut() {
            if let Some(b) = block.as_object_mut() {
                let needs = b
                    .get("seed")
                    .and_then(|v| v.as_u64())
                    .map(|n| n == 0)
                    .unwrap_or(true);
                if needs {
                    b.insert("seed".into(), serde_json::Value::from(noise_seed(id, slot)));
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum WebRtcMode {
    #[default]
    Auto,
    Block,
    TcpOnly,
}

#[derive(Default)]
pub struct LaunchOptions {
    pub proxy: Option<String>,
    /// HTTP(S) page opened as a positional argument after validated switches.
    pub start_url: Option<String>,
    /// Ask for Raccoon's built-in start page when no explicit `start_url` is
    /// set. The engine must declare the `raccoon` WebUI host in its package;
    /// otherwise the engine's own default start page is left untouched.
    pub prefer_raccoon_start_page: bool,
    /// Absolute PNG handed to the patched engine for the window/Dock/taskbar icon.
    pub profile_icon: Option<PathBuf>,
    pub cdp: bool,
    pub headless: bool,
    pub extra_args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub webrtc: Option<WebRtcMode>,
    pub webrtc_public_ip: Option<String>,
    /// Override the UDP-probe auto-decision for QUIC.
    pub quic: Option<bool>,
    /// Defaults to `CapToHost` on macOS, `UseHost` on Win/Linux. A phone always keeps its own screen.
    pub screen_mode: Option<ScreenStrategy>,
    /// Ask the engine to use the host monitor for the running window. This is
    /// separate from `screen_mode`: the launcher never rewrites a saved
    /// profile's screen claim just because this switch is present.
    pub real_screen: bool,
    pub probe_timeout_ms: Option<u64>,
    /// Custom user-data-dir root. Defaults to `<profiles_root>/<id>/`.
    pub user_data_dir: Option<PathBuf>,
    /// When picking a random profile, filter by `navigator.platform` substring.
    pub platform: Option<String>,
    /// Re-pick hardware_concurrency / device_memory / platform_version.
    pub randomize: bool,
    /// Claim the protected-video support a phone has. Mobile profiles only.
    pub android_media: bool,
    /// No profile name in the address bar and the window title.
    pub hide_profile_name: bool,
    /// Use the engine's virtual camera instead of the host camera.
    pub camera: bool,
    /// Keep Chromium's crash-restore bubble out of headed launches.
    pub hide_crash_restore_bubble: bool,
    /// Expose the engine's in-browser proxy change action and shortcut.
    pub change_ip: bool,
    pub change_ip_key: Option<String>,
    /// Join this profile to the engine's input-sync group.
    pub sync_group: Option<String>,
    /// Managed hosts fail closed when a proxy cannot resolve identity fields.
    pub require_proxy_geo: bool,
    /// Unpacked extension roots selected from the managed ShardBrowser library.
    pub extensions: Vec<PathBuf>,
    /// The managed extension library root used by patched ShardBrowser engines.
    pub extension_library: Option<PathBuf>,
    /// Optional custom geo endpoint URL tried before the built-in providers (#157).
    pub geo_custom_url: Option<String>,
    /// Optional custom STUN server (`host` or `host:port`) tried first for SOCKS5 UDP (#157).
    pub stun_server: Option<String>,
}

/// A running engine process + the decisions made at launch.
pub struct BrowserSession {
    pub pid: u32,
    pub user_data_dir: PathBuf,
    pub cdp_url: Option<String>,
    pub proxy_udp_ms: Option<u128>,
    pub quic_enabled: bool,
    pub webrtc_mode: WebRtcMode,
    pub geo: Option<GeoInfo>,
    child: Option<Child>,
    stopped: bool,
    _profile_lock: Option<ProfileLock>,
}

impl BrowserSession {
    /// Reap an exited child so a zombie cannot be mistaken for a live profile.
    pub fn exited(&mut self) -> std::io::Result<Option<bool>> {
        match self.child.as_mut() {
            Some(child) => Ok(Some(child.try_wait()?.is_some())),
            None => Ok(None),
        }
    }

    /// Leave a managed engine alive when its UI host exits. The next host
    /// verifies its PID and CDP identity before taking control again.
    pub fn detach(&mut self) {
        if let Some(mut child) = self.child.take() {
            if matches!(child.try_wait(), Ok(Some(_))) {
                self._profile_lock.take();
                self.stopped = true;
                return;
            }
            let lock = self._profile_lock.take();
            std::thread::spawn(move || {
                let _lock = lock;
                let _ = child.wait();
            });
        }
        self.stopped = true;
    }
    fn clear_runtime_markers(&self) -> Result<()> {
        let lock_path = self.user_data_dir.join("SingletonLock");
        #[cfg(unix)]
        match std::fs::symlink_metadata(&lock_path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                let target = std::fs::read_link(&lock_path)?;
                if !target
                    .to_string_lossy()
                    .ends_with(&format!("-{}", self.pid))
                {
                    anyhow::bail!("singleton lock belongs to another process");
                }
                std::fs::remove_file(&lock_path)?;
            }
            Ok(_) => anyhow::bail!("unexpected singleton lock"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        #[cfg(windows)]
        if lock_path.try_exists()? {
            anyhow::bail!("unresolved singleton lock");
        }
        match std::fs::remove_file(self.user_data_dir.join("DevToolsActivePort")) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    /// Close the engine. Idempotent. A session with CDP is closed the way the launcher
    /// closes it, with `Browser.close`; then SIGTERM on Unix; a kill is the last resort.
    pub async fn stop(&mut self) -> Result<()> {
        if self.stopped {
            if self._profile_lock.is_some() {
                self.clear_runtime_markers()?;
                self._profile_lock.take();
            }
            return Ok(());
        }
        let Some(child) = self.child.as_mut() else {
            anyhow::bail!("session no longer owns its child");
        };
        let mut gone = child.try_wait()?.is_some();
        if !gone {
            if let Some(ws) = &self.cdp_url {
                gone =
                    close_over_cdp(ws).await && exits_within(child, Duration::from_secs(5)).await;
            }
        }
        #[cfg(unix)]
        if !gone {
            // SAFETY: a plain signal to our own child's pid.
            unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM) };
            gone = exits_within(child, Duration::from_secs(5)).await;
        }
        if !gone {
            child.kill()?;
            if !exits_within(child, Duration::from_secs(5)).await {
                anyhow::bail!("engine exit could not be confirmed");
            }
        }
        child.wait()?;
        self.child.take();
        self.stopped = true;
        self.clear_runtime_markers()?;
        self._profile_lock.take();
        Ok(())
    }
}

/// Asks the browser to quit with CDP `Browser.close`: it writes out what pages saved and
/// exits, where a kill can lose the last of it (#130). One masked text frame over a plain
/// socket. True when the request went out.
pub(crate) async fn close_over_cdp(ws_url: &str) -> bool {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let Some(rest) = ws_url.strip_prefix("ws://") else {
        return false;
    };
    let (host, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let talk = async {
        let mut sock = tokio::net::TcpStream::connect(host).await.ok()?;
        let hello = format!(
            "GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
             Sec-WebSocket-Key: c2hhcmR4LXNkay1jbG9zZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        sock.write_all(hello.as_bytes()).await.ok()?;
        let mut buf = [0u8; 1024];
        let n = sock.read(&mut buf).await.ok()?;
        if !buf[..n].starts_with(b"HTTP/1.1 101") {
            return None;
        }
        let payload = br#"{"id":1,"method":"Browser.close"}"#;
        let mask = [0x5a, 0x17, 0xc3, 0x8e];
        let mut frame = vec![0x81, 0x80 | payload.len() as u8];
        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        sock.write_all(&frame).await.ok()
    };
    matches!(
        tokio::time::timeout(Duration::from_secs(2), talk).await,
        Ok(Some(()))
    )
}

/// Whether `child` exits within `limit`, polled rather than waited on, so it is still ours.
async fn exits_within(child: &mut Child, limit: Duration) -> bool {
    let until = std::time::Instant::now() + limit;
    loop {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return true;
        }
        if std::time::Instant::now() >= until {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

impl Drop for BrowserSession {
    fn drop(&mut self) {
        if !self.stopped {
            if let Some(mut child) = self.child.take() {
                let _ = child.kill();
                // Keep the lock until the process has exited, even outside a Tokio runtime.
                let lock = self._profile_lock.take();
                std::thread::spawn(move || {
                    let _lock = lock;
                    let _ = child.wait();
                });
            }
        }
    }
}

pub struct Browser {
    runtime: Arc<Runtime>,
}

impl Browser {
    pub fn new(runtime: Arc<Runtime>) -> Self {
        Self { runtime }
    }

    pub async fn launch(&self, profile: Profile, opts: LaunchOptions) -> Result<BrowserSession> {
        self.runtime.install(false).await?;
        self.launch_inner(profile, opts, false, None).await
    }

    pub async fn launch_pinned(
        &self,
        profile: Profile,
        opts: LaunchOptions,
    ) -> Result<BrowserSession> {
        validate_pinned_options(&opts)?;
        self.launch_inner(profile, opts, true, None).await
    }

    /// Launch a pinned identity and consult `cancelled` immediately before
    /// spawning. Earlier networking and fingerprint preparation can therefore
    /// be abandoned without leaving an engine process behind.
    pub async fn launch_pinned_checked(
        &self,
        profile: Profile,
        opts: LaunchOptions,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<BrowserSession> {
        validate_pinned_options(&opts)?;
        self.launch_inner(profile, opts, true, Some(cancelled))
            .await
    }

    async fn launch_inner(
        &self,
        mut profile: Profile,
        opts: LaunchOptions,
        pinned: bool,
        cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> Result<BrowserSession> {
        ensure_not_cancelled(cancelled)?;
        let root = opts
            .user_data_dir
            .clone()
            .unwrap_or_else(|| self.runtime.profiles_root());
        let profile_lock = ProfileLock::acquire(&root, &profile.id)?;
        let udd = user_data_dir(&self.runtime, &profile.id, Some(&root))?;
        ensure_profile_stopped(&udd)?;
        if let Err(error) = self.runtime.prewarm_widevine(&udd) {
            eprintln!("[shardx] Widevine pre-warm skipped: {error:#}");
        }
        let parsed: Option<ParsedProxy> = match &opts.proxy {
            Some(u) => Some(parse_proxy(u)?),
            None => None,
        };

        if opts.require_proxy_geo && parsed.is_none() {
            anyhow::bail!("required proxy is missing");
        }
        if let Some(start_url) = &opts.start_url {
            let url = url::Url::parse(start_url)?;
            if !matches!(url.scheme(), "http" | "https")
                || url.host().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
            {
                anyhow::bail!("invalid start URL");
            }
        }
        if pinned && parsed.is_some() && !opts.require_proxy_geo {
            anyhow::bail!("pinned proxy launches require a successful proxy-only preflight");
        }
        // ---- pre-launch: auto-resolve, screen strategy, UDP probe ----
        let geo_source = opts
            .geo_custom_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("");
        let mut geo: Option<GeoInfo> = None;
        if opts.require_proxy_geo && parsed.is_some() {
            let need_timezone =
                profile.config.get("timezone").and_then(|v| v.as_str()) == Some("auto");
            let max_attempts = crate::geo::GEO_MAX_ATTEMPTS;
            let mut last_err: Option<anyhow::Error> = None;
            let mut resolved: Option<GeoInfo> = None;
            for attempt in 1..=max_attempts {
                ensure_not_cancelled(cancelled)?;
                let check = crate::geo::geo_check_via_with_requirements(
                    parsed.as_ref(),
                    geo_source,
                    1,
                    need_timezone,
                    || cancelled.is_some_and(|check| check()),
                )
                .await;
                match check {
                    Ok(result)
                        if result.ip.parse::<std::net::IpAddr>().is_ok()
                            && (!need_timezone || !result.timezone.is_empty()) =>
                    {
                        resolved = Some(result);
                        break;
                    }
                    Ok(_) => {
                        eprintln!(
                            "[shardx] proxy exit identity incomplete on attempt {attempt}/{max_attempts}"
                        );
                        last_err = Some(anyhow::anyhow!("proxy exit identity is unavailable"));
                    }
                    Err(error) => {
                        let lower = error.to_string().to_ascii_lowercase();
                        if lower.contains("launch cancelled") {
                            return Err(error);
                        }
                        eprintln!(
                            "[shardx] proxy exit check failed on attempt {attempt}/{max_attempts}: {error}"
                        );
                        let auth_failed = lower.contains("proxy authentication failed");
                        last_err = Some(error);
                        if auth_failed {
                            break;
                        }
                    }
                }
                if attempt < max_attempts {
                    let wait_ms = if attempt == 1 { 800 } else { 1600 };
                    for _ in 0..(wait_ms / 100) {
                        ensure_not_cancelled(cancelled)?;
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    }
                }
            }
            let result = match resolved {
                Some(info) => info,
                None => {
                    return Err(last_err
                        .unwrap_or_else(|| anyhow::anyhow!("proxy exit identity is unavailable")));
                }
            };
            if has_auto_fields(&profile.config) {
                crate::auto_resolve::apply_geo_fields(&mut profile.config, &result);
            }
            geo = Some(result);
        } else if has_auto_fields(&profile.config) {
            geo = resolve_auto_fields_with(
                &mut profile.config,
                parsed.as_ref(),
                (!geo_source.is_empty()).then_some(geo_source),
            )
            .await;
        }

        // A phone keeps its own screen whatever the option says, as in the launcher (#131).
        let mode = if profile.claims_mobile() {
            ScreenStrategy::Profile
        } else {
            opts.screen_mode
                .unwrap_or_else(|| default_screen_mode_for(&profile.platform()))
        };
        apply_screen_strategy(&mut profile.config, mode);

        let custom_stun = opts
            .stun_server
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let mut udp_outcome: Option<UdpProbeOutcome> = None;
        if let Some(p) = &parsed {
            if p.scheme == ProxyScheme::Socks5
                && !(opts.quic == Some(false) && opts.webrtc == Some(WebRtcMode::TcpOnly))
            {
                let timeout_ms = opts.probe_timeout_ms.unwrap_or(6000);
                udp_outcome = Some(probe_udp_detailed_with_stun(p, timeout_ms, custom_stun).await);
            }
        }
        let proxy_udp_ms = match udp_outcome {
            Some(UdpProbeOutcome::Supported(ms)) => Some(ms),
            _ => None,
        };
        let host_udp_ok = if udp_outcome == Some(UdpProbeOutcome::Unreachable) {
            host_can_send_stun_udp_with_stun(1200, custom_stun).await
        } else {
            true
        };
        let (quic_enabled, webrtc_mode) = decide_udp_transport(
            opts.quic,
            opts.webrtc,
            parsed.is_some(),
            parsed
                .as_ref()
                .is_some_and(|p| p.scheme == ProxyScheme::Socks5),
            udp_outcome,
            host_udp_ok,
        );

        if !pinned {
            freeze_identity(&mut profile, &self.runtime);
        }
        let fp_file = udd.join("fingerprint.json");
        let engine_config = engine_fingerprint_config(&profile.config);
        std::fs::write(&fp_file, serde_json::to_string(&engine_config)?)?;

        let mut argv: Vec<String> = vec![
            format!("--fingerprint-profile={}", fp_file.display()),
            format!("--user-data-dir={}", udd.display()),
        ];
        if let Some(argument) = profile_icon_arg(opts.profile_icon.as_deref()) {
            argv.push(argument);
        }
        argv.push("--no-first-run".into());
        // Match the launcher's OSCrypt mode so explicit Cookie import/export
        // uses the same v10 key as the browser writing this Profile's database.
        #[cfg(target_os = "macos")]
        argv.push("--use-mock-keychain".into());
        #[cfg(target_os = "linux")]
        argv.push("--password-store=basic".into());
        // A profile claiming desktop Linux keeps navigator.gpu and answers the
        // adapter request with nothing, which is what Chrome on Linux does;
        // disabling the feature would remove the object as well.
        if !profile.has_webgpu() && !profile.claims_linux_desktop() {
            argv.push("--disable-features=WebGPU".into());
        }
        if opts.android_media && profile.claims_mobile() {
            argv.push("--shardx-android-media".into());
        }
        if opts.hide_profile_name {
            argv.push("--shardx-hide-profile-name".into());
        }
        if opts.camera {
            argv.push("--shardx-camera".into());
        }
        if !opts.headless && opts.hide_crash_restore_bubble {
            argv.push("--hide-crash-restore-bubble".into());
        }
        if opts.real_screen {
            argv.push("--shardx-real-screen".into());
        }
        if let Some(p) = &parsed {
            argv.push(format!("--proxy-server={}", proxy_to_arg(p)));
            // Chromium otherwise bypasses its proxy for loopback destinations.
            argv.push("--proxy-bypass-list=<-loopback>".into());
            argv.push(
                if quic_enabled {
                    "--enable-quic"
                } else {
                    "--disable-quic"
                }
                .into(),
            );
        }
        if parsed.is_none() {
            argv.push("--no-proxy-server".into());
        }
        match webrtc_mode {
            WebRtcMode::Block => {
                argv.push("--force-webrtc-ip-handling-policy=disable_non_proxied_udp".into());
                argv.push("--shardx-webrtc-policy=block".into());
            }
            WebRtcMode::TcpOnly => {
                argv.push("--force-webrtc-ip-handling-policy=disable_non_proxied_udp".into());
                argv.push("--shardx-webrtc-policy=tcp_only".into());
                // Engine spoofs the public side of ICE candidates with this IP.
                let mut ip = opts
                    .webrtc_public_ip
                    .clone()
                    .or_else(|| geo.as_ref().map(|g| g.ip.clone()).filter(|s| !s.is_empty()));
                if ip.is_none() {
                    if let Some(p) = &parsed {
                        let source = if geo_source.is_empty() {
                            "ip-api.com"
                        } else {
                            geo_source
                        };
                        if let Ok(g) = geo_check_via(Some(p), source).await {
                            if !g.ip.is_empty() {
                                ip = Some(g.ip);
                            }
                        }
                    }
                }
                if let Some(ip) = ip {
                    argv.push(format!("--shardx-webrtc-public-ip={ip}"));
                }
            }
            WebRtcMode::Auto => {}
        }
        if let Some(group) = opts
            .sync_group
            .as_deref()
            .map(str::trim)
            .filter(|group| !group.is_empty())
        {
            argv.push(format!("--shardx-sync-group={group}"));
        }
        if opts.change_ip {
            argv.push("--shardx-change-ip".into());
            if let Some(key) = opts
                .change_ip_key
                .as_deref()
                .map(str::trim)
                .filter(|key| !key.is_empty())
            {
                argv.push(format!("--shardx-change-ip-key={key}"));
            }
        }
        let _ = std::fs::remove_file(udd.join("DevToolsActivePort"));
        #[cfg(windows)]
        let _ = std::fs::remove_file(udd.join("lockfile"));
        if opts.cdp {
            argv.push("--remote-debugging-port=0".into());
            argv.push("--remote-debugging-address=127.0.0.1".into());
            argv.push("--remote-allow-origins=*".into());
            // Gates the Motion domain, which every synthesised click and
            // keystroke goes through. Without it `Motion.createPointer` comes
            // back as "wasn't found": the domain is absent from
            // Schema.getDomains and /json/protocol rather than merely
            // disabled, which is what keeps it free when nobody uses it. The
            // launcher passes the same flag.
            argv.push("--shardx-automation".into());
        }
        if opts.headless {
            argv.push("--headless=new".into());
        }
        let display = std::env::var("DISPLAY").ok();
        if should_inject_x11_ozone(
            cfg!(target_os = "linux"),
            opts.headless,
            display.as_deref(),
            &opts.extra_args,
        ) {
            argv.push("--ozone-platform=x11".into());
        }
        let extension_paths = validate_extension_paths(&opts.extensions)?;
        let extension_library = validate_extension_library(opts.extension_library.as_deref())?;
        let loads_alone =
            crate::runtime::engine_loads_extensions_alone(&self.runtime.binary_path());
        if !extension_paths.is_empty() {
            let joined = extension_paths
                .iter()
                .map(|path| path.to_string_lossy())
                .collect::<Vec<_>>()
                .join(",");
            if !loads_alone {
                argv.push(format!("--disable-extensions-except={joined}"));
            }
            argv.push(format!("--load-extension={joined}"));
        }
        if loads_alone {
            if let Some(library) = extension_library {
                argv.push(format!("--shardx-extension-library={}", library.display()));
            }
        }
        argv.extend(opts.extra_args.iter().cloned());
        if let Some(target) = start_argument(&opts, self.runtime.supports_webui_host("raccoon")) {
            argv.push(target);
        }

        ensure_not_cancelled(cancelled)?;
        let mut cmd = Command::new(self.runtime.binary_path());
        cmd.args(&argv)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        for (k, v) in &opts.env {
            cmd.env(k, v);
        }
        let child = cmd.spawn()?;
        // Own the child before the first await so cancellation kills and reaps it.
        let mut session = BrowserSession {
            pid: child.id(),
            user_data_dir: udd,
            cdp_url: None,
            proxy_udp_ms,
            quic_enabled,
            webrtc_mode,
            geo,
            child: Some(child),
            stopped: false,
            _profile_lock: Some(profile_lock),
        };
        if opts.cdp {
            session.cdp_url = tokio::time::timeout(
                Duration::from_secs(15),
                read_cdp_endpoint(&session.user_data_dir, 15_000),
            )
            .await
            .ok()
            .flatten();
        }
        Ok(session)
    }
}

fn validate_pinned_options(opts: &LaunchOptions) -> Result<()> {
    if opts.randomize {
        anyhow::bail!("a pinned identity cannot be randomized at launch");
    }
    for arg in &opts.extra_args {
        let name = arg.split('=').next().unwrap_or(arg).to_ascii_lowercase();
        if !arg.starts_with("--")
            || name.starts_with("--remote-debugging-")
            || name.starts_with("--proxy-")
            || name.starts_with("--fingerprint-")
            || [
                "--user-data-dir",
                "--fingerprint-profile",
                "--proxy-server",
                "--proxy-bypass-list",
                "--no-proxy-server",
                "--proxy-pac-url",
                "--proxy-auto-detect",
                "--remote-debugging-port",
                "--remote-debugging-address",
                "--remote-debugging-pipe",
                "--load-extension",
                "--disable-extensions-except",
                "--shardx-extension-library",
                "--renderer-cmd-prefix",
                "--gpu-launcher",
                "--utility-cmd-prefix",
                "--ppapi-plugin-launcher",
                "--browser-subprocess-path",
                "--nacl-loader-cmd-prefix",
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-gpu-sandbox",
                "--no-zygote",
                "--host-resolver-rules",
                "--host-rules",
                "--ignore-certificate-errors",
                "--ignore-certificate-errors-spki-list",
                "--allow-running-insecure-content",
                "--disable-web-security",
                "--disk-cache-dir",
                "--media-cache-dir",
                "--log-net-log",
                "--net-log-capture-mode",
                "--sslkeylogfile",
                "--ssl-key-log-file",
            ]
            .contains(&name.as_str())
        {
            anyhow::bail!("pinned launch argument overrides managed identity or networking");
        }
    }
    Ok(())
}

fn ensure_not_cancelled(cancelled: Option<&(dyn Fn() -> bool + Sync)>) -> Result<()> {
    if cancelled.is_some_and(|cancelled| cancelled()) {
        anyhow::bail!("launch cancelled");
    }
    Ok(())
}

/// The profile as the engine reads it: launcher-owned `_meta` stays behind, and
/// `ui_language` is passed only for the opt-in "profile" choice. This mirrors
/// the launcher's `engine_config`, so Raccoon IDs and bookkeeping never become
/// part of the browser's fingerprint.
fn engine_fingerprint_config(config: &serde_json::Value) -> serde_json::Value {
    let mut value = config.clone();
    if let Some(object) = value.as_object_mut() {
        object.remove("_meta");
        if object.get("ui_language").and_then(|value| value.as_str()) != Some("profile") {
            object.remove("ui_language");
        }
    }
    value
}

/// The engine only accepts an existing absolute PNG. Anything else is ignored
/// rather than passed as a switch the browser would silently mishandle.
fn profile_icon_arg(path: Option<&Path>) -> Option<String> {
    path.filter(|path| {
        path.is_absolute() && path.metadata().is_ok_and(|metadata| metadata.is_file())
    })
    .map(|path| format!("--shardx-profile-icon={}", path.display()))
}

fn decide_udp_transport(
    quic_override: Option<bool>,
    webrtc_override: Option<WebRtcMode>,
    has_proxy: bool,
    is_socks5: bool,
    outcome: Option<UdpProbeOutcome>,
    host_udp_ok: bool,
) -> (bool, WebRtcMode) {
    let udp_usable = if !has_proxy || !is_socks5 {
        false
    } else {
        match outcome {
            Some(UdpProbeOutcome::Supported(_)) => true,
            Some(UdpProbeOutcome::RefusedByProxy) | None => false,
            Some(UdpProbeOutcome::Unreachable) => !host_udp_ok,
        }
    };
    let quic_enabled = quic_override.unwrap_or(has_proxy && udp_usable);
    let mut webrtc_mode = webrtc_override.unwrap_or(WebRtcMode::Auto);
    if webrtc_mode == WebRtcMode::Auto && has_proxy && !udp_usable {
        webrtc_mode = WebRtcMode::TcpOnly;
    }
    (quic_enabled, webrtc_mode)
}

fn should_inject_x11_ozone(
    is_linux: bool,
    headless: bool,
    display: Option<&str>,
    extra_args: &[String],
) -> bool {
    is_linux
        && !headless
        && display.is_some_and(|d| !d.trim().is_empty())
        && !extra_args.iter().any(|arg| {
            let trimmed = arg.trim();
            let name = trimmed
                .split('=')
                .next()
                .unwrap_or(trimmed)
                .to_ascii_lowercase();
            name == "--ozone-platform" || name == "--ozone-platform-hint"
        })
}

fn start_argument(opts: &LaunchOptions, raccoon_webui: bool) -> Option<String> {
    if let Some(url) = &opts.start_url {
        return Some(url.clone());
    }
    (opts.prefer_raccoon_start_page && raccoon_webui).then(|| RACCOON_START_PAGE.to_string())
}

fn validate_extension_paths(paths: &[PathBuf]) -> Result<Vec<PathBuf>> {
    let mut out = Vec::with_capacity(paths.len());
    for path in paths {
        if !path.is_absolute() || path.to_string_lossy().contains(',') {
            anyhow::bail!("invalid managed extension path");
        }
        let metadata = std::fs::symlink_metadata(path)?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            anyhow::bail!("invalid managed extension directory");
        }
        let canonical = std::fs::canonicalize(path)?;
        if canonical != *path || !canonical.join("manifest.json").is_file() {
            anyhow::bail!("managed extension directory is unavailable");
        }
        out.push(canonical);
    }
    Ok(out)
}

fn validate_extension_library(path: Option<&std::path::Path>) -> Result<Option<PathBuf>> {
    let Some(path) = path else {
        return Ok(None);
    };
    if !path.is_absolute() || path.to_string_lossy().contains(',') {
        anyhow::bail!("invalid managed extension library");
    }
    let metadata = std::fs::symlink_metadata(path)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        anyhow::bail!("invalid managed extension library");
    }
    let canonical = std::fs::canonicalize(path)?;
    if canonical != path {
        anyhow::bail!("managed extension library must be canonical");
    }
    Ok(Some(canonical))
}

pub(crate) fn freeze_identity(profile: &mut Profile, runtime: &Runtime) {
    let (grease_brand, grease_version) = runtime.grease();
    let claimed = runtime.claimed_chromium_version(&profile.platform(), profile.claims_mobile());
    crate::profile::apply_engine_version(
        &mut profile.config,
        &runtime.chromium_version(),
        grease_brand.as_deref(),
        grease_version.as_deref(),
        runtime.tls().as_ref(),
        claimed.as_deref(),
    );
    crate::profile::adopt_library_fields(&mut profile.config, &runtime.fingerprints_dir());
    crate::profile::apply_apple_webgpu_features(&mut profile.config);
    crate::randomize::settle_platform_version(&mut profile.config);
    if profile.claims_mobile() {
        crate::profile::apply_chrome_brand(&mut profile.config);
    }
    apply_noise_seeds(&mut profile.config, &profile.id);
}

pub fn singleton_lock_held(udd: &Path, pid: u32) -> bool {
    #[cfg(unix)]
    {
        std::fs::read_link(udd.join("SingletonLock"))
            .is_ok_and(|target| target.to_string_lossy().ends_with(&format!("-{pid}")))
    }
    #[cfg(windows)]
    {
        let _ = pid;
        udd.join("lockfile").exists()
            || std::fs::symlink_metadata(udd.join("SingletonLock")).is_ok()
    }
}

pub(crate) async fn wait_for_singleton_lock(
    session: &mut BrowserSession,
    timeout_ms: u64,
) -> Result<()> {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    while tokio::time::Instant::now() < deadline {
        if session.exited()?.unwrap_or(false) {
            anyhow::bail!("pinned engine exited before acquiring profile lock");
        }
        if crate::process_alive(session.pid)
            && singleton_lock_held(&session.user_data_dir, session.pid)
        {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    anyhow::bail!("pinned engine did not acquire SingletonLock before timeout")
}

async fn read_cdp_endpoint(udd: &std::path::Path, timeout_ms: u64) -> Option<String> {
    let marker = udd.join("DevToolsActivePort");
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(1))
        .build()
        .ok()?;
    while tokio::time::Instant::now() < deadline {
        if let Ok(text) = std::fs::read_to_string(&marker) {
            let mut lines = text.lines();
            if let (Some(port), Some(path)) = (
                lines.next().and_then(|p| p.parse::<u16>().ok()),
                lines.next(),
            ) {
                if port != 0 && path.starts_with("/devtools/browser/") && path.len() > 18 {
                    let expected = format!("ws://127.0.0.1:{port}{path}");
                    if let Ok(resp) = client
                        .get(format!("http://127.0.0.1:{port}/json/version"))
                        .send()
                        .await
                    {
                        if resp.status().is_success() {
                            if let Ok(value) = resp.json::<serde_json::Value>().await {
                                if value.get("webSocketDebuggerUrl").and_then(|v| v.as_str())
                                    == Some(expected.as_str())
                                {
                                    return Some(expected);
                                }
                            }
                        }
                    }
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    None
}

#[cfg(test)]
mod close_over_cdp_tests {
    use super::close_over_cdp;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// #130: a CDP session is stopped with Browser.close, the way the launcher closes a profile.
    #[tokio::test]
    async fn browser_close_goes_out_as_one_masked_frame_after_the_upgrade() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut c, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 1024];
            let n = c.read(&mut buf).await.unwrap();
            assert!(buf[..n].starts_with(b"GET /devtools/browser/x HTTP/1.1\r\n"));
            c.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n").await.unwrap();
            let n = c.read(&mut buf).await.unwrap();
            let (len, mask) = ((buf[1] & 0x7f) as usize, [buf[2], buf[3], buf[4], buf[5]]);
            assert_eq!(n, 6 + len);
            buf[6..6 + len]
                .iter()
                .enumerate()
                .map(|(i, b)| b ^ mask[i % 4])
                .collect::<Vec<u8>>()
        });
        assert!(close_over_cdp(&format!("ws://127.0.0.1:{port}/devtools/browser/x")).await);
        let payload: serde_json::Value = serde_json::from_slice(&server.await.unwrap()).unwrap();
        assert_eq!(
            payload,
            serde_json::json!({ "id": 1, "method": "Browser.close" })
        );
    }

    #[tokio::test]
    async fn nothing_listening_is_a_no() {
        assert!(!close_over_cdp("ws://127.0.0.1:1/devtools/browser/x").await);
    }
}

#[cfg(all(test, unix))]
mod lifecycle_tests {
    use super::*;

    #[tokio::test]
    async fn cancelled_stop_keeps_ownership_and_can_be_retried() {
        let root =
            std::env::temp_dir().join(format!("shardx-lifecycle-{:032x}", rand::random::<u128>()));
        std::fs::create_dir_all(&root).unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let child = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let mut session = BrowserSession {
            pid: child.id(),
            user_data_dir: root.clone(),
            cdp_url: Some(format!(
                "ws://{}/devtools/browser/fixture",
                listener.local_addr().unwrap()
            )),
            proxy_udp_ms: None,
            quic_enabled: false,
            webrtc_mode: WebRtcMode::Block,
            geo: None,
            child: Some(child),
            stopped: false,
            _profile_lock: Some(ProfileLock::acquire(&root, "fixture").unwrap()),
        };
        assert!(
            tokio::time::timeout(Duration::from_millis(20), session.stop())
                .await
                .is_err()
        );
        assert!(session.child.is_some());
        assert!(!session.stopped);
        assert!(ProfileLock::acquire(&root, "fixture").is_err());
        session.cdp_url = None;
        session.stop().await.unwrap();
        assert!(!crate::process_alive(session.pid));
        session.stop().await.unwrap();
        let lock = ProfileLock::acquire(&root, "fixture").unwrap();
        drop(lock);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod pinned_options_tests {
    use super::*;

    #[tokio::test]
    async fn protected_arguments_and_randomization_are_rejected_before_spawn() {
        let root =
            std::env::temp_dir().join(format!("shardx-options-{:032x}", rand::random::<u128>()));
        let runtime = Arc::new(Runtime::new(Some(root.clone()), None, None).unwrap());
        let browser = Browser::new(runtime);
        for argument in [
            "--user-data-dir=/other",
            "--proxy-server=direct://",
            "--remote-debugging-address=0.0.0.0",
            "https://extra.example/",
        ] {
            let profile = Profile::new(serde_json::json!({"navigator":{}}), Some("fixture".into()));
            assert!(browser
                .launch_pinned(
                    profile,
                    LaunchOptions {
                        extra_args: vec![argument.into()],
                        ..Default::default()
                    }
                )
                .await
                .is_err());
        }
        let profile = Profile::new(serde_json::json!({"navigator":{}}), Some("fixture".into()));
        assert!(browser
            .launch_pinned(
                profile,
                LaunchOptions {
                    randomize: true,
                    ..Default::default()
                }
            )
            .await
            .is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod launch_config_tests {
    use super::*;

    #[test]
    fn launcher_metadata_and_default_ui_language_do_not_reach_the_engine() {
        let config = serde_json::json!({
            "name": "Dawn Badger",
            "navigator": {},
            "ui_language": "auto",
            "_meta": {"id": "raccoon-id", "color": "#336699"}
        });
        let engine = engine_fingerprint_config(&config);
        assert_eq!(engine["name"], "Dawn Badger");
        assert!(engine.get("_meta").is_none());
        assert!(engine.get("ui_language").is_none());

        let opt_in = serde_json::json!({
            "navigator": {},
            "ui_language": "profile",
            "_meta": {"id": "raccoon-id"}
        });
        let engine = engine_fingerprint_config(&opt_in);
        assert_eq!(engine["ui_language"], "profile");
        assert!(engine.get("_meta").is_none());
    }

    #[test]
    fn only_an_existing_absolute_png_becomes_the_icon_switch() {
        let root =
            std::env::temp_dir().join(format!("shardx-icon-{:032x}", rand::random::<u128>()));
        std::fs::create_dir_all(&root).unwrap();
        let icon = root.join("profile.png");
        std::fs::write(&icon, b"png").unwrap();

        assert_eq!(
            profile_icon_arg(Some(&icon)),
            Some(format!("--shardx-profile-icon={}", icon.display()))
        );
        assert!(profile_icon_arg(Some(Path::new("relative.png"))).is_none());
        assert!(profile_icon_arg(Some(&root.join("missing.png"))).is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn raccoon_start_page_needs_engine_support_and_yields_to_an_explicit_url() {
        let mut opts = LaunchOptions::default();
        assert!(start_argument(&opts, true).is_none());

        opts.prefer_raccoon_start_page = true;
        assert!(start_argument(&opts, false).is_none());
        assert_eq!(
            start_argument(&opts, true).as_deref(),
            Some(RACCOON_START_PAGE)
        );

        opts.start_url = Some("https://example.com/".into());
        assert_eq!(
            start_argument(&opts, true).as_deref(),
            Some("https://example.com/")
        );
    }

    #[test]
    fn udp_transport_decision_distinguishes_proxy_refusal_from_host_udp_block() {
        // Direct connection (no proxy): QUIC flag not auto-enabled, WebRTC stays Auto.
        assert_eq!(
            decide_udp_transport(None, None, false, false, None, true),
            (false, WebRtcMode::Auto)
        );

        // HTTP/HTTPS proxy: raw UDP unavailable -> QUIC disabled, WebRTC downgraded to TcpOnly.
        assert_eq!(
            decide_udp_transport(None, None, true, false, None, true),
            (false, WebRtcMode::TcpOnly)
        );

        // SOCKS5 with verified UDP relay -> QUIC enabled, WebRTC stays Auto.
        assert_eq!(
            decide_udp_transport(
                None,
                None,
                true,
                true,
                Some(UdpProbeOutcome::Supported(38)),
                true,
            ),
            (true, WebRtcMode::Auto)
        );

        // SOCKS5 explicitly refused UDP_ASSOCIATE -> disable QUIC + downgrade WebRTC to TcpOnly,
        // regardless of whether host direct UDP works.
        for host_ok in [true, false] {
            assert_eq!(
                decide_udp_transport(
                    None,
                    None,
                    true,
                    true,
                    Some(UdpProbeOutcome::RefusedByProxy),
                    host_ok,
                ),
                (false, WebRtcMode::TcpOnly)
            );
        }

        // SOCKS5 UDP_ASSOCIATE succeeded, STUN timed out, and host CAN reach STUN over UDP ->
        // the proxy relay itself failed to forward UDP, so disable QUIC + TcpOnly.
        assert_eq!(
            decide_udp_transport(
                None,
                None,
                true,
                true,
                Some(UdpProbeOutcome::Unreachable),
                true,
            ),
            (false, WebRtcMode::TcpOnly)
        );

        // SOCKS5 UDP_ASSOCIATE succeeded, STUN timed out, and host itself CANNOT reach STUN ->
        // preserve QUIC + Auto instead of falsely blaming the SOCKS5 proxy.
        assert_eq!(
            decide_udp_transport(
                None,
                None,
                true,
                true,
                Some(UdpProbeOutcome::Unreachable),
                false,
            ),
            (true, WebRtcMode::Auto)
        );

        // Probe skipped (explicit quic=false + TcpOnly) and explicit caller overrides win.
        assert_eq!(
            decide_udp_transport(
                Some(false),
                Some(WebRtcMode::TcpOnly),
                true,
                true,
                None,
                true,
            ),
            (false, WebRtcMode::TcpOnly)
        );
        assert_eq!(
            decide_udp_transport(Some(true), Some(WebRtcMode::Block), true, false, None, true,),
            (true, WebRtcMode::Block)
        );
        assert_eq!(
            decide_udp_transport(
                Some(false),
                None,
                true,
                true,
                Some(UdpProbeOutcome::Supported(15)),
                true,
            ),
            (false, WebRtcMode::Auto)
        );
    }

    #[test]
    fn linux_headed_display_injects_x11_ozone_unless_overridden() {
        assert!(should_inject_x11_ozone(true, false, Some(":0"), &[]));
        assert!(should_inject_x11_ozone(
            true,
            false,
            Some(":1.0"),
            &["--mute-audio".into(), "--lang=en-US".into()]
        ));

        // Non-Linux or headless or missing/blank DISPLAY must not inject X11 Ozone.
        assert!(!should_inject_x11_ozone(false, false, Some(":0"), &[]));
        assert!(!should_inject_x11_ozone(true, true, Some(":0"), &[]));
        assert!(!should_inject_x11_ozone(true, false, None, &[]));
        assert!(!should_inject_x11_ozone(true, false, Some(""), &[]));
        assert!(!should_inject_x11_ozone(true, false, Some("   "), &[]));

        // Explicit Ozone platform or hint flags in extra_args suppress injection.
        for flag in [
            "--ozone-platform=wayland",
            "--ozone-platform",
            "--OZONE-PLATFORM=x11",
            "--ozone-platform-hint=auto",
            "--ozone-platform-hint",
        ] {
            assert!(
                !should_inject_x11_ozone(true, false, Some(":0"), &[flag.into()]),
                "flag {flag} should suppress default --ozone-platform=x11"
            );
        }
    }
}
