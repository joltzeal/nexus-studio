use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const DATABASE_FILE: &str = "raccoon.sqlite";
pub const ASSISTANT_DATABASE_FILE: &str = "assistant.sqlite";
pub const ASSISTANT_ATTACHMENTS_DIR: &str = "assistant-attachments";
pub const ASSISTANT_EXPORTS_DIR: &str = "assistant-exports";
pub const DATA_ROOT_FILE: &str = "data-root.json";
pub const TEAMS_FILE: &str = "teams.json";
pub const TEAMS_DIR: &str = "teams";
const DATA_ROOT_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ActiveSpace {
    #[default]
    Personal,
    Team {
        id: String,
    },
}

#[derive(Deserialize)]
struct TeamsPointerProbe {
    #[serde(default)]
    active_space: ActiveSpace,
    #[serde(default)]
    teams: Vec<TeamUsableProbe>,
}

#[derive(Deserialize)]
struct TeamUsableProbe {
    id: String,
    #[serde(default)]
    revoked: bool,
    #[serde(default)]
    needs_invite: bool,
}

/// Validate a deterministic team vault directory ID (`hex(sha256(server_pubkey))[..32]`).
pub fn is_valid_team_vault_id(id: &str) -> bool {
    (16..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn default_workspace_root(app_data: &Path) -> PathBuf {
    app_data.join("v2")
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DataRootPointer {
    version: u32,
    path: PathBuf,
}

/// Resolve the active workspace root. The pointer lives outside the workspace
/// so moving the database never moves the file that says where it is.
pub fn workspace_root(app_data: &Path) -> Result<PathBuf, String> {
    let default = default_workspace_root(app_data);
    let pointer = app_data.join(DATA_ROOT_FILE);
    let bytes = match fs::read(&pointer) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(default),
        Err(_) => return Err("无法读取数据目录指针".into()),
    };
    let value: DataRootPointer =
        serde_json::from_slice(&bytes).map_err(|_| "数据目录指针已损坏")?;
    if value.version != DATA_ROOT_VERSION {
        return Err("数据目录指针版本不受支持".into());
    }
    if !value.path.is_absolute() {
        return Err("数据目录指针必须使用绝对路径".into());
    }
    if value.path != default && !value.path.is_dir() {
        return Err("自定义数据目录不可用，请重新连接磁盘或恢复数据目录指针".into());
    }
    Ok(value.path)
}

pub fn set_workspace_root(app_data: &Path, destination: &Path) -> Result<(), String> {
    if !destination.is_absolute() {
        return Err("数据目录必须使用绝对路径".into());
    }
    fs::create_dir_all(app_data).map_err(|_| "无法创建应用配置目录")?;
    let pointer = app_data.join(DATA_ROOT_FILE);
    let temporary = pointer.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(&DataRootPointer {
        version: DATA_ROOT_VERSION,
        path: destination.to_path_buf(),
    })
    .map_err(|_| "无法编码数据目录指针")?;
    {
        let mut file = fs::File::create(&temporary).map_err(|_| "无法写入数据目录指针")?;
        file.write_all(&bytes).map_err(|_| "无法写入数据目录指针")?;
        file.sync_all().map_err(|_| "无法同步数据目录指针")?;
    }
    if fs::rename(&temporary, &pointer).is_err() {
        let _ = fs::remove_file(&pointer);
        fs::rename(&temporary, &pointer).map_err(|_| "无法切换数据目录指针")?;
    }
    Ok(())
}

pub fn is_custom_root(app_data: &Path, root: &Path) -> bool {
    root != default_workspace_root(app_data)
}

pub fn database_path(root: &Path) -> PathBuf {
    root.join(DATABASE_FILE)
}

pub fn assistant_database_path(root: &Path) -> PathBuf {
    root.join(ASSISTANT_DATABASE_FILE)
}

pub fn assistant_attachments_dir(root: &Path) -> PathBuf {
    root.join(ASSISTANT_ATTACHMENTS_DIR)
}

pub fn assistant_exports_dir(root: &Path) -> PathBuf {
    root.join(ASSISTANT_EXPORTS_DIR)
}

pub fn team_vault_root(base_root: &Path, team_id: &str) -> Result<PathBuf, String> {
    if !is_valid_team_vault_id(team_id) {
        return Err("团队空间目录标识无效".into());
    }
    Ok(base_root.join(TEAMS_DIR).join(team_id))
}

/// Read the active space recorded in `<base_root>/teams.json`, falling back safely to `Personal`
/// whenever no team file exists, the team was removed/revoked, or its invite was rotated.
pub fn active_space_in_base(base_root: &Path) -> ActiveSpace {
    let path = base_root.join(TEAMS_FILE);
    let Ok(bytes) = fs::read(path) else {
        return ActiveSpace::Personal;
    };
    let Ok(probe) = serde_json::from_slice::<TeamsPointerProbe>(&bytes) else {
        return ActiveSpace::Personal;
    };
    match probe.active_space {
        ActiveSpace::Personal => ActiveSpace::Personal,
        ActiveSpace::Team { id } => {
            let usable = is_valid_team_vault_id(&id)
                && probe
                    .teams
                    .iter()
                    .any(|t| t.id == id && !t.revoked && !t.needs_invite);
            if usable {
                ActiveSpace::Team { id }
            } else {
                ActiveSpace::Personal
            }
        }
    }
}

/// Resolve the active data vault root: `<base_root>` for `Personal`, or
/// `<base_root>/teams/<pubkey_hash>` when working inside an active usable team space.
pub fn active_space_root(app_data: &Path) -> Result<PathBuf, String> {
    let base = workspace_root(app_data)?;
    match active_space_in_base(&base) {
        ActiveSpace::Personal => Ok(base),
        ActiveSpace::Team { id } => team_vault_root(&base, &id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_workspace_does_not_reuse_the_previous_database() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join("nexus.sqlite");
        std::fs::write(&old, b"old workspace").unwrap();
        let new = workspace_root(root.path()).unwrap();

        assert_eq!(database_path(&new), root.path().join("v2/raccoon.sqlite"));
        assert_eq!(std::fs::read(old).unwrap(), b"old workspace");
        assert!(!new.exists());
    }

    #[test]
    fn pointer_selects_a_custom_root_without_moving_the_pointer() {
        let app_data = tempfile::tempdir().unwrap();
        let first = app_data.path().join("first");
        let second = app_data.path().join("second");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();

        set_workspace_root(app_data.path(), &first).unwrap();
        assert_eq!(workspace_root(app_data.path()).unwrap(), first);
        set_workspace_root(app_data.path(), &second).unwrap();
        assert_eq!(workspace_root(app_data.path()).unwrap(), second);
        assert!(app_data.path().join(DATA_ROOT_FILE).is_file());

        std::fs::remove_dir_all(&second).unwrap();
        assert!(workspace_root(app_data.path()).is_err());
    }
}
