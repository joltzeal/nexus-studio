pub mod commands;
pub mod saved;
pub mod staging;
pub mod wire_client;

use super::plugin_host::PluginHost;
use super::window_service::WindowService;
use super::workspace_paths::{ActiveSpace, database_path, team_vault_root};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::StreamExt;
use http::Method;
use raccoon_sync_model::{
    Action, Grant, PluginRequirement, RecordSummary, Target, compare_plugin_versions, decide,
    plugin_id_from_namespace, plugin_namespace,
};
use saved::{
    PersonalSyncSaved, PersonalSyncView, SavedTeam, SyncKindsConfig, TeamView, TeamsRegistryStore,
    derive_team_vault_id,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use staging::{LeaseView, RemoteRecordToApply, SpaceSyncStore};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Notify;
use wire_client::{PermissionEnvelope, WireClient, WireError, verify_permission_jwt};

pub const EVENT_SPACE_STATE_CHANGED: &str = "raccoon://space-state-changed";
pub const EVENT_PLUGIN_SYNC_CHANGED: &str = "raccoon://plugin-sync-changed";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRuntimeStatus {
    /// `"disconnected"` | `"idle"` | `"syncing"` | `"offline"` | `"error"` | `"revoked"` | `"needs_invite"`
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_sync_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub head_seq: u64,
}

impl Default for SyncRuntimeStatus {
    fn default() -> Self {
        Self {
            state: "disconnected".into(),
            last_sync_at: None,
            error: None,
            head_seq: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginGateView {
    pub plugin_id: String,
    pub visible: bool,
    pub usable: bool,
    /// `"ok"` | `"no_permission"` | `"not_installed"` | `"unlicensed"` | `"outdated"`
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_plugin_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_schema_version: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceStateView {
    pub active_space: ActiveSpace,
    pub device_name: String,
    pub kinds: SyncKindsConfig,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub personal_sync: Option<PersonalSyncView>,
    pub teams: Vec<TeamView>,
    pub status: SyncRuntimeStatus,
    pub plugin_gates: Vec<PluginGateView>,
    pub my_grants: Vec<Grant>,
}

pub(crate) enum ActiveTarget {
    Personal(#[allow(dead_code)] PersonalSyncSaved),
    Team(SavedTeam),
}

#[derive(Deserialize)]
struct ChangesWireRes {
    head_seq: u64,
    changes: Vec<ChangeWireEntry>,
}

#[derive(Deserialize)]
struct ChangeWireEntry {
    namespace: String,
    collection: String,
    id: String,
    op: String,
    revision: u64,
    summary: Option<RecordSummary>,
}

#[derive(Deserialize)]
struct RecordWireWithData {
    namespace: String,
    collection: String,
    id: String,
    name: String,
    revision: u64,
    summary: RecordSummary,
    #[serde(default)]
    open_on: Option<LeaseWire>,
    data: String,
}

/// A lease exactly as the sync server writes it (snake_case). Every server reply holding a
/// lease is read through this, then kept locally as the camelCase `LeaseView`.
#[derive(Deserialize)]
pub(crate) struct LeaseWire {
    member_id: String,
    device_id: String,
    device_name: String,
    acquired_at: u64,
    expires_at: u64,
}

impl From<LeaseWire> for LeaseView {
    fn from(l: LeaseWire) -> Self {
        Self {
            member_id: l.member_id,
            device_id: l.device_id,
            device_name: l.device_name,
            acquired_at: l.acquired_at,
            expires_at: l.expires_at,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
enum LiveWireEvent {
    GrantsChanged {
        #[allow(dead_code)]
        epoch: u64,
    },
    Revoked,
    TokenReplaced,
    TeamChanged {
        #[allow(dead_code)]
        seq: u64,
    },
    PersonalChanged {
        #[allow(dead_code)]
        seq: u64,
    },
}

pub struct TeamSyncService {
    pub shared_root: PathBuf,
    pub space_root: PathBuf,
    /// Immutable space identity bound to `space_root` for the entire lifetime of this OS process.
    /// Prevents any cross-vault sync read/write even after `teams.json` flips `active_space` during relaunch.
    pub mounted_space: ActiveSpace,
    pub registry: TeamsRegistryStore,
    pub staging: SpaceSyncStore,
    pub windows: Arc<WindowService>,
    pub host: Arc<PluginHost>,
    pub app: AppHandle,
    status: Mutex<SyncRuntimeStatus>,
    wake: Arc<Notify>,
    syncing: tokio::sync::Mutex<()>,
    held_leases: Mutex<HashSet<String>>,
    halted: AtomicBool,
}

pub fn initialize(
    app: &mut tauri::App,
    shared_root: PathBuf,
    space_root: PathBuf,
    windows: Arc<WindowService>,
    host: Arc<PluginHost>,
) -> Result<Arc<TeamSyncService>, String> {
    let mounted_space = if space_root == shared_root {
        ActiveSpace::Personal
    } else {
        let team_id = space_root
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "团队空间目录标识无效".to_string())?
            .to_owned();
        ActiveSpace::Team { id: team_id }
    };
    let registry = TeamsRegistryStore::new(&shared_root);
    let staging = SpaceSyncStore::open(database_path(&space_root))?;
    let initial_seq = staging.last_seq().unwrap_or(0);
    let initial_sync_at = staging.last_sync_at().unwrap_or(None);
    let reg = registry.load()?;
    let connected = match &mounted_space {
        ActiveSpace::Personal => reg.personal_sync.is_some(),
        ActiveSpace::Team { id } => reg.teams.iter().any(|t| &t.id == id && t.usable()),
    };
    let status = SyncRuntimeStatus {
        state: if connected {
            "idle".into()
        } else {
            "disconnected".into()
        },
        last_sync_at: initial_sync_at,
        error: None,
        head_seq: initial_seq,
    };

    let service = Arc::new(TeamSyncService {
        shared_root,
        space_root,
        mounted_space,
        registry,
        staging,
        windows,
        host,
        app: app.handle().clone(),
        status: Mutex::new(status),
        wake: Arc::new(Notify::new()),
        syncing: tokio::sync::Mutex::new(()),
        held_leases: Mutex::new(HashSet::new()),
        halted: AtomicBool::new(false),
    });
    service.start_background();
    app.manage(Arc::clone(&service));
    Ok(service)
}

impl TeamSyncService {
    pub fn halt(&self) {
        self.halted.store(true, Ordering::SeqCst);
    }

    pub fn is_halted(&self) -> bool {
        self.halted.load(Ordering::SeqCst)
    }

    pub fn trigger_sync(&self) {
        if !self.is_halted() {
            self.wake.notify_one();
        }
    }

    pub fn emit_state(&self) {
        if let Ok(view) = self.state_view() {
            let _ = self.app.emit(EVENT_SPACE_STATE_CHANGED, view);
        }
    }

    pub fn is_team_space(&self) -> bool {
        matches!(self.mounted_space, ActiveSpace::Team { .. })
    }

    pub fn state_view(&self) -> Result<SpaceStateView, String> {
        let reg = self.registry.load()?;
        let status = self
            .status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let my_grants = match &self.mounted_space {
            ActiveSpace::Personal => raccoon_sync_model::admin_grants(),
            ActiveSpace::Team { id } => reg
                .teams
                .iter()
                .find(|t| &t.id == id)
                .map(|t| {
                    if t.admin {
                        raccoon_sync_model::admin_grants()
                    } else {
                        t.cached_grants.clone()
                    }
                })
                .unwrap_or_default(),
        };
        let plugin_gates = self.compute_plugin_gates(&self.mounted_space, &my_grants);
        Ok(SpaceStateView {
            active_space: self.mounted_space.clone(),
            device_name: reg.device_name,
            kinds: reg.kinds,
            personal_sync: reg.personal_sync.as_ref().map(PersonalSyncView::from),
            teams: reg.teams.iter().map(TeamView::from).collect(),
            status,
            plugin_gates,
            my_grants,
        })
    }

    fn compute_plugin_gates(
        &self,
        active_space: &ActiveSpace,
        my_grants: &[Grant],
    ) -> Vec<PluginGateView> {
        let reqs = self.staging.list_plugin_requirements().unwrap_or_default();
        let req_map: HashMap<String, PluginRequirement> =
            reqs.into_iter().map(|r| (r.plugin_id.clone(), r)).collect();
        let catalog = self.host.catalog().unwrap_or_default();
        let mut all_ids: BTreeMap<String, Option<(String, String, bool)>> = BTreeMap::new();
        for p in catalog {
            all_ids.insert(p.id, Some((p.version, p.state, p.enabled)));
        }
        for pid in req_map.keys() {
            all_ids.entry(pid.clone()).or_insert(None);
        }

        let in_team = matches!(active_space, ActiveSpace::Team { .. });
        let mut out = Vec::with_capacity(all_ids.len());

        for (plugin_id, installed_info) in all_ids {
            let req = req_map.get(&plugin_id);
            let visible = if !in_team {
                true
            } else if let Some(ns) = plugin_namespace(&plugin_id) {
                decide(my_grants, Action::See, &Target::namespace(&ns)).is_allowed()
                    || my_grants.iter().any(|g| {
                        g.allow
                            && g.action == Action::See
                            && matches!(
                                &g.scope,
                                raccoon_sync_model::Scope::Collection { namespace, .. }
                                    | raccoon_sync_model::Scope::Record { namespace, .. }
                                    if namespace == &ns
                            )
                    })
            } else {
                false
            };

            let (usable, reason, installed_version) = if !visible {
                (
                    false,
                    "no_permission".to_owned(),
                    installed_info.map(|(v, _, _)| v),
                )
            } else {
                match installed_info {
                    None => (false, "not_installed".to_owned(), None),
                    Some((_, ref st, enabled)) if !enabled || st == "available" => {
                        (false, "not_installed".to_owned(), None)
                    }
                    Some((ver, ref st, _)) if st == "unlicensed" => {
                        (false, "unlicensed".to_owned(), Some(ver))
                    }
                    Some((ver, _, _)) => {
                        if let Some(r) = req
                            && r.min_plugin_version != "0.0.0"
                            && compare_plugin_versions(&ver, &r.min_plugin_version)
                                == Some(std::cmp::Ordering::Less)
                        {
                            (false, "outdated".to_owned(), Some(ver))
                        } else {
                            (true, "ok".to_owned(), Some(ver))
                        }
                    }
                }
            };

            out.push(PluginGateView {
                plugin_id,
                visible,
                usable,
                reason,
                installed_version,
                min_plugin_version: req.map(|r| r.min_plugin_version.clone()),
                min_schema_version: req.map(|r| r.min_schema_version),
            });
        }
        out
    }

    pub(crate) fn active_wire_client(&self) -> Result<Option<(WireClient, ActiveTarget)>, String> {
        if self.is_halted() {
            return Ok(None);
        }
        let reg = self.registry.load()?;
        if reg.active_space != self.mounted_space {
            // Another space has been staged in `teams.json` for relaunch; never bind this
            // process's local vault (`self.staging`) to a different space's wire endpoint!
            return Ok(None);
        }
        match &self.mounted_space {
            ActiveSpace::Personal => {
                let Some(ps) = reg.personal_sync.clone() else {
                    return Ok(None);
                };
                let key = raccoon_sync_wire::key_from_text(&ps.public_key)
                    .ok_or_else(|| "已保存的个人同步服务端公钥损坏".to_string())?;
                Ok(Some((
                    WireClient {
                        server: ps.server.clone(),
                        key,
                        token: ps.token.clone(),
                        device_id: reg.device_id,
                        device_name: reg.device_name,
                    },
                    ActiveTarget::Personal(ps),
                )))
            }
            ActiveSpace::Team { id } => {
                let Some(team) = reg
                    .teams
                    .iter()
                    .find(|t| &t.id == id && t.usable())
                    .cloned()
                else {
                    return Ok(None);
                };
                let Some(token) = reg.team_tokens.get(id).cloned() else {
                    return Ok(None);
                };
                let key = raccoon_sync_wire::key_from_text(&team.public_key)
                    .ok_or_else(|| "已保存的团队公钥损坏".to_string())?;
                Ok(Some((
                    WireClient {
                        server: team.server.clone(),
                        key,
                        token,
                        device_id: reg.device_id,
                        device_name: reg.device_name,
                    },
                    ActiveTarget::Team(team),
                )))
            }
        }
    }

    pub(crate) fn set_status(&self, state: &str, error: Option<String>) {
        if let Ok(mut s) = self.status.lock() {
            s.state = state.to_owned();
            s.error = error;
            if let Ok(seq) = self.staging.last_seq() {
                s.head_seq = seq;
            }
            if let Ok(ts) = self.staging.last_sync_at() {
                s.last_sync_at = ts;
            }
        }
        self.emit_state();
    }

    fn start_background(self: &Arc<Self>) {
        let sync_loop = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            // Initial settle delay so main window paints immediately.
            tokio::time::sleep(Duration::from_millis(900)).await;
            loop {
                let _ = sync_loop.sync_once().await;
                tokio::select! {
                    _ = sync_loop.wake.notified() => {}
                    _ = tokio::time::sleep(Duration::from_secs(20)) => {}
                }
            }
        });

        let live_loop = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            loop {
                let Ok(Some((client, target))) = live_loop.active_wire_client() else {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    continue;
                };
                match client.open_live_websocket().await {
                    Ok(mut ws) => {
                        while let Some(msg) = ws.next().await {
                            let Ok(tokio_tungstenite::tungstenite::Message::Text(text)) = msg
                            else {
                                continue;
                            };
                            if let Ok(ev) = serde_json::from_str::<LiveWireEvent>(&text) {
                                match ev {
                                    LiveWireEvent::GrantsChanged { .. } => {
                                        if let ActiveTarget::Team(ref team) = target {
                                            let _ = live_loop
                                                .refresh_team_permission(&client, team)
                                                .await;
                                        }
                                        live_loop.trigger_sync();
                                    }
                                    LiveWireEvent::Revoked => {
                                        if let ActiveTarget::Team(ref team) = target {
                                            live_loop.handle_team_revoked(&team.id);
                                        }
                                        break;
                                    }
                                    LiveWireEvent::TokenReplaced => {
                                        if let ActiveTarget::Team(ref team) = target {
                                            live_loop.handle_team_token_replaced(&team.id);
                                        }
                                        break;
                                    }
                                    LiveWireEvent::TeamChanged { .. }
                                    | LiveWireEvent::PersonalChanged { .. } => {
                                        live_loop.trigger_sync();
                                    }
                                }
                            }
                        }
                    }
                    Err(err) => {
                        if let ActiveTarget::Team(ref team) = target {
                            if err.is_revoked() {
                                live_loop.handle_team_revoked(&team.id);
                            } else if err.is_token_replaced() {
                                live_loop.handle_team_token_replaced(&team.id);
                            }
                        }
                    }
                }
                tokio::time::sleep(Duration::from_secs(6)).await;
            }
        });

        let lease_loop = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(25));
            loop {
                interval.tick().await;
                let ids: Vec<String> = lease_loop
                    .held_leases
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .iter()
                    .cloned()
                    .collect();
                if ids.is_empty() {
                    continue;
                }
                if let Ok(Some((client, target))) = lease_loop.active_wire_client() {
                    let prefix = match target {
                        ActiveTarget::Personal(_) => "/me/leases/core/profiles",
                        ActiveTarget::Team(_) => "/leases/core/profiles",
                    };
                    for id in ids {
                        let path = format!("{prefix}/{id}");
                        let _: Result<LeaseWire, _> =
                            client.send_json(Method::POST, &path, &json!({})).await;
                    }
                }
            }
        });
    }

    pub(crate) async fn refresh_team_permission(
        &self,
        client: &WireClient,
        team: &SavedTeam,
    ) -> Result<(), WireError> {
        let env: PermissionEnvelope = client.get_json("/permission").await?;
        let claims = verify_permission_jwt(
            &client.key,
            &env.permission,
            &team.member_id,
            &team.server_id,
        )?;
        let _ = self.registry.update(|reg| {
            if let Some(saved) = reg.teams.iter_mut().find(|t| t.id == team.id)
                && (claims.epoch > saved.floor_epoch
                    || (claims.epoch == saved.floor_epoch && claims.iat >= saved.floor_iat))
            {
                saved.floor_epoch = claims.epoch;
                saved.floor_iat = claims.iat;
                saved.cached_grants = claims.grants;
            }
            Ok(())
        });
        Ok(())
    }

    pub(crate) async fn sync_admin_plugin_versions(
        &self,
        client: &WireClient,
        existing: Vec<PluginRequirement>,
    ) -> Vec<PluginRequirement> {
        let mut by_id: BTreeMap<String, PluginRequirement> = existing
            .into_iter()
            .map(|r| (r.plugin_id.clone(), r))
            .collect();
        let catalog = self.host.catalog().unwrap_or_default();
        for p in catalog {
            if !p.enabled || p.state == "available" {
                continue;
            }
            let ver = p.version.trim();
            if ver.is_empty() || ver == "0.0.0" || compare_plugin_versions(ver, "0.0.0").is_none() {
                continue;
            }
            let needs_push = match by_id.get(&p.id) {
                None => true,
                Some(cur) => {
                    cur.min_plugin_version == "0.0.0"
                        || compare_plugin_versions(ver, &cur.min_plugin_version)
                            == Some(std::cmp::Ordering::Greater)
                }
            };
            if needs_push {
                let min_schema = by_id.get(&p.id).map_or(1, |r| r.min_schema_version.max(1));
                if let Ok(updated) = client
                    .send_json::<_, PluginRequirement>(
                        Method::PUT,
                        &format!("/admin/plugins/{}", p.id),
                        &json!({
                            "min_plugin_version": ver,
                            "min_schema_version": min_schema,
                        }),
                    )
                    .await
                {
                    by_id.insert(p.id, updated);
                }
            }
        }
        by_id.into_values().collect()
    }

    pub fn handle_team_revoked(&self, team_id: &str) {
        let was_active = self.mounted_space
            == (ActiveSpace::Team {
                id: team_id.to_owned(),
            });
        if was_active {
            self.halt();
        }
        let _ = self.registry.update(|reg| {
            reg.team_tokens.remove(team_id);
            for t in reg.teams.iter_mut().filter(|t| t.id == team_id) {
                t.revoked = true;
                t.cached_grants.clear();
            }
            if reg.active_space
                == (ActiveSpace::Team {
                    id: team_id.to_owned(),
                })
            {
                reg.active_space = ActiveSpace::Personal;
            }
            Ok(())
        });

        if !was_active {
            // Inactive team vault can be wiped immediately without disturbing current work!
            if let Ok(dir) = team_vault_root(&self.shared_root, team_id) {
                let _ = std::fs::remove_dir_all(dir);
            }
            self.emit_state();
        } else {
            self.set_status(
                "revoked",
                Some("你已被管理员移出该团队，请切换回个人工作台".into()),
            );
        }
    }

    pub fn handle_team_token_replaced(&self, team_id: &str) {
        let _ = self.registry.update(|reg| {
            reg.team_tokens.remove(team_id);
            for t in reg.teams.iter_mut().filter(|t| t.id == team_id) {
                t.needs_invite = true;
            }
            Ok(())
        });
        self.set_status(
            "needs_invite",
            Some("团队访问令牌已轮换，请粘贴管理员重发的新邀请码".into()),
        );
    }

    /// Acquire an exclusive device lease on a synced Profile before browser launch.
    pub async fn acquire_profile_lease(&self, profile_id: &str) -> Result<(), String> {
        let Ok(Some((client, target))) = self.active_wire_client() else {
            return Ok(());
        };
        let is_team = matches!(target, ActiveTarget::Team(_));
        if !is_team {
            let reg = self.registry.load()?;
            if reg.kinds.profiles == "selected" {
                let badges = self.staging.profile_sync_badges(&reg.device_id, false)?;
                if badges.get(profile_id).is_some_and(|b| !b.on) {
                    return Ok(());
                }
            }
        }

        let path = if is_team {
            format!("/leases/core/profiles/{profile_id}")
        } else {
            format!("/me/leases/core/profiles/{profile_id}")
        };

        match client
            .send_json::<_, LeaseWire>(Method::POST, &path, &json!({}))
            .await
            .map(LeaseView::from)
        {
            Ok(lease) => {
                let _ = self.staging.update_profile_lease(profile_id, Some(&lease));
                if let Ok(mut held) = self.held_leases.lock() {
                    held.insert(profile_id.to_owned());
                }
                Ok(())
            }
            Err(err) if err.code == "leased" => {
                let holder = err
                    .raw
                    .as_ref()
                    .and_then(|v| v.get("lease"))
                    .and_then(|l| serde_json::from_value::<LeaseWire>(l.clone()).ok())
                    .map(LeaseView::from);
                if let Some(ref l) = holder {
                    let _ = self.staging.update_profile_lease(profile_id, Some(l));
                }
                let who = holder
                    .map(|l| {
                        if l.device_name.trim().is_empty() {
                            l.member_id
                        } else {
                            l.device_name
                        }
                    })
                    .unwrap_or_else(|| "其他设备".into());
                Err(format!(
                    "此 Profile 正在「{who}」打开，请先在对方设备关闭后再启动"
                ))
            }
            Err(err) if err.code == "not_found" => {
                // Newly created local profile not yet pushed: allow launch and sync on next cycle.
                Ok(())
            }
            Err(err) if err.code == "offline" && !is_team => {
                // Personal space remains usable offline.
                Ok(())
            }
            Err(err) => Err(err.message),
        }
    }

    pub async fn release_profile_lease(&self, profile_id: &str) {
        {
            if let Ok(mut held) = self.held_leases.lock() {
                held.remove(profile_id);
            }
        }
        let _ = self.staging.update_profile_lease(profile_id, None);
        if let Ok(Some((client, target))) = self.active_wire_client() {
            let path = match target {
                ActiveTarget::Personal(_) => format!("/me/leases/core/profiles/{profile_id}"),
                ActiveTarget::Team(_) => format!("/leases/core/profiles/{profile_id}"),
            };
            let _ = client.delete_empty(&path).await;
        }
    }

    /// Run one full incremental pull + plugin staging replay + outgoing diff bundle cycle.
    pub async fn sync_once(&self) -> Result<(), String> {
        if self.is_halted() {
            return Ok(());
        }
        let _guard = self.syncing.lock().await;
        if self.is_halted() {
            return Ok(());
        }
        let Some((client, target)) = self.active_wire_client()? else {
            self.set_status("disconnected", None);
            return Ok(());
        };
        let is_team = matches!(target, ActiveTarget::Team(_));
        self.set_status("syncing", None);

        if let ActiveTarget::Team(ref team) = target
            && let Err(err) = self.refresh_team_permission(&client, team).await
        {
            if err.is_revoked() {
                self.handle_team_revoked(&team.id);
                return Err(err.message);
            }
            if err.is_token_replaced() {
                self.handle_team_token_replaced(&team.id);
                return Err(err.message);
            }
            let code = if err.code == "offline" {
                "offline"
            } else {
                "error"
            };
            self.set_status(code, Some(err.message.clone()));
            return Err(err.message);
        }

        // 1. Sync space plugin version/schema requirements (admin automatically pins team floor to their installed versions)
        let plugins_path = if is_team { "/plugins" } else { "/me/plugins" };
        if let Ok(mut reqs) = client
            .get_json::<Vec<PluginRequirement>>(plugins_path)
            .await
        {
            if let ActiveTarget::Team(ref team) = target
                && team.admin
            {
                reqs = self.sync_admin_plugin_versions(&client, reqs).await;
            }
            let _ = self.staging.save_plugin_requirements(&reqs);
        }

        // 2. Pull incremental changes since `last_seq`
        let mut cursor = self.staging.last_seq()?;
        let mut core_changed = false;
        let mut touched_plugins: HashSet<String> = HashSet::new();

        loop {
            let changes_path = if is_team {
                format!("/changes?since={cursor}&limit=500")
            } else {
                format!("/me/changes?since={cursor}&limit=500")
            };
            let page: ChangesWireRes = match client.get_json(&changes_path).await {
                Ok(p) => p,
                Err(err) => {
                    let st = if err.code == "offline" {
                        "offline"
                    } else {
                        "error"
                    };
                    self.set_status(st, Some(err.message.clone()));
                    return Err(err.message);
                }
            };
            if page.changes.is_empty() {
                if page.head_seq > cursor {
                    self.staging.set_last_seq(page.head_seq)?;
                }
                break;
            }

            let mut upserts_by_col: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
            let mut max_page_seq = cursor;
            for ch in &page.changes {
                if ch.op == "upsert" {
                    upserts_by_col
                        .entry((ch.namespace.clone(), ch.collection.clone()))
                        .or_default()
                        .push(ch.id.clone());
                } else if ch.op == "delete" {
                    if ch.namespace == "core" {
                        let _ =
                            self.staging
                                .apply_remote_core_delete(&ch.collection, &ch.id, is_team);
                        core_changed = true;
                    } else if let Some(pid) = plugin_id_from_namespace(&ch.namespace) {
                        let sum = ch.summary.clone().unwrap_or_default();
                        let _ = self.staging.stage_plugin_record(
                            pid,
                            &ch.collection,
                            &ch.id,
                            "",
                            sum.schema_version,
                            ch.revision,
                            true,
                            &sum,
                            &[],
                        );
                        touched_plugins.insert(pid.to_owned());
                    }
                }
            }

            let mut core_to_apply: Vec<RemoteRecordToApply> = Vec::new();
            for ((ns, col), ids) in upserts_by_col {
                let batch_path = if is_team {
                    format!("/records/{ns}/{col}/batch-get")
                } else {
                    format!("/me/records/{ns}/{col}/batch-get")
                };
                let rows: Vec<RecordWireWithData> = match client
                    .send_json(Method::POST, &batch_path, &json!({ "ids": ids }))
                    .await
                {
                    Ok(r) => r,
                    Err(err) => {
                        let st = if err.code == "offline" {
                            "offline"
                        } else {
                            "error"
                        };
                        self.set_status(st, Some(err.message.clone()));
                        return Err(err.message);
                    }
                };
                if ns == "core" {
                    for r in rows {
                        let Ok(bytes) = STANDARD.decode(&r.data) else {
                            continue;
                        };
                        core_to_apply.push(RemoteRecordToApply {
                            namespace: r.namespace,
                            collection: r.collection,
                            id: r.id,
                            name: r.name,
                            revision: r.revision,
                            summary: r.summary,
                            data: bytes,
                            open_on: r.open_on.map(LeaseView::from),
                        });
                    }
                } else if let Some(pid) = plugin_id_from_namespace(&ns) {
                    for r in rows {
                        let Ok(bytes) = STANDARD.decode(&r.data) else {
                            continue;
                        };
                        let _ = self.staging.stage_plugin_record(
                            pid,
                            &r.collection,
                            &r.id,
                            &r.name,
                            r.summary.schema_version,
                            r.revision,
                            false,
                            &r.summary,
                            &bytes,
                        );
                    }
                    touched_plugins.insert(pid.to_owned());
                }
            }
            if !is_team {
                let pulled_profiles: Vec<String> = core_to_apply
                    .iter()
                    .filter(|r| r.collection == "profiles")
                    .map(|r| r.id.clone())
                    .collect();
                let _ = self.staging.adopt_remote_profiles(&pulled_profiles);
            }
            {
                let now = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let mut activity: Vec<staging::SyncActivityEntry> = core_to_apply
                    .iter()
                    .map(|r| staging::SyncActivityEntry {
                        at: now,
                        direction: "pull".into(),
                        namespace: r.namespace.clone(),
                        collection: r.collection.clone(),
                        record_id: r.id.clone(),
                        name: r.name.clone(),
                        reason: "remote".into(),
                        target: String::new(),
                    })
                    .collect();
                activity.extend(
                    page.changes
                        .iter()
                        .filter(|ch| ch.op == "delete" && ch.namespace == "core")
                        .map(|ch| staging::SyncActivityEntry {
                            at: now,
                            direction: "delete".into(),
                            namespace: ch.namespace.clone(),
                            collection: ch.collection.clone(),
                            record_id: ch.id.clone(),
                            name: String::new(),
                            reason: "remote".into(),
                            target: String::new(),
                        }),
                );
                let _ = self.staging.log_activity(&activity);
            }
            if !core_to_apply.is_empty()
                && self.staging.apply_remote_core_records(&core_to_apply)? > 0
            {
                core_changed = true;
            }

            if page.head_seq > max_page_seq {
                max_page_seq = page.head_seq;
            }
            self.staging.set_last_seq(max_page_seq)?;
            if page.changes.len() < 500 || max_page_seq >= page.head_seq {
                break;
            }
            cursor = max_page_seq;
        }

        // 3. Replay pending SQLite plugin staging into usable running plugins
        self.replay_staged_plugins(&mut touched_plugins);
        for pid in touched_plugins {
            let _ = self
                .app
                .emit(EVENT_PLUGIN_SYNC_CHANGED, json!({ "pluginId": pid }));
        }
        if core_changed {
            let _ = self.app.emit(
                "raccoon://workspace-changed",
                json!({ "connectionId": Value::Null }),
            );
        }

        // 4. Push local core & running plugin changes as an atomic `/bundle`
        if !self.is_halted() {
            self.push_local_diffs(&client, is_team).await?;
        }

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = self.staging.set_last_sync_at(now);
        self.set_status("idle", None);
        Ok(())
    }

    fn replay_staged_plugins(&self, touched: &mut HashSet<String>) {
        let Ok(view) = self.state_view() else {
            return;
        };
        let catalog = self.host.catalog().unwrap_or_default();
        for gate in view.plugin_gates.iter().filter(|g| g.usable) {
            let has_sync = catalog.iter().any(|p| {
                p.id == gate.plugin_id
                    && p.state == "running"
                    && p.methods.iter().any(|m| m == "sync.records.apply")
            });
            if !has_sync {
                continue;
            }
            let Ok(pending) = self.staging.pending_plugin_staging(&gate.plugin_id) else {
                continue;
            };
            if pending.is_empty() {
                continue;
            }
            let mut any_applied = false;
            for item in pending {
                let res = if item.deleted {
                    self.host.call_sync(
                        &gate.plugin_id,
                        "sync.records.delete",
                        json!({
                            "collection": item.collection,
                            "id": item.id,
                        }),
                    )
                } else {
                    self.host.call_sync(
                        &gate.plugin_id,
                        "sync.records.apply",
                        json!({
                            "collection": item.collection,
                            "id": item.id,
                            "name": item.name,
                            "schemaVersion": item.schema_version,
                            "summary": item.summary,
                            "data": item.data,
                            "mode": "upsert",
                        }),
                    )
                };
                if let Ok(val) = res {
                    let hash = val.get("contentHash").and_then(Value::as_str);
                    let _ = self.staging.mark_plugin_staging_applied(
                        &gate.plugin_id,
                        &item.collection,
                        &item.id,
                        item.revision,
                        hash,
                    );
                    any_applied = true;
                }
            }
            if any_applied {
                touched.insert(gate.plugin_id.clone());
            }
        }
    }

    async fn push_local_diffs(&self, client: &WireClient, is_team: bool) -> Result<(), String> {
        let reg = self.registry.load()?;
        let envelopes = self.staging.collect_local_core_envelopes(
            is_team || reg.kinds.proxies == "all",
            is_team || reg.kinds.folders_tags,
            !is_team && reg.kinds.profiles == "selected",
            is_team,
        )?;

        let mut bundle_ops: Vec<Value> = Vec::new();
        let mut ledger_cache: HashMap<(String, String), HashMap<String, (u64, String)>> =
            HashMap::new();

        for env in envelopes {
            let key = (env.namespace.clone(), env.collection.clone());
            let ledger = match ledger_cache.get(&key) {
                Some(m) => m,
                None => {
                    let loaded = self
                        .staging
                        .ledger_map(&env.namespace, &env.collection)
                        .unwrap_or_default();
                    ledger_cache.insert(key.clone(), loaded);
                    ledger_cache.get(&key).unwrap()
                }
            };
            let existing = ledger.get(&env.id);
            if existing.is_some_and(|(_, h)| h == &env.summary.content_hash) {
                continue;
            }
            let base_rev = existing.map_or(0, |(rev, _)| *rev);
            bundle_ops.push(json!({
                "op": "put",
                "namespace": env.namespace,
                "collection": env.collection,
                "id": env.id,
                "name": env.name,
                "data": STANDARD.encode(&env.data),
                "summary": env.summary,
                "base_revision": base_rev,
            }));
            if bundle_ops.len() >= 250 {
                break;
            }
        }

        // Also collect dirty records from usable running plugins that implement `sync.collections`
        let catalog = self.host.catalog().unwrap_or_default();
        for plugin in catalog.iter().filter(|p| {
            p.enabled && p.state == "running" && p.methods.iter().any(|m| m == "sync.collections")
        }) {
            if !is_team
                && reg
                    .kinds
                    .plugins
                    .get(&plugin.id)
                    .is_some_and(|toggle| !toggle.data)
            {
                continue;
            }
            let Ok(cols_val) = self
                .host
                .call_sync(&plugin.id, "sync.collections", json!({}))
            else {
                continue;
            };
            let Some(cols) = cols_val.as_array() else {
                continue;
            };
            let ns = format!("plugin:{}", plugin.id);
            for col_desc in cols {
                let Some(col_name) = col_desc.get("collection").and_then(Value::as_str) else {
                    continue;
                };
                let ledger = self.staging.ledger_map(&ns, col_name).unwrap_or_default();
                let Ok(index_val) = self.host.call_sync(
                    &plugin.id,
                    "sync.records.list",
                    json!({ "collection": col_name }),
                ) else {
                    continue;
                };
                let Some(index_items) = index_val.as_array() else {
                    continue;
                };
                let dirty_ids: Vec<String> = index_items
                    .iter()
                    .filter_map(|item| {
                        let id = item.get("id")?.as_str()?;
                        let hash = item.get("contentHash")?.as_str()?;
                        if ledger.get(id).is_some_and(|(_, h)| h == hash) {
                            None
                        } else {
                            Some(id.to_owned())
                        }
                    })
                    .take(100)
                    .collect();
                if dirty_ids.is_empty() {
                    continue;
                }
                let Ok(full_val) = self.host.call_sync(
                    &plugin.id,
                    "sync.records.get",
                    json!({ "collection": col_name, "ids": dirty_ids }),
                ) else {
                    continue;
                };
                if let Some(full_rows) = full_val.as_array() {
                    for row in full_rows {
                        let Some(id) = row.get("id").and_then(Value::as_str) else {
                            continue;
                        };
                        let name = row.get("name").and_then(Value::as_str).unwrap_or("");
                        let Some(data_val) = row.get("data") else {
                            continue;
                        };
                        let Ok(data_bytes) = serde_json::to_vec(data_val) else {
                            continue;
                        };
                        let summary_val = row.get("summary").cloned().unwrap_or_else(|| json!({}));
                        let base_rev = ledger.get(id).map_or(0, |(rev, _)| *rev);
                        bundle_ops.push(json!({
                            "op": "put",
                            "namespace": ns,
                            "collection": col_name,
                            "id": id,
                            "name": name,
                            "data": STANDARD.encode(&data_bytes),
                            "summary": summary_val,
                            "base_revision": base_rev,
                        }));
                    }
                }
            }
        }

        if bundle_ops.is_empty() {
            return Ok(());
        }

        let bundle_path = if is_team { "/bundle" } else { "/me/bundle" };
        if let Ok(res) = client
            .send_json::<_, Value>(Method::POST, bundle_path, &json!({ "ops": bundle_ops }))
            .await
            && let Some(applied) = res.get("applied").and_then(Value::as_array)
        {
            let mut activity: Vec<staging::SyncActivityEntry> = Vec::new();
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            for (op_val, applied_val) in bundle_ops.iter().zip(applied.iter()) {
                if let Some(meta) = applied_val.get("meta")
                    && let (Some(ns), Some(col), Some(id), Some(rev)) = (
                        meta.get("namespace").and_then(Value::as_str),
                        meta.get("collection").and_then(Value::as_str),
                        meta.get("id").and_then(Value::as_str),
                        meta.get("revision").and_then(Value::as_u64),
                    )
                {
                    let hash = op_val
                        .pointer("/summary/content_hash")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let _ = self
                        .staging
                        .record_ledger_upsert(ns, col, id, rev, hash, None);
                    if let Some(seq) = meta.get("seq").and_then(Value::as_u64)
                        && seq > self.staging.last_seq().unwrap_or(0)
                    {
                        let _ = self.staging.set_last_seq(seq);
                    }
                    let reason = if ns != "core" {
                        "plugin"
                    } else if is_team {
                        "team"
                    } else if col != "profiles" {
                        "dependency"
                    } else if reg.kinds.profiles == "all" {
                        "auto_all"
                    } else {
                        "manual"
                    };
                    activity.push(staging::SyncActivityEntry {
                        at: now,
                        direction: "push".into(),
                        namespace: ns.to_owned(),
                        collection: col.to_owned(),
                        record_id: id.to_owned(),
                        name: op_val
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        reason: reason.into(),
                        target: String::new(),
                    });
                }
            }
            let _ = self.staging.log_activity(&activity);
        }
        Ok(())
    }
}

pub fn connect_and_register_team(
    registry: &TeamsRegistryStore,
    shared_root: &std::path::Path,
    server: &str,
    token: &str,
    boot: wire_client::BootstrapResult,
    switch_immediately: bool,
) -> Result<TeamView, String> {
    let team_id = derive_team_vault_id(&boot.me.public_key)?;
    let vault_dir = team_vault_root(shared_root, &team_id)?;
    std::fs::create_dir_all(&vault_dir).map_err(|_| "无法创建团队空间目录")?;

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    registry.update(|reg| {
        let entry = SavedTeam {
            id: team_id.clone(),
            server_id: boot.me.server_id,
            name: boot.me.server_name,
            server: server.to_owned(),
            public_key: boot.me.public_key,
            member_id: boot.me.member_id,
            member_name: boot.me.name,
            admin: boot.me.admin,
            revoked: false,
            needs_invite: false,
            floor_epoch: boot.claims.epoch,
            floor_iat: boot.claims.iat,
            joined_at: now,
            cached_grants: boot.claims.grants,
        };
        let view = TeamView::from(&entry);
        // Same Ed25519 pubkey hash updates credentials in-place without duplicating entries!
        if let Some(existing) = reg.teams.iter_mut().find(|t| t.id == team_id) {
            *existing = entry;
        } else {
            reg.teams.push(entry);
        }
        reg.team_tokens.insert(team_id.clone(), token.to_owned());
        if switch_immediately {
            reg.active_space = ActiveSpace::Team { id: team_id };
        }
        Ok(view)
    })
}

#[cfg(test)]
mod tests {
    use super::{LeaseView, LeaseWire};

    /// The server's `Lease` is snake_case (`raccoon-sync-server` model.rs): a reply read
    /// as the camelCase local view failed with "missing field `memberId`" and blocked launch.
    #[test]
    fn server_lease_reply_reads_through_snake_case_wire() {
        let reply = r#"{"member_id":"admin","device_id":"02692b1a-2c57-4c8c-b3ec-e9bf41e41112","device_name":"Raccoon Desktop","acquired_at":1796230000,"expires_at":1796230060}"#;
        assert!(serde_json::from_str::<LeaseView>(reply).is_err());
        let lease = LeaseView::from(serde_json::from_str::<LeaseWire>(reply).unwrap());
        assert_eq!(lease.member_id, "admin");
        assert_eq!(lease.device_name, "Raccoon Desktop");
        assert_eq!(lease.expires_at, 1796230060);
        // Kept locally (sync_ledger.open_on_json) as camelCase and read back the same way.
        let stored = serde_json::to_string(&lease).unwrap();
        assert!(stored.contains("\"memberId\""));
        assert_eq!(
            serde_json::from_str::<LeaseView>(&stored)
                .unwrap()
                .device_id,
            lease.device_id
        );
    }
}
