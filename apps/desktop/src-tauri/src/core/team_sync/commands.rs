use super::saved::{PersonalSyncSaved, SyncKindsConfig, TeamView, parse_server_and_token};
use super::staging::{
    ArchiveSummary, LeaseView, ProfileSyncBadge, SpaceSyncStore, SyncActivityEntry,
};
use super::wire_client::{WireClient, bootstrap_server};
use super::{ActiveTarget, SpaceStateView, TeamSyncService, connect_and_register_team};
use crate::core::group_store::GroupStore;
use crate::core::workspace_paths::{ActiveSpace, database_path, team_vault_root};
use base64::{Engine, engine::general_purpose::STANDARD};
use http::Method;
use raccoon_sync_model::{
    Action, Grant, PluginRequirement, Scope, Target, core_collections, decide,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamMemberWire {
    pub id: String,
    pub name: String,
    pub active: bool,
    pub created_at: u64,
    pub epoch: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<u64>,
    #[serde(default)]
    pub grants: Vec<Grant>,
}

#[derive(Debug, Deserialize)]
struct CreatedMemberWire {
    member: TeamMemberWire,
    token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedInviteView {
    pub member: TeamMemberWire,
    pub invite: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashEntryWire {
    pub namespace: String,
    pub collection: String,
    pub id: String,
    pub name: String,
    pub revision: u64,
    pub updated_at: u64,
    pub updated_by: String,
    pub deleted_at: u64,
    pub deleted_by: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFolderRef {
    pub workspace_id: String,
    pub workspace_name: String,
    pub folder_id: String,
    pub folder_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSimpleRef {
    pub id: String,
    pub name: String,
    pub provider_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamOverviewView {
    pub team: TeamView,
    pub members: Vec<TeamMemberWire>,
    pub workspaces: Vec<WorkspaceSimpleRef>,
    pub folders: Vec<WorkspaceFolderRef>,
    pub plugin_requirements: Vec<PluginRequirement>,
    pub trash: Vec<TrashEntryWire>,
    pub my_grants: Vec<Grant>,
    pub can_take_out: bool,
}

async fn ensure_quiescent_for_switch(
    app: &AppHandle,
    sync: &Arc<TeamSyncService>,
) -> Result<(), String> {
    if let Some(http) = app.try_state::<Arc<crate::core::automation::http::AutomationHttpServer>>()
    {
        let _ = http.stop().await;
    }
    let app_clone = app.clone();
    let sync_clone = Arc::clone(sync);
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(automation) =
            app_clone.try_state::<Arc<crate::core::automation::AutomationService>>()
            && automation.has_active_work().map_err(|e| e.message)?
        {
            return Err("当前空间仍有运行中的自动化任务，请先停止任务后再切换空间".into());
        }
        if let Some(agent) = app_clone.try_state::<Arc<crate::core::agent::AgentService>>()
            && agent.has_active_work().map_err(|e| e.message)?
        {
            return Err("当前空间仍有运行中的 Agent 任务，请先停止任务后再切换空间".into());
        }
        if let Some(scripts) =
            app_clone.try_state::<Arc<crate::core::script_tasks::ScriptTaskService>>()
            && scripts.has_active_work()
        {
            return Err("当前空间仍有运行中的脚本任务，请先停止任务后再切换空间".into());
        }
        sync_clone
            .windows
            .ensure_quiescent_for_space_switch()
            .map_err(|e| e.message)?;
        Ok(())
    })
    .await
    .map_err(|_| "切换空间预检查任务中断".to_string())?
}

fn schedule_detached_relaunch(
    app: &AppHandle,
    sync: &Arc<TeamSyncService>,
    wipe_dir: Option<std::path::PathBuf>,
) {
    sync.halt();
    let restart_handle = app.clone();
    let sync_clone = Arc::clone(sync);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        crate::core::automation::sync_bus::shutdown();
        sync_clone.windows.shutdown_all();
        sync_clone.host.shutdown();
        if let Some(dir) = wipe_dir {
            let _ = std::fs::remove_dir_all(dir);
        }
        crate::core::plugin_service::release_workspace_lock(&restart_handle);

        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            if let Ok(exe) = tauri::utils::platform::current_exe() {
                let _ = std::process::Command::new("/bin/sh")
                    .args(["-c", "sleep 0.6 && exec \"$1\"", "--"])
                    .arg(&exe)
                    .process_group(0)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn();
                restart_handle.exit(0);
                return;
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            if let Ok(exe) = tauri::utils::platform::current_exe() {
                let _ = std::process::Command::new("powershell.exe")
                    .args([
                        "-NoProfile",
                        "-WindowStyle",
                        "Hidden",
                        "-Command",
                        "Start-Sleep -Milliseconds 650; Start-Process -FilePath $env:RACCOON_RELAUNCH_EXE",
                    ])
                    .env("RACCOON_RELAUNCH_EXE", &exe)
                    .creation_flags(CREATE_NO_WINDOW)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn();
                restart_handle.exit(0);
                return;
            }
        }
        restart_handle.restart();
    });
}

fn require_active_team_client(
    sync: &TeamSyncService,
) -> Result<(WireClient, super::saved::SavedTeam), String> {
    match sync.active_wire_client()? {
        Some((client, ActiveTarget::Team(team))) => Ok((client, team)),
        _ => Err("当前未处于有效的团队空间".into()),
    }
}

#[tauri::command]
pub async fn raccoon_space_state(
    sync: State<'_, Arc<TeamSyncService>>,
) -> Result<SpaceStateView, String> {
    sync.state_view()
}

#[tauri::command]
pub async fn raccoon_space_set_device_name(
    sync: State<'_, Arc<TeamSyncService>>,
    name: String,
) -> Result<SpaceStateView, String> {
    let trimmed = name.trim().to_owned();
    if trimmed.is_empty() || trimmed.chars().count() > 64 {
        return Err("设备名称长度需在 1 至 64 个字符之间".into());
    }
    sync.registry.update(|reg| {
        reg.device_name = trimmed;
        Ok(())
    })?;
    sync.emit_state();
    sync.state_view()
}

#[tauri::command]
pub async fn raccoon_space_switch(
    app: AppHandle,
    sync: State<'_, Arc<TeamSyncService>>,
    space: ActiveSpace,
) -> Result<SpaceStateView, String> {
    if sync.mounted_space == space {
        return sync.state_view();
    }
    if let ActiveSpace::Team { ref id } = space {
        let reg = sync.registry.load()?;
        let Some(team) = reg.teams.iter().find(|t| &t.id == id) else {
            return Err("未找到目标团队空间".into());
        };
        if team.revoked {
            return Err("你已被移出该团队，无法进入其工作空间".into());
        }
        if team.needs_invite || !reg.team_tokens.contains_key(id) {
            return Err("该团队访问令牌已失效，请粘贴管理员重发的新邀请码".into());
        }
        let dir = team_vault_root(&sync.shared_root, id)?;
        std::fs::create_dir_all(&dir).map_err(|_| "无法初始化团队空间目录")?;
    }

    ensure_quiescent_for_switch(&app, &sync).await?;

    // Best-effort bounded flush within the current mounted space BEFORE halting
    let _ = tokio::time::timeout(Duration::from_secs(2), sync.sync_once()).await;
    sync.halt();

    sync.registry.update(|reg| {
        reg.active_space = space.clone();
        Ok(())
    })?;
    let mut view = sync.state_view()?;
    view.active_space = space;
    schedule_detached_relaunch(&app, &sync, None);
    Ok(view)
}

#[tauri::command]
pub async fn raccoon_sync_connect(
    sync: State<'_, Arc<TeamSyncService>>,
    server_or_invite: String,
    token: Option<String>,
    team_id: Option<String>,
) -> Result<SpaceStateView, String> {
    let reg = sync.registry.load()?;
    if matches!(sync.mounted_space, ActiveSpace::Team { .. }) {
        return Err("个人多设备同步仅在个人工作台配置；团队空间自动与团队服务端同步".into());
    }
    if reg.personal_sync.is_some() {
        return Err("个人同步已连接，请先断开当前同步连接".into());
    }

    let (server, resolved_token) = if let Some(tid) = team_id.filter(|s| !s.trim().is_empty()) {
        let team = reg
            .teams
            .iter()
            .find(|t| t.id == tid && t.usable())
            .ok_or_else(|| "所选团队不可用".to_string())?;
        let tok = reg
            .team_tokens
            .get(&tid)
            .cloned()
            .ok_or_else(|| "所选团队缺少有效访问令牌".to_string())?;
        (team.server.clone(), tok)
    } else {
        parse_server_and_token(&server_or_invite, token.as_deref())?
    };

    let (_, boot) = bootstrap_server(&server, &resolved_token, &reg.device_id, &reg.device_name)
        .await
        .map_err(|e| e.message)?;

    let boot_for_team = boot.clone();
    let server_for_team = server.clone();
    let token_for_team = resolved_token.clone();

    sync.registry.update(|r| {
        r.personal_sync = Some(PersonalSyncSaved {
            server,
            server_id: boot.me.server_id,
            server_name: boot.me.server_name,
            member_id: boot.me.member_id,
            admin: boot.me.admin,
            public_key: boot.me.public_key,
            token: resolved_token,
        });
        Ok(())
    })?;

    if boot_for_team.me.admin {
        let _ = connect_and_register_team(
            &sync.registry,
            &sync.shared_root,
            &server_for_team,
            &token_for_team,
            boot_for_team,
            false,
        );
    }

    let _ = sync.sync_once().await;
    sync.state_view()
}

#[tauri::command]
pub async fn raccoon_team_enter_personal_server(
    app: AppHandle,
    sync: State<'_, Arc<TeamSyncService>>,
) -> Result<TeamView, String> {
    let reg = sync.registry.load()?;
    let ps = reg
        .personal_sync
        .ok_or_else(|| "尚未连接个人云同步服务端".to_string())?;

    ensure_quiescent_for_switch(&app, &sync).await?;

    let _ = tokio::time::timeout(Duration::from_secs(2), sync.sync_once()).await;
    sync.halt();

    let (_, boot) = bootstrap_server(&ps.server, &ps.token, &reg.device_id, &reg.device_name)
        .await
        .map_err(|e| e.message)?;

    let view = connect_and_register_team(
        &sync.registry,
        &sync.shared_root,
        &ps.server,
        &ps.token,
        boot,
        true,
    )?;
    sync.emit_state();
    schedule_detached_relaunch(&app, &sync, None);
    Ok(view)
}

#[tauri::command]
pub async fn raccoon_sync_disconnect(
    sync: State<'_, Arc<TeamSyncService>>,
    remove_from_server: bool,
) -> Result<SpaceStateView, String> {
    if remove_from_server
        && let Some((client, ActiveTarget::Personal(_))) = sync.active_wire_client()?
    {
        let _: Result<Value, _> = client
            .send_json(Method::DELETE, "/me/reset", &json!({}))
            .await;
    }
    sync.registry.update(|reg| {
        reg.personal_sync = None;
        Ok(())
    })?;
    let _ = sync.staging.set_last_seq(0);
    sync.set_status("disconnected", None);
    sync.state_view()
}

#[tauri::command]
pub async fn raccoon_sync_set_kinds(
    sync: State<'_, Arc<TeamSyncService>>,
    kinds: SyncKindsConfig,
) -> Result<SpaceStateView, String> {
    sync.registry.update(|reg| {
        reg.kinds = kinds;
        Ok(())
    })?;
    sync.trigger_sync();
    sync.state_view()
}

#[tauri::command]
pub async fn raccoon_sync_now(
    sync: State<'_, Arc<TeamSyncService>>,
) -> Result<SpaceStateView, String> {
    sync.sync_once().await?;
    sync.state_view()
}

#[tauri::command]
pub async fn raccoon_sync_invite(sync: State<'_, Arc<TeamSyncService>>) -> Result<String, String> {
    let reg = sync.registry.load()?;
    let ps = reg
        .personal_sync
        .ok_or_else(|| "尚未连接个人同步服务端".to_string())?;
    Ok(format!("{}#{}", ps.server, ps.token))
}

#[tauri::command]
pub async fn raccoon_profile_sync_states(
    sync: State<'_, Arc<TeamSyncService>>,
) -> Result<BTreeMap<String, ProfileSyncBadge>, String> {
    let reg = sync.registry.load()?;
    let all_on =
        matches!(sync.mounted_space, ActiveSpace::Team { .. }) || reg.kinds.profiles == "all";
    sync.staging.profile_sync_badges(&reg.device_id, all_on)
}

#[tauri::command]
pub async fn raccoon_profile_sync_set(
    sync: State<'_, Arc<TeamSyncService>>,
    ids: Vec<String>,
    enabled: bool,
) -> Result<BTreeMap<String, ProfileSyncBadge>, String> {
    let reg = sync.registry.load()?;
    if matches!(sync.mounted_space, ActiveSpace::Team { .. }) {
        return Err("团队空间内的窗口统一跟随团队权限同步".into());
    }
    sync.staging.set_profiles_sync_enabled(&ids, enabled)?;
    sync.trigger_sync();
    let all_on = reg.kinds.profiles == "all";
    sync.staging.profile_sync_badges(&reg.device_id, all_on)
}

#[tauri::command]
pub async fn raccoon_profile_lease_takeover(
    sync: State<'_, Arc<TeamSyncService>>,
    profile_id: String,
) -> Result<(), String> {
    let Some((client, ActiveTarget::Personal(_))) = sync.active_wire_client()? else {
        return Err("强制接管仅支持个人多设备同步空间".into());
    };
    let path = format!("/me/leases/core/profiles/{profile_id}?takeover=true");
    let lease: LeaseView = client
        .send_json::<_, super::LeaseWire>(Method::POST, &path, &json!({}))
        .await
        .map(LeaseView::from)
        .map_err(|e| e.message)?;
    sync.staging
        .update_profile_lease(&profile_id, Some(&lease))?;
    Ok(())
}

#[tauri::command]
pub async fn raccoon_team_join(
    app: AppHandle,
    sync: State<'_, Arc<TeamSyncService>>,
    server_or_invite: String,
    token: Option<String>,
    switch_now: bool,
) -> Result<TeamView, String> {
    let (server, resolved_token) = parse_server_and_token(&server_or_invite, token.as_deref())?;
    let reg = sync.registry.load()?;
    let (_, boot) = bootstrap_server(&server, &resolved_token, &reg.device_id, &reg.device_name)
        .await
        .map_err(|e| e.message)?;

    if switch_now {
        ensure_quiescent_for_switch(&app, &sync).await?;
        sync.halt();
    }

    let view = connect_and_register_team(
        &sync.registry,
        &sync.shared_root,
        &server,
        &resolved_token,
        boot,
        switch_now,
    )?;
    sync.emit_state();

    if switch_now {
        schedule_detached_relaunch(&app, &sync, None);
    }
    Ok(view)
}

#[tauri::command]
pub async fn raccoon_team_leave(
    app: AppHandle,
    sync: State<'_, Arc<TeamSyncService>>,
    team_id: String,
) -> Result<SpaceStateView, String> {
    let was_active = sync.mounted_space
        == (ActiveSpace::Team {
            id: team_id.clone(),
        });

    if was_active {
        ensure_quiescent_for_switch(&app, &sync).await?;
        sync.halt();
    }

    sync.registry.update(|r| {
        r.teams.retain(|t| t.id != team_id);
        r.team_tokens.remove(&team_id);
        if r.active_space
            == (ActiveSpace::Team {
                id: team_id.clone(),
            })
        {
            r.active_space = ActiveSpace::Personal;
        }
        Ok(())
    })?;

    if !was_active {
        // Pure local file wipe of `v2/teams/<pubkey_hash>/` — NEVER invokes external browser vendor delete APIs!
        if let Ok(vault_dir) = team_vault_root(&sync.shared_root, &team_id) {
            let _ = std::fs::remove_dir_all(vault_dir);
        }
        sync.emit_state();
        return sync.state_view();
    }

    let view = sync.state_view()?;
    let wipe_dir = team_vault_root(&sync.shared_root, &team_id).ok();
    schedule_detached_relaunch(&app, &sync, wipe_dir);
    Ok(view)
}

#[tauri::command]
pub async fn raccoon_team_overview(
    sync: State<'_, Arc<TeamSyncService>>,
) -> Result<TeamOverviewView, String> {
    let (client, team) = require_active_team_client(&sync)?;
    let _ = sync.refresh_team_permission(&client, &team).await;
    let refreshed_reg = sync.registry.load()?;
    let refreshed_team = refreshed_reg
        .teams
        .iter()
        .find(|t| t.id == team.id)
        .cloned()
        .unwrap_or(team);

    let my_grants = if refreshed_team.admin {
        raccoon_sync_model::admin_grants()
    } else {
        refreshed_team.cached_grants.clone()
    };

    let members: Vec<TeamMemberWire> = if refreshed_team.admin {
        client
            .get_json("/admin/members")
            .await
            .map_err(|e| e.message)?
    } else {
        Vec::new()
    };

    let plugin_requirements: Vec<PluginRequirement> = if refreshed_team.admin {
        let current = client
            .get_json("/admin/plugins")
            .await
            .unwrap_or_else(|_| sync.staging.list_plugin_requirements().unwrap_or_default());
        sync.sync_admin_plugin_versions(&client, current).await
    } else {
        client
            .get_json("/plugins")
            .await
            .unwrap_or_else(|_| sync.staging.list_plugin_requirements().unwrap_or_default())
    };
    let _ = sync.staging.save_plugin_requirements(&plugin_requirements);

    let trash: Vec<TrashEntryWire> = client.get_json("/trash").await.unwrap_or_default();

    let conns = sync.windows.connections.list().map_err(|e| e.message)?;
    let group_store = GroupStore::new(database_path(&sync.space_root))?;
    let mut workspaces = Vec::with_capacity(conns.len());
    let mut folders = Vec::new();
    for conn in conns {
        let ws_name = conn.name.clone();
        if let Ok(groups) = group_store.list_for_connection(&conn.id) {
            for g in groups {
                folders.push(WorkspaceFolderRef {
                    workspace_id: conn.id.clone(),
                    workspace_name: ws_name.clone(),
                    folder_id: g.id,
                    folder_name: g.name,
                });
            }
        }
        workspaces.push(WorkspaceSimpleRef {
            id: conn.id,
            name: conn.name,
            provider_id: serde_json::to_value(conn.provider_id)
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_default(),
        });
    }

    let can_take_out = refreshed_team.admin
        || decide(&my_grants, Action::TakeOut, &Target::team()).is_allowed()
        || my_grants
            .iter()
            .any(|g| g.allow && g.action == Action::TakeOut);

    Ok(TeamOverviewView {
        team: TeamView::from(&refreshed_team),
        members,
        workspaces,
        folders,
        plugin_requirements,
        trash,
        my_grants,
        can_take_out,
    })
}

#[tauri::command]
pub async fn raccoon_team_rename(
    sync: State<'_, Arc<TeamSyncService>>,
    name: String,
) -> Result<String, String> {
    let (client, team) = require_active_team_client(&sync)?;
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 64 {
        return Err("团队名称长度需在 1 至 64 个字符之间".into());
    }
    let res: Value = client
        .send_json(Method::PATCH, "/admin/server", &json!({ "name": trimmed }))
        .await
        .map_err(|e| e.message)?;
    let updated = res
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(trimmed)
        .to_owned();
    sync.registry.update(|reg| {
        if let Some(t) = reg.teams.iter_mut().find(|t| t.id == team.id) {
            t.name = updated.clone();
        }
        Ok(())
    })?;
    sync.emit_state();
    Ok(updated)
}

#[tauri::command]
pub async fn raccoon_team_member_create(
    sync: State<'_, Arc<TeamSyncService>>,
    name: String,
    grants: Vec<Grant>,
) -> Result<CreatedInviteView, String> {
    let (client, team) = require_active_team_client(&sync)?;
    let created: CreatedMemberWire = client
        .send_json(
            Method::POST,
            "/admin/members",
            &json!({ "name": name.trim(), "grants": grants }),
        )
        .await
        .map_err(|e| e.message)?;
    let invite = format!("{}#{}", team.server, created.token);
    Ok(CreatedInviteView {
        member: created.member,
        invite,
    })
}

#[tauri::command]
pub async fn raccoon_team_member_set_active(
    sync: State<'_, Arc<TeamSyncService>>,
    member_id: String,
    active: bool,
) -> Result<TeamMemberWire, String> {
    let (client, _) = require_active_team_client(&sync)?;
    client
        .send_json(
            Method::PATCH,
            &format!("/admin/members/{member_id}"),
            &json!({ "active": active }),
        )
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
pub async fn raccoon_team_member_delete(
    sync: State<'_, Arc<TeamSyncService>>,
    member_id: String,
) -> Result<(), String> {
    let (client, _) = require_active_team_client(&sync)?;
    client
        .delete_empty(&format!("/admin/members/{member_id}"))
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
pub async fn raccoon_team_member_reissue(
    sync: State<'_, Arc<TeamSyncService>>,
    member_id: String,
) -> Result<CreatedInviteView, String> {
    let (client, team) = require_active_team_client(&sync)?;
    let created: CreatedMemberWire = client
        .send_json(
            Method::POST,
            &format!("/admin/members/{member_id}/token"),
            &json!({}),
        )
        .await
        .map_err(|e| e.message)?;
    let invite = format!("{}#{}", team.server, created.token);
    Ok(CreatedInviteView {
        member: created.member,
        invite,
    })
}

#[tauri::command]
pub async fn raccoon_team_member_set_grants(
    sync: State<'_, Arc<TeamSyncService>>,
    member_id: String,
    grants: Vec<Grant>,
) -> Result<u64, String> {
    let (client, _) = require_active_team_client(&sync)?;
    for g in &grants {
        if let Some(problem) = g.problem() {
            return Err(problem.into());
        }
    }
    let res: Value = client
        .send_json(
            Method::PUT,
            &format!("/admin/members/{member_id}/grants"),
            &json!({ "grants": grants }),
        )
        .await
        .map_err(|e| e.message)?;
    Ok(res.get("epoch").and_then(Value::as_u64).unwrap_or(1))
}

#[tauri::command]
pub async fn raccoon_team_plugin_lock(
    sync: State<'_, Arc<TeamSyncService>>,
    plugin_id: String,
    min_plugin_version: String,
    min_schema_version: u32,
) -> Result<PluginRequirement, String> {
    let (client, _) = require_active_team_client(&sync)?;
    let req: PluginRequirement = client
        .send_json(
            Method::PUT,
            &format!("/admin/plugins/{plugin_id}"),
            &json!({
                "min_plugin_version": min_plugin_version.trim(),
                "min_schema_version": min_schema_version,
            }),
        )
        .await
        .map_err(|e| e.message)?;
    sync.trigger_sync();
    Ok(req)
}

#[tauri::command]
pub async fn raccoon_team_trash_restore(
    sync: State<'_, Arc<TeamSyncService>>,
    namespace: String,
    collection: String,
    id: String,
) -> Result<(), String> {
    let (client, _) = require_active_team_client(&sync)?;
    let _: Value = client
        .send_json(
            Method::POST,
            &format!("/trash/{namespace}/{collection}/{id}/restore"),
            &json!({}),
        )
        .await
        .map_err(|e| e.message)?;
    sync.sync_once().await?;
    Ok(())
}

#[tauri::command]
pub async fn raccoon_team_trash_purge(
    sync: State<'_, Arc<TeamSyncService>>,
    namespace: String,
    collection: String,
    id: String,
) -> Result<(), String> {
    let (client, _) = require_active_team_client(&sync)?;
    client
        .delete_empty(&format!("/trash/{namespace}/{collection}/{id}"))
        .await
        .map_err(|e| e.message)?;
    // Only upon permanent purge (never soft trash) detach cross-plugin window bindings!
    if namespace == "core"
        && collection == "profiles"
        && let Ok(targets) = sync.host.window_binding_plugins()
    {
        let _ = sync.host.detach_window_bindings(&id, &targets);
    }
    sync.sync_once().await?;
    Ok(())
}

/// Wire client for a joined, usable team, built from the machine-local registry.
fn team_client_for(reg: &super::saved::SavedRegistry, team_id: &str) -> Result<WireClient, String> {
    let team = reg
        .teams
        .iter()
        .find(|t| t.id == team_id && t.usable())
        .ok_or_else(|| "目标团队不可用".to_string())?;
    let token = reg
        .team_tokens
        .get(team_id)
        .cloned()
        .ok_or_else(|| "目标团队缺少访问令牌".to_string())?;
    let key = raccoon_sync_wire::key_from_text(&team.public_key)
        .ok_or_else(|| "目标团队公钥无效".to_string())?;
    Ok(WireClient {
        server: team.server.clone(),
        key,
        token,
        device_id: reg.device_id.clone(),
        device_name: reg.device_name.clone(),
    })
}

fn require_personal_mount(sync: &TeamSyncService) -> Result<(), String> {
    if matches!(sync.mounted_space, ActiveSpace::Team { .. }) {
        return Err(
            "严禁跨团队直接互导资产；请先回到个人工作台再选择要发布到目标团队的内容".into(),
        );
    }
    Ok(())
}

/// Keep only what the selected profiles need: themselves, their workspace (connection),
/// folder, tags and bound proxy. An empty selection keeps everything (explicit "publish all").
pub(crate) fn publish_scope(
    envelopes: Vec<super::staging::LocalSyncEnvelope>,
    profile_ids: &[String],
) -> Vec<super::staging::LocalSyncEnvelope> {
    use raccoon_sync_model::core_collections as cc;
    use std::collections::HashSet;
    if profile_ids.is_empty() {
        return envelopes;
    }
    let selected: HashSet<&str> = profile_ids.iter().map(String::as_str).collect();
    let mut workspaces: HashSet<String> = HashSet::new();
    let mut folders: HashSet<String> = HashSet::new();
    let mut tags: HashSet<String> = HashSet::new();
    let mut proxies: HashSet<String> = HashSet::new();
    for env in envelopes
        .iter()
        .filter(|e| e.collection == cc::PROFILES && selected.contains(e.id.as_str()))
    {
        let workspace = env.summary.workspace_id.clone().unwrap_or_default();
        if let Some(folder) = env.summary.folder_id.clone() {
            folders.insert(folder);
        }
        let record = serde_json::from_slice::<Value>(&env.data)
            .ok()
            .and_then(|p| {
                p.get("record_json")
                    .and_then(Value::as_str)
                    .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            })
            .unwrap_or(Value::Null);
        if let Some(proxy) = record
            .get("proxy_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            proxies.insert(proxy.to_owned());
        }
        if let Some(ids) = record.get("tag_ids").and_then(Value::as_array) {
            for tid in ids.iter().filter_map(Value::as_str) {
                tags.insert(format!("{workspace}::{tid}"));
            }
        }
        workspaces.insert(workspace);
    }
    envelopes
        .into_iter()
        .filter(|e| match e.collection.as_str() {
            c if c == cc::PROFILES => selected.contains(e.id.as_str()),
            c if c == cc::WORKSPACES => workspaces.contains(&e.id),
            c if c == cc::FOLDERS => folders.contains(&e.id),
            c if c == cc::TAGS => tags.contains(&e.id),
            c if c == cc::PROXIES => proxies.contains(&e.id),
            _ => false,
        })
        .collect()
}

/// Publish selected personal profiles (with only the folder / tags / proxy / workspace they
/// use), or every personal asset when `profile_ids` is empty, into a joined `team_id` as an
/// atomic `/bundle` transaction. Only ever reads `shared_root` (`Personal`).
#[tauri::command]
pub async fn raccoon_team_publish_from_personal(
    sync: State<'_, Arc<TeamSyncService>>,
    team_id: String,
    profile_ids: Vec<String>,
    overwrite_team_changes: Option<bool>,
) -> Result<usize, String> {
    require_personal_mount(&sync)?;
    let reg = sync.registry.load()?;
    let client = team_client_for(&reg, &team_id)?;
    let team_name = team_name_of(&reg, &team_id);

    let personal_store = SpaceSyncStore::open(database_path(&sync.shared_root))?;
    let envelopes = personal_store.collect_local_core_envelopes(true, true, false, true)?;
    let scoped = publish_scope(envelopes, &profile_ids);
    let profiles: Vec<(String, String, String)> = scoped
        .iter()
        .filter(|e| e.collection == core_collections::PROFILES)
        .map(|e| (e.id.clone(), e.name.clone(), e.summary.content_hash.clone()))
        .collect();
    if !profile_ids.is_empty() && profiles.is_empty() {
        return Err("所选配置无法发布到团队（受密码保护或临时配置仅保留在个人工作台）".into());
    }

    // Never silently overwrite what team members changed since this device last published.
    if !overwrite_team_changes.unwrap_or(false) {
        let preview = publish_preview_for(&client, &personal_store, &team_id, &profiles).await?;
        let changed: Vec<&str> = preview
            .iter()
            .filter(|p| p.state == "team_changed")
            .map(|p| p.name.as_str())
            .collect();
        if !changed.is_empty() {
            return Err(format!(
                "团队中的副本已被修改：{}。请确认覆盖后再发布",
                changed.join("、")
            ));
        }
    }

    let ops: Vec<Value> = scoped
        .into_iter()
        .map(|env| {
            json!({
                "op": "put",
                "namespace": env.namespace,
                "collection": env.collection,
                "id": env.id,
                "name": env.name,
                "data": STANDARD.encode(&env.data),
                "summary": env.summary,
            })
        })
        .collect();
    if ops.is_empty() {
        return Ok(0);
    }
    let count = ops.len();
    let _: Value = client
        .send_json(Method::POST, "/bundle", &json!({ "ops": ops }))
        .await
        .map_err(|e| e.message)?;

    let rows: Vec<(String, String)> = profiles
        .iter()
        .map(|(id, _, hash)| (id.clone(), hash.clone()))
        .collect();
    let _ = personal_store.record_published(&team_id, &rows);
    let now = now_secs();
    let _ = personal_store.log_activity(
        &profiles
            .iter()
            .map(|(id, name, _)| SyncActivityEntry {
                at: now,
                direction: "publish".into(),
                namespace: "core".into(),
                collection: core_collections::PROFILES.into(),
                record_id: id.clone(),
                name: name.clone(),
                reason: "manual".into(),
                target: team_name.clone(),
            })
            .collect::<Vec<_>>(),
    );
    Ok(count)
}

/// One selected profile as it would land in a team.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishPreviewItem {
    pub id: String,
    pub name: String,
    /// `new`: not in the team yet · `same`: identical · `update`: only this device changed it
    /// since publishing · `team_changed`: team members changed it (or it was put there otherwise).
    pub state: String,
}

async fn publish_preview_for(
    client: &WireClient,
    personal_store: &SpaceSyncStore,
    team_id: &str,
    profiles: &[(String, String, String)],
) -> Result<Vec<PublishPreviewItem>, String> {
    let ledger = personal_store.publish_ledger(team_id)?;
    let mut team_hashes: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    for chunk in profiles.chunks(100) {
        let ids = chunk
            .iter()
            .map(|(id, _, _)| id.as_str())
            .collect::<Vec<_>>()
            .join(",");
        let rows: Vec<Value> = client
            .get_json(&format!("/records/core/profiles?ids={ids}"))
            .await
            .map_err(|e| e.message)?;
        for r in rows {
            let (Some(id), Some(hash)) = (
                r.get("id").and_then(Value::as_str),
                r.pointer("/summary/content_hash").and_then(Value::as_str),
            ) else {
                continue;
            };
            team_hashes.insert(id.to_owned(), hash.to_owned());
        }
    }
    Ok(profiles
        .iter()
        .map(|(id, name, local_hash)| PublishPreviewItem {
            id: id.clone(),
            name: name.clone(),
            state: publish_state(
                team_hashes.get(id).map(String::as_str),
                local_hash,
                ledger.get(id).map(String::as_str),
            )
            .into(),
        })
        .collect())
}

pub(crate) fn publish_state(
    team: Option<&str>,
    local: &str,
    published: Option<&str>,
) -> &'static str {
    match team {
        None => "new",
        Some(t) if t == local => "same",
        Some(t) if published == Some(t) => "update",
        Some(_) => "team_changed",
    }
}

fn team_name_of(reg: &super::saved::SavedRegistry, team_id: &str) -> String {
    reg.teams
        .iter()
        .find(|t| t.id == team_id)
        .map(|t| t.name.clone())
        .unwrap_or_default()
}

/// What publishing the selected personal profiles to `team_id` would do, per profile.
#[tauri::command]
pub async fn raccoon_team_publish_preview(
    sync: State<'_, Arc<TeamSyncService>>,
    team_id: String,
    profile_ids: Vec<String>,
) -> Result<Vec<PublishPreviewItem>, String> {
    require_personal_mount(&sync)?;
    let reg = sync.registry.load()?;
    let client = team_client_for(&reg, &team_id)?;
    let personal_store = SpaceSyncStore::open(database_path(&sync.shared_root))?;
    let envelopes = personal_store.collect_local_core_envelopes(true, true, false, true)?;
    let profiles: Vec<(String, String, String)> = publish_scope(envelopes, &profile_ids)
        .iter()
        .filter(|e| e.collection == core_collections::PROFILES)
        .map(|e| (e.id.clone(), e.name.clone(), e.summary.content_hash.clone()))
        .collect();
    publish_preview_for(&client, &personal_store, &team_id, &profiles).await
}

/// Which joined teams currently hold each personal profile (same Raccoon UUID).
/// Unreachable teams are skipped rather than reported as "not published".
#[tauri::command]
pub async fn raccoon_team_profile_membership(
    sync: State<'_, Arc<TeamSyncService>>,
) -> Result<BTreeMap<String, Vec<String>>, String> {
    let mut out: BTreeMap<String, Vec<String>> = BTreeMap::new();
    if matches!(sync.mounted_space, ActiveSpace::Team { .. }) {
        return Ok(out);
    }
    let reg = sync.registry.load()?;
    let personal_store = SpaceSyncStore::open(database_path(&sync.shared_root))?;
    let local: std::collections::HashSet<String> = personal_store
        .profile_sync_badges(&reg.device_id, false)?
        .into_keys()
        .collect();
    for team in reg.teams.iter().filter(|t| t.usable()) {
        let Ok(client) = team_client_for(&reg, &team.id) else {
            continue;
        };
        let Ok(rows) = client
            .get_json::<Vec<Value>>("/records/core/profiles")
            .await
        else {
            continue;
        };
        for id in rows
            .iter()
            .filter_map(|r| r.get("id").and_then(Value::as_str))
        {
            if local.contains(id) {
                out.entry(id.to_owned()).or_default().push(team.id.clone());
            }
        }
    }
    Ok(out)
}

/// Remove personal profiles from a team (team copy only; the personal profile, its
/// browser data and vendor environment are untouched). Answers the ids removed.
#[tauri::command]
pub async fn raccoon_team_unpublish_profiles(
    sync: State<'_, Arc<TeamSyncService>>,
    team_id: String,
    profile_ids: Vec<String>,
) -> Result<Vec<String>, String> {
    require_personal_mount(&sync)?;
    let reg = sync.registry.load()?;
    let client = team_client_for(&reg, &team_id)?;
    let team_name = team_name_of(&reg, &team_id);
    let mut removed = Vec::new();
    let mut first_error: Option<String> = None;
    for id in profile_ids {
        if uuid::Uuid::parse_str(&id).is_err() {
            continue;
        }
        match client
            .delete_empty(&format!("/records/core/profiles/{id}"))
            .await
        {
            Ok(()) => removed.push(id),
            Err(err) if err.code == "not_found" => removed.push(id),
            Err(err) => {
                first_error.get_or_insert(err.message);
            }
        }
    }
    if let Ok(personal_store) = SpaceSyncStore::open(database_path(&sync.shared_root)) {
        let _ = personal_store.forget_published(&team_id, &removed);
        let names = personal_store.profile_names(&removed).unwrap_or_default();
        let now = now_secs();
        let _ = personal_store.log_activity(
            &removed
                .iter()
                .map(|id| SyncActivityEntry {
                    at: now,
                    direction: "unpublish".into(),
                    namespace: "core".into(),
                    collection: core_collections::PROFILES.into(),
                    record_id: id.clone(),
                    name: names.get(id).cloned().unwrap_or_default(),
                    reason: "manual".into(),
                    target: team_name.clone(),
                })
                .collect::<Vec<_>>(),
        );
    }
    match first_error {
        Some(message) if removed.is_empty() => Err(message),
        _ => Ok(removed),
    }
}

/// Stop syncing these personal profiles AND delete their copy on the personal sync server.
/// The local profiles stay; other computers that pulled them lose their synced copy.
#[tauri::command]
pub async fn raccoon_profile_sync_remove_remote(
    sync: State<'_, Arc<TeamSyncService>>,
    ids: Vec<String>,
) -> Result<BTreeMap<String, ProfileSyncBadge>, String> {
    let Some((client, ActiveTarget::Personal(_))) = sync.active_wire_client()? else {
        return Err("个人同步未连接，无法删除云端副本".into());
    };
    let mut removed = Vec::new();
    let mut first_error: Option<String> = None;
    for id in &ids {
        if uuid::Uuid::parse_str(id).is_err() {
            continue;
        }
        sync.staging.mark_remote_removed(id, true)?;
        match client
            .delete_empty(&format!("/me/records/core/profiles/{id}"))
            .await
        {
            Ok(()) => removed.push(id.clone()),
            Err(err) if err.code == "not_found" => {
                // Nothing on the server to echo back: drop the marker now.
                let _ = sync.staging.mark_remote_removed(id, false);
                removed.push(id.clone());
            }
            Err(err) => {
                let _ = sync.staging.mark_remote_removed(id, false);
                first_error.get_or_insert(err.message);
            }
        }
    }
    let names = sync.staging.profile_names(&removed).unwrap_or_default();
    for id in &removed {
        sync.staging.finish_remote_removal(id)?;
    }
    let now = now_secs();
    let _ = sync.staging.log_activity(
        &removed
            .iter()
            .map(|id| SyncActivityEntry {
                at: now,
                direction: "remove_remote".into(),
                namespace: "core".into(),
                collection: core_collections::PROFILES.into(),
                record_id: id.clone(),
                name: names.get(id).cloned().unwrap_or_default(),
                reason: "manual".into(),
                target: String::new(),
            })
            .collect::<Vec<_>>(),
    );
    if removed.is_empty()
        && let Some(message) = first_error
    {
        return Err(message);
    }
    sync.trigger_sync();
    let reg = sync.registry.load()?;
    sync.staging
        .profile_sync_badges(&reg.device_id, reg.kinds.profiles == "all")
}

/// Recent sync activity of the mounted space, newest first.
#[tauri::command]
pub async fn raccoon_sync_activity(
    sync: State<'_, Arc<TeamSyncService>>,
    limit: Option<u32>,
) -> Result<Vec<SyncActivityEntry>, String> {
    sync.staging.recent_activity(limit.unwrap_or(100))
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Archive visible team assets from the active `v2/teams/<id>` vault into `v2/local`
/// with newly generated UUIDs, gated by `admin` or `Action::TakeOut` permission.
#[tauri::command]
pub async fn raccoon_team_archive_to_personal(
    sync: State<'_, Arc<TeamSyncService>>,
) -> Result<ArchiveSummary, String> {
    let (client, team) = require_active_team_client(&sync)?;
    let _ = sync.refresh_team_permission(&client, &team).await;
    let reg = sync.registry.load()?;
    let latest = reg
        .teams
        .iter()
        .find(|t| t.id == team.id)
        .ok_or_else(|| "团队状态不存在".to_string())?;
    let allowed = latest.admin
        || decide(&latest.cached_grants, Action::TakeOut, &Target::team()).is_allowed()
        || latest
            .cached_grants
            .iter()
            .any(|g| g.allow && g.action == Action::TakeOut && matches!(g.scope, Scope::Team));
    if !allowed {
        return Err(
            "你没有该团队的「允许带出 (take_out)」权限，无法将团队资产归档到个人空间".into(),
        );
    }
    let personal_db = database_path(&sync.shared_root);
    let staging = sync.staging.clone();
    tauri::async_runtime::spawn_blocking(move || staging.archive_into_personal(&personal_db))
        .await
        .map_err(|_| "归档任务执行中断".to_string())?
}
