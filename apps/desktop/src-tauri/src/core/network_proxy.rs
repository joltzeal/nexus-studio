use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::State;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NetworkProxy {
    pub mode: ProxyMode,
    pub url: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode {
    Direct,
    System,
    Manual,
}

impl Default for NetworkProxy {
    fn default() -> Self {
        Self {
            mode: ProxyMode::Direct,
            url: None,
        }
    }
}

#[derive(Clone)]
pub struct NetworkProxyStore {
    path: PathBuf,
}

impl NetworkProxyStore {
    pub fn new(path: PathBuf) -> Result<Self, String> {
        let store = Self { path };
        store.connect()?;
        Ok(store)
    }

    fn connect(&self) -> Result<Connection, String> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent).map_err(|_| "无法创建网络设置目录")?;
        }
        let conn = Connection::open(&self.path).map_err(|_| "无法打开网络设置数据库")?;
        conn.execute(
            "CREATE TABLE IF NOT EXISTS network_proxy (id INTEGER PRIMARY KEY CHECK (id = 1), mode TEXT NOT NULL, url TEXT)",
            [],
        )
        .map_err(|_| "无法初始化网络设置")?;
        Ok(conn)
    }

    pub fn get(&self) -> Result<NetworkProxy, String> {
        let conn = self.connect()?;
        conn.execute(
            "INSERT INTO network_proxy (id, mode, url) VALUES (1, 'direct', NULL)
             ON CONFLICT(id) DO UPDATE SET mode = 'direct', url = NULL
             WHERE mode != 'direct' OR url IS NOT NULL",
            [],
        )
        .map_err(|_| "无法读取网络设置")?;
        Ok(NetworkProxy::default())
    }

    pub fn set(&self, _value: NetworkProxy) -> Result<NetworkProxy, String> {
        let conn = self.connect()?;
        conn.execute(
            "INSERT INTO network_proxy (id, mode, url) VALUES (1, 'direct', NULL)
             ON CONFLICT(id) DO UPDATE SET mode = 'direct', url = NULL",
            [],
        )
        .map_err(|_| "无法保存网络设置")?;
        Ok(NetworkProxy::default())
    }
}

impl NetworkProxy {
    pub fn resolve(&self) -> Result<Option<String>, String> {
        Ok(None)
    }

    pub fn apply_to_node(&self, command: &mut Command, preload: &Path) -> Result<(), String> {
        if !preload.is_file() {
            return Err("应用缺少网络运行时，请重新安装 Raccoon".into());
        }
        let preload_url = url::Url::from_file_path(preload).map_err(|_| "网络运行时路径无效")?;
        command
            .arg("--import")
            .arg(preload_url.as_str())
            .env("NEXUS_NETWORK_MODE", "direct")
            .env_remove("NEXUS_NETWORK_PROXY")
            .env_remove("HTTP_PROXY")
            .env_remove("HTTPS_PROXY")
            .env_remove("ALL_PROXY")
            .env_remove("http_proxy")
            .env_remove("https_proxy")
            .env_remove("all_proxy")
            .env_remove("NO_PROXY")
            .env_remove("no_proxy")
            .env_remove("NODE_USE_ENV_PROXY");
        Ok(())
    }
}

#[tauri::command]
pub async fn network_proxy_get(
    state: State<'_, NetworkProxyStore>,
) -> Result<NetworkProxy, String> {
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.get())
        .await
        .map_err(|_| "网络设置任务中断".to_string())?
}

#[tauri::command]
pub async fn network_proxy_set(
    state: State<'_, NetworkProxyStore>,
    host: State<'_, std::sync::Arc<super::plugin_host::PluginHost>>,
    value: NetworkProxy,
) -> Result<NetworkProxy, String> {
    let store = state.inner().clone();
    let host = std::sync::Arc::clone(&host);
    tauri::async_runtime::spawn_blocking(move || {
        let saved = store.set(value)?;
        host.restart_for_network_change();
        Ok(saved)
    })
    .await
    .map_err(|_| "网络设置任务中断".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_proxy_rows_are_reset_to_direct_and_preload_uses_direct_mode() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("settings.sqlite");
        let store = NetworkProxyStore::new(db_path.clone()).unwrap();
        assert_eq!(store.get().unwrap(), NetworkProxy::default());

        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO network_proxy (id, mode, url) VALUES (1, 'manual', 'socks5://127.0.0.1:7890')",
            [],
        )
        .unwrap();

        assert_eq!(store.get().unwrap(), NetworkProxy::default());
        assert_eq!(
            store
                .set(NetworkProxy {
                    mode: ProxyMode::System,
                    url: Some("http://127.0.0.1:7890".into()),
                })
                .unwrap(),
            NetworkProxy::default()
        );
        assert_eq!(NetworkProxy::default().resolve().unwrap(), None);

        let preload = dir.path().join("network-preload.js");
        std::fs::write(&preload, b"").unwrap();
        let mut command = Command::new("node");
        NetworkProxy::default()
            .apply_to_node(&mut command, &preload)
            .unwrap();
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy())
            .collect();
        assert_eq!(args[0], "--import");
        assert_eq!(
            args[1],
            url::Url::from_file_path(&preload).unwrap().as_str()
        );
    }
}
