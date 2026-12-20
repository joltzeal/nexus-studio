use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use uuid::Uuid;

pub const DEFAULT_ASSISTANT_LEASE_IDLE_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LeaseOwnerKind {
    ScriptTask,
    Assistant,
    Automation,
    SalesAgent,
}

impl LeaseOwnerKind {
    pub fn display_zh(&self) -> &'static str {
        match self {
            Self::ScriptTask => "脚本任务",
            Self::Assistant => "AI 助手",
            Self::Automation => "工作流自动化",
            Self::SalesAgent => "Sales Agent",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaseHolderSnapshot {
    pub lease_id: String,
    pub profile_id: String,
    pub connection_id: String,
    pub owner_kind: LeaseOwnerKind,
    pub owner_id: String,
    pub owner_label: String,
    pub idle_seconds: u64,
}

#[derive(Debug, Clone)]
pub struct LeaseConflict {
    pub code: &'static str,
    pub message: String,
    pub holder: Box<LeaseHolderSnapshot>,
}

#[derive(Debug, Clone)]
struct LeaseEntry {
    lease_id: String,
    profile_id: String,
    connection_id: String,
    owner_kind: LeaseOwnerKind,
    owner_id: String,
    owner_label: String,
    last_activity: Instant,
    idle_timeout: Option<Duration>,
}

impl LeaseEntry {
    fn is_expired(&self, now: Instant) -> bool {
        self.idle_timeout
            .is_some_and(|limit| now.saturating_duration_since(self.last_activity) >= limit)
    }

    fn snapshot(&self, now: Instant) -> LeaseHolderSnapshot {
        LeaseHolderSnapshot {
            lease_id: self.lease_id.clone(),
            profile_id: self.profile_id.clone(),
            connection_id: self.connection_id.clone(),
            owner_kind: self.owner_kind,
            owner_id: self.owner_id.clone(),
            owner_label: self.owner_label.clone(),
            idle_seconds: now.saturating_duration_since(self.last_activity).as_secs(),
        }
    }
}

/// Cross-module exclusive automation lease registry keyed by Raccoon Profile UUID.
///
/// Prevents concurrent CDP/browser control collisions between `ScriptTaskService`,
/// `AssistantService`, workflow automation, and `Sales Agent` while allowing the
/// same owner to refresh an active lease and automatically sweeping idle leases.
#[derive(Default)]
pub struct ProfileAutomationLeaseRegistry {
    leases: Mutex<HashMap<String, LeaseEntry>>,
}

pub struct ProfileLeaseGuard {
    registry: Arc<ProfileAutomationLeaseRegistry>,
    profile_id: String,
    lease_id: String,
}

impl ProfileLeaseGuard {
    pub fn lease_id(&self) -> &str {
        &self.lease_id
    }
}

impl Drop for ProfileLeaseGuard {
    fn drop(&mut self) {
        self.registry
            .release_by_lease_id(&self.profile_id, &self.lease_id);
    }
}

impl ProfileAutomationLeaseRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Sweep expired idle leases and return `(profile_id, owner_id)` pairs that were reclaimed.
    pub fn sweep_idle(&self) -> Vec<(String, String)> {
        self.sweep_idle_at(Instant::now())
    }

    fn sweep_idle_at(&self, now: Instant) -> Vec<(String, String)> {
        let Ok(mut map) = self.leases.lock() else {
            return Vec::new();
        };
        let expired_keys: Vec<(String, String)> = map
            .iter()
            .filter(|(_, entry)| entry.is_expired(now))
            .map(|(k, entry)| (k.clone(), entry.owner_id.clone()))
            .collect();
        for (key, _) in &expired_keys {
            map.remove(key);
        }
        expired_keys
    }

    /// Acquire an exclusive RAII lease guard for `profile_id` (used by scoped tasks such as ScriptTask).
    pub fn acquire_guard(
        self: &Arc<Self>,
        profile_id: &str,
        connection_id: &str,
        owner_kind: LeaseOwnerKind,
        owner_id: &str,
        owner_label: impl Into<String>,
        idle_timeout: Option<Duration>,
    ) -> Result<ProfileLeaseGuard, LeaseConflict> {
        let now = Instant::now();
        let owner_label = owner_label.into();
        let mut map = self.leases.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, entry| !entry.is_expired(now));

        if let Some(existing) = map.get(profile_id) {
            let holder = existing.snapshot(now);
            return Err(LeaseConflict {
                code: "profile_busy",
                message: format!(
                    "该 Profile 正在被{}（{}）占用，请等待完成或先释放控制权",
                    existing.owner_kind.display_zh(),
                    existing.owner_label
                ),
                holder: Box::new(holder),
            });
        }

        let lease_id = Uuid::new_v4().to_string();
        map.insert(
            profile_id.to_string(),
            LeaseEntry {
                lease_id: lease_id.clone(),
                profile_id: profile_id.to_string(),
                connection_id: connection_id.to_string(),
                owner_kind,
                owner_id: owner_id.to_string(),
                owner_label,
                last_activity: now,
                idle_timeout,
            },
        );
        Ok(ProfileLeaseGuard {
            registry: Arc::clone(self),
            profile_id: profile_id.to_string(),
            lease_id,
        })
    }

    /// Acquire a lease or refresh it if the exact same `(owner_kind, owner_id)` already holds it.
    /// Returns `(lease_id, reused)`.
    pub fn acquire_or_refresh(
        &self,
        profile_id: &str,
        connection_id: &str,
        owner_kind: LeaseOwnerKind,
        owner_id: &str,
        owner_label: impl Into<String>,
        idle_timeout: Option<Duration>,
    ) -> Result<(String, bool), LeaseConflict> {
        self.acquire_or_refresh_at(
            profile_id,
            connection_id,
            owner_kind,
            owner_id,
            owner_label.into(),
            idle_timeout,
            Instant::now(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn acquire_or_refresh_at(
        &self,
        profile_id: &str,
        connection_id: &str,
        owner_kind: LeaseOwnerKind,
        owner_id: &str,
        owner_label: String,
        idle_timeout: Option<Duration>,
        now: Instant,
    ) -> Result<(String, bool), LeaseConflict> {
        let mut map = self.leases.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, entry| !entry.is_expired(now));

        if let Some(existing) = map.get_mut(profile_id) {
            if existing.owner_kind == owner_kind && existing.owner_id == owner_id {
                existing.last_activity = now;
                existing.idle_timeout = idle_timeout;
                return Ok((existing.lease_id.clone(), true));
            }
            let holder = existing.snapshot(now);
            return Err(LeaseConflict {
                code: "profile_busy",
                message: format!(
                    "该 Profile 正在被{}（{}）占用，请等待完成或先释放控制权",
                    existing.owner_kind.display_zh(),
                    existing.owner_label
                ),
                holder: Box::new(holder),
            });
        }

        let lease_id = Uuid::new_v4().to_string();
        map.insert(
            profile_id.to_string(),
            LeaseEntry {
                lease_id: lease_id.clone(),
                profile_id: profile_id.to_string(),
                connection_id: connection_id.to_string(),
                owner_kind,
                owner_id: owner_id.to_string(),
                owner_label,
                last_activity: now,
                idle_timeout,
            },
        );
        Ok((lease_id, false))
    }

    pub fn touch(&self, profile_id: &str, owner_kind: LeaseOwnerKind, owner_id: &str) {
        if let Ok(mut map) = self.leases.lock()
            && let Some(entry) = map.get_mut(profile_id)
            && entry.owner_kind == owner_kind
            && entry.owner_id == owner_id
        {
            entry.last_activity = Instant::now();
        }
    }

    pub fn release(&self, profile_id: &str, owner_kind: LeaseOwnerKind, owner_id: &str) -> bool {
        let Ok(mut map) = self.leases.lock() else {
            return false;
        };
        if map
            .get(profile_id)
            .is_some_and(|e| e.owner_kind == owner_kind && e.owner_id == owner_id)
        {
            map.remove(profile_id);
            return true;
        }
        false
    }

    fn release_by_lease_id(&self, profile_id: &str, lease_id: &str) {
        if let Ok(mut map) = self.leases.lock()
            && map.get(profile_id).is_some_and(|e| e.lease_id == lease_id)
        {
            map.remove(profile_id);
        }
    }

    pub fn release_if_owner_kind(
        &self,
        profile_id: &str,
        owner_kind: LeaseOwnerKind,
    ) -> Option<String> {
        let mut map = self.leases.lock().unwrap_or_else(|e| e.into_inner());
        if map
            .get(profile_id)
            .is_some_and(|e| e.owner_kind == owner_kind)
        {
            return map.remove(profile_id).map(|e| e.owner_id);
        }
        None
    }

    pub fn release_all_for_owner(&self, owner_kind: LeaseOwnerKind, owner_id: &str) -> Vec<String> {
        let Ok(mut map) = self.leases.lock() else {
            return Vec::new();
        };
        let keys: Vec<String> = map
            .iter()
            .filter(|(_, e)| e.owner_kind == owner_kind && e.owner_id == owner_id)
            .map(|(k, _)| k.clone())
            .collect();
        for key in &keys {
            map.remove(key);
        }
        keys
    }

    pub fn release_all_for_kind(&self, owner_kind: LeaseOwnerKind) -> Vec<String> {
        let Ok(mut map) = self.leases.lock() else {
            return Vec::new();
        };
        let keys: Vec<String> = map
            .iter()
            .filter(|(_, e)| e.owner_kind == owner_kind)
            .map(|(k, _)| k.clone())
            .collect();
        for key in &keys {
            map.remove(key);
        }
        keys
    }

    pub fn holder_of(&self, profile_id: &str) -> Option<LeaseHolderSnapshot> {
        let now = Instant::now();
        let mut map = self.leases.lock().ok()?;
        map.retain(|_, entry| !entry.is_expired(now));
        map.get(profile_id).map(|e| e.snapshot(now))
    }

    pub fn list_for_owner(
        &self,
        owner_kind: LeaseOwnerKind,
        owner_id: &str,
    ) -> Vec<LeaseHolderSnapshot> {
        let now = Instant::now();
        let Ok(mut map) = self.leases.lock() else {
            return Vec::new();
        };
        map.retain(|_, entry| !entry.is_expired(now));
        map.values()
            .filter(|e| e.owner_kind == owner_kind && e.owner_id == owner_id)
            .map(|e| e.snapshot(now))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_cross_module_exclusivity_and_raii_release() {
        let reg = Arc::new(ProfileAutomationLeaseRegistry::new());
        let guard = reg
            .acquire_guard(
                "prof-1",
                "conn-1",
                LeaseOwnerKind::ScriptTask,
                "run-1",
                "脚本巡检",
                None,
            )
            .expect("script lease should succeed");

        let conflict = reg
            .acquire_or_refresh(
                "prof-1",
                "conn-1",
                LeaseOwnerKind::Assistant,
                "sess-1",
                "工作台助手",
                Some(Duration::from_secs(300)),
            )
            .expect_err("assistant should conflict with active script lease");
        assert_eq!(conflict.code, "profile_busy");
        assert_eq!(conflict.holder.owner_kind, LeaseOwnerKind::ScriptTask);

        drop(guard);

        let (lease_id, reused) = reg
            .acquire_or_refresh(
                "prof-1",
                "conn-1",
                LeaseOwnerKind::Assistant,
                "sess-1",
                "工作台助手",
                Some(Duration::from_secs(300)),
            )
            .expect("assistant should acquire after guard drop");
        assert!(!reused);
        let (lease_id_2, reused_2) = reg
            .acquire_or_refresh(
                "prof-1",
                "conn-1",
                LeaseOwnerKind::Assistant,
                "sess-1",
                "工作台助手",
                Some(Duration::from_secs(300)),
            )
            .expect("same assistant session should refresh lease");
        assert!(reused_2);
        assert_eq!(lease_id, lease_id_2);
    }

    #[test]
    fn sweeps_idle_assistant_leases_after_timeout() {
        let reg = ProfileAutomationLeaseRegistry::new();
        let t0 = Instant::now();
        reg.acquire_or_refresh_at(
            "prof-2",
            "conn-1",
            LeaseOwnerKind::Assistant,
            "sess-1",
            "助手会话".into(),
            Some(Duration::from_secs(60)),
            t0,
        )
        .expect("acquire at t0");

        let swept_early = reg.sweep_idle_at(t0 + Duration::from_secs(30));
        assert!(swept_early.is_empty());

        let swept_late = reg.sweep_idle_at(t0 + Duration::from_secs(65));
        assert_eq!(
            swept_late,
            vec![("prof-2".to_string(), "sess-1".to_string())]
        );
        assert!(reg.holder_of("prof-2").is_none());
    }
}
