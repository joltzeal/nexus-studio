use super::browser::{
    connection_store::ConnectionStore,
    provider::{BrowserError, BrowserProviderId, BrowserResult, ProviderGroup},
};
use super::database::open_database;
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::Manager;
use uuid::Uuid;

#[derive(Clone)]
pub struct GroupStore {
    path: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    pub provider_id: BrowserProviderId,
    pub connection_id: String,
    pub name: String,
    pub note: String,
    pub window_count: u32,
    pub color: Option<String>,
    pub icon: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_group_id: Option<String>,
}

pub struct FolderAppearance {
    pub color: Option<String>,
    pub icon: String,
}

impl Default for FolderAppearance {
    fn default() -> Self {
        Self {
            color: None,
            icon: "folder".into(),
        }
    }
}

impl FolderAppearance {
    fn validate(&self) -> Result<(), String> {
        if self.color.as_deref().is_some_and(|color| {
            ![
                "blue", "violet", "magenta", "red", "orange", "yellow", "green", "sky",
            ]
            .contains(&color)
        }) || ![
            "folder",
            "briefcase",
            "cart",
            "megaphone",
            "people",
            "globe",
            "star",
            "code",
            "game",
            "wallet",
            "mail",
            "rocket",
        ]
        .contains(&self.icon.as_str())
        {
            return Err("文件夹颜色或图标无效".into());
        }
        Ok(())
    }
}

impl GroupStore {
    pub fn new(path: PathBuf) -> Result<Self, String> {
        open_database(&path)?;
        Ok(Self { path })
    }

    fn enabled_connection(&self, provider_id: BrowserProviderId) -> Result<String, String> {
        ConnectionStore::new(self.path.clone())
            .and_then(|store| store.list())
            .map_err(|error| error.message)?
            .into_iter()
            .find(|connection| connection.provider_id == provider_id && connection.enabled)
            .map(|connection| connection.id)
            .ok_or_else(|| "此浏览器提供方没有已启用的接入".into())
    }

    fn connection_provider(&self, connection_id: &str) -> Result<BrowserProviderId, String> {
        ConnectionStore::new(self.path.clone())
            .and_then(|store| store.get(connection_id))
            .map(|connection| connection.provider_id)
            .map_err(|error| error.message)
    }

    pub fn list(&self, provider_id: BrowserProviderId) -> Result<Vec<Group>, String> {
        self.list_for_connection(&self.enabled_connection(provider_id)?)
    }

    pub fn list_for_connection(&self, connection_id: &str) -> Result<Vec<Group>, String> {
        let provider_id = self.connection_provider(connection_id)?;
        let db = open_database(&self.path)?;
        let mut statement = db
            .prepare(
                "SELECT g.id, g.name, g.note, COUNT(p.id), g.color, g.icon, g.provider_group_id
                 FROM groups g LEFT JOIN profile_records p ON p.group_id = g.id
                   AND p.connection_id = g.connection_id AND p.provider_id = g.provider_id
                   AND NOT EXISTS(SELECT 1 FROM browser_profile_trash t WHERE t.profile_id=p.id)
                 WHERE g.connection_id = ?1 GROUP BY g.id ORDER BY g.rowid",
            )
            .map_err(|_| "无法读取文件夹")?;
        statement
            .query_map([connection_id], |row| {
                Ok(Group {
                    id: row.get(0)?,
                    provider_id,
                    connection_id: connection_id.into(),
                    name: row.get(1)?,
                    note: row.get(2)?,
                    window_count: row.get(3)?,
                    color: row.get(4)?,
                    icon: row.get(5)?,
                    provider_group_id: row.get(6)?,
                })
            })
            .map_err(|_| "无法读取文件夹")?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "无法读取文件夹".into())
    }

    pub fn get_for_connection(
        &self,
        connection_id: &str,
        id: &str,
    ) -> Result<Option<Group>, String> {
        Uuid::parse_str(id).map_err(|_| "文件夹标识无效")?;
        Ok(self
            .list_for_connection(connection_id)?
            .into_iter()
            .find(|group| group.id == id))
    }

    pub fn create(
        &self,
        provider_id: BrowserProviderId,
        name: &str,
        note: &str,
    ) -> Result<Group, String> {
        self.create_for_connection(&self.enabled_connection(provider_id)?, name, note)
    }

    pub fn create_for_connection(
        &self,
        connection_id: &str,
        name: &str,
        note: &str,
    ) -> Result<Group, String> {
        self.create_with_appearance(connection_id, name, note, FolderAppearance::default())
    }

    pub fn create_with_appearance(
        &self,
        connection_id: &str,
        name: &str,
        note: &str,
        appearance: FolderAppearance,
    ) -> Result<Group, String> {
        self.create_with_provider_group(connection_id, name, note, appearance, None)
    }

    pub fn create_with_provider_group(
        &self,
        connection_id: &str,
        name: &str,
        note: &str,
        appearance: FolderAppearance,
        provider_group_id: Option<&str>,
    ) -> Result<Group, String> {
        let provider_id = self.connection_provider(connection_id)?;
        let (name, note) = validate(name, note)?;
        appearance.validate()?;
        let provider_group_id = provider_group_id
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_owned);
        let mut db = open_database(&self.path)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法开始创建文件夹")?;
        if let Some(ref remote_gid) = provider_group_id {
            let existing: Option<(String, String, String, Option<String>, String)> = tx
                .query_row(
                    "SELECT id, name, note, color, icon FROM groups WHERE connection_id = ?1 AND provider_group_id = ?2",
                    params![connection_id, remote_gid],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
                )
                .optional()
                .map_err(|_| "无法检查远端分组绑定")?;
            if let Some((existing_id, existing_name, existing_note, _, _)) = existing {
                if existing_name != name {
                    unique_folder_name(&tx, connection_id, &name, Some(&existing_id))?;
                }
                tx.execute(
                    "UPDATE groups SET name = ?3, color = ?4, icon = ?5 WHERE id = ?1 AND connection_id = ?2",
                    params![existing_id, connection_id, name, appearance.color, appearance.icon],
                )
                .map_err(|_| "无法更新已关联文件夹")?;
                tx.commit().map_err(|_| "无法保存文件夹")?;
                return Ok(Group {
                    id: existing_id,
                    provider_id,
                    connection_id: connection_id.into(),
                    name,
                    note: existing_note,
                    window_count: 0,
                    color: appearance.color,
                    icon: appearance.icon,
                    provider_group_id,
                });
            }
        }
        let id = Uuid::new_v4().to_string();
        unique_folder_name(&tx, connection_id, &name, None)?;
        tx
            .execute(
                "INSERT INTO groups (id, provider_id, connection_id, name, note, color, icon, provider_group_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![id, provider_id.as_str(), connection_id, name, note, appearance.color, appearance.icon, provider_group_id],
            )
            .map_err(|_| "无法创建文件夹")?;
        tx.commit().map_err(|_| "无法保存文件夹")?;
        Ok(Group {
            id,
            provider_id,
            connection_id: connection_id.into(),
            name,
            note,
            window_count: 0,
            color: appearance.color,
            icon: appearance.icon,
            provider_group_id,
        })
    }

    pub fn set_provider_group_id(
        &self,
        connection_id: &str,
        id: &str,
        provider_group_id: Option<&str>,
    ) -> Result<(), String> {
        self.connection_provider(connection_id)?;
        Uuid::parse_str(id).map_err(|_| "文件夹标识无效")?;
        let cleaned = provider_group_id
            .map(str::trim)
            .filter(|gid| !gid.is_empty());
        let mut db = open_database(&self.path)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法更新文件夹远端绑定")?;
        let changed = tx
            .execute(
                "UPDATE groups SET provider_group_id = ?3 WHERE id = ?1 AND connection_id = ?2",
                params![id, connection_id, cleaned],
            )
            .map_err(|_| "无法更新文件夹远端绑定")?;
        if changed == 0 {
            return Err("文件夹不存在".into());
        }
        tx.commit().map_err(|_| "无法保存文件夹远端绑定".into())
    }

    pub fn reconcile_remote_groups(
        &self,
        connection_id: &str,
        remote_groups: &[ProviderGroup],
    ) -> Result<Vec<Group>, String> {
        let provider_id = self.connection_provider(connection_id)?;
        let mut db = open_database(&self.path)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法同步远端分组")?;
        let mut existing: Vec<ExistingFolderRow> = {
            let mut stmt = tx
                .prepare("SELECT id, name, provider_group_id FROM groups WHERE connection_id = ?1 ORDER BY rowid")
                .map_err(|_| "无法读取现有文件夹")?;
            stmt.query_map([connection_id], |row| {
                Ok(ExistingFolderRow {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    provider_group_id: row.get(2)?,
                })
            })
            .map_err(|_| "无法读取现有文件夹")?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "无法读取现有文件夹")?
        };

        let remote_ids: HashSet<&str> = remote_groups.iter().map(|g| g.id.as_str()).collect();
        let stale_ids: Vec<String> = existing
            .iter()
            .filter(|row| {
                row.provider_group_id
                    .as_deref()
                    .is_some_and(|gid| !remote_ids.contains(gid))
            })
            .map(|row| row.id.clone())
            .collect();
        for stale_id in &stale_ids {
            tx.execute(
                "DELETE FROM shardbrowser_bookmarks WHERE connection_id = ?1 AND folder_id = ?2",
                params![connection_id, stale_id],
            )
            .map_err(|_| "无法清理旧分组书签")?;
            tx.execute(
                "DELETE FROM groups WHERE id = ?1 AND connection_id = ?2",
                params![stale_id, connection_id],
            )
            .map_err(|_| "无法清理已删除的远端分组")?;
        }
        existing.retain(|row| !stale_ids.contains(&row.id));

        for remote in remote_groups {
            let base_name = sanitize_remote_folder_name(&remote.name);
            if let Some(index) = existing
                .iter()
                .position(|row| row.provider_group_id.as_deref() == Some(remote.id.as_str()))
            {
                let row_id = existing[index].id.clone();
                let desired = disambiguate_folder_name(&existing, &base_name, Some(&row_id));
                if existing[index].name != desired {
                    tx.execute(
                        "UPDATE groups SET name = ?3 WHERE id = ?1 AND connection_id = ?2",
                        params![row_id, connection_id, desired],
                    )
                    .map_err(|_| "无法同步远端分组名称")?;
                    existing[index].name = desired;
                }
                continue;
            }
            if let Some(index) = existing
                .iter()
                .position(|row| row.provider_group_id.is_none() && row.name == base_name)
            {
                let row_id = existing[index].id.clone();
                tx.execute(
                    "UPDATE groups SET provider_group_id = ?3 WHERE id = ?1 AND connection_id = ?2",
                    params![row_id, connection_id, remote.id],
                )
                .map_err(|_| "无法关联现有文件夹与远端分组")?;
                existing[index].provider_group_id = Some(remote.id.clone());
                continue;
            }
            let new_id = Uuid::new_v4().to_string();
            let desired = disambiguate_folder_name(&existing, &base_name, None);
            tx.execute(
                "INSERT INTO groups (id, provider_id, connection_id, name, note, color, icon, provider_group_id)
                 VALUES (?1, ?2, ?3, ?4, '', NULL, 'folder', ?5)",
                params![new_id, provider_id.as_str(), connection_id, desired, remote.id],
            )
            .map_err(|_| "无法创建同步文件夹")?;
            existing.push(ExistingFolderRow {
                id: new_id,
                name: desired,
                provider_group_id: Some(remote.id.clone()),
            });
        }
        tx.commit().map_err(|_| "无法提交远端分组同步")?;
        self.list_for_connection(connection_id)
    }

    pub fn update(
        &self,
        provider_id: BrowserProviderId,
        id: &str,
        name: &str,
        note: &str,
    ) -> Result<(), String> {
        self.update_for_connection(&self.enabled_connection(provider_id)?, id, name, note)
    }

    pub fn update_for_connection(
        &self,
        connection_id: &str,
        id: &str,
        name: &str,
        note: &str,
    ) -> Result<(), String> {
        self.update_with_appearance(connection_id, id, name, note, None)
    }

    pub fn update_with_appearance(
        &self,
        connection_id: &str,
        id: &str,
        name: &str,
        note: &str,
        appearance: Option<FolderAppearance>,
    ) -> Result<(), String> {
        self.connection_provider(connection_id)?;
        Uuid::parse_str(id).map_err(|_| "文件夹标识无效")?;
        let (name, note) = validate(name, note)?;
        if let Some(appearance) = &appearance {
            appearance.validate()?;
        }
        let mut db = open_database(&self.path)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法更新文件夹")?;
        unique_folder_name(&tx, connection_id, &name, Some(id))?;
        let changed = match appearance {
            Some(appearance) => tx.execute(
                "UPDATE groups SET name = ?3, note = ?4, color = ?5, icon = ?6 WHERE id = ?1 AND connection_id = ?2",
                params![id, connection_id, name, note, appearance.color, appearance.icon],
            ),
            None => tx.execute(
                "UPDATE groups SET name = ?3, note = ?4 WHERE id = ?1 AND connection_id = ?2",
                params![id, connection_id, name, note],
            ),
        }
            .map_err(|_| "无法更新文件夹")?;
        if changed == 0 {
            return Err("文件夹不存在".into());
        }
        tx.commit().map_err(|_| "无法保存文件夹")?;
        Ok(())
    }

    pub fn delete(&self, provider_id: BrowserProviderId, id: &str) -> Result<(), String> {
        self.delete_for_connection(&self.enabled_connection(provider_id)?, id)
    }

    pub fn delete_for_connection(&self, connection_id: &str, id: &str) -> Result<(), String> {
        self.connection_provider(connection_id)?;
        Uuid::parse_str(id).map_err(|_| "文件夹标识无效")?;
        let mut db = open_database(&self.path)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法删除文件夹")?;
        tx.execute(
            "DELETE FROM shardbrowser_bookmarks WHERE connection_id = ?1 AND folder_id = ?2",
            params![connection_id, id],
        )
        .map_err(|_| "无法清理文件夹书签")?;
        let changed = tx
            .execute(
                "DELETE FROM groups WHERE id = ?1 AND connection_id = ?2",
                params![id, connection_id],
            )
            .map_err(|_| "无法删除文件夹")?;
        if changed == 0 {
            return Err("文件夹不存在".into());
        }
        tx.commit().map_err(|_| "无法删除文件夹")?;
        Ok(())
    }

    pub fn assign(
        &self,
        provider_id: BrowserProviderId,
        profile_id: &str,
        group_id: Option<&str>,
    ) -> Result<(), String> {
        self.assign_many(provider_id, &[profile_id.to_owned()], group_id)
    }

    pub fn assign_many(
        &self,
        provider_id: BrowserProviderId,
        profile_ids: &[String],
        group_id: Option<&str>,
    ) -> Result<(), String> {
        self.assign_many_for_connection(
            &self.enabled_connection(provider_id)?,
            profile_ids,
            group_id,
        )
    }

    pub fn assign_many_for_connection(
        &self,
        connection_id: &str,
        profile_ids: &[String],
        group_id: Option<&str>,
    ) -> Result<(), String> {
        let provider_id = self.connection_provider(connection_id)?;
        if profile_ids.is_empty() {
            return Err("请先选择窗口".into());
        }
        let mut unique = std::collections::HashSet::new();
        for id in profile_ids {
            Uuid::parse_str(id).map_err(|_| "窗口标识无效")?;
            if !unique.insert(id) {
                return Err("窗口不能重复".into());
            }
        }
        if let Some(id) = group_id {
            Uuid::parse_str(id).map_err(|_| "文件夹标识无效")?;
        }
        let mut db = open_database(&self.path)?;
        let transaction = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "无法移动 Profile 到文件夹")?;
        if let Some(id) = group_id {
            let exists: Option<i32> = transaction
                .query_row(
                    "SELECT 1 FROM groups WHERE id = ?1 AND connection_id = ?2 AND provider_id = ?3",
                    params![id, connection_id, provider_id.as_str()],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|_| "无法检查文件夹")?;
            if exists.is_none() {
                return Err("文件夹不存在".into());
            }
        }
        for profile_id in profile_ids {
            let changed = transaction
                .execute(
                    "UPDATE profile_records SET group_id = ?2 WHERE id = ?1 AND connection_id = ?3 AND provider_id = ?4",
                    params![profile_id, group_id, connection_id, provider_id.as_str()],
                )
                .map_err(|_| "无法移动 Profile 到文件夹")?;
            if changed == 0 {
                return Err("窗口不存在".into());
            }
        }
        transaction
            .commit()
            .map_err(|_| "无法保存 Profile 的文件夹")?;
        Ok(())
    }
}

fn unique_folder_name(
    db: &rusqlite::Connection,
    connection_id: &str,
    name: &str,
    id: Option<&str>,
) -> Result<(), String> {
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM groups WHERE connection_id = ?1 AND name = ?2 AND (?3 IS NULL OR id != ?3))",
        params![connection_id, name, id], |row| row.get(0),
    ).map_err(|_| "无法检查文件夹名称")?;
    if exists {
        return Err("此文件夹名称已存在".into());
    }
    Ok(())
}

fn sanitize_remote_folder_name(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(40)
        .collect();
    if cleaned.trim().is_empty() {
        "默认分组".into()
    } else {
        cleaned.trim().into()
    }
}

#[derive(Clone)]
struct ExistingFolderRow {
    id: String,
    name: String,
    provider_group_id: Option<String>,
}

fn disambiguate_folder_name(
    rows: &[ExistingFolderRow],
    base: &str,
    self_id: Option<&str>,
) -> String {
    let taken = |candidate: &str| {
        rows.iter()
            .any(|row| self_id != Some(row.id.as_str()) && row.name == candidate)
    };
    if !taken(base) {
        return base.to_owned();
    }
    for index in 2..=999 {
        let suffix = format!(" ({index})");
        let max_base = 40usize.saturating_sub(suffix.chars().count());
        let prefix: String = base.chars().take(max_base).collect();
        let candidate = format!("{prefix}{suffix}");
        if !taken(&candidate) {
            return candidate;
        }
    }
    Uuid::new_v4().to_string()[..8].to_owned()
}

fn validate(name: &str, note: &str) -> Result<(String, String), String> {
    let name = name.trim();
    let note = note.trim();
    if name.is_empty() || name.chars().count() > 40 || note.chars().count() > 120 {
        return Err("文件夹名称需要 1 至 40 字，备注最多 120 字".into());
    }
    Ok((name.into(), note.into()))
}

pub(crate) fn validate_folder_draft(
    name: &str,
    note: &str,
    appearance: Option<&FolderAppearance>,
) -> Result<(String, String), String> {
    let validated = validate(name, note)?;
    if let Some(appearance) = appearance {
        appearance.validate()?;
    }
    Ok(validated)
}

/// Native Folder response consumed by desktop-v2.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub connection_id: String,
    pub name: String,
    pub note: String,
    pub window_count: u32,
    pub color: Option<String>,
    pub icon: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_group_id: Option<String>,
}

pub(crate) fn folder_error(message: String) -> BrowserError {
    BrowserError::new("folder_failed", message)
}

fn folder_interrupted(_: impl std::fmt::Display) -> BrowserError {
    BrowserError::new("task_interrupted", "文件夹操作任务中断")
}

impl From<Group> for Folder {
    fn from(group: Group) -> Self {
        Self {
            id: group.id,
            connection_id: group.connection_id,
            name: group.name,
            note: group.note,
            window_count: group.window_count,
            color: group.color,
            icon: group.icon,
            provider_group_id: group.provider_group_id,
        }
    }
}

#[tauri::command]
pub async fn browser_folder_list(
    state: tauri::State<'_, GroupStore>,
    windows: tauri::State<'_, Arc<super::window_service::WindowService>>,
    connection_id: String,
) -> BrowserResult<Vec<Folder>> {
    let store = state.inner().clone();
    let windows = Arc::clone(&windows);
    tauri::async_runtime::spawn_blocking(move || windows.list_folders(&store, &connection_id))
        .await
        .map_err(folder_interrupted)?
}

#[tauri::command]
pub async fn browser_folder_create(
    state: tauri::State<'_, GroupStore>,
    windows: tauri::State<'_, Arc<super::window_service::WindowService>>,
    connection_id: String,
    name: String,
    note: Option<String>,
    color: Option<String>,
    icon: Option<String>,
) -> BrowserResult<Folder> {
    let store = state.inner().clone();
    let windows = Arc::clone(&windows);
    tauri::async_runtime::spawn_blocking(move || {
        windows.create_folder(
            &store,
            &connection_id,
            &name,
            note.as_deref().unwrap_or(""),
            FolderAppearance {
                color,
                icon: icon.unwrap_or_else(|| "folder".into()),
            },
        )
    })
    .await
    .map_err(folder_interrupted)?
}

#[tauri::command]
pub async fn browser_folder_update(
    app: tauri::AppHandle,
    connection_id: String,
    id: String,
    name: String,
    note: Option<String>,
    color: Option<String>,
    icon: Option<String>,
) -> BrowserResult<()> {
    let store = app.state::<GroupStore>().inner().clone();
    let windows = Arc::clone(
        app.state::<Arc<super::window_service::WindowService>>()
            .inner(),
    );
    tauri::async_runtime::spawn_blocking(move || {
        let appearance = if color.is_some() || icon.is_some() {
            Some(FolderAppearance {
                color,
                icon: icon.unwrap_or_else(|| "folder".into()),
            })
        } else {
            None
        };
        windows.update_folder(
            &store,
            &connection_id,
            &id,
            &name,
            note.as_deref().unwrap_or(""),
            appearance,
        )
    })
    .await
    .map_err(folder_interrupted)?
}

#[tauri::command]
pub async fn browser_folder_delete(
    state: tauri::State<'_, GroupStore>,
    windows: tauri::State<'_, Arc<super::window_service::WindowService>>,
    connection_id: String,
    id: String,
) -> BrowserResult<()> {
    let store = state.inner().clone();
    let windows = Arc::clone(&windows);
    tauri::async_runtime::spawn_blocking(move || windows.delete_folder(&store, &connection_id, &id))
        .await
        .map_err(folder_interrupted)?
}
