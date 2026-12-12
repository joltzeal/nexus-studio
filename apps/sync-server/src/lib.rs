//! `raccoon-sync-server` — self-hosted universal synchronization and team collaboration server.
//!
//! Provides a unified backend for Raccoon multi-workspace browser environments (`ShardBrowser`,
//! `CloakBrowser`, `AliasMode`, `Camoufox`, `AdsPower`, `BitBrowser`) and arbitrary Raccoon
//! plugins (`plugin:<plugin_id>`):
//! - Zero-certificate `raccoon-tls/1` HTTP Upgrade to TLS 1.3 with Ed25519 Raw Public Keys
//!   and pre-authentication `/wire/vouch` challenge-response proof.
//! - Dual-space model: isolated `/me` personal multi-device sync spaces alongside a shared
//!   `team` space governed by hierarchical [`Grant`]s and short-lived Ed25519 [`Permission`]s.
//! - At-rest AES-256-GCM sealing (`server.key` beside `sync.sqlite`), incremental `seq`
//!   changefeeds, generalized device leases, and 512 KiB chunked streaming + SHA-256 CAS blobs.

mod api;
mod auth;
mod live;
mod model;
mod store;
mod vault;

use std::future::Future;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, Method, Request, Response, StatusCode, header};
use hyper::server::conn::http1;
use hyper::upgrade::OnUpgrade;
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::service::TowerToHyperService;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Semaphore, oneshot, watch};
use tokio::task::JoinSet;
use tokio_rustls::TlsAcceptor;

pub use raccoon_sync_model::{
    Action, BlobLink, CORE_NAMESPACE, Decision, EncryptionMode, EntityLink, Grant,
    PLUGIN_NAMESPACE_PREFIX, PluginRequirement, RecordSummary, SYNC_NAMESPACE, Scope, Target,
    blob_owner_collection, compare_plugin_versions, core_blob_kinds, core_collections, decide,
    is_valid_plugin_version, plugin_id_from_namespace, plugin_namespace, primary_blob_kind,
};

pub const DEFAULT_TRASH_DAYS: u64 = 30;
const TRASH_SWEEP_EVERY: Duration = Duration::from_secs(60 * 60);
const LEASE_REAP_EVERY: Duration = Duration::from_secs(10);
const ADMIN_BOOTSTRAP_TTL_SECS: u64 = 365 * 24 * 60 * 60;

const META_ADMIN_SECRET: &str = "admin_secret";
const META_SIGNING_KEY: &str = "permission_key_pem";
const META_SERVER_ID: &str = "server_id";

const HEADER_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_CONNECTIONS: usize = 256;

#[derive(Debug, Clone)]
pub struct Config {
    /// Directory holding `sync.sqlite` and `server.key` (`0700` on Unix / owner-only ACL on Windows).
    pub data_dir: PathBuf,
    /// Display name recorded on first bootstrap (`RACCOON_SYNC_NAME`).
    pub server_name: Option<String>,
    /// Days soft-deleted team items remain in Team Trash before automatic purge.
    pub trash_days: u64,
    /// External URL prefix used when printing bootstrap/admin invites (`<url>#<token>`).
    pub url: Option<PublicUrl>,
}

impl Config {
    pub fn new(data_dir: impl Into<PathBuf>) -> Self {
        Config {
            data_dir: data_dir.into(),
            server_name: None,
            trash_days: DEFAULT_TRASH_DAYS,
            url: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicUrl {
    pub url: String,
    pub stand_in: Option<String>,
    pub given: bool,
}

impl PublicUrl {
    pub fn new(public: Option<&str>, bind: &str) -> Result<PublicUrl> {
        if let Some(p) = public.map(str::trim).filter(|p| !p.is_empty()) {
            if p.contains(|c: char| c == '#' || c.is_whitespace()) {
                bail!("public URL cannot contain '#' or whitespace: {p:?}");
            }
            let p = p.trim_end_matches('/');
            let url = if p.contains("://") {
                p.to_owned()
            } else {
                format!("http://{p}")
            };
            return Ok(PublicUrl {
                url,
                stand_in: None,
                given: true,
            });
        }
        let bind = bind.trim();
        let host = bind.rsplit_once(':').map_or(bind, |(h, _)| h);
        let local_only = match bind.parse::<std::net::SocketAddr>() {
            Ok(a) => a.ip().is_unspecified() || a.ip().is_loopback(),
            Err(_) => host.eq_ignore_ascii_case("localhost"),
        };
        Ok(PublicUrl {
            url: format!("http://{bind}"),
            stand_in: local_only.then(|| host.to_owned()),
            given: false,
        })
    }
}

#[derive(Clone)]
pub struct Server {
    state: api::AppState,
    db_path: PathBuf,
}

pub struct NewMember {
    pub id: String,
    pub token: String,
}

impl Server {
    /// Open or initialize `data_dir` (`sync.sqlite` + `server.key`). On the very first run,
    /// prints the one-time admin bootstrap invite to `out` before committing metadata.
    pub fn open(cfg: &Config, out: &mut impl Write) -> Result<Server> {
        make_data_dir(&cfg.data_dir)?;
        let db_path = cfg.data_dir.join("sync.sqlite");
        let vault = vault::Vault::open_or_create(&cfg.data_dir.join("server.key"))?;
        let store = Arc::new(store::Store::open(&db_path, vault)?);
        let keys = bootstrap(
            &store,
            &db_path,
            cfg.server_name.as_deref(),
            cfg.url.as_ref(),
            out,
        )?;
        let state = api::AppState {
            store,
            key: Arc::new(keys.key),
            admin_secret: keys.admin_secret.into(),
            server_id: keys.server_id.into(),
            hub: live::Hub::new(),
            trash_ttl_secs: cfg.trash_days.saturating_mul(24 * 60 * 60),
            session_max: api::SESSION_MAX,
            blob_max: api::BLOB_MAX,
            public_url: cfg
                .url
                .as_ref()
                .filter(|u| u.given)
                .map(|u| u.url.as_str().into()),
        };
        Ok(Server { state, db_path })
    }

    pub fn router(&self) -> Router {
        api::router(self.state.clone())
    }

    pub fn server_id(&self) -> &str {
        &self.state.server_id
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn public_key(&self) -> String {
        self.state.key.public_b64()
    }

    pub fn admin_token(&self, ttl_secs: u64) -> Result<String> {
        auth::mint_admin(&self.state.admin_secret, ttl_secs)
    }

    pub fn print_invite(&self, url: &PublicUrl, out: &mut impl Write) -> Result<()> {
        let token = self.admin_token(ADMIN_BOOTSTRAP_TTL_SECS)?;
        let name = self.state.store.meta_get(store::META_SERVER_NAME)?;
        let name = name.as_deref().unwrap_or(api::DEFAULT_SERVER_NAME);
        show_new_invite(out, name, url, &token).context("print admin invite")
    }

    pub fn add_member(&self, name: &str, grants: &[Grant]) -> Result<NewMember> {
        let token = auth::new_member_token();
        let id = uuid::Uuid::new_v4().to_string();
        self.state
            .store
            .add_member(&id, name, &auth::token_hash(&token))?;
        self.state.store.set_grants(&id, grants)?;
        Ok(NewMember { id, token })
    }

    pub async fn serve(
        self,
        listener: TcpListener,
        shutdown: impl Future<Output = ()>,
    ) -> Result<()> {
        let st = self.state;
        if let Err(e) = st.store.leases_resume(api::LEASE_TTL_SECS) {
            tracing::warn!("leases_resume failed: {e:#}");
        }
        sweep_trash(&st).await;

        let mut chores = JoinSet::new();
        let sweeper = st.clone();
        chores.spawn(async move {
            let start = tokio::time::Instant::now() + TRASH_SWEEP_EVERY;
            let mut every = tokio::time::interval_at(start, TRASH_SWEEP_EVERY);
            loop {
                every.tick().await;
                sweep_trash(&sweeper).await;
            }
        });
        let reaper = st.clone();
        chores.spawn(async move {
            let mut every = tokio::time::interval(LEASE_REAP_EVERY);
            loop {
                every.tick().await;
                if let Err(e) = api::reap_leases(&reaper).await {
                    tracing::warn!("reap_leases failed: {e:#}");
                }
            }
        });

        let limits = Limits {
            header_timeout: HEADER_TIMEOUT,
            max_connections: MAX_CONNECTIONS,
        };
        let tls = wire_tls(&st.key)?;
        let served = serve_tcp(listener, api::router(st), tls, limits, shutdown).await;
        chores.abort_all();
        served
    }
}

/// Embedded in-process server bound to `127.0.0.1:0` for integration tests.
pub struct TestServer {
    pub url: String,
    pub admin_token: String,
    pub server: Server,
    task: tokio::task::JoinHandle<()>,
}

impl TestServer {
    pub async fn start(data_dir: impl AsRef<Path>) -> Result<TestServer> {
        TestServer::start_with(Config::new(data_dir.as_ref())).await
    }

    pub async fn start_with(cfg: Config) -> Result<TestServer> {
        let server = Server::open(&cfg, &mut std::io::sink())?;
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .context("bind 127.0.0.1:0")?;
        let url = format!("http://{}", listener.local_addr()?);
        let admin_token = server.admin_token(24 * 60 * 60)?;
        let run = server.clone();
        let task = tokio::spawn(async move {
            if let Err(e) = run.serve(listener, std::future::pending()).await {
                tracing::warn!("test server stopped with error: {e:#}");
            }
        });
        Ok(TestServer {
            url,
            admin_token,
            server,
            task,
        })
    }

    pub fn add_member(&self, name: &str, grants: &[Grant]) -> Result<NewMember> {
        self.server.add_member(name, grants)
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn make_data_dir(dir: &Path) -> Result<()> {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(dir)
        .with_context(|| format!("create data directory {}", dir.display()))?;
    #[cfg(windows)]
    owner_only(dir)?;
    Ok(())
}

#[cfg(windows)]
fn owner_only(dir: &Path) -> Result<()> {
    use std::process::Command;
    let who = Command::new("whoami")
        .args(["/user", "/fo", "csv", "/nh"])
        .output()
        .context("run whoami")?;
    let sid =
        sid_of(&String::from_utf8_lossy(&who.stdout)).context("whoami returned no account SID")?;
    let out = Command::new("icacls")
        .args(owner_only_args(dir, &sid))
        .output()
        .context("run icacls")?;
    if !out.status.success() {
        bail!(
            "restrict {} ACL: {}",
            dir.display(),
            String::from_utf8_lossy(&out.stdout).trim()
        );
    }
    Ok(())
}

#[cfg_attr(not(windows), allow(dead_code))]
fn owner_only_args(dir: &Path, sid: &str) -> Vec<std::ffi::OsString> {
    let mut args: Vec<std::ffi::OsString> =
        vec![dir.into(), "/inheritance:r".into(), "/grant:r".into()];
    for who in [sid, "S-1-5-18", "S-1-5-32-544"] {
        args.push(format!("*{who}:(OI)(CI)F").into());
    }
    args
}

#[cfg_attr(not(windows), allow(dead_code))]
fn sid_of(csv: &str) -> Option<String> {
    let last = csv.trim().rsplit(',').next()?.trim().trim_matches('"');
    last.starts_with("S-1-").then(|| last.to_owned())
}

async fn sweep_trash(st: &api::AppState) {
    match api::sweep_trash(st).await {
        Ok(0) => {}
        Ok(n) => tracing::info!("trash sweeper purged {n} expired item(s)"),
        Err(e) => tracing::warn!("trash sweeper error: {e:#}"),
    }
}

fn first_server_name(raw: Option<&str>) -> Result<String> {
    match raw.map(str::trim) {
        None | Some("") => Ok(api::DEFAULT_SERVER_NAME.into()),
        Some(v) => match api::server_name_arg(v) {
            Some(name) => Ok(name.into()),
            None => bail!("server name must be at most 64 characters"),
        },
    }
}

struct BootstrapKeys {
    admin_secret: String,
    key: auth::PermissionKey,
    server_id: String,
}

fn bootstrap(
    store: &store::Store,
    db_path: &Path,
    server_name: Option<&str>,
    url: Option<&PublicUrl>,
    out: &mut impl Write,
) -> Result<BootstrapKeys> {
    let mut pending: Vec<(&str, String)> = Vec::new();
    let name = match store.meta_get(store::META_SERVER_NAME)? {
        Some(n) => n,
        None => {
            let n = first_server_name(server_name)?;
            pending.push((store::META_SERVER_NAME, n.clone()));
            n
        }
    };
    let key = match store.meta_get(META_SIGNING_KEY)? {
        Some(pem) => auth::PermissionKey::from_pem(&pem)?,
        None => {
            let k = auth::PermissionKey::generate();
            pending.push((META_SIGNING_KEY, k.to_pem()?));
            k
        }
    };
    let server_id = match store.meta_get(META_SERVER_ID)? {
        Some(id) => id,
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            pending.push((META_SERVER_ID, id.clone()));
            id
        }
    };
    let admin_secret = match store.meta_get(META_ADMIN_SECRET)? {
        Some(s) => s,
        None => {
            let s = auth::new_admin_secret();
            let token = auth::mint_admin(&s, ADMIN_BOOTSTRAP_TTL_SECS)?;
            show_first_run(out, &server_id, &name, &token, &key, db_path, url)
                .context("write bootstrap invite")?;
            pending.push((META_ADMIN_SECRET, s.clone()));
            s
        }
    };
    if !pending.is_empty() {
        let rows: Vec<(&str, &str)> = pending.iter().map(|(k, v)| (*k, v.as_str())).collect();
        store.meta_set_all(&rows)?;
    }
    Ok(BootstrapKeys {
        admin_secret,
        key,
        server_id,
    })
}

fn show_first_run(
    out: &mut impl Write,
    server_id: &str,
    name: &str,
    token: &str,
    key: &auth::PermissionKey,
    db_path: &Path,
    url: Option<&PublicUrl>,
) -> std::io::Result<()> {
    writeln!(out)?;
    writeln!(
        out,
        "  Initialized a new Raccoon Sync Server. Save this admin invite now (shown once):"
    )?;
    writeln!(out)?;
    writeln!(out, "  server:      {name}")?;
    writeln!(out, "  server id:   {server_id}")?;
    if let Some(url) = url {
        show_invite(out, url, token)?;
    }
    writeln!(out, "  admin token: {token}")?;
    writeln!(out, "  public key:  {}", key.public_b64())?;
    writeln!(out)?;
    writeln!(
        out,
        "  Paste the invite into Raccoon (Settings -> Sync) to connect as admin."
    )?;
    writeln!(
        out,
        "  Lost it? Run `raccoon-sync-server --print-invite` against the same data directory."
    )?;
    writeln!(
        out,
        "  To revoke all existing admin tokens, delete `admin_secret` from `meta` in {} and restart.",
        db_path.display()
    )?;
    writeln!(out)?;
    out.flush()
}

fn show_new_invite(
    out: &mut impl Write,
    name: &str,
    url: &PublicUrl,
    token: &str,
) -> std::io::Result<()> {
    writeln!(out)?;
    writeln!(
        out,
        "  Minted a fresh admin invite for Raccoon Sync Server:"
    )?;
    writeln!(out)?;
    writeln!(out, "  server:      {name}")?;
    show_invite(out, url, token)?;
    writeln!(out, "  admin token: {token}")?;
    writeln!(out)?;
    out.flush()
}

fn show_invite(out: &mut impl Write, url: &PublicUrl, token: &str) -> std::io::Result<()> {
    writeln!(out, "  invite:      {}#{token}", url.url)?;
    if let Some(host) = &url.stand_in {
        writeln!(
            out,
            "  hint:        replace {host} with this host's reachable IP/hostname, or set RACCOON_SYNC_PUBLIC_URL"
        )?;
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Limits {
    header_timeout: Duration,
    max_connections: usize,
}

fn wire_tls(key: &auth::PermissionKey) -> Result<TlsAcceptor> {
    let (cfg, _) = raccoon_sync_wire::server_config(&key.to_pkcs8_der()?)
        .context("configure raccoon-tls/1")?;
    Ok(TlsAcceptor::from(cfg))
}

async fn serve_tcp(
    listener: TcpListener,
    app: Router,
    tls: TlsAcceptor,
    limits: Limits,
    shutdown: impl Future<Output = ()>,
) -> Result<()> {
    let slots = Arc::new(Semaphore::new(limits.max_connections));
    let (stop, stopping) = watch::channel(());
    let mut conns = JoinSet::new();
    tokio::pin!(shutdown);
    loop {
        let slot = tokio::select! {
            _ = &mut shutdown => break,
            s = slots.clone().acquire_owned() => s.context("connection semaphore closed")?,
        };
        let tcp = tokio::select! {
            _ = &mut shutdown => break,
            r = listener.accept() => match r {
                Ok((tcp, _)) => tcp,
                Err(e) => {
                    tracing::warn!("accept failed: {e}");
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                }
            },
        };
        let (app, tls, stopping) = (app.clone(), tls.clone(), stopping.clone());
        conns.spawn(async move {
            let _slot = slot;
            serve_connection(tcp, app, tls, limits, stopping).await;
        });
        while conns.try_join_next().is_some() {}
    }
    drop(listener);
    let _ = stop.send(());
    while conns.join_next().await.is_some() {}
    Ok(())
}

async fn serve_connection(
    tcp: TcpStream,
    app: Router,
    tls: TlsAcceptor,
    limits: Limits,
    mut stopping: watch::Receiver<()>,
) {
    let (tx, rx) = oneshot::channel();
    let tx = std::sync::Mutex::new(Some(tx));
    let server_id = String::new();
    let gate = hyper::service::service_fn(move |req| {
        let res = cleartext_gate(req, &tx, &server_id);
        async move { Ok::<_, std::convert::Infallible>(res) }
    });
    let conn = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(limits.header_timeout)
        .serve_connection(TokioIo::new(tcp), gate)
        .with_upgrades();
    if until_stopped(conn, &mut stopping).await {
        return;
    }
    let Ok(upgrade) = { rx }.try_recv() else {
        return;
    };
    let handshake = tokio::time::timeout(limits.header_timeout, async {
        let raw = upgrade.await.map_err(std::io::Error::other)?;
        tls.accept(TokioIo::new(raw)).await
    });
    let io = match handshake.await {
        Ok(Ok(io)) => io,
        Ok(Err(e)) => return tracing::debug!("raccoon-tls/1 handshake failed: {e}"),
        Err(_) => return tracing::debug!("raccoon-tls/1 handshake timed out"),
    };
    let conn = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(limits.header_timeout)
        .serve_connection(TokioIo::new(io), TowerToHyperService::new(app))
        .with_upgrades();
    until_stopped(conn, &mut stopping).await;
}

async fn until_stopped<I, S, B>(
    conn: http1::UpgradeableConnection<I, S>,
    stopping: &mut watch::Receiver<()>,
) -> bool
where
    S: hyper::service::HttpService<hyper::body::Incoming, ResBody = B>,
    S::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
    I: hyper::rt::Read + hyper::rt::Write + Unpin + Send + 'static,
    B: hyper::body::Body + 'static,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    tokio::pin!(conn);
    let (done, stopped) = tokio::select! {
        r = conn.as_mut() => (r, false),
        _ = stopping.changed() => {
            conn.as_mut().graceful_shutdown();
            (conn.await, true)
        }
    };
    if let Err(e) = done {
        tracing::debug!("connection closed: {e}");
    }
    stopped
}

fn cleartext_gate(
    mut req: Request<hyper::body::Incoming>,
    tx: &std::sync::Mutex<Option<oneshot::Sender<OnUpgrade>>>,
    _server_id: &str,
) -> Response<Body> {
    let path = req.uri().path();
    if path == raccoon_sync_wire::HEALTH && req.method() == Method::GET {
        return plain_json(
            StatusCode::OK,
            serde_json::json!({
                "status": "ok",
                "service": "raccoon-sync-server",
                "version": env!("CARGO_PKG_VERSION"),
            }),
        );
    }
    if path == raccoon_sync_wire::PATH && asks_to_switch(req.headers()) {
        if let Some(sender) = tx.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = sender.send(hyper::upgrade::on(&mut req));
        }
        let mut res = Response::new(Body::empty());
        *res.status_mut() = StatusCode::SWITCHING_PROTOCOLS;
        res.headers_mut().insert(
            header::UPGRADE,
            HeaderValue::from_static(raccoon_sync_wire::UPGRADE),
        );
        res.headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
        return res;
    }
    let body = serde_json::json!({
        "error": "raccoon-sync-server requires encrypted raccoon-tls/1 upgrade on /wire",
        "code": raccoon_sync_wire::PLAIN_REFUSED,
    });
    let mut res = plain_json(StatusCode::UPGRADE_REQUIRED, body);
    res.headers_mut().insert(
        header::UPGRADE,
        HeaderValue::from_static(raccoon_sync_wire::UPGRADE),
    );
    res
}

fn asks_to_switch(h: &HeaderMap) -> bool {
    let has = |name, token: &str| {
        h.get_all(name)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .any(|t| t.trim().eq_ignore_ascii_case(token))
    };
    has(header::UPGRADE, raccoon_sync_wire::UPGRADE) && has(header::CONNECTION, "upgrade")
}

fn plain_json(status: StatusCode, body: serde_json::Value) -> Response<Body> {
    let mut res = Response::new(Body::from(body.to_string()));
    *res.status_mut() = status;
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    struct BrokenPipe;
    impl Write for BrokenPipe {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn failed_stdout_on_first_run_persists_nothing_so_restart_retries_cleanly() {
        let store = store::Store::open_memory().unwrap();
        let db = Path::new("sync.sqlite");
        assert!(bootstrap(&store, db, None, None, &mut BrokenPipe).is_err());
        assert!(store.meta_get(META_ADMIN_SECRET).unwrap().is_none());

        let mut shown = Vec::new();
        let keys = bootstrap(&store, db, Some("Studio Sync"), None, &mut shown).unwrap();
        let output = String::from_utf8(shown).unwrap();
        assert!(output.contains("Studio Sync"));
        assert!(output.contains(&keys.key.public_b64()));
    }
}
