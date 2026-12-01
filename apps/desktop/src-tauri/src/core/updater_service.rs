use super::network_proxy::{NetworkProxy, NetworkProxyStore};
use super::transfer_service::TransferService;
use super::window_service::AppOperationGuard;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, ResourceId, State, Webview};
use tauri_plugin_updater::{Error, Update, Updater, UpdaterExt};

const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const CACHE_DIR_NAME: &str = "updater-cache";
const CACHE_MANIFEST_FILE: &str = "manifest.json";
const CACHE_PACKAGE_FILE: &str = "package.bin";
const PROGRESS_EVENT: &str = "raccoon://app-update-progress";

impl tauri::Resource for AppOperationGuard {}

struct PreparedUpdate {
    update: Update,
    bytes: Mutex<Option<Arc<Vec<u8>>>>,
}

impl tauri::Resource for PreparedUpdate {}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CachedUpdateManifest {
    version: String,
    signature: String,
    raw_json: Value,
}

#[derive(Clone)]
struct UpdateCache {
    dir: PathBuf,
}

impl UpdateCache {
    fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn from_app(app: &AppHandle) -> Option<Self> {
        app.path()
            .app_data_dir()
            .ok()
            .map(|root| Self::new(root.join(CACHE_DIR_NAME)))
    }

    fn manifest_path(&self) -> PathBuf {
        self.dir.join(CACHE_MANIFEST_FILE)
    }

    fn package_path(&self) -> PathBuf {
        self.dir.join(CACHE_PACKAGE_FILE)
    }

    fn write_atomic(&self, file_name: &str, bytes: &[u8]) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        let target = self.dir.join(file_name);
        let temp = self.dir.join(format!("{file_name}.tmp"));
        {
            let mut file = fs::File::create(&temp)?;
            file.write_all(bytes)?;
            file.sync_all()?;
        }
        if fs::rename(&temp, &target).is_err() {
            let _ = fs::remove_file(&target);
            fs::rename(&temp, &target)?;
        }
        Ok(())
    }

    fn save(
        &self,
        version: &str,
        signature: &str,
        raw_json: &Value,
        bytes: &[u8],
    ) -> std::io::Result<()> {
        let manifest_bytes = serde_json::to_vec(&CachedUpdateManifest {
            version: version.to_owned(),
            signature: signature.to_owned(),
            raw_json: raw_json.clone(),
        })
        .map_err(std::io::Error::other)?;
        // Persist package bytes first so a partial write never leaves a valid manifest pointer.
        self.write_atomic(CACHE_PACKAGE_FILE, bytes)?;
        self.write_atomic(CACHE_MANIFEST_FILE, &manifest_bytes)
    }

    fn clear(&self) {
        for name in [
            CACHE_MANIFEST_FILE,
            CACHE_PACKAGE_FILE,
            "manifest.json.tmp",
            "package.bin.tmp",
        ] {
            let _ = fs::remove_file(self.dir.join(name));
        }
        let _ = fs::remove_dir(&self.dir);
    }

    fn read_raw(&self) -> Option<(CachedUpdateManifest, Vec<u8>)> {
        let manifest_bytes = match fs::read(self.manifest_path()) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return None,
            Err(_) => {
                self.clear();
                return None;
            }
        };
        let Ok(manifest) = serde_json::from_slice::<CachedUpdateManifest>(&manifest_bytes) else {
            self.clear();
            return None;
        };
        let Ok(package_bytes) = fs::read(self.package_path()) else {
            self.clear();
            return None;
        };
        if package_bytes.is_empty() {
            self.clear();
            return None;
        }
        Some((manifest, package_bytes))
    }

    fn load_verified_with<F>(
        &self,
        expected_version: &str,
        expected_signature: &str,
        verify: F,
    ) -> Option<Vec<u8>>
    where
        F: FnOnce(&[u8]) -> bool,
    {
        let (manifest, bytes) = self.read_raw()?;
        if manifest.version != expected_version
            || manifest.signature != expected_signature
            || !verify(&bytes)
        {
            self.clear();
            return None;
        }
        Some(bytes)
    }

    fn load_verified_for(&self, update: &Update) -> Option<Vec<u8>> {
        self.load_verified_with(&update.version, &update.signature, |bytes| {
            update.verify(bytes).is_ok()
        })
    }

    fn restore_offline(&self, updater: &Updater) -> Option<(Update, Vec<u8>)> {
        let (manifest, bytes) = self.read_raw()?;
        match updater.restore_update(manifest.raw_json) {
            Ok(Some(mut restored))
                if restored.version == manifest.version
                    && restored.signature == manifest.signature
                    && restored.verify(&bytes).is_ok() =>
            {
                restored.timeout = Some(DOWNLOAD_TIMEOUT);
                Some((restored, bytes))
            }
            _ => {
                self.clear();
                None
            }
        }
    }
}

#[tauri::command]
pub async fn app_update_begin_install(
    app: AppHandle,
    state: State<'_, Arc<TransferService>>,
) -> Result<ResourceId, UpdateFailure> {
    let state = Arc::clone(&state);
    let guard = tauri::async_runtime::spawn_blocking(move || state.prepare_app_install())
        .await
        .map_err(|_| UpdateFailure::new("profiles_failed"))?
        .map_err(UpdateFailure::new)?;
    // Keep the reservation across webview teardown and until process exit.
    // The frontend closes this resource only when installation fails.
    Ok(app.resources_table().add(guard))
}

#[derive(Debug, Serialize)]
pub struct UpdateFailure {
    code: &'static str,
}

impl UpdateFailure {
    fn new(code: &'static str) -> Self {
        Self { code }
    }
}

fn updater_error(error: Error) -> UpdateFailure {
    let code = match error {
        Error::EmptyEndpoints | Error::InsecureTransportProtocol | Error::UrlParse(_) => {
            "updater_config"
        }
        Error::ReleaseNotFound => "update_source",
        Error::Serialization(_) | Error::Semver(_) => "manifest",
        Error::TargetNotFound(_)
        | Error::TargetsNotFound(_)
        | Error::UnsupportedArch
        | Error::UnsupportedOs => "platform",
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => "signature",
        Error::Io(_)
        | Error::TempDirNotOnSameMountPoint
        | Error::PreviousAppNotRestored(_)
        | Error::BinaryNotFoundInArchive
        | Error::TempDirNotFound
        | Error::AuthenticationFailed
        | Error::DebInstallFailed
        | Error::PackageInstallFailed
        | Error::InvalidUpdaterFormat
        | Error::FailedToDetermineExtractPath => "install_failed",
        Error::Reqwest(error) if error.is_timeout() => "timeout",
        Error::Reqwest(error) if error.is_decode() => "manifest",
        Error::Reqwest(_) | Error::Network(_) => "network",
        _ => "check_failed",
    };
    UpdateFailure::new(code)
}

#[derive(Clone)]
struct UpdateNetwork {
    proxy: Option<reqwest::Proxy>,
}

impl UpdateNetwork {
    fn resolve(network: &NetworkProxy) -> Result<Self, UpdateFailure> {
        let proxy = network
            .resolve()
            .map_err(|_| UpdateFailure::new("proxy_config"))?
            .map(reqwest::Proxy::all)
            .transpose()
            .map_err(|_| UpdateFailure::new("proxy_config"))?;
        Ok(Self { proxy })
    }

    fn load(store: &NetworkProxyStore) -> Result<Self, UpdateFailure> {
        let network = store
            .get()
            .map_err(|_| UpdateFailure::new("proxy_settings"))?;
        Self::resolve(&network)
    }

    fn configure(&self, client: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
        // Tauri retains this hook on Update, so checks and downloads use the same
        // explicit route, without inheriting environment proxies or NO_PROXY.
        let client = client.no_proxy();
        match &self.proxy {
            Some(proxy) => client.proxy(proxy.clone()),
            None => client,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMetadata {
    rid: ResourceId,
    current_version: String,
    version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<String>,
    raw_json: Value,
    cached: bool,
    unchanged: bool,
}

impl UpdateMetadata {
    fn from_update(rid: ResourceId, update: &Update, cached: bool, unchanged: bool) -> Self {
        Self {
            rid,
            current_version: update.current_version.clone(),
            version: update.version.clone(),
            date: update
                .raw_json
                .get("pub_date")
                .and_then(Value::as_str)
                .map(str::to_owned),
            body: update.body.clone(),
            raw_json: update.raw_json.clone(),
            cached,
            unchanged,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProgressPayload {
    rid: ResourceId,
    event: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_length: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    chunk_length: Option<usize>,
}

fn build_updater(webview: &Webview, network: &NetworkProxyStore) -> Result<Updater, UpdateFailure> {
    if cfg!(debug_assertions) {
        return Err(UpdateFailure::new("updater_config"));
    }
    let network = UpdateNetwork::load(network)?;
    webview
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .configure_client(move |client| network.configure(client))
        .build()
        .map_err(updater_error)
}

fn register_prepared(
    webview: &Webview,
    update: Update,
    cached_bytes: Option<Vec<u8>>,
) -> UpdateMetadata {
    let cached = cached_bytes.is_some();
    let mut metadata = UpdateMetadata::from_update(0, &update, cached, false);
    let prepared = PreparedUpdate {
        update,
        bytes: Mutex::new(cached_bytes.map(Arc::new)),
    };
    metadata.rid = webview.resources_table().add(prepared);
    metadata
}

#[tauri::command]
pub async fn app_update_restore_cached(
    app: AppHandle,
    webview: Webview,
    network: State<'_, NetworkProxyStore>,
) -> Result<Option<UpdateMetadata>, UpdateFailure> {
    if cfg!(debug_assertions) {
        return Ok(None);
    }
    let Some(cache) = UpdateCache::from_app(&app) else {
        return Ok(None);
    };
    let updater = build_updater(&webview, &network)?;
    let restored = tauri::async_runtime::spawn_blocking(move || cache.restore_offline(&updater))
        .await
        .map_err(|_| UpdateFailure::new("check_failed"))?;
    Ok(restored.map(|(update, bytes)| register_prepared(&webview, update, Some(bytes))))
}

#[tauri::command]
pub async fn app_update_check(
    app: AppHandle,
    webview: Webview,
    network: State<'_, NetworkProxyStore>,
    known_version: Option<String>,
) -> Result<Option<UpdateMetadata>, UpdateFailure> {
    let updater = build_updater(&webview, &network)?;
    let cache = UpdateCache::from_app(&app);
    match updater.check().await {
        Ok(Some(mut update)) => {
            update.timeout = Some(DOWNLOAD_TIMEOUT);
            if known_version.as_deref() == Some(update.version.as_str()) {
                return Ok(Some(UpdateMetadata::from_update(0, &update, true, true)));
            }
            let cached_bytes = if let Some(cache) = cache {
                let probe = update.clone();
                tauri::async_runtime::spawn_blocking(move || cache.load_verified_for(&probe))
                    .await
                    .ok()
                    .flatten()
            } else {
                None
            };
            Ok(Some(register_prepared(&webview, update, cached_bytes)))
        }
        Ok(None) => {
            if let Some(cache) = cache {
                let _ = tauri::async_runtime::spawn_blocking(move || cache.clear()).await;
            }
            Ok(None)
        }
        Err(error) => {
            if known_version.is_none()
                && let Some(cache) = cache
                && let Ok(Some((restored, bytes))) =
                    tauri::async_runtime::spawn_blocking(move || cache.restore_offline(&updater))
                        .await
            {
                return Ok(Some(register_prepared(&webview, restored, Some(bytes))));
            }
            Err(updater_error(error))
        }
    }
}

#[tauri::command]
pub async fn app_update_download(
    app: AppHandle,
    webview: Webview,
    rid: ResourceId,
) -> Result<(), UpdateFailure> {
    let prepared = webview
        .resources_table()
        .get::<PreparedUpdate>(rid)
        .map_err(|_| UpdateFailure::new("invalid_update"))?;
    {
        let existing = prepared
            .bytes
            .lock()
            .map_err(|_| UpdateFailure::new("download_failed"))?;
        if existing.is_some() {
            return Ok(());
        }
    }
    let mut update = prepared.update.clone();
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    let mut started = false;
    let progress_app = app.clone();
    let finish_app = app.clone();
    let downloaded = update
        .download(
            |chunk_length, content_length| {
                if !started {
                    started = true;
                    let _ = progress_app.emit(
                        PROGRESS_EVENT,
                        UpdateProgressPayload {
                            rid,
                            event: "started",
                            content_length,
                            chunk_length: None,
                        },
                    );
                }
                let _ = progress_app.emit(
                    PROGRESS_EVENT,
                    UpdateProgressPayload {
                        rid,
                        event: "progress",
                        content_length: None,
                        chunk_length: Some(chunk_length),
                    },
                );
            },
            || {
                let _ = finish_app.emit(
                    PROGRESS_EVENT,
                    UpdateProgressPayload {
                        rid,
                        event: "finished",
                        content_length: None,
                        chunk_length: None,
                    },
                );
            },
        )
        .await
        .map_err(updater_error)?;
    let bytes = Arc::new(downloaded);
    if let Some(cache) = UpdateCache::from_app(&app) {
        let cache_bytes = Arc::clone(&bytes);
        let version = update.version.clone();
        let signature = update.signature.clone();
        let raw_json = update.raw_json.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            cache.save(&version, &signature, &raw_json, cache_bytes.as_slice())
        })
        .await;
    }
    *prepared
        .bytes
        .lock()
        .map_err(|_| UpdateFailure::new("download_failed"))? = Some(bytes);
    Ok(())
}

#[tauri::command]
pub async fn app_update_install(
    app: AppHandle,
    webview: Webview,
    state: State<'_, Arc<TransferService>>,
    rid: ResourceId,
) -> Result<(), UpdateFailure> {
    let prepared = webview
        .resources_table()
        .get::<PreparedUpdate>(rid)
        .map_err(|_| UpdateFailure::new("invalid_update"))?;
    let bytes = prepared
        .bytes
        .lock()
        .map_err(|_| UpdateFailure::new("install_failed"))?
        .clone()
        .ok_or_else(|| UpdateFailure::new("not_downloaded"))?;
    let transfer = Arc::clone(&state);
    let guard = tauri::async_runtime::spawn_blocking(move || transfer.prepare_app_install())
        .await
        .map_err(|_| UpdateFailure::new("profiles_failed"))?
        .map_err(UpdateFailure::new)?;
    let guard_rid = app.resources_table().add(guard);
    let update = prepared.update.clone();
    let install_result =
        tauri::async_runtime::spawn_blocking(move || update.install(bytes.as_slice()))
            .await
            .map_err(|_| UpdateFailure::new("install_failed"));
    match install_result {
        Ok(Ok(())) => {
            if let Some(cache) = UpdateCache::from_app(&app) {
                let _ = tauri::async_runtime::spawn_blocking(move || cache.clear()).await;
            }
            Ok(())
        }
        Ok(Err(error)) => {
            let _ = app.resources_table().close(guard_rid);
            let failure = updater_error(error);
            if failure.code == "signature" {
                if let Ok(mut slot) = prepared.bytes.lock() {
                    *slot = None;
                }
                if let Some(cache) = UpdateCache::from_app(&app) {
                    let _ = tauri::async_runtime::spawn_blocking(move || cache.clear()).await;
                }
            }
            Err(failure)
        }
        Err(failure) => {
            let _ = app.resources_table().close(guard_rid);
            Err(failure)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::network_proxy::ProxyMode;
    use std::io::Read;
    use std::net::{TcpListener, TcpStream};
    use std::thread;

    fn request(stream: &mut TcpStream) -> String {
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut bytes = Vec::new();
        while !bytes.ends_with(b"\r\n\r\n") {
            let mut byte = [0];
            stream.read_exact(&mut byte).unwrap();
            bytes.push(byte[0]);
        }
        String::from_utf8(bytes).unwrap()
    }

    fn respond(stream: &mut TcpStream) {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
            .unwrap();
    }

    fn fetch(network: &UpdateNetwork, url: &str) -> Result<String, reqwest::Error> {
        tauri::async_runtime::block_on(async {
            // Seed a stale proxy to prove the application route overrides it.
            let client = network
                .configure(
                    reqwest::Client::builder()
                        .proxy(reqwest::Proxy::all("http://127.0.0.1:9").unwrap())
                        .timeout(Duration::from_secs(3)),
                )
                .build()?;
            client.get(url).send().await?.text().await
        })
    }

    #[test]
    fn direct_ignores_inherited_proxies() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let received = request(&mut stream);
            respond(&mut stream);
            received
        });
        let dir = tempfile::tempdir().unwrap();
        let store = NetworkProxyStore::new(dir.path().join("network.sqlite")).unwrap();
        let network = UpdateNetwork::load(&store).unwrap();
        assert_eq!(
            fetch(&network, &format!("http://{address}/latest.json")).unwrap(),
            "ok"
        );
        assert!(
            server
                .join()
                .unwrap()
                .starts_with("GET /latest.json HTTP/1.1")
        );
    }

    #[test]
    fn legacy_saved_proxy_is_reset_to_direct_and_reaches_origin() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let received = request(&mut stream);
            respond(&mut stream);
            received
        });
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("network.sqlite");
        let store = NetworkProxyStore::new(path.clone()).unwrap();
        let connection = rusqlite::Connection::open(path).unwrap();
        connection
            .execute(
                "INSERT OR REPLACE INTO network_proxy (id, mode, url) VALUES (1, 'manual', ?1)",
                ["http://127.0.0.1:9"],
            )
            .unwrap();
        let network = UpdateNetwork::load(&store).unwrap();
        assert_eq!(
            fetch(&network, &format!("http://{address}/latest.json")).unwrap(),
            "ok"
        );
        assert!(
            server
                .join()
                .unwrap()
                .starts_with("GET /latest.json HTTP/1.1")
        );
        assert_eq!(store.get().unwrap().mode, ProxyMode::Direct);
    }

    #[test]
    fn unreadable_settings_do_not_silently_select_direct() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("network.sqlite");
        let store = NetworkProxyStore::new(path.clone()).unwrap();
        std::fs::write(path, b"not sqlite").unwrap();
        assert_eq!(
            UpdateNetwork::load(&store).err().unwrap().code,
            "proxy_settings"
        );
    }

    #[test]
    fn missing_release_and_malformed_manifests_have_distinct_error_codes() {
        assert_eq!(updater_error(Error::ReleaseNotFound).code, "update_source");
        let error = serde_json::from_str::<Value>("{").unwrap_err();
        assert_eq!(updater_error(Error::Serialization(error)).code, "manifest");
        assert_eq!(
            updater_error(Error::TargetNotFound("darwin-aarch64".into())).code,
            "platform"
        );
        assert_eq!(updater_error(Error::MissingSignedVersion).code, "signature");
        assert_eq!(
            updater_error(Error::BinaryNotFoundInArchive).code,
            "install_failed"
        );
    }

    #[test]
    fn invalid_json_from_the_update_server_is_a_manifest_error() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            request(&mut stream);
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\n{")
                .unwrap();
        });
        let error = tauri::async_runtime::block_on(async {
            reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap()
                .get(format!("http://{address}/latest.json"))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap_err()
        });
        server.join().unwrap();
        assert_eq!(updater_error(Error::Reqwest(error)).code, "manifest");
    }

    #[test]
    fn resource_metadata_includes_cache_and_unchanged_flags() {
        let metadata = UpdateMetadata {
            rid: 42,
            current_version: "0.2.20".into(),
            version: "0.2.21".into(),
            date: None,
            body: None,
            raw_json: serde_json::json!({ "version": "0.2.21" }),
            cached: true,
            unchanged: false,
        };
        assert_eq!(
            serde_json::to_value(metadata).unwrap(),
            serde_json::json!({
                "rid": 42,
                "currentVersion": "0.2.20",
                "version": "0.2.21",
                "rawJson": { "version": "0.2.21" },
                "cached": true,
                "unchanged": false,
            })
        );
    }

    #[test]
    fn disk_cache_persists_reloads_and_purges_stale_or_corrupted_packages() {
        let dir = tempfile::tempdir().unwrap();
        let cache = UpdateCache::new(dir.path().join(CACHE_DIR_NAME));
        let manifest_json = serde_json::json!({ "version": "0.2.21" });
        let payload = b"verified-archive-payload";

        cache
            .save("0.2.21", "sig-0221", &manifest_json, payload)
            .unwrap();
        assert_eq!(
            cache
                .load_verified_with("0.2.21", "sig-0221", |bytes| bytes == payload)
                .as_deref(),
            Some(payload.as_slice())
        );

        // A newer remote release invalidates and removes the older cached archive.
        assert!(
            cache
                .load_verified_with("0.2.22", "sig-0222", |_| true)
                .is_none()
        );
        assert!(!cache.manifest_path().exists());
        assert!(!cache.package_path().exists());

        // Tampered or unverified package bytes are discarded and purged immediately.
        cache
            .save("0.2.22", "sig-0222", &manifest_json, payload)
            .unwrap();
        std::fs::write(cache.package_path(), b"tampered").unwrap();
        assert!(
            cache
                .load_verified_with("0.2.22", "sig-0222", |bytes| bytes == payload)
                .is_none()
        );
        assert!(!cache.manifest_path().exists());
        assert!(!cache.package_path().exists());
    }
}
