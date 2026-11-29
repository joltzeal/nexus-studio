use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const DATABASE_FILE: &str = "raccoon.sqlite";
pub const DATA_ROOT_FILE: &str = "data-root.json";
const DATA_ROOT_VERSION: u32 = 1;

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
