use crate::core::browser::connection_store::BrowserConnection;
use crate::core::browser::provider::automation::{
    AutomationChannel, AutomationSession, stdout_pump,
};
use crate::core::browser::provider::{
    BUILTIN_CONNECTION_ID, BrowserBinding, BrowserError, BrowserProvider, BrowserProviderId,
    BrowserResult, CreatedProfile, ObservedProfiles, ProviderGroup, ProviderProbe, ProxyMode,
    RemoteProfile, ResolvedProxy, UpdateEvidence, WindowState,
};
use crate::core::kernel_service::KernelService;
use crate::core::license_store::LicenseStore;
use crate::core::network_proxy::NetworkProxyStore;
use crate::core::runtime_paths::RuntimePaths;
use crate::core::window_store::{WindowRecord, valid_version};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, Weak, mpsc};
use std::time::{Duration, Instant};

#[path = "cloakbrowser_process.rs"]
mod process;

const START_TIMEOUT: Duration = Duration::from_secs(120);
const STOP_TIMEOUT: Duration = Duration::from_secs(20);
const POLL_INTERVAL: Duration = Duration::from_millis(50);
const STDERR_LIMIT: usize = 8192;
const CREATE_DIRECTORY: &str = ".native-create";
const CREATE_WITNESS: &str = ".native-create.json";
const CREATE_MARKER_LIMIT: u64 = 1024 * 1024;
const SESSION_DIRECTORY: &str = ".cloakbrowser-sessions";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RunningReceipt {
    token: uuid::Uuid,
    binary: PathBuf,
    runner: PathBuf,
    node: PathBuf,
    #[serde(default)]
    manual: bool,
}

#[derive(Serialize)]
pub struct LocalSession {
    id: String,
    name: String,
    state: WindowState,
    residual: bool,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateMarker {
    schema_version: u8,
    operation_id: String,
    request_digest: String,
    window_id: String,
    binding: BrowserBinding,
    name: String,
    binary_path: PathBuf,
    kernel_version: String,
    provider_config: Value,
    created_at: i64,
    staging_directory: String,
}

impl CreateMarker {
    fn created_profile(&self) -> CreatedProfile {
        CreatedProfile {
            profile_id: self.binding.profile_id.clone(),
            kernel_version: Some(self.kernel_version.clone()),
            binary_path: Some(self.binary_path.clone()),
            provider_config: self.provider_config.clone(),
        }
    }

    fn remote_profile(&self) -> RemoteProfile {
        RemoteProfile {
            id: self.binding.profile_id.clone(),
            name: self.name.clone(),
            kernel_version: Some(self.kernel_version.clone()),
            created_at: Some(self.created_at),
            provider_config: self.provider_config.clone(),
        }
    }
}

struct Session {
    child: Child,
    state: WindowState,
    stop_requested: bool,
    manual: bool,
    automation: Arc<AutomationChannel>,
}

impl Session {
    fn request_stop(&mut self) {
        self.state = WindowState::Stopping;
        if !self.stop_requested {
            self.stop_requested = true;
            let automation = self.automation.clone();
            // A stalled automation write must not hold the process-state lock
            // while stop_local checks the graceful shutdown deadline.
            std::thread::spawn(move || automation.stop());
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if !matches!(self.child.try_wait(), Ok(Some(_))) && self.child.kill().is_ok() {
            let _ = self.child.wait();
        }
    }
}

type SharedSession = Arc<Mutex<Session>>;

pub struct CloakBrowserProvider {
    /// The existing app-data `profiles` directory, not the app-data root.
    root: PathBuf,
    database: Option<PathBuf>,
    pub(crate) license_store: LicenseStore,
    pub(crate) runtime: RuntimePaths,
    pub(crate) kernels: KernelService,
    pub(crate) network: Option<NetworkProxyStore>,
    sessions: Mutex<HashMap<String, SharedSession>>,
    process_locks: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    quitting: Mutex<bool>,
}

impl CloakBrowserProvider {
    pub fn new(
        root: PathBuf,
        license_store: LicenseStore,
        runtime: RuntimePaths,
        network: Option<NetworkProxyStore>,
    ) -> Self {
        let mut kernels = KernelService::new(license_store.clone(), runtime.clone());
        if let Some(network) = &network {
            kernels = kernels.with_network(network.clone());
        }
        Self {
            root,
            database: None,
            license_store,
            runtime,
            kernels,
            network,
            sessions: Mutex::new(HashMap::new()),
            process_locks: Mutex::new(HashMap::new()),
            quitting: Mutex::new(false),
        }
    }

    pub fn with_database(mut self, database: PathBuf) -> Self {
        self.database = Some(database);
        self
    }

    fn process_lock(&self, id: &str) -> BrowserResult<Arc<Mutex<()>>> {
        let mut locks = self.process_locks.lock().map_err(|_| state_error())?;
        locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = locks.get(id).and_then(Weak::upgrade) {
            return Ok(lock);
        }
        let lock = Arc::new(Mutex::new(()));
        locks.insert(id.to_owned(), Arc::downgrade(&lock));
        Ok(lock)
    }

    fn session(&self, id: &str) -> BrowserResult<Option<SharedSession>> {
        Ok(self
            .sessions
            .lock()
            .map_err(|_| state_error())?
            .get(id)
            .cloned())
    }

    fn remove_session(&self, id: &str, session: &SharedSession) -> BrowserResult<()> {
        let mut sessions = self.sessions.lock().map_err(|_| state_error())?;
        if sessions
            .get(id)
            .is_some_and(|current| Arc::ptr_eq(current, session))
        {
            sessions.remove(id);
        }
        Ok(())
    }

    fn receipt_path(&self, id: &str) -> BrowserResult<PathBuf> {
        self.profile_dir(id)?;
        Ok(self.root.join(SESSION_DIRECTORY).join(format!("{id}.json")))
    }

    fn read_running_receipt(&self, id: &str) -> BrowserResult<Option<RunningReceipt>> {
        let path = self.receipt_path(id)?;
        if !managed_directory_exists(&self.root.join(SESSION_DIRECTORY))
            .map_err(|_| process::uncertain())?
        {
            return Ok(None);
        }
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.is_file() && metadata.len() <= 16 * 1024 => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            _ => return Err(process::uncertain()),
        }
        let file = fs::File::open(path).map_err(|_| process::uncertain())?;
        let receipt: RunningReceipt =
            serde_json::from_reader(file.take(16 * 1024 + 1)).map_err(|_| process::uncertain())?;
        if receipt.token.is_nil()
            || !receipt.binary.is_absolute()
            || !receipt.runner.is_absolute()
            || (!receipt.node.is_absolute() && receipt.node != Path::new("node"))
        {
            return Err(process::uncertain());
        }
        Ok(Some(receipt))
    }

    fn persist_running_receipt(&self, id: &str, receipt: &RunningReceipt) -> BrowserResult<()> {
        let directory = self.root.join(SESSION_DIRECTORY);
        match fs::create_dir(&directory) {
            Ok(()) => sync_directory(&self.root).map_err(|_| process::uncertain())?,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(process::uncertain()),
        }
        if !managed_directory_exists(&directory).map_err(|_| process::uncertain())? {
            return Err(process::uncertain());
        }
        let path = self.receipt_path(id)?;
        let mut file =
            tempfile::NamedTempFile::new_in(&directory).map_err(|_| process::uncertain())?;
        serde_json::to_writer(&mut file, receipt).map_err(|_| process::uncertain())?;
        file.as_file()
            .sync_all()
            .map_err(|_| process::uncertain())?;
        file.persist(path).map_err(|_| process::uncertain())?;
        sync_directory(&directory).map_err(|_| process::uncertain())
    }

    fn inspect_processes(
        &self,
        id: &str,
        legacy_binary: Option<&Path>,
        scan: &mut process::Scan,
    ) -> BrowserResult<process::Owned> {
        let profile = self.profile_dir(id)?;
        let data = profile.join("user-data");
        if let Some(receipt) = self.read_running_receipt(id)? {
            return scan.owned(
                &receipt.node,
                &receipt.runner,
                &receipt.binary,
                &data,
                Some(&receipt.token.simple().to_string()),
            );
        }
        let Some(binary) = legacy_binary else {
            return Ok(process::Owned::default());
        };
        match fs::symlink_metadata(profile) {
            Ok(metadata) if metadata.is_dir() => {}
            Ok(_) => return Ok(process::Owned::default()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(process::Owned::default());
            }
            Err(_) => return Err(process::uncertain()),
        }
        let data = self.user_data_dir(id)?;
        if !["DevToolsActivePort", "SingletonLock"]
            .into_iter()
            .try_fold(false, |marked, name| {
                match fs::symlink_metadata(data.join(name)) {
                    Ok(_) => Ok(true),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(marked),
                    Err(_) => Err(process::uncertain()),
                }
            })?
        {
            return Ok(process::Owned::default());
        }
        scan.owned(
            &self.runtime.node,
            &self.runtime.browser_script,
            binary,
            &data,
            None,
        )
    }

    fn observe_with_scan(
        &self,
        id: &str,
        binary: Option<&Path>,
        scan: &mut process::Scan,
    ) -> BrowserResult<(WindowState, bool)> {
        let session = self.session(id)?;
        if let Some(session) = &session {
            let mut runtime = session.lock().map_err(|_| state_error())?;
            match runtime.child.try_wait() {
                Ok(None) => return Ok((runtime.state, false)),
                Ok(Some(_)) => {}
                Err(_) => return Ok((WindowState::Unknown, false)),
            }
        }
        // A runner that just exited may have spawned Chromium after an earlier
        // Profile in this list populated the shared process snapshot.
        let mut fresh = process::Scan::default();
        let scan = if session.is_some() { &mut fresh } else { scan };
        match self.inspect_processes(id, binary, scan) {
            Ok(owned) if owned.is_empty() => {
                if let Some(session) = &session
                    && let Ok(lock) = self.process_lock(id)
                    && let Ok(_operation) = lock.try_lock()
                    && self
                        .session(id)?
                        .is_some_and(|current| Arc::ptr_eq(&current, session))
                {
                    let _ = self.clear_stopped_receipt(id);
                    self.remove_session(id, session)?;
                }
                Ok((WindowState::Stopped, false))
            }
            Ok(_) => Ok((WindowState::Unknown, true)),
            Err(_) => Ok((WindowState::Unknown, false)),
        }
    }

    fn require_stopped(&self, id: &str, binary: Option<&Path>) -> BrowserResult<()> {
        match self
            .observe_with_scan(id, binary, &mut process::Scan::default())?
            .0
        {
            WindowState::Stopped => Ok(()),
            WindowState::Unknown | WindowState::Missing => Err(BrowserError::new(
                "operation_uncertain",
                "无法确认浏览器进程状态，请重新检查后再操作",
            )),
            _ => Err(busy_error()),
        }
    }

    fn profile_dir(&self, id: &str) -> BrowserResult<PathBuf> {
        uuid::Uuid::parse_str(id)
            .map_err(|_| BrowserError::new("invalid_config", "窗口标识无效"))?;
        Ok(self.root.join(id))
    }

    fn create_marker_path(&self, operation_id: &str) -> PathBuf {
        self.root
            .join(CREATE_DIRECTORY)
            .join(format!("{}.json", operation_digest(operation_id)))
    }

    fn read_create_marker(&self, operation_id: &str) -> BrowserResult<Option<CreateMarker>> {
        if !self.root.is_absolute() {
            return Err(create_uncertain());
        }
        if !managed_directory_exists(&self.root).map_err(|_| create_uncertain())?
            || !managed_directory_exists(&self.root.join(CREATE_DIRECTORY))
                .map_err(|_| create_uncertain())?
        {
            return Ok(None);
        }
        let Some(marker) = read_create_marker_file(&self.create_marker_path(operation_id))? else {
            return Ok(None);
        };
        let mut staging = Path::new(&marker.staging_directory).components();
        let prefix = format!("creating-{}-", operation_digest(operation_id));
        if marker.schema_version != 1
            || marker.operation_id != operation_id
            || marker.request_digest.len() != 64
            || !marker
                .request_digest
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
            || uuid::Uuid::parse_str(&marker.window_id).is_err()
            || marker.binding.provider_id != BrowserProviderId::CloakBrowser
            || marker.binding.connection_id != BUILTIN_CONNECTION_ID
            || marker.binding.profile_id != marker.window_id
            || !marker.binary_path.is_absolute()
            || marker
                .binary_path
                .components()
                .any(|component| matches!(component, Component::ParentDir | Component::CurDir))
            || !valid_version(&marker.kernel_version)
            || self.kernels.package_version(&marker.binary_path).as_deref()
                != Some(marker.kernel_version.as_str())
            || !marker.provider_config.is_object()
            || marker.provider_config["binaryPath"].as_str() != marker.binary_path.to_str()
            || marker.provider_config["binaryPath"].as_str().is_none()
            || !marker.provider_config["displayVersion"]
                .as_str()
                .is_some_and(valid_version)
            || !marker.staging_directory.starts_with(&prefix)
            || marker.staging_directory.len() <= prefix.len()
            || !matches!(staging.next(), Some(Component::Normal(_)))
            || staging.next().is_some()
        {
            return Err(create_uncertain());
        }
        Ok(Some(marker))
    }

    fn finish_create(&self, marker: &CreateMarker) -> BrowserResult<()> {
        let directory = self.root.join(CREATE_DIRECTORY);
        let profile = self.profile_dir(&marker.window_id)?;
        if managed_directory_exists(&profile).map_err(|_| create_uncertain())? {
            if read_create_marker_file(&profile.join(CREATE_WITNESS))?.as_ref() != Some(marker) {
                return Err(create_uncertain());
            }
        } else {
            let staging = directory.join(&marker.staging_directory);
            if !managed_directory_exists(&staging).map_err(|_| create_uncertain())?
                || read_create_marker_file(&staging.join(CREATE_WITNESS))?.as_ref() != Some(marker)
            {
                return Err(create_uncertain());
            }
            // The exact operation index is durable before a profile becomes visible.
            sync_directory(&directory).map_err(|_| create_uncertain())?;
            fs::rename(&staging, &profile).map_err(|_| create_uncertain())?;
        }
        sync_directory(&self.root).map_err(|_| create_uncertain())?;
        sync_directory(&directory).map_err(|_| create_uncertain())
    }

    fn stage_create(
        &self,
        record: &WindowRecord,
        operation_id: &str,
    ) -> BrowserResult<(CreateMarker, tempfile::TempDir, tempfile::NamedTempFile)> {
        if record
            .kernel_version
            .as_deref()
            .is_some_and(|version| !valid_version(version))
        {
            return Err(BrowserError::new(
                "invalid_config",
                "请选择完整的浏览器内核包版本",
            ));
        }
        let profile = self.profile_dir(&record.id)?;
        if !self.root.is_absolute()
            || managed_directory_exists(&profile).map_err(|_| create_uncertain())?
        {
            return Err(BrowserError::new(
                "invalid_config",
                "此窗口已存在本机环境，或环境路径无效",
            ));
        }
        self.license_key()?;
        let binary = match record.kernel_version.as_deref() {
            Some(version) => self.kernels.exact_binary(version),
            None => self.kernels.prepare(None),
        }
        .map_err(|_| {
            BrowserError::new(
                "unavailable",
                "无法准备所选浏览器内核，请检查激活码和应用网络设置",
            )
        })?;
        // The Chrome display version can omit the SDK's package revision.
        let version = self
            .kernels
            .package_version(&binary.binary_path)
            .filter(|version| {
                record
                    .kernel_version
                    .as_ref()
                    .is_none_or(|requested| requested == version)
            })
            .filter(|_| {
                valid_version(&binary.version)
                    && binary.binary_path.is_absolute()
                    && binary.binary_path.is_file()
                    && !binary.binary_path.components().any(|component| {
                        matches!(component, Component::ParentDir | Component::CurDir)
                    })
            })
            .ok_or_else(|| {
                BrowserError::new("invalid_config", "无法确认所选内核的完整受管包版本")
            })?;
        let binary_path = binary
            .binary_path
            .to_str()
            .ok_or_else(|| BrowserError::new("invalid_config", "浏览器内核路径无法编码"))?;
        let mut provider_config = record.provider_config.clone();
        provider_config["displayVersion"] = binary.version.into();
        provider_config["binaryPath"] = binary_path.into();
        let request_digest = create_request_digest(record)?;
        if !managed_directory_exists(&self.root).map_err(|_| create_uncertain())? {
            fs::create_dir_all(&self.root).map_err(|_| create_uncertain())?;
        }
        if !managed_directory_exists(&self.root).map_err(|_| create_uncertain())? {
            return Err(create_uncertain());
        }
        let directory = self.root.join(CREATE_DIRECTORY);
        match fs::create_dir(&directory) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(create_uncertain()),
        }
        if !managed_directory_exists(&directory).map_err(|_| create_uncertain())? {
            return Err(create_uncertain());
        }
        sync_directory(&self.root).map_err(|_| create_uncertain())?;
        if let Some(parent) = self.root.parent() {
            sync_directory(parent).map_err(|_| create_uncertain())?;
        }
        let staging = tempfile::Builder::new()
            .prefix(&format!("creating-{}-", operation_digest(operation_id)))
            .tempdir_in(&directory)
            .map_err(|_| create_uncertain())?;
        let staging_directory = staging
            .path()
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(create_uncertain)?
            .to_owned();
        let marker = CreateMarker {
            schema_version: 1,
            operation_id: operation_id.into(),
            request_digest,
            window_id: record.id.clone(),
            binding: record.binding.clone(),
            name: record.name.clone(),
            binary_path: binary.binary_path,
            kernel_version: version,
            provider_config,
            created_at: record.created_at,
            staging_directory,
        };
        let bytes = serde_json::to_vec(&marker).map_err(|_| create_uncertain())?;
        if bytes.len() as u64 > CREATE_MARKER_LIMIT {
            return Err(BrowserError::new("invalid_config", "本机环境创建信息过大"));
        }
        let mut witness = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(staging.path().join(CREATE_WITNESS))
            .map_err(|_| create_uncertain())?;
        witness.write_all(&bytes).map_err(|_| create_uncertain())?;
        witness.sync_all().map_err(|_| create_uncertain())?;
        sync_directory(staging.path()).map_err(|_| create_uncertain())?;
        sync_directory(&directory).map_err(|_| create_uncertain())?;
        let mut index =
            tempfile::NamedTempFile::new_in(&directory).map_err(|_| create_uncertain())?;
        index.write_all(&bytes).map_err(|_| create_uncertain())?;
        index.as_file().sync_all().map_err(|_| create_uncertain())?;
        Ok((marker, staging, index))
    }

    pub(crate) fn user_data_dir(&self, id: &str) -> BrowserResult<PathBuf> {
        let profile = self.profile_dir(id)?;
        let metadata = fs::symlink_metadata(&profile)
            .map_err(|_| BrowserError::new("profile_missing", "本机环境目录不可用"))?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err(BrowserError::new(
                "invalid_config",
                "本机环境必须使用受管目录",
            ));
        }
        let user_data = profile.join("user-data");
        match fs::symlink_metadata(&user_data) {
            Ok(metadata) if !metadata.is_dir() || metadata.file_type().is_symlink() => {
                return Err(BrowserError::new(
                    "invalid_config",
                    "浏览器数据必须使用受管目录",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err(BrowserError::new("unavailable", "无法检查浏览器数据目录"));
            }
        }
        Ok(user_data)
    }

    fn validate_kernel(&self, record: &WindowRecord) -> BrowserResult<()> {
        if record
            .settings
            .fingerprint_seed
            .is_none_or(|seed| seed == 0 || seed > 0x7fff_ffff)
        {
            return Err(BrowserError::new(
                "invalid_config",
                "窗口缺少有效的固定指纹种子",
            ));
        }
        let path = record
            .binary_path
            .as_deref()
            .filter(|path| path.is_absolute() && path.is_file())
            .ok_or_else(|| {
                BrowserError::new("invalid_config", "窗口绑定的浏览器内核不可用，请恢复原内核")
            })?;
        let version = record
            .kernel_version
            .as_deref()
            .ok_or_else(|| BrowserError::new("invalid_config", "窗口缺少固定内核包版本"))?;
        if self.kernels.package_version(path).as_deref() != Some(version) {
            return Err(BrowserError::new(
                "invalid_config",
                "浏览器内核与窗口绑定的完整包版本不一致",
            ));
        }
        if let Some(paths) = record
            .settings
            .cloakbrowser
            .as_ref()
            .and_then(|cloak| cloak.extension_paths.as_ref())
            && paths.iter().any(|dir| {
                let candidate = Path::new(dir);
                !candidate.is_dir() || !candidate.join("manifest.json").is_file()
            })
        {
            return Err(BrowserError::new(
                "invalid_config",
                "所选 Chrome 扩展目录不存在或缺少 manifest.json",
            ));
        }
        Ok(())
    }

    fn license_key(&self) -> BrowserResult<String> {
        self.license_store
            .license_key()
            .map_err(|_| BrowserError::new("unavailable", "无法读取激活码，请稍后重试"))?
            .filter(|key| !key.trim().is_empty())
            .ok_or_else(|| BrowserError::new("auth_required", "请先在应用设置中保存并验证激活码"))
    }

    fn launch_command(
        &self,
        user_data: &Path,
        token: &str,
        headless: bool,
        manual: bool,
    ) -> BrowserResult<Command> {
        if !self.runtime.browser_script.is_file() {
            return Err(BrowserError::new(
                "unavailable",
                "浏览器运行组件缺失，请重新安装应用",
            ));
        }
        let key = self.license_key()?;
        let mut command = Command::new(&self.runtime.node);
        if let Some(network) = &self.network {
            network
                .get()
                .map_err(|_| BrowserError::new("unavailable", "无法读取应用代理设置"))?
                .apply_to_node(&mut command, &self.runtime.network_preload)
                .map_err(|_| {
                    BrowserError::new("invalid_config", "无法将应用代理设置应用到浏览器运行组件")
                })?;
        }
        command
            .arg(&self.runtime.browser_script)
            .arg("launch")
            .arg(user_data)
            .arg(token)
            .env(
                "CLOAKBROWSER_CACHE_DIR",
                self.license_store.browser_cache_dir(),
            )
            .env("CLOAKBROWSER_LICENSE_KEY", key)
            .env("CLOAKBROWSER_AUTO_UPDATE", "false")
            .env_remove("CLOAKBROWSER_VERSION")
            .env_remove("CLOAKBROWSER_BINARY_PATH")
            .env_remove("CLOAKBROWSER_DOWNLOAD_URL")
            .env_remove("CLOAKBROWSER_RELEASE_CHANNEL")
            .env_remove("CLOAKBROWSER_SKIP_CHECKSUM")
            .env_remove("NEXUS_CLOAK_HEADLESS")
            .env_remove("NEXUS_CLOAK_MANUAL")
            .env_remove("NEXUS_GEO_CUSTOM_URL")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(geo_custom_url) = self
            .database
            .as_deref()
            .and_then(|path| crate::core::workbench_settings::load_from_path(path).ok())
            .and_then(|settings| settings.geo_custom_url)
            .map(|url| url.trim().to_string())
            .filter(|url| !url.is_empty())
        {
            command.env("NEXUS_GEO_CUSTOM_URL", geo_custom_url);
        }
        if headless {
            command.env("NEXUS_CLOAK_HEADLESS", "1");
        } else if manual {
            command.env("NEXUS_CLOAK_MANUAL", "1");
        }
        Ok(command)
    }

    fn wait_for_runner(session: &SharedSession, timeout: Duration) -> BrowserResult<bool> {
        let deadline = Instant::now() + timeout;
        loop {
            if session
                .lock()
                .map_err(|_| state_error())?
                .child
                .try_wait()
                .map_err(|_| process::uncertain())?
                .is_some()
            {
                return Ok(true);
            }
            if Instant::now() >= deadline {
                return Ok(false);
            }
            std::thread::sleep(POLL_INTERVAL);
        }
    }

    fn debugger_receipt(&self, id: &str) -> BrowserResult<(u16, String)> {
        let unavailable = || BrowserError::new("unavailable", "无法读取浏览器 CDP 会话");
        let invalid = || BrowserError::new("invalid_config", "浏览器 CDP 收据无效");
        let path = self.user_data_dir(id)?.join("DevToolsActivePort");
        let metadata = fs::symlink_metadata(&path).map_err(|_| unavailable())?;
        if !metadata.is_file() || metadata.len() > 4096 {
            return Err(invalid());
        }
        let file = fs::File::open(path).map_err(|_| unavailable())?;
        let mut receipt = String::new();
        if file.take(4097).read_to_string(&mut receipt).is_err() || receipt.len() > 4096 {
            return Err(invalid());
        }
        let mut lines = receipt.lines();
        let port = lines
            .next()
            .and_then(|port| port.parse::<u16>().ok())
            .ok_or_else(|| BrowserError::new("invalid_config", "浏览器 CDP 端口无效"))?;
        let path = lines
            .next()
            .ok_or_else(|| BrowserError::new("invalid_config", "浏览器 CDP 身份无效"))?;
        Ok((port, path.into()))
    }

    fn close_browser_over_cdp(&self, id: &str, browser: &process::Identity) {
        let Ok((port, path)) = self.debugger_receipt(id) else {
            return;
        };
        let url = format!("ws://127.0.0.1:{port}{path}");
        if let Ok(endpoint) = super::super::provider::automation::CdpEndpoint::websocket(&url)
            && process::owns_debugger(browser, port)
        {
            tauri::async_runtime::block_on(shardx::request_browser_close(endpoint.as_str()));
        }
    }

    fn stop_local(
        &self,
        id: &str,
        binary: Option<&Path>,
        session: Option<SharedSession>,
        graceful_wait: Duration,
    ) -> BrowserResult<()> {
        let runner_exited = if let Some(session) = &session {
            session.lock().map_err(|_| state_error())?.request_stop();
            Self::wait_for_runner(session, graceful_wait)?
        } else {
            true
        };
        let inspect = || self.inspect_processes(id, binary, &mut process::Scan::default());
        let mut owned = inspect()?;
        if runner_exited && owned.is_empty() {
            if let Some(session) = &session {
                self.remove_session(id, session)?;
            }
            return self.clear_stopped_receipt(id);
        }
        if let Some(browser) = &owned.browser {
            self.close_browser_over_cdp(id, browser);
            let deadline = Instant::now() + Duration::from_secs(10);
            while owned.browser.is_some() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(200));
                owned = inspect()?;
            }
        }
        if let Some(session) = &session {
            let mut session = session.lock().map_err(|_| state_error())?;
            if session
                .child
                .try_wait()
                .map_err(|_| process::uncertain())?
                .is_none()
            {
                let _ = session.child.kill();
            }
        } else if let Some(runner) = &owned.runner {
            process::force_stop(runner, false)?;
        }
        if let Some(session) = &session
            && !Self::wait_for_runner(session, Duration::from_secs(2))?
        {
            return Err(process::uncertain());
        }
        // A runner can spawn Chromium as it is being stopped. Check again after
        // signaling it so a late browser cannot be mistaken for a closed Profile.
        if let Some(browser) = &inspect()?.browser {
            process::force_stop(browser, true)?;
        }
        let deadline = Instant::now() + Duration::from_secs(10);
        while !inspect()?.is_empty() {
            if Instant::now() >= deadline {
                return Err(process::uncertain());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        if let Some(session) = &session {
            self.remove_session(id, session)?;
        }
        self.clear_stopped_receipt(id)
    }

    fn clear_stopped_receipt(&self, id: &str) -> BrowserResult<()> {
        let path = self.receipt_path(id)?;
        if self.read_running_receipt(id)?.is_none() {
            return Ok(());
        }
        if let Ok(data) = self.user_data_dir(id) {
            let _ = fs::remove_file(data.join("DevToolsActivePort"));
            #[cfg(unix)]
            if fs::symlink_metadata(data.join("SingletonLock"))
                .is_ok_and(|meta| meta.file_type().is_symlink())
            {
                let _ = fs::remove_file(data.join("SingletonLock"));
            }
        }
        match fs::remove_file(path) {
            Ok(()) => {
                sync_directory(&self.root.join(SESSION_DIRECTORY)).map_err(|_| process::uncertain())
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(process::uncertain()),
        }
    }

    pub(crate) fn recover_session(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<()> {
        validate_record(connection, record)?;
        let lock = self.process_lock(&record.id)?;
        let _operation = lock.try_lock().map_err(|_| busy_error())?;
        let session = self.session(&record.id)?;
        if let Some(session) = &session {
            let mut current = session.lock().map_err(|_| state_error())?;
            if !current.stop_requested
                && current
                    .child
                    .try_wait()
                    .map_err(|_| process::uncertain())?
                    .is_none()
            {
                return Err(BrowserError::new(
                    "not_submitted",
                    "此 Profile 仍由 Raccoon 管理，请使用「停止」",
                ));
            }
        }
        self.stop_local(
            &record.id,
            record.binary_path.as_deref(),
            session,
            Duration::ZERO,
        )
    }

    pub(crate) fn shutdown(&self) {
        let sessions = {
            let Ok(mut quitting) = self.quitting.lock() else {
                return;
            };
            *quitting = true;
            let Ok(sessions) = self.sessions.lock() else {
                return;
            };
            sessions
                .iter()
                .map(|(id, session)| (id.clone(), session.clone()))
                .collect::<Vec<_>>()
        };
        std::thread::scope(|scope| {
            for (id, session) in sessions {
                scope.spawn(move || {
                    if let Ok(lock) = self.process_lock(&id)
                        && let Ok(_operation) = lock.try_lock()
                    {
                        let _ = self.stop_local(&id, None, Some(session), Duration::from_secs(8));
                        return;
                    }
                    if let Ok(mut current) = session.lock() {
                        current.request_stop();
                    }
                    let _ = Self::wait_for_runner(&session, Duration::from_secs(8));
                });
            }
        });
    }

    pub(crate) fn extension_profile_state(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<WindowState> {
        validate_record(connection, record)?;
        Ok(self
            .observe_with_scan(
                &record.id,
                record.binary_path.as_deref(),
                &mut process::Scan::default(),
            )?
            .0)
    }

    pub(crate) fn local_diagnostics(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<Vec<LocalSession>> {
        validate_connection(connection)?;
        let mut scan = process::Scan::default();
        let mut sessions = Vec::new();
        for record in records {
            validate_record(connection, record)?;
            let (state, residual) =
                self.observe_with_scan(&record.id, record.binary_path.as_deref(), &mut scan)?;
            if state != WindowState::Stopped {
                sessions.push(LocalSession {
                    id: record.id.clone(),
                    name: record.name.clone(),
                    state,
                    residual,
                });
            }
        }
        Ok(sessions)
    }

    fn start(
        &self,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        headless: bool,
        automation: bool,
        cancelled: Option<&(dyn Fn() -> bool + Sync)>,
    ) -> BrowserResult<()> {
        let manual = !automation && !headless;
        let check_cancel = || {
            if cancelled.is_some_and(|is_cancelled| is_cancelled()) {
                Err(BrowserError::new("launch_cancelled", "已取消启动"))
            } else {
                Ok(())
            }
        };
        check_cancel()?;
        let mut launch_record = browser_launch_record(record, proxy)?;
        self.validate_kernel(record)?;
        let user_data = self.user_data_dir(&record.id)?;
        let _library_guard = crate::core::shardbrowser_extensions::library_launch_guard()?;
        let mut companion_env = Vec::new();
        if let Some(database) = &self.database {
            crate::core::shardbrowser_bookmarks::apply_for_profile(
                database,
                &record.binding.connection_id,
                &record.id,
                &user_data,
            )?;
            let selected_extensions = record.effective_extension_ids();
            if !selected_extensions.is_empty() {
                let (library_paths, _) =
                    crate::core::shardbrowser_extensions::launch_paths_for_ids(
                        database,
                        &selected_extensions,
                    )?;
                let cloak = launch_record
                    .settings
                    .cloakbrowser
                    .get_or_insert_with(Default::default);
                let mut merged = cloak.extension_paths.clone().unwrap_or_default();
                for path in library_paths {
                    let encoded = path.to_str().ok_or_else(|| {
                        BrowserError::new("invalid_config", "扩展路径无法编码为 UTF-8")
                    })?;
                    if !merged.iter().any(|existing| existing == encoded) {
                        merged.push(encoded.to_owned());
                    }
                }
                if !merged.is_empty() {
                    cloak.extension_paths = Some(merged);
                }
            }
            if crate::core::shardbrowser_extensions::profile_has_companion_extension(record) {
                let companion_root =
                    crate::core::shardbrowser_extensions::companion_extension_root_from_db(
                        database,
                    )?;
                companion_env = crate::core::companion_bridge::prepare_shardbrowser_launch(
                    &record.binding.connection_id,
                    &record.id,
                    &user_data,
                    &companion_root,
                )?;
            }
        }
        match fs::remove_file(user_data.join("DevToolsActivePort")) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => {
                return Err(BrowserError::new(
                    "storage_failed",
                    "无法清理上次浏览器调试会话，请检查 Profile 目录",
                ));
            }
        }
        #[cfg(windows)]
        let _ = fs::remove_file(user_data.join("lockfile"));
        let config = encode_runtime_window(&launch_record)
            .map_err(|_| BrowserError::new("invalid_config", "无法编码窗口配置"))?;
        let receipt = RunningReceipt {
            token: uuid::Uuid::new_v4(),
            binary: record.binary_path.clone().ok_or_else(state_error)?,
            runner: self.runtime.browser_script.clone(),
            node: self.runtime.node.clone(),
            manual,
        };
        let mut command = self.launch_command(
            &user_data,
            &receipt.token.simple().to_string(),
            headless,
            manual,
        )?;
        for (key, value) in companion_env {
            command.env(key, value);
        }
        check_cancel()?;
        let quitting = self.quitting.lock().map_err(|_| state_error())?;
        if *quitting {
            return Err(BrowserError::new("not_submitted", "Raccoon 正在退出"));
        }
        self.persist_running_receipt(&record.id, &receipt)?;
        let mut process = Session {
            child: command
                .spawn()
                .map_err(|_| BrowserError::new("unavailable", "无法启动浏览器运行组件"))?,
            state: WindowState::Starting,
            stop_requested: false,
            manual,
            automation: Arc::new(AutomationChannel::default()),
        };
        let started = Instant::now();
        let stdin = process.child.stdin.take().ok_or_else(state_error)?;
        let stdout = process.child.stdout.take().ok_or_else(state_error)?;
        let stderr = process.child.stderr.take().ok_or_else(state_error)?;
        let configured = write_configuration(stdin, config);
        let ready = stdout_pump(stdout, process.automation.clone());
        let errors = read_errors(stderr);
        let session = Arc::new(Mutex::new(process));
        self.sessions
            .lock()
            .map_err(|_| state_error())?
            .insert(record.id.clone(), Arc::clone(&session));
        drop(quitting);
        drop(_library_guard);
        let launched = (|| {
            {
                let stdin = loop {
                    check_cancel()?;
                    let remaining = START_TIMEOUT.saturating_sub(started.elapsed());
                    if remaining.is_zero() {
                        return Err(BrowserError::new(
                            "unavailable",
                            "无法将窗口配置发送到浏览器",
                        ));
                    }
                    match configured.recv_timeout(remaining.min(Duration::from_millis(150))) {
                        Ok(Ok(writer)) => break writer,
                        Ok(Err(())) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                            return Err(BrowserError::new(
                                "unavailable",
                                "无法将窗口配置发送到浏览器",
                            ));
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                    }
                };
                let process = session.lock().map_err(|_| state_error())?;
                process.automation.set_writer(stdin)?;
                if process.stop_requested {
                    process.automation.stop();
                    return Err(BrowserError::new("unavailable", "启动已结束"));
                }
            }
            loop {
                check_cancel()?;
                let remaining = START_TIMEOUT.saturating_sub(started.elapsed());
                if remaining.is_zero() {
                    return Err(BrowserError::new(
                        "unavailable",
                        "浏览器启动失败或超时，请检查所选代理和内核",
                    ));
                }
                match ready.recv_timeout(remaining.min(Duration::from_millis(150))) {
                    Ok(true) => break,
                    Ok(false) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                        return Err(BrowserError::new(
                            "unavailable",
                            "浏览器启动失败或超时，请检查所选代理和内核",
                        ));
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
            }
            check_cancel()?;
            let mut process = session.lock().map_err(|_| state_error())?;
            match process.child.try_wait() {
                Ok(None) if !process.stop_requested => {
                    process.state = WindowState::Running;
                    Ok(())
                }
                _ => Err(BrowserError::new("unavailable", "浏览器在确认启动前已退出")),
            }
        })();
        if let Err(error) = launched {
            self.stop_local(
                &record.id,
                record.binary_path.as_deref(),
                Some(session),
                Duration::from_secs(2),
            )?;
            if error.code == "launch_cancelled" {
                return Err(error);
            }
            let detail = errors
                .recv_timeout(Duration::from_secs(1))
                .unwrap_or_default();
            return Err(if detail.is_empty() {
                error
            } else {
                runtime_error(&String::from_utf8_lossy(&detail))
            });
        }
        Ok(())
    }
}

impl BrowserProvider for CloakBrowserProvider {
    fn id(&self) -> BrowserProviderId {
        BrowserProviderId::CloakBrowser
    }

    fn automation_cdp(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<super::super::provider::automation::CdpEndpoint> {
        use super::super::provider::automation::CdpEndpoint;
        validate_record(connection, record)?;
        let session = self
            .session(&record.id)?
            .ok_or_else(|| BrowserError::new("unavailable", "Profile 尚未运行"))?;
        let mut process = session.lock().map_err(|_| state_error())?;
        if process.state != WindowState::Running || !matches!(process.child.try_wait(), Ok(None)) {
            return Err(BrowserError::new(
                "unavailable",
                "无法确认 Profile 正在运行",
            ));
        }
        if process.manual {
            return Err(BrowserError::new(
                "unavailable",
                "当前 CloakBrowser Profile 以纯人工模式运行（未开启调试与自动化通道）；如需连接 CDP，请先停止窗口后按需启动",
            ));
        }
        let (port, debugger_path) = self.debugger_receipt(&record.id)?;
        let endpoint = CdpEndpoint::from_port(port)?;
        if !endpoint.matches_debugger_path(&debugger_path) {
            return Err(BrowserError::new(
                "operation_uncertain",
                "浏览器实例已变化，请核对 Profile 状态",
            ));
        }
        Ok(endpoint)
    }

    fn automation_session(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<AutomationSession> {
        validate_record(connection, record)?;
        let session = self
            .session(&record.id)?
            .ok_or_else(|| BrowserError::new("unavailable", "Browser profile is not running"))?;
        let mut process = session.lock().map_err(|_| state_error())?;
        if process.state != WindowState::Running || !matches!(process.child.try_wait(), Ok(None)) {
            return Err(BrowserError::new(
                "unavailable",
                "Browser profile is not running",
            ));
        }
        if process.manual {
            return Err(BrowserError::new(
                "unavailable",
                "当前 CloakBrowser Profile 以纯人工模式运行（未开启调试与自动化通道）；如需执行自动化任务，请先停止窗口后按需启动",
            ));
        }
        Ok(AutomationSession::Managed(process.automation.clone()))
    }

    fn probe(&self, connection: &BrowserConnection) -> BrowserResult<ProviderProbe> {
        validate_connection(connection)?;
        let configured = self
            .license_store
            .status()
            .map_err(|_| BrowserError::new("unavailable", "无法读取激活状态，请稍后重试"))?
            .configured;
        let available = self.runtime.browser_script.is_file();
        Ok(ProviderProbe {
            connected: available && configured,
            message: if !available {
                "内置浏览器运行组件缺失，请重新安装应用"
            } else if !configured {
                "请先在应用设置中保存并验证激活码"
            } else {
                "内置浏览器运行组件和已保存激活码可用"
            }
            .into(),
            scope_id: Some(BUILTIN_CONNECTION_ID.into()),
            capabilities: self.capabilities(),
        })
    }

    fn list_profiles(&self, connection: &BrowserConnection) -> BrowserResult<Vec<RemoteProfile>> {
        validate_connection(connection)?;
        Ok(Vec::new())
    }

    fn list_groups(&self, connection: &BrowserConnection) -> BrowserResult<Vec<ProviderGroup>> {
        validate_connection(connection)?;
        Ok(Vec::new())
    }

    fn create_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        operation_id: &str,
    ) -> BrowserResult<CreatedProfile> {
        validate_connection(connection).map_err(create_rejected)?;
        validate_operation_id(operation_id).map_err(create_rejected)?;
        let operation_lock =
            self.process_lock(&format!("create:{}", operation_digest(operation_id)))?;
        let _operation = operation_lock.try_lock().map_err(|_| create_uncertain())?;
        if !self.root.is_absolute()
            || fs::symlink_metadata(&self.root).is_ok_and(|metadata| metadata.is_file())
        {
            return Err(BrowserError::new(
                "not_submitted",
                "本机环境根路径无效，尚未提交创建",
            ));
        }
        if let Some(marker) = self.read_create_marker(operation_id)? {
            if validate_record(connection, record).is_err()
                || create_request_digest(record)? != marker.request_digest
            {
                return Err(BrowserError::new(
                    "operation_conflict",
                    "此创建操作已绑定其他窗口配置，请核对待处理操作",
                ));
            }
            let lock = self.process_lock(&marker.window_id)?;
            let _window = lock.try_lock().map_err(|_| create_uncertain())?;
            self.require_stopped(&marker.window_id, Some(&marker.binary_path))?;
            self.finish_create(&marker)?;
            return Ok(marker.created_profile());
        }
        validate_record(connection, record).map_err(create_rejected)?;
        validate_proxy_source(record, true).map_err(create_rejected)?;
        if let Some(database) = &self.database {
            let ext_ids = record.effective_extension_ids();
            if !ext_ids.is_empty() {
                crate::core::shardbrowser_extensions::validate_ids_exist(database, &ext_ids)
                    .map_err(create_rejected)?;
            }
        }
        let lock = self.process_lock(&record.id).map_err(create_rejected)?;
        let _window = lock.try_lock().map_err(|_| create_rejected(busy_error()))?;
        self.require_stopped(&record.id, record.binary_path.as_deref())
            .map_err(create_rejected)?;
        let (marker, staging, index) = self
            .stage_create(record, operation_id)
            .map_err(create_rejected)?;
        match index.persist_noclobber(self.create_marker_path(operation_id)) {
            Ok(_) => {
                // Once the operation is published, recovery owns the staged directory.
                let _ = staging.keep();
            }
            Err(_) => {
                if fs::symlink_metadata(self.create_marker_path(operation_id))
                    .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
                {
                    return Err(BrowserError::new(
                        "not_submitted",
                        "无法保存本机环境创建信息，尚未提交创建",
                    ));
                }
                let _ = staging.keep();
                return Err(create_uncertain());
            }
        }
        self.finish_create(&marker)?;
        Ok(marker.created_profile())
    }

    fn update_profile(
        &self,
        connection: &BrowserConnection,
        previous: &WindowRecord,
        updated: &WindowRecord,
    ) -> BrowserResult<()> {
        validate_record(connection, previous)?;
        validate_record(connection, updated)?;
        validate_proxy_source(updated, true)?;
        if let Some(database) = &self.database {
            let ext_ids = updated.effective_extension_ids();
            if !ext_ids.is_empty() {
                crate::core::shardbrowser_extensions::validate_ids_exist(database, &ext_ids)?;
            }
        }
        if previous.id != updated.id
            || previous.binding != updated.binding
            || !crate::core::window_store::same_managed_binary_binding(
                &previous.binary_path,
                &updated.binary_path,
            )
            || previous.kernel_version != updated.kernel_version
            || previous.settings.fingerprint_seed != updated.settings.fingerprint_seed
        {
            return Err(BrowserError::new(
                "invalid_config",
                "已有窗口的浏览器绑定、内核和指纹种子不可修改",
            ));
        }
        let lock = self.process_lock(&previous.id)?;
        let _operation = lock.try_lock().map_err(|_| busy_error())?;
        self.require_stopped(&previous.id, previous.binary_path.as_deref())?;
        self.user_data_dir(&previous.id)?;
        Ok(())
    }

    fn prepare_update_evidence(
        &self,
        _previous: &WindowRecord,
        _updated: &WindowRecord,
    ) -> BrowserResult<UpdateEvidence> {
        // Native settings take effect on the next launch; there is no remote write to compare.
        UpdateEvidence::from_fields(self.id(), &serde_json::json!({}))
    }

    fn delete_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<()> {
        validate_record(connection, record)?;
        let lock = self.process_lock(&record.id)?;
        let _operation = lock.try_lock().map_err(|_| busy_error())?;
        self.require_stopped(&record.id, record.binary_path.as_deref())?;
        self.clear_stopped_receipt(&record.id)?;
        let profile = self.profile_dir(&record.id)?;
        match fs::symlink_metadata(&profile) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => {
                return Err(BrowserError::new("unavailable", "无法检查本机环境目录"));
            }
            Ok(metadata) if !metadata.is_dir() || metadata.file_type().is_symlink() => {
                return Err(BrowserError::new(
                    "invalid_config",
                    "本机环境必须使用受管目录",
                ));
            }
            Ok(_) => {}
        }
        fs::remove_dir_all(profile)
            .map_err(|_| BrowserError::new("unavailable", "无法删除本机环境数据"))
    }

    fn start_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
    ) -> BrowserResult<()> {
        validate_record(connection, record)?;
        let lock = self.process_lock(&record.id)?;
        let _operation = lock.try_lock().map_err(|_| busy_error())?;
        self.require_stopped(&record.id, record.binary_path.as_deref())?;
        self.start(record, proxy, false, false, None)
    }

    fn start_profile_headless(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
    ) -> BrowserResult<()> {
        validate_record(connection, record)?;
        let lock = self.process_lock(&record.id)?;
        let _operation = lock.try_lock().map_err(|_| busy_error())?;
        self.require_stopped(&record.id, record.binary_path.as_deref())?;
        self.start(record, proxy, true, true, None)
    }

    fn start_profile_checked(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        sync_group: Option<&str>,
        headless: bool,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> BrowserResult<()> {
        self.start_profile_with_mode(
            connection, record, proxy, sync_group, headless, headless, cancelled,
        )
    }

    fn start_profile_with_mode(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
        proxy: &ResolvedProxy,
        sync_group: Option<&str>,
        headless: bool,
        automation: bool,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> BrowserResult<()> {
        if !headless && let Some(group) = sync_group {
            return self.start_profile_synced(connection, record, proxy, group);
        }
        validate_record(connection, record)?;
        let lock = self.process_lock(&record.id)?;
        let _operation = lock.try_lock().map_err(|_| busy_error())?;
        self.require_stopped(&record.id, record.binary_path.as_deref())?;
        self.start(
            record,
            proxy,
            headless,
            automation || headless,
            Some(cancelled),
        )
    }

    fn stop_profile(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<()> {
        validate_record(connection, record)?;
        let lock = self.process_lock(&record.id)?;
        let _operation = lock.try_lock().map_err(|_| busy_error())?;
        self.stop_local(
            &record.id,
            record.binary_path.as_deref(),
            self.session(&record.id)?,
            STOP_TIMEOUT,
        )
    }

    fn observe_profiles(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<ObservedProfiles> {
        validate_connection(connection)?;
        let mut scan = process::Scan::default();
        let states = records
            .iter()
            .map(|record| {
                validate_record(connection, record)?;
                Ok((
                    record.id.clone(),
                    self.observe_with_scan(&record.id, record.binary_path.as_deref(), &mut scan)?
                        .0,
                ))
            })
            .collect::<BrowserResult<HashMap<_, _>>>()?;
        Ok(ObservedProfiles {
            states,
            profiles: Vec::new(),
        })
    }

    fn reconcile_create(
        &self,
        connection: &BrowserConnection,
        operation_id: &str,
    ) -> BrowserResult<Option<RemoteProfile>> {
        validate_connection(connection)?;
        validate_operation_id(operation_id)?;
        let operation_lock =
            self.process_lock(&format!("create:{}", operation_digest(operation_id)))?;
        let _operation = operation_lock.try_lock().map_err(|_| create_uncertain())?;
        let Some(marker) = self.read_create_marker(operation_id)? else {
            return Ok(None);
        };
        let lock = self.process_lock(&marker.window_id)?;
        let _window = lock.try_lock().map_err(|_| create_uncertain())?;
        self.require_stopped(&marker.window_id, Some(&marker.binary_path))?;
        self.finish_create(&marker)?;
        Ok(Some(marker.remote_profile()))
    }

    fn reconcile_update(
        &self,
        connection: &BrowserConnection,
        previous: &WindowRecord,
        updated: &WindowRecord,
        evidence: &UpdateEvidence,
    ) -> BrowserResult<bool> {
        evidence.validate(self.id())?;
        if !evidence.fields.is_empty() {
            return Err(BrowserError::new("invalid_config", "本机配置确认数据无效"));
        }
        self.update_profile(connection, previous, updated)?;
        Ok(true)
    }

    fn reconcile_delete(
        &self,
        connection: &BrowserConnection,
        record: &WindowRecord,
    ) -> BrowserResult<bool> {
        validate_record(connection, record)?;
        let lock = self.process_lock(&record.id)?;
        let _operation = lock.try_lock().map_err(|_| busy_error())?;
        self.require_stopped(&record.id, record.binary_path.as_deref())?;
        let profile = self.profile_dir(&record.id)?;
        let uncertain = || {
            BrowserError::new(
                "operation_uncertain",
                "无法确认本机环境目录是否已删除，请重新检查待处理操作",
            )
        };
        if !self.root.is_absolute() {
            return Err(uncertain());
        }
        // An invalid root must not turn an inaccessible profile into confirmed absence.
        managed_directory_exists(&self.root).map_err(|_| uncertain())?;
        match fs::symlink_metadata(&profile) {
            Ok(_) => Ok(false),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
            Err(_) => Err(uncertain()),
        }
    }
}

fn operation_digest(operation_id: &str) -> String {
    format!("{:x}", Sha256::digest(operation_id.as_bytes()))
}

fn validate_operation_id(operation_id: &str) -> BrowserResult<()> {
    if operation_id.trim().is_empty()
        || operation_id.len() > 512
        || operation_id.chars().any(char::is_control)
    {
        return Err(BrowserError::new("invalid_config", "创建操作标识无效"));
    }
    Ok(())
}

fn create_request_digest(record: &WindowRecord) -> BrowserResult<String> {
    let mut request = record.clone();
    if request.proxy_mode == ProxyMode::Plugin {
        request.proxy = None;
    }
    let bytes = serde_json::to_vec(&request)
        .map_err(|_| BrowserError::new("operation_conflict", "无法核对本机环境创建参数"))?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn managed_directory_exists(path: &Path) -> std::io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => Ok(true),
        Ok(_) => Err(std::io::Error::other("managed directory required")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn read_create_marker_file(path: &Path) -> BrowserResult<Option<CreateMarker>> {
    match fs::symlink_metadata(path) {
        Ok(metadata)
            if metadata.is_file()
                && !metadata.file_type().is_symlink()
                && metadata.len() <= CREATE_MARKER_LIMIT => {}
        Ok(_) => return Err(create_uncertain()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(create_uncertain()),
    }
    let file = fs::File::open(path).map_err(|_| create_uncertain())?;
    let mut bytes = Vec::new();
    file.take(CREATE_MARKER_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| create_uncertain())?;
    if bytes.len() as u64 > CREATE_MARKER_LIMIT {
        return Err(create_uncertain());
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| create_uncertain())
}

fn sync_directory(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        fs::File::open(path)?.sync_all()
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        Ok(())
    }
}

fn create_rejected(error: BrowserError) -> BrowserError {
    BrowserError::new(
        "not_submitted",
        if error.code == "operation_uncertain" {
            "无法准备本机环境创建信息，尚未提交创建".into()
        } else {
            error.message
        },
    )
}

fn create_uncertain() -> BrowserError {
    BrowserError::new(
        "operation_uncertain",
        "本机环境创建结果尚未确认，请重新检查待处理操作",
    )
}

fn validate_connection(connection: &BrowserConnection) -> BrowserResult<()> {
    if connection.id != BUILTIN_CONNECTION_ID
        || connection.provider_id != BrowserProviderId::CloakBrowser
    {
        return Err(BrowserError::new(
            "scope_mismatch",
            "此操作需要使用内置浏览器连接",
        ));
    }
    Ok(())
}

fn validate_record(connection: &BrowserConnection, record: &WindowRecord) -> BrowserResult<()> {
    validate_connection(connection)?;
    if record.schema_version != 2
        || record.binding.provider_id != BrowserProviderId::CloakBrowser
        || record.binding.connection_id != connection.id
        || record.binding.profile_id != record.id
        || uuid::Uuid::parse_str(&record.id).is_err()
        || !record.provider_config.is_object()
    {
        return Err(BrowserError::new(
            "invalid_config",
            "窗口的内置浏览器绑定无效",
        ));
    }
    if let Some(config) = &record.settings.cloakbrowser {
        crate::core::window_store::validate_cloak_fingerprint(config).map_err(|_| {
            BrowserError::new("invalid_config", "窗口的 CloakBrowser 指纹覆写配置无效")
        })?;
    }
    Ok(())
}

// Create/update may receive the common service's transient plugin connection.
// Launch instead requires a saved source plus its separate resolved proxy.
fn validate_proxy_source(record: &WindowRecord, allow_resolved_plugin: bool) -> BrowserResult<()> {
    let valid = match record.proxy_mode {
        ProxyMode::Direct => {
            record.proxy.is_none()
                && record.proxy_plugin.is_none()
                && record.proxy_endpoint.is_none()
        }
        ProxyMode::Manual => {
            ((record.proxy_id.as_deref().is_some_and(|id| !id.is_empty())
                && record.proxy.is_none())
                || (record.proxy_id.is_none()
                    && record
                        .proxy
                        .as_deref()
                        .is_some_and(|proxy| !proxy.trim().is_empty())))
                && record.proxy_plugin.is_none()
                && record.proxy_endpoint.is_none()
        }
        ProxyMode::Plugin => {
            (allow_resolved_plugin || record.proxy.is_none())
                && record
                    .proxy_plugin
                    .as_deref()
                    .is_some_and(|plugin| !plugin.trim().is_empty())
                && record.proxy_endpoint.is_none_or(|endpoint| endpoint > 0)
        }
        ProxyMode::Provider => {
            return Err(BrowserError::unsupported(
                "内置浏览器没有可继承的外部代理设置",
            ));
        }
    };
    if !valid {
        return Err(BrowserError::new(
            "invalid_config",
            "窗口代理模式与代理配置不一致",
        ));
    }
    Ok(())
}

fn browser_launch_record(
    record: &WindowRecord,
    proxy: &ResolvedProxy,
) -> BrowserResult<WindowRecord> {
    validate_proxy_source(record, false)?;
    if proxy.mode != record.proxy_mode {
        return Err(BrowserError::new(
            "invalid_config",
            "解析后的代理与窗口所选代理模式不一致",
        ));
    }
    match proxy.mode {
        ProxyMode::Direct if proxy.connection_url.is_some() => {
            return Err(BrowserError::new(
                "invalid_config",
                "直连窗口不能使用代理连接",
            ));
        }
        ProxyMode::Manual | ProxyMode::Plugin => {
            let connection = proxy
                .connection_url
                .as_deref()
                .ok_or_else(missing_proxy_error)?;
            if connection.trim().is_empty() || connection.chars().any(char::is_control) {
                return Err(missing_proxy_error());
            }
            let parsed = url::Url::parse(connection).map_err(|_| missing_proxy_error())?;
            if !matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h")
                || parsed.host().is_none()
                || parsed.port_or_known_default().is_none_or(|port| port == 0)
                || !matches!(parsed.path(), "" | "/")
                || parsed.query().is_some()
                || parsed.fragment().is_some()
            {
                return Err(missing_proxy_error());
            }
        }
        _ => {}
    }
    let mut launching = record.clone();
    // Only this immutable launch copy receives plugin credentials. Online IP
    // matching remains in the Node runner and uses this exact connection URL.
    launching.proxy = proxy.connection_url.clone();
    Ok(launching)
}

pub(crate) fn encode_runtime_window(record: &WindowRecord) -> serde_json::Result<Vec<u8>> {
    let mut settings = serde_json::Map::new();
    settings.insert(
        "platform".into(),
        serde_json::Value::String(record.settings.platform.clone()),
    );
    settings.insert(
        "note".into(),
        serde_json::Value::String(record.settings.note.clone()),
    );
    settings.insert(
        "geoip".into(),
        serde_json::Value::Bool(record.settings.geoip),
    );
    settings.insert(
        "timezone".into(),
        serde_json::Value::String(record.settings.timezone.clone()),
    );
    settings.insert(
        "locale".into(),
        serde_json::Value::String(record.settings.locale.clone()),
    );
    settings.insert(
        "viewport".into(),
        serde_json::Value::String(record.settings.viewport.clone()),
    );
    settings.insert(
        "fingerprintSeed".into(),
        serde_json::json!(record.settings.fingerprint_seed),
    );
    settings.insert(
        "aliasEngine".into(),
        serde_json::to_value(&record.settings.alias_engine)?,
    );
    settings.insert(
        "operatingSystem".into(),
        serde_json::Value::String(record.settings.operating_system.clone()),
    );
    settings.insert(
        "cpuCores".into(),
        serde_json::to_value(record.settings.cpu_cores)?,
    );
    settings.insert(
        "startUrl".into(),
        serde_json::Value::String(record.settings.start_url.clone()),
    );
    if !record.settings.extra_launch_args.trim().is_empty() {
        settings.insert(
            "extraLaunchArgs".into(),
            serde_json::Value::String(record.settings.extra_launch_args.clone()),
        );
    }
    if let Some(ref shardbrowser) = record.settings.shardbrowser {
        settings.insert("shardbrowser".into(), shardbrowser.clone());
    }
    if let Some(ref cloakbrowser) = record.settings.cloakbrowser {
        settings.insert("cloakbrowser".into(), serde_json::to_value(cloakbrowser)?);
    }
    // Emit an explicit runtime envelope so workbench-only WindowRecord fields
    // (protected, temporary, proxy_id, color, pinned, tag_ids, etc.) never leak
    // into the Node runner's strict schema check.
    let payload = serde_json::json!({
        "schema_version": record.schema_version,
        "id": record.id,
        "name": record.name,
        "binding": record.binding,
        "kernel_version": record.kernel_version,
        "binary_path": record.binary_path,
        "proxy": record.proxy,
        "proxy_plugin": record.proxy_plugin,
        "proxy_endpoint": record.proxy_endpoint,
        "proxy_mode": record.proxy_mode,
        "settings": serde_json::Value::Object(settings),
        "origin": record.origin,
        "provider_config": record.provider_config,
        "created_at": record.created_at,
        "last_opened_at": record.last_opened_at,
        "sort_order": record.sort_order,
    });
    serde_json::to_vec(&payload)
}

#[cfg(test)]
fn read_readiness(stdout: impl Read + Send + 'static) -> mpsc::Receiver<bool> {
    stdout_pump(stdout, Arc::new(AutomationChannel::default()))
}

fn read_errors(mut stderr: impl Read + Send + 'static) -> mpsc::Receiver<Vec<u8>> {
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut buffer = [0; 1024];
        loop {
            match stderr.read(&mut buffer) {
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Ok(0) | Err(_) => break,
                Ok(length) => {
                    let remaining = STDERR_LIMIT.saturating_sub(bytes.len());
                    bytes.extend_from_slice(&buffer[..length.min(remaining)]);
                }
            }
        }
        let _ = sender.send(bytes);
    });
    receiver
}

fn write_configuration(
    mut stdin: ChildStdin,
    config: Vec<u8>,
) -> mpsc::Receiver<Result<ChildStdin, ()>> {
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let written = stdin
            .write_all(&config)
            .and_then(|_| stdin.write_all(b"\n"))
            .map(|_| stdin)
            .map_err(|_| ());
        let _ = sender.send(written);
    });
    receiver
}

fn runtime_error(detail: &str) -> BrowserError {
    let lower = detail.to_ascii_lowercase();
    let (code, message) = if lower.contains("activation_required")
        || lower.contains("profile_license_invalid")
        || lower.contains("license key is invalid")
    {
        (
            "auth_required",
            "激活验证未通过，请在应用设置中重新验证激活码",
        )
    } else if lower.contains("profile_license_session_limit") || lower.contains("session limit") {
        (
            "rate_limited",
            "CloakBrowser 报告授权席位已满，请检查本机会话和授权席位",
        )
    } else if lower.contains("profile_license_unreachable") {
        (
            "unavailable",
            "暂时无法连接 CloakBrowser 授权服务，请检查网络或授权路由设置",
        )
    } else if lower.contains("profile_license_config_invalid") {
        (
            "invalid_config",
            "CloakBrowser 本机授权目录不可写或授权路由参数无效",
        )
    } else if lower.contains("profile_engine_unsupported") {
        ("unsupported", "此窗口的浏览器内核已不受支持")
    } else if lower.contains("profile_record_invalid") {
        ("invalid_config", "浏览器运行组件无法读取 Profile 配置")
    } else if lower.contains("profile_engine_mismatch")
        || lower.contains("profile_kernel")
        || lower.contains("binary_version")
    {
        ("invalid_config", "浏览器内核与窗口固定绑定不一致")
    } else if lower.contains("portable_state") || lower.contains("profile_restore") {
        ("invalid_config", "无法恢复窗口站点数据，已保留导入状态")
    } else if lower.contains("profile_proxy_missing") {
        ("invalid_config", "缺少必需的代理连接，已阻止浏览器启动")
    } else if lower.contains("profile_geo_online_unavailable") {
        (
            "unavailable",
            "出口 IP 自动匹配暂不可用，请重试或在窗口设置中关闭自动匹配",
        )
    } else if lower.contains("profile_geo_proxy_connect_failed")
        || lower.contains("profile_proxy_bridge_failed")
        || lower.contains("err_no_supported_proxies")
    {
        ("unavailable", "无法连接所选代理，请检查地址和认证信息")
    } else if lower.contains("browser_runtime_dependency_missing") {
        ("unavailable", "浏览器代理运行组件不完整，请重新安装应用")
    } else if lower.contains("profile_launch_timeout") {
        ("unavailable", "浏览器启动超时，请检查所选代理和内核")
    } else {
        (
            "unavailable",
            "浏览器启动失败，请检查激活码、所选代理和绑定内核",
        )
    };
    // Runner output may contain SDK diagnostics or authenticated URLs.
    BrowserError::new(code, message)
}

fn state_error() -> BrowserError {
    BrowserError::new("unavailable", "内置浏览器进程状态暂不可用")
}

fn busy_error() -> BrowserError {
    BrowserError::new("profile_busy", "窗口正在运行或正在执行其他浏览器操作")
}

fn missing_proxy_error() -> BrowserError {
    BrowserError::new(
        "invalid_config",
        "所选代理缺少有效连接信息，已阻止浏览器启动",
    )
}

#[cfg(test)]
#[path = "cloakbrowser_tests.rs"]
mod tests;
