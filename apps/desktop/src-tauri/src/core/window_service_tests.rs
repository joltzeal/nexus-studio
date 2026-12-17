use super::*;

#[test]
fn launch_cancel_applies_only_to_the_current_launch() {
    let cancellations = LaunchCancellations::default();
    cancellations.cancel("profile-a").unwrap();
    let guard = cancellations.begin("profile-a");
    assert!(guard.check().is_ok());
    cancellations.cancel("profile-a").unwrap();
    assert_eq!(guard.check().unwrap_err().code, "launch_cancelled");
    drop(guard);
    assert!(cancellations.begin("profile-a").check().is_ok());
}
use crate::core::window_store::BitBrowserFingerprintConfig;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};

#[derive(Default)]
struct FakeProvider {
    provider_id: Option<BrowserProviderId>,
    profiles: Mutex<HashMap<String, WindowState>>,
    metadata: Mutex<HashMap<String, RemoteProfile>>,
    minimum_revision: AtomicU64,
    markers: Mutex<HashMap<String, String>>,
    creates: AtomicUsize,
    starts: AtomicUsize,
    updates: AtomicUsize,
    create_timeout: AtomicBool,
    create_rejected: AtomicBool,
    start_timeout: AtomicBool,
    start_rejected: AtomicBool,
    update_timeout: AtomicBool,
    update_confirmed: AtomicBool,
    marker_ambiguous: AtomicBool,
    offline: AtomicBool,
    probe_offline: AtomicBool,
    observation_pause: Mutex<Option<(Arc<std::sync::Barrier>, Arc<std::sync::Barrier>)>>,
}
impl FakeProvider {
    fn remote(&self, id: &str) -> RemoteProfile {
        if let Some(remote) = self.metadata.lock().unwrap().get(id).cloned() {
            return remote;
        }
        RemoteProfile {
            id: id.into(),
            name: "External".into(),
            kernel_version: None,
            created_at: Some(1),
            provider_config: json!({"identity":{"profileId":id,"createdAt":1}}),
        }
    }
}
impl BrowserProvider for FakeProvider {
    fn id(&self) -> BrowserProviderId {
        self.provider_id.unwrap_or(BrowserProviderId::AdsPower)
    }
    fn probe(&self, _: &BrowserConnection) -> BrowserResult<ProviderProbe> {
        if self.probe_offline.load(Ordering::SeqCst) {
            return Err(BrowserError::new("unavailable", "offline"));
        }
        Ok(ProviderProbe {
            connected: true,
            message: "ok".into(),
            scope_id: None,
            capabilities: self.capabilities(),
        })
    }
    fn list_profiles(&self, _: &BrowserConnection) -> BrowserResult<Vec<RemoteProfile>> {
        if self.offline.load(Ordering::SeqCst) {
            return Err(BrowserError::new("unavailable", "offline"));
        }
        Ok(self
            .profiles
            .lock()
            .unwrap()
            .keys()
            .map(|id| self.remote(id))
            .collect())
    }
    fn list_groups(&self, _: &BrowserConnection) -> BrowserResult<Vec<ProviderGroup>> {
        Ok(vec![])
    }
    fn create_profile(
        &self,
        _: &BrowserConnection,
        record: &WindowRecord,
        operation: &str,
    ) -> BrowserResult<CreatedProfile> {
        let count = self.creates.fetch_add(1, Ordering::SeqCst);
        if self.create_rejected.swap(false, Ordering::SeqCst) {
            return Err(BrowserError::new("permission_denied", "rejected"));
        }
        let managed = self.id().is_managed();
        let id = if managed {
            record.id.clone()
        } else {
            format!("vendor-{count}")
        };
        self.profiles
            .lock()
            .unwrap()
            .insert(id.clone(), WindowState::Stopped);
        self.markers
            .lock()
            .unwrap()
            .insert(operation.into(), id.clone());
        if self.create_timeout.swap(false, Ordering::SeqCst) {
            return Err(BrowserError::new("operation_uncertain", "response lost"));
        }
        Ok(CreatedProfile {
            profile_id: id.clone(),
            kernel_version: record.kernel_version.clone(),
            binary_path: managed.then(|| std::env::current_exe().unwrap()),
            provider_config: if managed {
                json!({})
            } else {
                self.remote(&id).provider_config
            },
        })
    }
    fn update_profile(
        &self,
        _: &BrowserConnection,
        _: &WindowRecord,
        _: &WindowRecord,
    ) -> BrowserResult<()> {
        self.updates.fetch_add(1, Ordering::SeqCst);
        self.update_confirmed.store(true, Ordering::SeqCst);
        if self.update_timeout.swap(false, Ordering::SeqCst) {
            return Err(uncertain());
        }
        Ok(())
    }
    fn prepare_update_evidence(
        &self,
        _: &WindowRecord,
        updated: &WindowRecord,
    ) -> BrowserResult<UpdateEvidence> {
        UpdateEvidence::from_fields(self.id(), &json!({"name":updated.name}))
    }
    fn reconcile_update(
        &self,
        _: &BrowserConnection,
        _: &WindowRecord,
        _: &WindowRecord,
        evidence: &UpdateEvidence,
    ) -> BrowserResult<bool> {
        evidence.validate(self.id())?;
        Ok(self.update_confirmed.load(Ordering::SeqCst))
    }
    fn delete_profile(&self, _: &BrowserConnection, record: &WindowRecord) -> BrowserResult<()> {
        self.profiles
            .lock()
            .unwrap()
            .remove(&record.binding.profile_id);
        Ok(())
    }
    fn start_profile(
        &self,
        _: &BrowserConnection,
        record: &WindowRecord,
        _: &ResolvedProxy,
    ) -> BrowserResult<()> {
        self.starts.fetch_add(1, Ordering::SeqCst);
        if self.start_rejected.swap(false, Ordering::SeqCst) {
            return Err(BrowserError::new("invalid_config", "rejected"));
        }
        self.profiles
            .lock()
            .unwrap()
            .insert(record.binding.profile_id.clone(), WindowState::Running);
        if self.start_timeout.swap(false, Ordering::SeqCst) {
            return Err(BrowserError::new("operation_uncertain", "response lost"));
        }
        Ok(())
    }
    fn stop_profile(&self, _: &BrowserConnection, record: &WindowRecord) -> BrowserResult<()> {
        self.profiles
            .lock()
            .unwrap()
            .insert(record.binding.profile_id.clone(), WindowState::Stopped);
        Ok(())
    }
    fn observe_profiles(
        &self,
        connection: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<ObservedProfiles> {
        if self.offline.load(Ordering::SeqCst) {
            return Err(BrowserError::new("unavailable", "offline"));
        }
        let observed: HashMap<_, _> = {
            let profiles = self.profiles.lock().unwrap();
            records
                .iter()
                .map(|r| {
                    (
                        r.binding.profile_id.clone(),
                        if connection.revision < self.minimum_revision.load(Ordering::SeqCst) {
                            WindowState::Stopped
                        } else {
                            profiles
                                .get(&r.binding.profile_id)
                                .copied()
                                .unwrap_or(WindowState::Missing)
                        },
                    )
                })
                .collect()
        };
        let profiles = observed
            .iter()
            .filter(|(_, state)| **state != WindowState::Missing)
            .map(|(id, _)| self.remote(id))
            .collect();
        let pause = self.observation_pause.lock().unwrap().take();
        if let Some((captured, resume)) = pause {
            captured.wait();
            resume.wait();
        }
        Ok(ObservedProfiles {
            states: observed,
            profiles,
        })
    }
    fn reconcile_create(
        &self,
        _: &BrowserConnection,
        operation: &str,
    ) -> BrowserResult<Option<RemoteProfile>> {
        if self.marker_ambiguous.load(Ordering::SeqCst) {
            return Err(uncertain());
        }
        Ok(self
            .markers
            .lock()
            .unwrap()
            .get(operation)
            .map(|id| self.remote(id)))
    }
}
fn fixture() -> (tempfile::TempDir, WindowService, Arc<FakeProvider>, String) {
    let root = tempfile::tempdir().unwrap();
    let license = LicenseStore::new(root.path().join("raccoon.sqlite")).unwrap();
    let mut service = WindowService::with_runtime(
        root.path().join("profiles"),
        None,
        license,
        RuntimePaths::development(),
    )
    .unwrap();
    service.connections.set_managed_cloakbrowser(true).unwrap();
    let provider = Arc::new(FakeProvider::default());
    service.registry.register(provider.clone());
    let connection = service
        .connections
        .save(ConnectionInput {
            id: None,
            provider_id: BrowserProviderId::AdsPower,
            name: "Ads".into(),
            endpoint: "http://127.0.0.1:50325".into(),
            api_key: None,
            default_group_id: None,
            scope_label: "Test account".into(),
        })
        .unwrap();
    service
        .connections
        .confirm(&connection.id, "Test account", None, connection.revision)
        .unwrap();
    (root, service, provider, connection.id)
}
fn input(connection: &str) -> CreateWindowInput {
    CreateWindowInput {
        operation_id: uuid::Uuid::new_v4().to_string(),
        connection_id: connection.into(),
        temporary: false,
        name: "External".into(),
        color: None,
        pinned: None,
        tag_ids: None,
        extension_ids: None,
        proxy_mode: ProxyMode::Direct,
        proxy: None,
        proxy_id: None,
        proxy_plugin: None,
        proxy_endpoint: None,
        settings: WindowSettings::default(),
        group_id: None,
        kernel_version: None,
    }
}

#[test]
fn stopped_bitbrowser_probe_is_a_guided_disconnected_state() {
    let root = tempfile::tempdir().unwrap();
    let license = LicenseStore::new(root.path().join("raccoon.sqlite")).unwrap();
    let mut service = WindowService::with_runtime(
        root.path().join("profiles"),
        None,
        license,
        RuntimePaths::development(),
    )
    .unwrap();
    let provider = Arc::new(FakeProvider {
        provider_id: Some(BrowserProviderId::BitBrowser),
        probe_offline: AtomicBool::new(true),
        ..Default::default()
    });
    service.registry.register(provider);
    let probe = service.probe_connection(BITBROWSER_CONNECTION_ID).unwrap();
    assert!(!probe.connected);
    assert!(probe.capabilities.create);
    assert!(probe.capabilities.kernel_selection);
}

#[test]
fn bitbrowser_create_accepts_kernel_and_fingerprint_without_a_seed() {
    let root = tempfile::tempdir().unwrap();
    let license = LicenseStore::new(root.path().join("raccoon.sqlite")).unwrap();
    let mut service = WindowService::with_runtime(
        root.path().join("profiles"),
        None,
        license,
        RuntimePaths::development(),
    )
    .unwrap();
    let provider = Arc::new(FakeProvider {
        provider_id: Some(BrowserProviderId::BitBrowser),
        ..Default::default()
    });
    service.registry.register(provider);
    let mut create = input(BITBROWSER_CONNECTION_ID);
    create.kernel_version = Some("130".into());
    create.settings.bitbrowser = Some(BitBrowserFingerprintConfig {
        ostype: Some("PC".into()),
        ..Default::default()
    });
    let record = service.create(create).unwrap();
    assert_eq!(record.kernel_version.as_deref(), Some("130"));
    assert!(record.settings.fingerprint_seed.is_none());
}

#[test]
fn internal_automation_lifecycle_preserves_shared_lease_and_connection_scope() {
    let (_root, service, provider, connection) = fixture();
    let record = service.create(input(&connection)).unwrap();
    let owner = "automation:test:worker:1";
    service.acquire_agent_window(&record.id, owner).unwrap();
    assert_eq!(
        service
            .stop_automation_window("other-connection", &record.id, owner)
            .unwrap_err()
            .code,
        "scope_mismatch"
    );
    assert_eq!(
        service
            .stop_automation_window(&connection, &record.id, "other-owner")
            .unwrap_err()
            .code,
        "permission_denied"
    );
    service.start_agent_window(&record.id, owner, true).unwrap();
    assert_eq!(provider.starts.load(Ordering::SeqCst), 1);
    assert_eq!(service.stop(&record.id).unwrap_err().code, "profile_busy");
    service
        .stop_automation_window(&connection, &record.id, owner)
        .unwrap();
    service
        .delete_automation_window(&connection, &record.id, owner, true)
        .unwrap();
    service.release_agent_window(&record.id, owner).unwrap();
    assert!(service.store.get(&record.id).is_err());
}

#[test]
fn agent_lease_blocks_manual_operations_and_requires_the_dedicated_start() {
    let (_root, service, provider, connection) = fixture();
    let record = service.create(input(&connection)).unwrap();
    service.acquire_agent_window(&record.id, "job-one").unwrap();
    service.acquire_agent_window(&record.id, "job-one").unwrap();
    assert_eq!(
        service
            .acquire_agent_window(&record.id, "job-two")
            .unwrap_err()
            .code,
        "profile_busy"
    );
    assert_eq!(
        service.start_window(&record.id).unwrap_err().code,
        "profile_busy"
    );
    assert_eq!(service.stop(&record.id).unwrap_err().code, "profile_busy");
    assert_eq!(
        service.update_note(&record.id, "edit").unwrap_err().code,
        "profile_busy"
    );
    assert_eq!(
        service.delete_window(&record.id, false).unwrap_err().code,
        "profile_busy"
    );
    assert!(
        service
            .lock_transfer(std::slice::from_ref(&record.id))
            .is_err()
    );
    assert_eq!(
        service
            .start_agent_window(&record.id, "job-two", true)
            .unwrap_err()
            .code,
        "permission_denied"
    );
    service
        .start_agent_window(&record.id, "job-one", true)
        .unwrap();
    assert_eq!(provider.starts.load(Ordering::SeqCst), 1);
    assert_eq!(
        service
            .release_agent_window(&record.id, "job-two")
            .unwrap_err()
            .code,
        "permission_denied"
    );
    service.release_agent_window(&record.id, "job-one").unwrap();
    service.stop(&record.id).unwrap();
}

#[test]
fn agent_snapshot_has_only_allowlisted_identity_fields_and_actual_state() {
    let (_root, service, _provider, connection) = fixture();
    let record = service.create(input(&connection)).unwrap();
    let snapshot = service.agent_window_snapshot(&record.id).unwrap();
    let mut keys = snapshot
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect::<Vec<_>>();
    keys.sort();
    assert_eq!(
        keys,
        vec![
            "connectionId",
            "id",
            "name",
            "profileId",
            "providerId",
            "state"
        ]
    );
    assert_eq!(snapshot["state"], "stopped");
    assert_eq!(snapshot["profileId"], record.provider_profile_id);
    assert_eq!(
        service
            .agent_browser_execute(
                &record.id,
                json!({
                    "operation":"snapshot","origin":"https://www.vinted.fr","input":{}
                })
            )
            .unwrap_err()
            .code,
        "permission_denied"
    );
}

#[test]
fn acquiring_does_not_steal_an_existing_manual_or_transfer_operation() {
    let (_root, service, _provider, connection) = fixture();
    let record = service.create(input(&connection)).unwrap();
    let guard = service.hold(&record.id).unwrap();
    assert!(service.acquire_agent_window(&record.id, "job").is_err());
    assert!(service.restore_agent_window(&record.id, "job").is_err());
    drop(guard);
    let transfer = service
        .lock_transfer(std::slice::from_ref(&record.id))
        .unwrap();
    assert!(service.acquire_agent_window(&record.id, "job").is_err());
    assert!(service.restore_agent_window(&record.id, "job").is_err());
    drop(transfer);
    service.acquire_agent_window(&record.id, "job").unwrap();
    assert!(
        service
            .hold_connections(BrowserProviderId::AdsPower, false)
            .is_err()
    );
    service.release_agent_window(&record.id, "job").unwrap();
}

#[test]
fn restart_restores_agent_ownership_without_reconciling_unknown_provider_operations() {
    let (_root, service, provider, connection) = fixture();
    let record = service.create(input(&connection)).unwrap();
    let mut operation = service
        .operations
        .prepare(
            &uuid::Uuid::new_v4().to_string(),
            &record.id,
            &connection,
            "start",
            json!({"record": service.store.get(&record.id).unwrap()}),
        )
        .unwrap();
    service
        .operations
        .phase(&mut operation, "uncertain", Some("Result unknown".into()))
        .unwrap();
    service
        .observations
        .set(&record.id, WindowState::Unknown, true)
        .unwrap();
    let expected_operation = serde_json::to_value(&operation).unwrap();
    let expected_observation =
        serde_json::to_value(service.observations.get(&record.id).unwrap()).unwrap();
    let profiles = service.store.root().to_path_buf();
    let license = service.builtin.license_store.clone();
    drop(service);
    let mut service =
        WindowService::with_runtime(profiles, None, license, RuntimePaths::development()).unwrap();
    service.registry.register(provider.clone());
    provider.offline.store(true, Ordering::SeqCst);
    let owner = uuid::Uuid::new_v4().to_string();
    assert_eq!(
        service
            .acquire_agent_window(&record.id, &owner)
            .unwrap_err()
            .code,
        "operation_uncertain"
    );
    service.restore_agent_window(&record.id, &owner).unwrap();
    service.restore_agent_window(&record.id, &owner).unwrap();
    assert_eq!(
        service
            .restore_agent_window(&record.id, "other-owner")
            .unwrap_err()
            .code,
        "profile_busy"
    );
    assert_eq!(
        service.start_window(&record.id).unwrap_err().code,
        "profile_busy"
    );
    assert_eq!(service.stop(&record.id).unwrap_err().code, "profile_busy");
    assert_eq!(
        service.update_note(&record.id, "edit").unwrap_err().code,
        "profile_busy"
    );
    assert_eq!(
        service.delete_window(&record.id, false).unwrap_err().code,
        "profile_busy"
    );
    assert!(
        service
            .lock_transfer(std::slice::from_ref(&record.id))
            .is_err()
    );
    assert_eq!(
        serde_json::to_value(service.operations.get(&operation.id).unwrap().unwrap()).unwrap(),
        expected_operation
    );
    assert_eq!(
        serde_json::to_value(service.observations.get(&record.id).unwrap()).unwrap(),
        expected_observation
    );
    assert!(service.agent_actors.lock().unwrap().is_empty());
    assert_eq!(provider.starts.load(Ordering::SeqCst), 0);
    assert_eq!(provider.updates.load(Ordering::SeqCst), 0);
}

#[test]
fn quiescing_retains_the_agent_owner_until_an_explicit_release() {
    let (_root, service, _provider, connection) = fixture();
    let record = service.create(input(&connection)).unwrap();
    let owner = uuid::Uuid::new_v4().to_string();
    service.acquire_agent_window(&record.id, &owner).unwrap();
    assert_eq!(
        service
            .quiesce_agent_window(&record.id, "other-owner")
            .unwrap_err()
            .code,
        "permission_denied"
    );
    service.quiesce_agent_window(&record.id, &owner).unwrap();
    service.quiesce_agent_window(&record.id, &owner).unwrap();
    assert_eq!(
        service.start_window(&record.id).unwrap_err().code,
        "profile_busy"
    );
    assert_eq!(service.stop(&record.id).unwrap_err().code, "profile_busy");
    assert_eq!(
        service.update_note(&record.id, "edit").unwrap_err().code,
        "profile_busy"
    );
    assert_eq!(
        service.delete_window(&record.id, false).unwrap_err().code,
        "profile_busy"
    );
    assert!(
        service
            .lock_transfer(std::slice::from_ref(&record.id))
            .is_err()
    );
    assert_eq!(
        service
            .acquire_agent_window(&record.id, "other-owner")
            .unwrap_err()
            .code,
        "profile_busy"
    );
    service.acquire_agent_window(&record.id, &owner).unwrap();
    service.release_agent_window(&record.id, &owner).unwrap();
    service.update_note(&record.id, "editable").unwrap();
}

fn native_fixture() -> (
    tempfile::TempDir,
    WindowService,
    Arc<FakeProvider>,
    WindowRecord,
) {
    let (root, mut service, _, _) = fixture();
    let provider = Arc::new(FakeProvider {
        provider_id: Some(BrowserProviderId::CloakBrowser),
        ..Default::default()
    });
    service.registry.register(provider.clone());
    let id = uuid::Uuid::new_v4().to_string();
    let record = WindowRecord {
        schema_version: 2,
        protected: false,
        temporary: false,
        id: id.clone(),
        name: "Native".into(),
        color: None,
        pinned: false,
        tag_ids: None,
        extension_ids: None,
        binding: BrowserBinding {
            provider_id: BrowserProviderId::CloakBrowser,
            connection_id: BUILTIN_CONNECTION_ID.into(),
            profile_id: id.clone(),
        },
        binary_path: Some(root.path().join("chromium-155.0.8059.39.5-pro/browser")),
        kernel_version: Some("155.0.8059.39.5".into()),
        proxy: None,
        proxy_id: None,
        proxy_plugin: None,
        proxy_endpoint: None,
        proxy_mode: ProxyMode::Direct,
        settings: WindowSettings {
            fingerprint_seed: Some(12345),
            ..Default::default()
        },
        origin: WindowOrigin::Created,
        provider_config: json!({}),
        created_at: now_seconds(),
        last_opened_at: None,
        sort_order: service.sequence().unwrap(),
    };
    service.store.insert(&record, None).unwrap();
    provider
        .profiles
        .lock()
        .unwrap()
        .insert(id, WindowState::Stopped);
    (root, service, provider, record)
}

#[test]
fn disabling_managed_connection_requires_stopped_and_observable_windows() {
    let (_root, service, provider, record) = native_fixture();
    provider
        .profiles
        .lock()
        .unwrap()
        .insert(record.binding.profile_id.clone(), WindowState::Running);
    assert_eq!(
        service.set_managed_cloakbrowser(false).unwrap_err().code,
        "profile_busy"
    );
    assert!(
        service
            .connections
            .get(BUILTIN_CONNECTION_ID)
            .unwrap()
            .enabled
    );

    provider.offline.store(true, Ordering::SeqCst);
    assert_eq!(
        service.set_managed_cloakbrowser(false).unwrap_err().code,
        "unavailable"
    );
    assert!(
        service
            .connections
            .get(BUILTIN_CONNECTION_ID)
            .unwrap()
            .enabled
    );

    provider.offline.store(false, Ordering::SeqCst);
    provider
        .profiles
        .lock()
        .unwrap()
        .insert(record.binding.profile_id.clone(), WindowState::Stopped);
    let disabled = service.set_managed_cloakbrowser(false).unwrap();
    assert!(!disabled.connection.enabled);
    assert!(service.store.get(&record.id).is_ok());
}

#[test]
fn batch_group_moves_are_local_even_when_an_external_browser_is_running_or_offline() {
    let (_root, service, provider, connection) = fixture();
    let a = service.create(input(&connection)).unwrap();
    let b = service.create(input(&connection)).unwrap();
    provider
        .profiles
        .lock()
        .unwrap()
        .insert(a.provider_profile_id.clone(), WindowState::Running);
    provider.offline.store(true, Ordering::SeqCst);
    let groups = super::super::group_store::GroupStore::new(service.store.database_path()).unwrap();
    let group = groups
        .create(BrowserProviderId::AdsPower, "Moved", "")
        .unwrap();
    let before = service.store.get(&a.id).unwrap();
    let request = MoveWindowsGroupInput {
        connection_id: connection,
        ids: vec![a.id.clone(), b.id.clone()],
        group_id: Some(group.id.clone()),
    };
    let receipt = service.move_group(request.clone()).unwrap();
    assert_eq!(receipt.ids, request.ids);
    assert_eq!(receipt.connection_id, request.connection_id);
    assert_eq!(receipt.group_id, request.group_id);
    assert_eq!(
        groups.list(BrowserProviderId::AdsPower).unwrap()[0].window_count,
        2
    );
    assert_eq!(service.store.get(&a.id).unwrap(), before);
    assert_eq!(provider.updates.load(Ordering::SeqCst), 0);
    assert_eq!(provider.starts.load(Ordering::SeqCst), 0);
}

#[test]
fn create_update_and_move_reject_another_connection_folder_before_provider_writes() {
    let (_root, service, provider, connection) = fixture();
    let other = service
        .connections
        .save(ConnectionInput {
            id: None,
            provider_id: BrowserProviderId::AdsPower,
            name: "Other AdsPower".into(),
            endpoint: "http://127.0.0.1:50325".into(),
            api_key: None,
            default_group_id: None,
            scope_label: "Other account".into(),
        })
        .unwrap();
    let groups = super::super::group_store::GroupStore::new(service.store.database_path()).unwrap();
    let local = groups
        .create_for_connection(&connection, "Local", "")
        .unwrap();
    let foreign = groups
        .create_for_connection(&other.id, "Foreign", "")
        .unwrap();
    let mut request = input(&connection);
    request.group_id = Some(foreign.id.clone());
    assert_eq!(service.create(request).unwrap_err().code, "invalid_config");
    assert_eq!(provider.creates.load(Ordering::SeqCst), 0);
    assert!(
        service
            .operations
            .list(Some(&connection))
            .unwrap()
            .is_empty()
    );
    let mut request = input(&connection);
    request.group_id = Some(local.id.clone());
    let window = service.create(request).unwrap();
    let original = service.store.get(&window.id).unwrap();
    for name in [original.name.clone(), "Remote rename".into()] {
        let update = UpdateWindowInput {
            id: window.id.clone(),
            name,
            color: None,
            pinned: None,
            tag_ids: None,
            extension_ids: None,
            proxy: original.proxy.clone(),
            proxy_id: original.proxy_id.clone(),
            proxy_plugin: original.proxy_plugin.clone(),
            proxy_endpoint: original.proxy_endpoint,
            proxy_mode: original.proxy_mode,
            settings: original.settings.clone(),
            group_id: Some(foreign.id.clone()),
        };
        assert_eq!(service.update(update).unwrap_err().code, "invalid_config");
        assert_eq!(service.store.get(&window.id).unwrap(), original);
    }
    assert!(
        service
            .move_group(MoveWindowsGroupInput {
                connection_id: connection.clone(),
                ids: vec![window.id.clone()],
                group_id: Some(foreign.id),
            })
            .is_err()
    );
    assert_eq!(service.store.group_id(&window.id).unwrap(), Some(local.id));
    assert_eq!(provider.updates.load(Ordering::SeqCst), 0);
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
    assert!(
        service
            .operations
            .list(Some(&connection))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn batch_group_moves_reject_cross_connection_busy_and_pending_windows_before_writing() {
    let (_root, service, _provider, connection) = fixture();
    let a = service.create(input(&connection)).unwrap();
    let b = service.create(input(&connection)).unwrap();
    let groups = super::super::group_store::GroupStore::new(service.store.database_path()).unwrap();
    let group = groups
        .create(BrowserProviderId::AdsPower, "Target", "")
        .unwrap();
    let request = MoveWindowsGroupInput {
        connection_id: connection.clone(),
        ids: vec![a.id.clone(), b.id.clone()],
        group_id: Some(group.id.clone()),
    };
    {
        let _held = service.hold(&b.id).unwrap();
        assert_eq!(
            service.move_group(request.clone()).unwrap_err().code,
            "profile_busy"
        );
        assert_eq!(service.store.group_id(&a.id).unwrap(), None);
    }
    assert_eq!(
        service
            .move_group(MoveWindowsGroupInput {
                connection_id: BUILTIN_CONNECTION_ID.into(),
                ..request.clone()
            })
            .unwrap_err()
            .code,
        "scope_mismatch"
    );
    let operation = service
        .operations
        .prepare(
            &uuid::Uuid::new_v4().to_string(),
            &b.id,
            &connection,
            "update",
            json!({}),
        )
        .unwrap();
    assert_eq!(
        service.move_group(request.clone()).unwrap_err().code,
        "operation_uncertain"
    );
    assert_eq!(service.store.group_id(&a.id).unwrap(), None);
    assert_eq!(
        groups.list(BrowserProviderId::AdsPower).unwrap()[0].window_count,
        0
    );
    let mut operation = operation;
    service
        .operations
        .phase(&mut operation, "failed", None)
        .unwrap();
    service.move_group(request).unwrap();
    assert_eq!(
        groups.list(BrowserProviderId::AdsPower).unwrap()[0].window_count,
        2
    );
}

#[test]
fn external_creation_does_not_require_builtin_license_and_retries_use_one_vendor_profile() {
    let (_root, service, provider, connection) = fixture();
    provider.create_timeout.store(true, Ordering::SeqCst);
    let request = input(&connection);
    assert!(service.create(request.clone()).is_err());
    assert_eq!(
        service.operations.list(Some(&connection)).unwrap()[0].phase,
        "uncertain"
    );
    let window = service.create(request.clone()).unwrap();
    assert_eq!(window.provider_id, BrowserProviderId::AdsPower);
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
    assert_eq!(service.create(request).unwrap().id, window.id);
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
}

#[test]
fn created_window_cannot_be_retried_with_another_configuration() {
    let (_root, service, provider, connection) = fixture();
    let mut request = input(&connection);
    service.create(request.clone()).unwrap();
    request.name = "Changed".into();
    assert_eq!(
        service.create(request).unwrap_err().code,
        "operation_conflict"
    );
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
}

#[test]
fn direct_start_confirmation_is_limited_to_shardbrowser() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    service
        .start_window_with_password(&window.id, None, false)
        .unwrap();
    assert_eq!(provider.starts.load(Ordering::SeqCst), 1);
}

#[test]
fn uncertain_start_is_reconciled_without_starting_a_second_session() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    provider.start_timeout.store(true, Ordering::SeqCst);
    assert!(service.start_window(&window.id).is_err());
    assert!(service.start_window(&window.id).is_err());
    let op = service.operations.list(None).unwrap().remove(0);
    assert_eq!(
        service.reconcile(&op.id).unwrap().unwrap().state,
        WindowState::Running
    );
    assert_eq!(provider.starts.load(Ordering::SeqCst), 1);
    service.stop(&window.id).unwrap();
    assert_eq!(
        service.list(Some(&connection)).unwrap()[0].state,
        WindowState::Stopped
    );
}

#[test]
fn disconnect_marks_unknown_and_requires_scope_reconfirmation_without_removing_accounts() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    service.start_window(&window.id).unwrap();
    provider.offline.store(true, Ordering::SeqCst);
    assert_eq!(
        service.list(Some(&connection)).unwrap()[0].state,
        WindowState::Unknown
    );
    assert!(
        !service
            .connections
            .get(&connection)
            .unwrap()
            .scope_confirmed
    );
    assert!(service.store.get(&window.id).is_ok());
}

#[test]
fn removing_association_keeps_vendor_environment_running() {
    let (_root, service, provider, connection) = fixture();
    provider
        .profiles
        .lock()
        .unwrap()
        .insert("existing".into(), WindowState::Running);
    let windows = service.attach(&connection, &["existing".into()]).unwrap();
    service.delete_window(&windows[0].id, false).unwrap();
    assert_eq!(
        provider.profiles.lock().unwrap().get("existing"),
        Some(&WindowState::Running)
    );
    assert!(service.store.list().unwrap().is_empty());
}

#[test]
fn plugin_proxy_failure_blocks_before_a_browser_start_request() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    let mut record = service.store.get(&window.id).unwrap();
    record.proxy_mode = ProxyMode::Plugin;
    record.proxy_plugin = Some("studio.proxy-pool".into());
    service.store.save(&record, None).unwrap();
    assert!(service.start_window(&window.id).is_err());
    assert_eq!(provider.starts.load(Ordering::SeqCst), 0);
}

#[test]
fn stable_external_sessions_do_not_block_updating_nexus() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    service.start_window(&window.id).unwrap();
    let service = Arc::new(service);
    let guard = service.lock_app_install().unwrap();
    drop(guard);
    assert_eq!(
        provider
            .profiles
            .lock()
            .unwrap()
            .get(&window.provider_profile_id),
        Some(&WindowState::Running)
    );
}

#[test]
fn a_known_rejected_creation_retries_the_same_draft_and_uuid() {
    let (_root, service, provider, connection) = fixture();
    provider.create_rejected.store(true, Ordering::SeqCst);
    let request = input(&connection);
    assert_eq!(
        service.create(request.clone()).unwrap_err().code,
        "permission_denied"
    );
    let original = service
        .operations
        .get(&request.operation_id)
        .unwrap()
        .unwrap();
    assert_eq!(original.phase, "failed");
    let window = service.create(request.clone()).unwrap();
    assert_eq!(window.id, original.window_id);
    assert_eq!(
        service
            .operations
            .get(&request.operation_id)
            .unwrap()
            .unwrap()
            .request_hash,
        original.request_hash
    );
    assert_eq!(provider.creates.load(Ordering::SeqCst), 2);
    assert_eq!(provider.profiles.lock().unwrap().len(), 1);
}

#[test]
fn a_definitively_rejected_start_releases_the_slot_for_retry() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    provider.start_rejected.store(true, Ordering::SeqCst);
    assert_eq!(
        service.start_window(&window.id).unwrap_err().code,
        "invalid_config"
    );
    assert!(service.operations.list(None).unwrap().is_empty());
    assert!(service.state.lock().unwrap().scheduler.is_idle());
    assert_eq!(
        service.list(Some(&connection)).unwrap()[0].state,
        WindowState::Stopped
    );
    service.start_window(&window.id).unwrap();
    assert_eq!(provider.starts.load(Ordering::SeqCst), 2);
}

#[test]
fn automation_reconciles_its_lost_update_without_releasing_lease_or_repeating_write() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    let owner = "automation:reconcile:worker:1";
    service.acquire_agent_window(&window.id, owner).unwrap();
    provider.update_timeout.store(true, Ordering::SeqCst);
    assert!(
        service
            .update_automation_window(
                &connection,
                owner,
                UpdateWindowInput {
                    id: window.id.clone(),
                    name: "Confirmed update".into(),
                    color: None,
                    pinned: None,
                    tag_ids: None,
                    extension_ids: None,
                    proxy_mode: ProxyMode::Direct,
                    proxy: None,
                    proxy_id: None,
                    proxy_plugin: None,
                    proxy_endpoint: None,
                    settings: window.settings,
                    group_id: None,
                }
            )
            .is_err()
    );
    let operation = service
        .operations
        .list(Some(&connection))
        .unwrap()
        .remove(0);
    assert_eq!(
        service.reconcile(&operation.id).unwrap_err().code,
        "profile_busy"
    );
    assert_eq!(
        service
            .reconcile_automation_operation("other", &operation.id, owner)
            .unwrap_err()
            .code,
        "scope_mismatch"
    );
    let confirmed = service
        .reconcile_automation_operation(&connection, &operation.id, owner)
        .unwrap()
        .unwrap();
    assert_eq!(confirmed.name, "Confirmed update");
    assert_eq!(provider.updates.load(Ordering::SeqCst), 1);
    assert_eq!(service.stop(&window.id).unwrap_err().code, "profile_busy");
    service.release_agent_window(&window.id, owner).unwrap();
}

#[test]
fn update_response_loss_is_read_back_without_repeating_the_write() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    provider.update_timeout.store(true, Ordering::SeqCst);
    let mut settings = window.settings.clone();
    settings.start_url = "https://example.com".into();
    assert!(
        service
            .update(UpdateWindowInput {
                id: window.id.clone(),
                name: "Updated".into(),
                color: None,
                pinned: None,
                tag_ids: None,
                extension_ids: None,
                proxy_mode: ProxyMode::Direct,
                proxy: None,
                proxy_id: None,
                proxy_plugin: None,
                proxy_endpoint: None,
                settings,
                group_id: None,
            })
            .is_err()
    );
    let op = service.operations.list(None).unwrap().remove(0);
    assert_eq!(service.reconcile(&op.id).unwrap().unwrap().name, "Updated");
    assert_eq!(provider.updates.load(Ordering::SeqCst), 1);
    assert!(service.operations.list(None).unwrap().is_empty());
}

#[test]
fn a_confirmed_delete_finishes_locally_after_the_vendor_disconnects() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    let db = super::super::database::open_database(&service.store.database_path()).unwrap();
    db.execute_batch("CREATE TRIGGER prevent_delete BEFORE DELETE ON profile_records BEGIN SELECT RAISE(ABORT, 'fixture'); END;").unwrap();
    assert!(service.delete_window(&window.id, true).is_err());
    let op = service.operations.list(None).unwrap().remove(0);
    assert_eq!(op.phase, "confirmed");
    assert!(provider.profiles.lock().unwrap().is_empty());
    provider.offline.store(true, Ordering::SeqCst);
    let observed = service.connections.get(&connection).unwrap();
    service
        .connections
        .unconfirm(&connection, observed.revision)
        .unwrap();
    db.execute_batch("DROP TRIGGER prevent_delete;").unwrap();
    assert!(service.reconcile(&op.id).unwrap().is_none());
    assert!(service.store.list().unwrap().is_empty());
    assert!(service.operations.list(None).unwrap().is_empty());
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
}

#[test]
fn operation_reconciliation_uses_the_same_window_lock_as_mutations() {
    let (_root, service, provider, connection) = fixture();
    provider.create_timeout.store(true, Ordering::SeqCst);
    let request = input(&connection);
    assert!(service.create(request.clone()).is_err());
    let op = service
        .operations
        .get(&request.operation_id)
        .unwrap()
        .unwrap();
    let guard = service.hold(&op.window_id).unwrap();
    assert_eq!(service.reconcile(&op.id).unwrap_err().code, "profile_busy");
    drop(guard);
    service.reconcile(&op.id).unwrap();
}

#[test]
fn local_business_fields_can_be_saved_without_changing_a_running_vendor_profile() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    service.start_window(&window.id).unwrap();
    let mut settings = window.settings.clone();
    settings.note = "Business note".into();
    settings.platform = "Vinted".into();
    provider.offline.store(true, Ordering::SeqCst);
    service
        .update(UpdateWindowInput {
            id: window.id.clone(),
            name: window.name,
            color: None,
            pinned: None,
            tag_ids: None,
            extension_ids: None,
            proxy_mode: window.proxy_mode,
            proxy: window.proxy,
            proxy_id: window.proxy_id,
            proxy_plugin: window.proxy_plugin,
            proxy_endpoint: window.proxy_endpoint,
            settings,
            group_id: None,
        })
        .unwrap();
    assert_eq!(
        service.store.get(&window.id).unwrap().settings.note,
        "Business note"
    );
    assert_eq!(provider.updates.load(Ordering::SeqCst), 0);
}

#[test]
fn a_pending_operation_does_not_block_setting_up_another_browser_provider() {
    let (_root, service, provider, connection) = fixture();
    provider.create_timeout.store(true, Ordering::SeqCst);
    assert!(service.create(input(&connection)).is_err());
    assert!(
        service
            .hold_connections(BrowserProviderId::AdsPower, false)
            .is_err()
    );
    let other = service
        .hold_connections(BrowserProviderId::BitBrowser, false)
        .unwrap();
    drop(other);
}

#[test]
fn an_inactive_connection_can_be_verified_then_activated_without_enabling_early_mutations() {
    let (_root, service, provider, original_id) = fixture();
    let original = service.create(input(&original_id)).unwrap();
    let saved = service
        .connections
        .save(ConnectionInput {
            id: None,
            provider_id: BrowserProviderId::AdsPower,
            name: "Second connection".into(),
            endpoint: "http://127.0.0.1:50326".into(),
            api_key: None,
            default_group_id: None,
            scope_label: "Second account".into(),
        })
        .unwrap();
    assert!(!saved.enabled);
    assert!(service.probe_connection(&saved.id).unwrap().connected);
    assert!(service.connection_groups(&saved.id).unwrap().is_empty());
    assert!(
        service
            .confirm_connection(&saved.id, "Second account")
            .unwrap()
            .connection
            .scope_confirmed
    );
    assert_eq!(
        service.create(input(&saved.id)).unwrap_err().code,
        "unavailable"
    );
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
    assert!(
        service
            .activate_connection(&saved.id)
            .unwrap()
            .connection
            .enabled
    );
    service.create(input(&saved.id)).unwrap();
    service.connections.reset_confirmations().unwrap();
    assert!(!service.connections.get(&original_id).unwrap().enabled);
    assert!(service.probe_connection(&original_id).unwrap().connected);
    service
        .confirm_connection(&original_id, "Test account")
        .unwrap();
    service.activate_connection(&original_id).unwrap();
    assert_eq!(
        service
            .store
            .get(&original.id)
            .unwrap()
            .binding
            .connection_id,
        original_id
    );
    assert_eq!(provider.creates.load(Ordering::SeqCst), 2);
}

#[test]
fn reconciled_native_start_retains_occupancy_until_confirmed_stop() {
    let (_root, service, provider, record) = native_fixture();
    let db = super::super::database::open_database(&service.store.database_path()).unwrap();
    db.execute_batch("CREATE TRIGGER fail_start_journal BEFORE UPDATE ON browser_operations WHEN NEW.kind='start' AND NEW.phase='confirmed' BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    assert!(service.start_window(&record.id).is_err());
    let operation = service.operations.list(None).unwrap().remove(0);
    assert_eq!(operation.phase, "submitted");
    db.execute_batch("DROP TRIGGER fail_start_journal;")
        .unwrap();
    assert_eq!(
        service.reconcile(&operation.id).unwrap().unwrap().state,
        WindowState::Running
    );
    assert_eq!(
        service
            .state
            .lock()
            .unwrap()
            .scheduler
            .status(&record.id)
            .unwrap()
            .state,
        WindowState::Running
    );
    assert!(
        service
            .lock_transfer(std::slice::from_ref(&record.id))
            .is_err()
    );
    let service = Arc::new(service);
    assert!(service.lock_app_install().is_err());
    assert_eq!(provider.starts.load(Ordering::SeqCst), 1);
    service.stop(&record.id).unwrap();
    assert!(
        service
            .lock_transfer(std::slice::from_ref(&record.id))
            .is_ok()
    );
}

#[test]
fn a_stale_stopped_observation_cannot_clear_a_new_session_generation() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    let service = Arc::new(service);
    let captured = Arc::new(std::sync::Barrier::new(2));
    let resume = Arc::new(std::sync::Barrier::new(2));
    *provider.observation_pause.lock().unwrap() = Some((captured.clone(), resume.clone()));
    let reading = {
        let service = service.clone();
        let connection = connection.clone();
        std::thread::spawn(move || service.list(Some(&connection)).unwrap())
    };
    captured.wait();
    service.start_window(&window.id).unwrap();
    let generation = service
        .state
        .lock()
        .unwrap()
        .scheduler
        .status(&window.id)
        .unwrap()
        .snapshot
        .generation;
    resume.wait();
    let result = reading.join().unwrap();
    assert_eq!(result[0].state, WindowState::Running);
    let state = service.state.lock().unwrap();
    let active = state.scheduler.status(&window.id).unwrap();
    assert_eq!(active.snapshot.generation, generation);
    assert_eq!(active.state, WindowState::Running);
    drop(state);
    assert_eq!(
        service.observations.get(&window.id).unwrap().unwrap().state,
        WindowState::Running
    );
}

#[test]
fn connection_snapshots_are_reloaded_with_their_observation_tickets() {
    let (_root, mut service, native_provider, _native) = native_fixture();
    let provider = Arc::new(FakeProvider::default());
    service.registry.register(provider.clone());
    let connection = service
        .connections
        .list()
        .unwrap()
        .into_iter()
        .find(|connection| connection.provider_id == BrowserProviderId::AdsPower)
        .unwrap();
    let window = service.create(input(&connection.id)).unwrap();
    let service = Arc::new(service);
    let captured = Arc::new(std::sync::Barrier::new(2));
    let resume = Arc::new(std::sync::Barrier::new(2));
    *native_provider.observation_pause.lock().unwrap() = Some((captured.clone(), resume.clone()));
    let reading = {
        let service = service.clone();
        std::thread::spawn(move || service.list(None).unwrap())
    };
    captured.wait();
    let updated = {
        let _guard = service
            .hold_connections(BrowserProviderId::AdsPower, false)
            .unwrap();
        service
            .connections
            .save(ConnectionInput {
                id: Some(connection.id.clone()),
                provider_id: connection.provider_id,
                name: connection.name.clone(),
                endpoint: "http://127.0.0.1:50326".into(),
                api_key: Some("fixture-new-key".into()),
                default_group_id: None,
                scope_label: connection.scope_label.clone(),
            })
            .unwrap()
    };
    service
        .confirm_connection(&connection.id, &connection.scope_label)
        .unwrap();
    provider
        .minimum_revision
        .store(updated.revision, Ordering::SeqCst);
    service.start_window(&window.id).unwrap();
    resume.wait();
    let windows = reading.join().unwrap();
    assert_eq!(
        windows
            .iter()
            .find(|row| row.id == window.id)
            .unwrap()
            .state,
        WindowState::Running
    );
    assert_eq!(
        service
            .state
            .lock()
            .unwrap()
            .scheduler
            .status(&window.id)
            .unwrap()
            .state,
        WindowState::Running
    );
    assert_eq!(
        service.observations.get(&window.id).unwrap().unwrap().state,
        WindowState::Running
    );
}

#[test]
fn verified_remote_metadata_refresh_preserves_local_window_identity_and_relationships() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    let groups = super::super::group_store::GroupStore::new(service.store.database_path()).unwrap();
    let group = groups
        .create(BrowserProviderId::AdsPower, "Business group", "")
        .unwrap();
    let mut saved = service.store.get(&window.id).unwrap();
    saved.settings.note = "Local business note".into();
    saved.settings.platform = "Poshmark".into();
    saved.proxy_mode = ProxyMode::Plugin;
    saved.proxy_plugin = Some("studio.proxy-pool".into());
    saved.proxy_endpoint = Some(42);
    service.store.save(&saved, Some(&group.id)).unwrap();
    let mut remote = provider.remote(&window.provider_profile_id);
    remote.name = "Renamed in vendor app".into();
    remote.kernel_version = Some("observed-kernel-2".into());
    provider
        .metadata
        .lock()
        .unwrap()
        .insert(remote.id.clone(), remote);
    let refreshed = service.list(Some(&connection)).unwrap().remove(0);
    assert_eq!(refreshed.id, window.id);
    assert_eq!(refreshed.name, "Renamed in vendor app");
    assert_eq!(
        refreshed.kernel_version.as_deref(),
        Some("observed-kernel-2")
    );
    assert_eq!(refreshed.settings, saved.settings);
    assert_eq!(refreshed.proxy_mode, ProxyMode::Plugin);
    assert_eq!(refreshed.proxy_endpoint, Some(42));
    assert_eq!(refreshed.group_id.as_deref(), Some(group.id.as_str()));
    let repeated = service
        .attach(&connection, &[window.provider_profile_id])
        .unwrap()
        .remove(0);
    assert_eq!(repeated.id, window.id);
    assert_eq!(repeated.name, refreshed.name);
    assert_eq!(repeated.kernel_version, refreshed.kernel_version);
    let reopened = WindowStore::new(service.store.root().into());
    assert_eq!(reopened.get(&window.id).unwrap().name, refreshed.name);
    assert_eq!(
        reopened.get(&window.id).unwrap().sort_order,
        saved.sort_order
    );
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
}

#[test]
fn pending_edits_block_remote_metadata_replacement_and_repeated_attachment() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    let previous = service.store.get(&window.id).unwrap();
    let mut updated = previous.clone();
    updated.name = "Pending desired name".into();
    let evidence = provider
        .prepare_update_evidence(&previous, &updated)
        .unwrap();
    let mut operation = service
        .operations
        .prepare(
            &uuid::Uuid::new_v4().to_string(),
            &window.id,
            &connection,
            "update",
            json!({"previous":previous,"record":updated,"groupId":null,"updateEvidence":evidence}),
        )
        .unwrap();
    service
        .operations
        .phase(&mut operation, "submitted", None)
        .unwrap();
    let mut remote = provider.remote(&window.provider_profile_id);
    remote.name = "Changed elsewhere".into();
    provider
        .metadata
        .lock()
        .unwrap()
        .insert(remote.id.clone(), remote);
    assert_eq!(
        service.list(Some(&connection)).unwrap()[0].name,
        window.name
    );
    assert_eq!(
        service
            .attach(&connection, &[window.provider_profile_id])
            .unwrap_err()
            .code,
        "operation_uncertain"
    );
    assert_eq!(
        service
            .operations
            .get(&operation.id)
            .unwrap()
            .unwrap()
            .payload,
        operation.payload
    );
}

#[test]
fn install_reserves_its_interlock_before_reading_provider_state() {
    let (_root, service, provider, record) = native_fixture();
    let service = Arc::new(service);
    let captured = Arc::new(std::sync::Barrier::new(2));
    let resume = Arc::new(std::sync::Barrier::new(2));
    *provider.observation_pause.lock().unwrap() = Some((captured.clone(), resume.clone()));
    let installing = {
        let service = service.clone();
        std::thread::spawn(move || {
            let guard = service.lock_app_install().unwrap();
            drop(guard);
        })
    };
    captured.wait();
    assert_eq!(
        service.start_window(&record.id).unwrap_err().code,
        "profile_busy"
    );
    assert_eq!(provider.starts.load(Ordering::SeqCst), 0);
    resume.wait();
    installing.join().unwrap();
    assert!(!service.state.lock().unwrap().installing);
}

#[test]
fn transfer_checks_fresh_provider_state_and_excludes_new_starts_during_its_read() {
    let (_root, service, provider, record) = native_fixture();
    provider
        .profiles
        .lock()
        .unwrap()
        .insert(record.id.clone(), WindowState::Running);
    assert!(service.state.lock().unwrap().scheduler.is_idle());
    assert!(
        service
            .lock_transfer(std::slice::from_ref(&record.id))
            .is_err()
    );
    assert!(service.state.lock().unwrap().transfers.is_empty());
    provider
        .profiles
        .lock()
        .unwrap()
        .insert(record.id.clone(), WindowState::Stopped);
    let guard = service
        .lock_transfer(std::slice::from_ref(&record.id))
        .unwrap();
    assert_eq!(
        service.start_window(&record.id).unwrap_err().code,
        "profile_busy"
    );
    drop(guard);
    service.start_window(&record.id).unwrap();
}

#[test]
fn pending_create_binding_cannot_be_stolen_by_attach() {
    let (_root, service, provider, connection) = fixture();
    let db = super::super::database::open_database(&service.store.database_path()).unwrap();
    db.execute_batch("CREATE TRIGGER fail_insert BEFORE INSERT ON profile_records BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    let request = input(&connection);
    assert!(service.create(request.clone()).is_err());
    let operation = service
        .operations
        .get(&request.operation_id)
        .unwrap()
        .unwrap();
    assert_eq!(operation.phase, "confirmed");
    let remote = operation.payload["record"]["binding"]["profile_id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(
        service
            .attach(&connection, std::slice::from_ref(&remote))
            .unwrap_err()
            .code,
        "operation_uncertain"
    );
    db.execute_batch("DROP TRIGGER fail_insert;").unwrap();
    let restored = service.reconcile(&operation.id).unwrap().unwrap();
    assert_eq!(restored.id, operation.window_id);
    assert_eq!(
        service.attach(&connection, &[remote]).unwrap()[0].id,
        restored.id
    );
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
}

#[test]
fn committed_and_uncertain_create_retries_survive_deletion_of_the_original_group() {
    for timeout in [false, true] {
        let (_root, service, provider, connection) = fixture();
        let groups =
            super::super::group_store::GroupStore::new(service.store.database_path()).unwrap();
        let group = groups
            .create(BrowserProviderId::AdsPower, "Temporary", "")
            .unwrap();
        let mut request = input(&connection);
        request.group_id = Some(group.id.clone());
        provider.create_timeout.store(timeout, Ordering::SeqCst);
        let _ = service.create(request.clone());
        let operation = service
            .operations
            .get(&request.operation_id)
            .unwrap()
            .unwrap();
        groups
            .delete(BrowserProviderId::AdsPower, &group.id)
            .unwrap();
        let window = service.create(request).unwrap();
        assert_eq!(window.id, operation.window_id);
        assert_eq!(window.group_id, None);
        assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
    }
}

#[test]
fn uncertain_update_commits_after_folder_deletion_without_repeating_provider_write() {
    let (_root, service, provider, connection) = fixture();
    let groups = super::super::group_store::GroupStore::new(service.store.database_path()).unwrap();
    let folder = groups
        .create_for_connection(&connection, "Temporary", "")
        .unwrap();
    let window = service.create(input(&connection)).unwrap();
    let original = service.store.get(&window.id).unwrap();
    provider.update_timeout.store(true, Ordering::SeqCst);
    assert_eq!(
        service
            .update(UpdateWindowInput {
                id: window.id.clone(),
                name: "Updated".into(),
                color: None,
                pinned: None,
                tag_ids: None,
                extension_ids: None,
                proxy: original.proxy,
                proxy_id: original.proxy_id,
                proxy_plugin: original.proxy_plugin,
                proxy_endpoint: original.proxy_endpoint,
                proxy_mode: original.proxy_mode,
                settings: original.settings,
                group_id: Some(folder.id.clone()),
            })
            .unwrap_err()
            .code,
        "operation_uncertain"
    );
    let operation = service
        .operations
        .list(Some(&connection))
        .unwrap()
        .remove(0);
    groups
        .delete_for_connection(&connection, &folder.id)
        .unwrap();
    let recovered = service.reconcile(&operation.id).unwrap().unwrap();
    assert_eq!(recovered.id, window.id);
    assert_eq!(recovered.name, "Updated");
    assert_eq!(recovered.group_id, None);
    assert_eq!(provider.updates.load(Ordering::SeqCst), 1);
    assert!(
        service
            .operations
            .list(Some(&connection))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn submitted_update_recovery_never_resolves_the_mutable_proxy_source_again() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    let previous = service.store.get(&window.id).unwrap();
    let mut updated = previous.clone();
    updated.name = "Recovered".into();
    updated.proxy_mode = ProxyMode::Plugin;
    updated.proxy_plugin = Some("studio.proxy-pool".into());
    let evidence = UpdateEvidence::from_fields(
        BrowserProviderId::AdsPower,
        &json!({"proxy":"socks5://user:original@127.0.0.1:7890"}),
    )
    .unwrap();
    let mut operation = service
        .operations
        .prepare(
            &uuid::Uuid::new_v4().to_string(),
            &window.id,
            &connection,
            "update",
            json!({"previous":previous,"record":updated,"groupId":null,"updateEvidence":evidence}),
        )
        .unwrap();
    service
        .operations
        .phase(&mut operation, "submitted", None)
        .unwrap();
    provider.update_confirmed.store(true, Ordering::SeqCst);
    assert!(service.plugin_host.is_none());
    let recovered = service.reconcile(&operation.id).unwrap().unwrap();
    assert_eq!(recovered.proxy_mode, ProxyMode::Plugin);
    assert_eq!(recovered.proxy, None);
    assert!(
        !serde_json::to_string(&operation.payload)
            .unwrap()
            .contains("original@")
    );
    assert_eq!(provider.updates.load(Ordering::SeqCst), 0);
}

#[test]
fn renaming_a_window_does_not_require_resolving_its_unchanged_plugin_proxy() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    let mut record = service.store.get(&window.id).unwrap();
    record.proxy_mode = ProxyMode::Plugin;
    record.proxy_plugin = Some("studio.proxy-pool".into());
    record.proxy_endpoint = Some(42);
    service.store.save(&record, None).unwrap();
    assert!(service.plugin_host.is_none());
    service
        .update(UpdateWindowInput {
            id: record.id.clone(),
            name: "Rename without changing proxy".into(),
            color: None,
            pinned: None,
            tag_ids: None,
            extension_ids: None,
            proxy_mode: record.proxy_mode,
            proxy: record.proxy.clone(),
            proxy_id: record.proxy_id.clone(),
            proxy_plugin: record.proxy_plugin.clone(),
            proxy_endpoint: record.proxy_endpoint,
            settings: record.settings.clone(),
            group_id: None,
        })
        .unwrap();
    assert_eq!(
        service.store.get(&record.id).unwrap().name,
        "Rename without changing proxy"
    );
    assert_eq!(provider.updates.load(Ordering::SeqCst), 1);
}

#[test]
fn manual_association_resolves_an_ambiguous_create_using_its_reserved_uuid() {
    let (_root, service, provider, connection) = fixture();
    provider.create_timeout.store(true, Ordering::SeqCst);
    let request = input(&connection);
    assert!(service.create(request.clone()).is_err());
    let operation = service
        .operations
        .get(&request.operation_id)
        .unwrap()
        .unwrap();
    provider.marker_ambiguous.store(true, Ordering::SeqCst);
    assert!(service.reconcile(&operation.id).is_err());
    let recovered = service
        .resolve_operation(ResolveOperationInput::Associate {
            id: operation.id.clone(),
            provider_profile_id: "vendor-0".into(),
            confirmed: true,
        })
        .unwrap()
        .unwrap();
    assert_eq!(recovered.id, operation.window_id);
    assert_eq!(recovered.origin, WindowOrigin::Attached);
    assert_eq!(recovered.proxy_mode, ProxyMode::Provider);
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
    let completed = service.operations.get(&operation.id).unwrap().unwrap();
    assert_eq!(completed.phase, "committed");
    assert_eq!(completed.resolution.unwrap().action, "associate");
}

#[test]
fn explicit_abandonment_is_durable_and_never_replays_a_create() {
    let (_root, service, provider, connection) = fixture();
    provider.create_timeout.store(true, Ordering::SeqCst);
    let request = input(&connection);
    assert!(service.create(request.clone()).is_err());
    provider.markers.lock().unwrap().clear();
    assert!(service.reconcile(&request.operation_id).is_err());
    assert!(
        service
            .resolve_operation(ResolveOperationInput::Abandon {
                id: request.operation_id.clone(),
                confirmed: false,
            })
            .is_err()
    );
    assert!(
        service
            .operations
            .window_pending(
                &service
                    .operations
                    .get(&request.operation_id)
                    .unwrap()
                    .unwrap()
                    .window_id
            )
            .unwrap()
    );
    assert!(
        service
            .resolve_operation(ResolveOperationInput::Abandon {
                id: request.operation_id.clone(),
                confirmed: true,
            })
            .unwrap()
            .is_none()
    );
    assert!(service.operations.list(None).unwrap().is_empty());
    assert_eq!(
        service
            .operations
            .get(&request.operation_id)
            .unwrap()
            .unwrap()
            .phase,
        "cancelled"
    );
    assert_eq!(
        service.create(request).unwrap_err().code,
        "operation_cancelled"
    );
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
    assert_eq!(provider.profiles.lock().unwrap().len(), 1);
}

#[test]
fn offline_unconfirmed_create_can_be_ended_locally_before_connection_repair() {
    let (_root, service, provider, connection) = fixture();
    provider.create_timeout.store(true, Ordering::SeqCst);
    let request = input(&connection);
    assert!(service.create(request.clone()).is_err());
    let operation = service
        .operations
        .get(&request.operation_id)
        .unwrap()
        .unwrap();
    let observed = service.connections.get(&connection).unwrap();
    provider.offline.store(true, Ordering::SeqCst);
    service
        .connections
        .unconfirm(&connection, observed.revision)
        .unwrap();
    assert!(
        service
            .hold_connections(BrowserProviderId::AdsPower, false)
            .is_err()
    );
    assert!(
        service
            .resolve_operation(ResolveOperationInput::Abandon {
                id: operation.id.clone(),
                confirmed: true,
            })
            .unwrap()
            .is_none()
    );
    let completed = service.operations.get(&operation.id).unwrap().unwrap();
    assert_eq!(completed.phase, "cancelled");
    assert_eq!(completed.window_id, operation.window_id);
    assert_eq!(completed.request_hash, operation.request_hash);
    assert_eq!(completed.payload, operation.payload);
    let _guard = service
        .hold_connections(BrowserProviderId::AdsPower, false)
        .unwrap();
    let repaired = service
        .connections
        .save(ConnectionInput {
            id: Some(connection),
            provider_id: BrowserProviderId::AdsPower,
            name: observed.name,
            endpoint: "http://127.0.0.1:50326".into(),
            api_key: Some("fixture-repaired-key".into()),
            default_group_id: None,
            scope_label: observed.scope_label,
        })
        .unwrap();
    assert!(!repaired.scope_confirmed);
    assert_eq!(provider.creates.load(Ordering::SeqCst), 1);
    assert_eq!(provider.profiles.lock().unwrap().len(), 1);
}

#[test]
fn an_external_start_that_remains_stopped_can_be_explicitly_ended_without_replay() {
    let (_root, service, provider, connection) = fixture();
    let window = service.create(input(&connection)).unwrap();
    provider.start_timeout.store(true, Ordering::SeqCst);
    assert!(service.start_window(&window.id).is_err());
    let operation = service.operations.list(None).unwrap().remove(0);
    provider
        .profiles
        .lock()
        .unwrap()
        .insert(window.provider_profile_id.clone(), WindowState::Stopped);
    assert!(service.reconcile(&operation.id).is_err());
    let ended = service
        .resolve_operation(ResolveOperationInput::Abandon {
            id: operation.id.clone(),
            confirmed: true,
        })
        .unwrap()
        .unwrap();
    assert_eq!(ended.state, WindowState::Stopped);
    assert_eq!(provider.starts.load(Ordering::SeqCst), 1);
    assert!(service.state.lock().unwrap().scheduler.is_idle());
    assert!(service.operations.list(None).unwrap().is_empty());
    service.start_window(&window.id).unwrap();
    assert_eq!(provider.starts.load(Ordering::SeqCst), 2);
}

#[test]
fn generated_fingerprint_seeds_stay_in_the_documented_five_digit_range() {
    for _ in 0..1_000 {
        assert!((10_000..=99_999).contains(&random_fingerprint_seed()));
    }
    assert!(!valid_cloak_seed(9_999));
    assert!(valid_cloak_seed(10_000));
    assert!(valid_cloak_seed(99_999));
    assert!(!valid_cloak_seed(100_000));
}

#[test]
fn first_class_metadata_tags_and_pins_work_across_providers_without_fake_shardbrowser_json() {
    use super::super::workbench_tags::{Tag, TagLibrary};
    use std::collections::BTreeMap;

    let (_root, service, provider, connection) = fixture();
    let tags = TagLibrary::new(service.store.database_path());
    tags.save(
        &connection,
        Tag {
            id: "tag-vip".into(),
            name: "VIP".into(),
            color: "blue".into(),
        },
        None,
    )
    .unwrap();
    tags.save(
        &connection,
        Tag {
            id: "tag-eu".into(),
            name: "EU".into(),
            color: "green".into(),
        },
        None,
    )
    .unwrap();

    // Even if a legacy caller passed a fake ShardBrowser metadata carrier on AdsPower,
    // create strips settings.shardbrowser and promotes color/pinned/tag_ids cleanly.
    let mut create_req = input(&connection);
    create_req.color = Some(" #FFAA00 ".into());
    create_req.pinned = Some(true);
    create_req.tag_ids = Some(vec!["tag-vip".into(), "tag-vip".into()]);
    create_req.settings.shardbrowser = Some(json!({
        "navigator": { "platform": "MacIntel" },
        "_meta": { "color": "#112233", "pinned": false }
    }));
    let created = service.create(create_req).unwrap();
    assert_eq!(created.color.as_deref(), Some("#ffaa00"));
    assert!(created.pinned);
    assert_eq!(created.tag_ids, vec!["tag-vip".to_string()]);
    let stored = service.store.get(&created.id).unwrap();
    assert!(stored.settings.shardbrowser.is_none());
    assert_eq!(stored.color.as_deref(), Some("#ffaa00"));
    assert!(stored.pinned);
    assert_eq!(stored.tag_ids, Some(vec!["tag-vip".to_string()]));

    // TagLibrary::assign and WindowService::set_pin work on non-ShardBrowser providers.
    tags.assign(
        &connection,
        BTreeMap::from([(created.id.clone(), vec!["tag-eu".into(), "tag-vip".into()])]),
    )
    .unwrap();
    assert!(!service.set_pin(&connection, &created.id, false).unwrap());
    let listed = service.list(Some(&connection)).unwrap();
    assert_eq!(listed[0].color.as_deref(), Some("#ffaa00"));
    assert!(!listed[0].pinned);
    assert_eq!(
        listed[0].tag_ids,
        vec!["tag-eu".to_string(), "tag-vip".to_string()]
    );

    // Deleting a tag removes it from record.tag_ids and BrowserWindow.tag_ids.
    tags.delete(&connection, "tag-eu").unwrap();
    let after_delete = service.get_summary(&connection, &created.id).unwrap();
    assert_eq!(after_delete.tag_ids, vec!["tag-vip".to_string()]);

    // Updating metadata alone does not trigger a remote vendor update.
    let remote_updates_before = provider.updates.load(Ordering::SeqCst);
    service
        .update(UpdateWindowInput {
            id: created.id.clone(),
            name: created.name,
            color: Some(String::new()),
            pinned: Some(true),
            tag_ids: Some(Vec::new()),
            extension_ids: None,
            proxy_mode: created.proxy_mode,
            proxy: created.proxy,
            proxy_id: created.proxy_id,
            proxy_plugin: created.proxy_plugin,
            proxy_endpoint: created.proxy_endpoint,
            settings: stored.settings,
            group_id: None,
        })
        .unwrap();
    assert_eq!(
        provider.updates.load(Ordering::SeqCst),
        remote_updates_before
    );
    let cleared = service.get_summary(&connection, &created.id).unwrap();
    assert_eq!(cleared.color, None);
    assert!(cleared.pinned);
    assert!(cleared.tag_ids.is_empty());
}

#[test]
fn running_shardbrowser_profile_allows_update_while_external_running_stays_blocked() {
    let (root, mut service, external_provider, external_conn) = fixture();
    let shard_provider = Arc::new(FakeProvider {
        provider_id: Some(BrowserProviderId::ShardBrowser),
        ..Default::default()
    });
    service.registry.register(shard_provider.clone());
    service.set_managed_shardbrowser(true).unwrap();

    let id = uuid::Uuid::new_v4().to_string();
    let binary = root
        .path()
        .join("shardbrowser-kernels/141.0.7390.55/ShardBrowser");
    let shard_dir = service.store.root().join("shardbrowser").join(&id);
    std::fs::create_dir_all(&shard_dir).unwrap();
    std::fs::write(shard_dir.join("create.json"), b"{}").unwrap();
    let record = WindowRecord {
        schema_version: 2,
        protected: false,
        temporary: false,
        id: id.clone(),
        name: "Running Shard".into(),
        color: Some("#225588".into()),
        pinned: false,
        tag_ids: None,
        extension_ids: None,
        binding: BrowserBinding {
            provider_id: BrowserProviderId::ShardBrowser,
            connection_id: SHARDBROWSER_CONNECTION_ID.into(),
            profile_id: id.clone(),
        },
        binary_path: Some(binary),
        kernel_version: Some("141.0.7390.55".into()),
        proxy: None,
        proxy_id: None,
        proxy_plugin: None,
        proxy_endpoint: None,
        proxy_mode: ProxyMode::Direct,
        settings: WindowSettings {
            fingerprint_seed: Some(777),
            shardbrowser: Some(json!({
                "navigator": { "platform": "MacIntel" },
                "_meta": { "color": "#225588", "pinned": false }
            })),
            ..WindowSettings::default()
        },
        origin: WindowOrigin::Created,
        provider_config: json!({ "managed": true }),
        created_at: now_seconds(),
        last_opened_at: None,
        sort_order: service.sequence().unwrap(),
    };
    service.store.insert(&record, None).unwrap();
    shard_provider
        .profiles
        .lock()
        .unwrap()
        .insert(id.clone(), WindowState::Stopped);

    service.start_window(&id).unwrap();
    assert_eq!(
        service
            .get_summary(SHARDBROWSER_CONNECTION_ID, &id)
            .unwrap()
            .state,
        WindowState::Running
    );

    let mut edited_settings = record.settings.clone();
    edited_settings.note = "Updated while live".into();
    edited_settings.start_url = "https://example.org/".into();
    service
        .update(UpdateWindowInput {
            id: id.clone(),
            name: "Running Shard Edited".into(),
            color: Some("#44aa66".into()),
            pinned: Some(true),
            tag_ids: None,
            extension_ids: None,
            proxy_mode: ProxyMode::Manual,
            proxy: Some("http://127.0.0.1:8080".into()),
            proxy_id: None,
            proxy_plugin: None,
            proxy_endpoint: None,
            settings: edited_settings,
            group_id: None,
        })
        .unwrap();

    let updated = service
        .get_summary(SHARDBROWSER_CONNECTION_ID, &id)
        .unwrap();
    assert_eq!(updated.state, WindowState::Running);
    assert_eq!(updated.name, "Running Shard Edited");
    assert_eq!(updated.settings.note, "Updated while live");
    assert_eq!(updated.proxy_mode, ProxyMode::Manual);
    service.stop(&id).unwrap();

    // External provider profile still requires stopped state before update.
    let external = service.create(input(&external_conn)).unwrap();
    service.start_window(&external.id).unwrap();
    assert_eq!(external_provider.starts.load(Ordering::SeqCst), 1);
    let err = service
        .update(UpdateWindowInput {
            id: external.id.clone(),
            name: "External Running Rename".into(),
            color: None,
            pinned: None,
            tag_ids: None,
            extension_ids: None,
            proxy_mode: external.proxy_mode,
            proxy: external.proxy,
            proxy_id: external.proxy_id,
            proxy_plugin: external.proxy_plugin,
            proxy_endpoint: external.proxy_endpoint,
            settings: external.settings,
            group_id: None,
        })
        .unwrap_err();
    assert_eq!(err.code, "profile_busy");
    service.stop(&external.id).unwrap();
}

#[test]
fn locked_protected_shardbrowser_profile_allows_pinning_and_protects_plugin_proxy_refs() {
    use super::super::plugin_service::{CallInput, guard_proxy_pool_delete};

    let (root, mut service, _, external_conn) = fixture();
    let shard_provider = Arc::new(FakeProvider {
        provider_id: Some(BrowserProviderId::ShardBrowser),
        ..Default::default()
    });
    service.registry.register(shard_provider.clone());
    service.set_managed_shardbrowser(true).unwrap();

    let id = uuid::Uuid::new_v4().to_string();
    let binary = root
        .path()
        .join("shardbrowser-kernels/141.0.7390.55/ShardBrowser");
    let shard_dir = service.store.root().join("shardbrowser").join(&id);
    std::fs::create_dir_all(&shard_dir).unwrap();
    std::fs::write(shard_dir.join("create.json"), b"{}").unwrap();
    let record = WindowRecord {
        schema_version: 2,
        protected: false,
        temporary: false,
        id: id.clone(),
        name: "Vaulted Shop".into(),
        color: Some("#336699".into()),
        pinned: false,
        tag_ids: None,
        extension_ids: None,
        binding: BrowserBinding {
            provider_id: BrowserProviderId::ShardBrowser,
            connection_id: SHARDBROWSER_CONNECTION_ID.into(),
            profile_id: id.clone(),
        },
        binary_path: Some(binary),
        kernel_version: Some("141.0.7390.55".into()),
        proxy: None,
        proxy_id: None,
        proxy_plugin: Some("studio.proxy-pool".into()),
        proxy_endpoint: Some(77),
        proxy_mode: ProxyMode::Plugin,
        settings: WindowSettings {
            fingerprint_seed: Some(12345),
            shardbrowser: Some(json!({
                "navigator": { "platform": "MacIntel" },
                "_meta": { "color": "#336699", "pinned": false }
            })),
            ..WindowSettings::default()
        },
        origin: WindowOrigin::Created,
        provider_config: json!({ "managed": true }),
        created_at: now_seconds(),
        last_opened_at: None,
        sort_order: service.sequence().unwrap(),
    };
    service.store.insert(&record, None).unwrap();
    shard_provider
        .profiles
        .lock()
        .unwrap()
        .insert(id.clone(), WindowState::Stopped);

    let sealed_summary = service
        .protect_profile(&id, "correct-horse-battery")
        .unwrap();
    assert!(sealed_summary.protected);
    assert_eq!(sealed_summary.color.as_deref(), Some("#336699"));
    assert!(!sealed_summary.pinned);
    let stub = service.store.get(&id).unwrap();
    assert!(stub.settings.shardbrowser.is_none());

    // Pinning while locked succeeds without password and persists across unlock.
    assert!(
        service
            .set_pin(SHARDBROWSER_CONNECTION_ID, &id, true)
            .unwrap()
    );
    assert!(
        service
            .get_summary(SHARDBROWSER_CONNECTION_ID, &id)
            .unwrap()
            .pinned
    );

    // Sealed profile's plugin proxy endpoint is still protected via profile_secret_refs!
    let sealed_usages = service
        .plugin_proxy_usage("studio.proxy-pool", Some(&[77]))
        .unwrap();
    assert_eq!(sealed_usages.len(), 1);
    assert_eq!(sealed_usages[0].id, id);
    assert_eq!(sealed_usages[0].endpoint, Some(77));
    assert!(!sealed_usages[0].follows_default);

    let err = guard_proxy_pool_delete(
        &service,
        None,
        &CallInput {
            id: "studio.proxy-pool".into(),
            capability: "proxy.provider".into(),
            method: "proxy.delete".into(),
            payload: json!({ "ids": [77, 99] }),
            deadline_ms: None,
            expected_identity: None,
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "PROXY_IN_USE");
    assert!(err.message.contains("Vaulted Shop"));

    // Unreferenced endpoints are allowed to be deleted.
    assert!(
        guard_proxy_pool_delete(
            &service,
            None,
            &CallInput {
                id: "studio.proxy-pool".into(),
                capability: "proxy.provider".into(),
                method: "proxy.delete".into(),
                payload: json!({ "ids": [99] }),
                deadline_ms: None,
                expected_identity: None,
            },
        )
        .is_ok()
    );

    // Pending non-terminal browser_operations also protect plugin proxy endpoints.
    let pending_record = WindowRecord {
        id: uuid::Uuid::new_v4().to_string(),
        name: "Pending AdsPower".into(),
        binding: BrowserBinding {
            provider_id: BrowserProviderId::AdsPower,
            connection_id: external_conn.clone(),
            profile_id: String::new(),
        },
        binary_path: None,
        kernel_version: None,
        proxy_endpoint: Some(88),
        settings: WindowSettings::default(),
        ..record.clone()
    };
    service
        .operations
        .prepare(
            &uuid::Uuid::new_v4().to_string(),
            &pending_record.id,
            &external_conn,
            "create",
            json!({ "record": pending_record }),
        )
        .unwrap();
    let pending_err = guard_proxy_pool_delete(
        &service,
        None,
        &CallInput {
            id: "studio.proxy-pool".into(),
            capability: "proxy.provider".into(),
            method: "proxy.remove".into(),
            payload: json!({ "id": "88" }),
            deadline_ms: None,
            expected_identity: None,
        },
    )
    .unwrap_err();
    assert_eq!(pending_err.code, "PROXY_IN_USE");
    assert!(pending_err.message.contains("Pending AdsPower"));

    // Unlocking preserves the pin change made while locked.
    let unlocked = service
        .unlock_profile_view(&id, "correct-horse-battery")
        .unwrap();
    assert!(unlocked.pinned);
}

#[test]
fn workspace_poll_and_batched_list_preserve_scope_groups_tags_and_activity() {
    use super::super::workbench_tags::{Tag, TagLibrary};
    use std::collections::BTreeMap;

    let (_root, service, provider, connection) = fixture();
    let db = super::super::database::open_database(&service.store.database_path()).unwrap();
    let journal_mode: String = db
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .unwrap();
    assert_eq!(journal_mode.to_ascii_lowercase(), "wal");
    drop(db);

    let groups = super::super::group_store::GroupStore::new(service.store.database_path()).unwrap();
    let folder = groups
        .create_for_connection(&connection, "Ops Folder", "")
        .unwrap();

    let tags = TagLibrary::new(service.store.database_path());
    tags.save(
        &connection,
        Tag {
            id: "tag-alpha".into(),
            name: "Alpha".into(),
            color: "blue".into(),
        },
        None,
    )
    .unwrap();
    tags.save(
        &connection,
        Tag {
            id: "tag-beta".into(),
            name: "Beta".into(),
            color: "green".into(),
        },
        None,
    )
    .unwrap();

    let mut req = input(&connection);
    req.name = "Scoped Profile".into();
    req.group_id = Some(folder.id.clone());
    req.tag_ids = Some(vec!["tag-beta".into(), "tag-alpha".into()]);
    let created = service.create(req).unwrap();
    assert_eq!(created.group_id.as_deref(), Some(folder.id.as_str()));
    assert_eq!(
        created.tag_ids,
        vec!["tag-beta".to_string(), "tag-alpha".to_string()]
    );
    assert_eq!(created.activity.launches, 0);
    assert_eq!(created.activity.total_runtime_ms, 0);

    // Create a profile on another connection (CloakBrowser) to verify workspace isolation.
    let native_id = uuid::Uuid::new_v4().to_string();
    let native_record = WindowRecord {
        schema_version: 2,
        protected: false,
        temporary: false,
        id: native_id.clone(),
        name: "Other Workspace Profile".into(),
        color: None,
        pinned: false,
        tag_ids: None,
        extension_ids: None,
        binding: BrowserBinding {
            provider_id: BrowserProviderId::CloakBrowser,
            connection_id: BUILTIN_CONNECTION_ID.into(),
            profile_id: native_id.clone(),
        },
        binary_path: Some(
            service
                .store
                .root()
                .join("chromium-155.0.8059.39.5-pro/browser"),
        ),
        kernel_version: Some("155.0.8059.39.5".into()),
        proxy: None,
        proxy_id: None,
        proxy_plugin: None,
        proxy_endpoint: None,
        proxy_mode: ProxyMode::Direct,
        settings: WindowSettings {
            fingerprint_seed: Some(12345),
            ..Default::default()
        },
        origin: WindowOrigin::Created,
        provider_config: json!({}),
        created_at: now_seconds(),
        last_opened_at: None,
        sort_order: service.sequence().unwrap(),
    };
    service.store.insert(&native_record, None).unwrap();

    // Start -> list -> stop -> list verifies batched activity launches & steady-state preservation.
    service.start_window(&created.id).unwrap();
    let running_list = service.list(Some(&connection)).unwrap();
    assert_eq!(running_list.len(), 1);
    assert_eq!(running_list[0].id, created.id);
    assert_eq!(running_list[0].state, WindowState::Running);
    assert_eq!(
        running_list[0].group_id.as_deref(),
        Some(folder.id.as_str())
    );
    assert_eq!(
        running_list[0].tag_ids,
        vec!["tag-beta".to_string(), "tag-alpha".to_string()]
    );
    assert_eq!(running_list[0].activity.launches, 1);

    // Steady-state poll while running should not increment launches a second time.
    let running_summary = service.get_summary(&connection, &created.id).unwrap();
    assert_eq!(
        running_summary.group_id.as_deref(),
        Some(folder.id.as_str())
    );
    assert_eq!(
        running_summary.tag_ids,
        vec!["tag-beta".to_string(), "tag-alpha".to_string()]
    );
    assert_eq!(running_summary.activity.launches, 1);

    service.stop(&created.id).unwrap();
    tags.assign(
        &connection,
        BTreeMap::from([(created.id.clone(), vec!["tag-alpha".into()])]),
    )
    .unwrap();

    // Prepare an uncertain operation on AdsPower and another on CloakBrowser to verify scoping.
    provider.create_timeout.store(true, Ordering::SeqCst);
    let pending_req = input(&connection);
    assert!(service.create(pending_req.clone()).is_err());
    service
        .operations
        .prepare(
            &uuid::Uuid::new_v4().to_string(),
            &native_id,
            BUILTIN_CONNECTION_ID,
            "start",
            json!({ "record": native_record }),
        )
        .unwrap();

    let polled = service.poll_workspace(&connection).unwrap();
    assert!(polled.probe.connected);
    assert_eq!(polled.profiles.len(), 1);
    assert_eq!(polled.profiles[0].id, created.id);
    assert_eq!(polled.profiles[0].state, WindowState::Stopped);
    assert_eq!(
        polled.profiles[0].group_id.as_deref(),
        Some(folder.id.as_str())
    );
    assert_eq!(polled.profiles[0].tag_ids, vec!["tag-alpha".to_string()]);
    assert_eq!(polled.profiles[0].activity.launches, 1);
    assert_eq!(polled.operations.len(), 1);
    assert_eq!(polled.operations[0].id, pending_req.operation_id);
    assert_eq!(polled.operations[0].connection_id, connection);

    // Offline external provider still returns scoped profiles, pending operations, and disconnected probe.
    provider.offline.store(true, Ordering::SeqCst);
    provider.probe_offline.store(true, Ordering::SeqCst);
    let offline_poll = service.poll_workspace(&connection).unwrap();
    assert!(!offline_poll.probe.connected);
    assert_eq!(offline_poll.profiles.len(), 1);
    assert_eq!(offline_poll.profiles[0].state, WindowState::Unknown);
    assert_eq!(offline_poll.operations.len(), 1);
}

#[test]
fn acceptance_chain_isolates_workspaces_and_persists_across_service_restart() {
    use super::super::group_store::GroupStore;
    use super::super::workbench_tags::{Tag, TagLibrary};

    let root = tempfile::tempdir().unwrap();
    let sqlite_path = root.path().join("raccoon.sqlite");
    let profiles_dir = root.path().join("profiles");

    let bit_provider = Arc::new(FakeProvider {
        provider_id: Some(BrowserProviderId::BitBrowser),
        ..Default::default()
    });
    let ads_provider = Arc::new(FakeProvider {
        provider_id: Some(BrowserProviderId::AdsPower),
        ..Default::default()
    });

    let mut service = WindowService::with_runtime(
        profiles_dir.clone(),
        None,
        LicenseStore::new(sqlite_path.clone()).unwrap(),
        RuntimePaths::development(),
    )
    .unwrap();
    service.registry.register(bit_provider.clone());
    service.registry.register(ads_provider.clone());

    let bit_conn = service.connections.get(BITBROWSER_CONNECTION_ID).unwrap();
    assert!(bit_conn.enabled);
    assert!(bit_conn.scope_confirmed);

    let ads_saved = service
        .connections
        .save(ConnectionInput {
            id: None,
            provider_id: BrowserProviderId::AdsPower,
            name: "AdsPower Main".into(),
            endpoint: "http://127.0.0.1:50325".into(),
            api_key: None,
            default_group_id: None,
            scope_label: "Ads Team".into(),
        })
        .unwrap();
    let ads_conn = service
        .connections
        .confirm(&ads_saved.id, "Ads Team", None, ads_saved.revision)
        .unwrap();
    assert!(ads_conn.enabled);
    assert!(ads_conn.scope_confirmed);

    let groups = GroupStore::new(service.store.database_path()).unwrap();
    let bit_folder = groups
        .create_for_connection(BITBROWSER_CONNECTION_ID, "Bit US", "Bit workspace")
        .unwrap();
    let ads_folder = groups
        .create_for_connection(&ads_conn.id, "Ads EU", "Ads workspace")
        .unwrap();

    let tags = TagLibrary::new(service.store.database_path());
    tags.save(
        BITBROWSER_CONNECTION_ID,
        Tag {
            id: "tag-bit".into(),
            name: "BitVIP".into(),
            color: "blue".into(),
        },
        None,
    )
    .unwrap();
    tags.save(
        &ads_conn.id,
        Tag {
            id: "tag-ads".into(),
            name: "AdsOps".into(),
            color: "green".into(),
        },
        None,
    )
    .unwrap();

    let mut bit_req = input(BITBROWSER_CONNECTION_ID);
    bit_req.name = "Bit Shop 01".into();
    bit_req.color = Some("#3366FF".into());
    bit_req.pinned = Some(true);
    bit_req.tag_ids = Some(vec!["tag-bit".into()]);
    bit_req.group_id = Some(bit_folder.id.clone());
    bit_req.kernel_version = Some("130".into());
    let bit_created = service.create(bit_req).unwrap();

    let mut ads_req = input(&ads_conn.id);
    ads_req.name = "Ads Shop 01".into();
    ads_req.color = Some("#22AA66".into());
    ads_req.pinned = Some(false);
    ads_req.tag_ids = Some(vec!["tag-ads".into()]);
    ads_req.group_id = Some(ads_folder.id.clone());
    let ads_created = service.create(ads_req).unwrap();

    assert!(
        service
            .store
            .get(&bit_created.id)
            .unwrap()
            .settings
            .shardbrowser
            .is_none()
    );
    assert!(
        service
            .store
            .get(&ads_created.id)
            .unwrap()
            .settings
            .shardbrowser
            .is_none()
    );

    // Cross-Workspace move_group is rejected in both directions without mutating either Workspace.
    assert_eq!(
        service
            .move_group(MoveWindowsGroupInput {
                connection_id: BITBROWSER_CONNECTION_ID.into(),
                ids: vec![ads_created.id.clone()],
                group_id: Some(bit_folder.id.clone()),
            })
            .unwrap_err()
            .code,
        "scope_mismatch"
    );
    assert!(
        service
            .move_group(MoveWindowsGroupInput {
                connection_id: BITBROWSER_CONNECTION_ID.into(),
                ids: vec![bit_created.id.clone()],
                group_id: Some(ads_folder.id.clone()),
            })
            .is_err()
    );

    // Simulate desktop app restart over the exact same SQLite database and profiles root.
    drop(service);
    let mut restarted = WindowService::with_runtime(
        profiles_dir,
        None,
        LicenseStore::new(sqlite_path).unwrap(),
        RuntimePaths::development(),
    )
    .unwrap();
    restarted.registry.register(bit_provider.clone());
    restarted.registry.register(ads_provider.clone());

    let restarted_groups = GroupStore::new(restarted.store.database_path()).unwrap();
    let bit_folders_after = restarted_groups
        .list_for_connection(BITBROWSER_CONNECTION_ID)
        .unwrap();
    assert_eq!(bit_folders_after.len(), 1);
    assert_eq!(bit_folders_after[0].id, bit_folder.id);
    assert_eq!(bit_folders_after[0].window_count, 1);

    let ads_folders_after = restarted_groups.list_for_connection(&ads_conn.id).unwrap();
    assert_eq!(ads_folders_after.len(), 1);
    assert_eq!(ads_folders_after[0].id, ads_folder.id);
    assert_eq!(ads_folders_after[0].window_count, 1);

    let bit_poll = restarted.poll_workspace(BITBROWSER_CONNECTION_ID).unwrap();
    assert!(bit_poll.probe.connected);
    assert_eq!(bit_poll.profiles.len(), 1);
    assert_eq!(bit_poll.profiles[0].id, bit_created.id);
    assert_eq!(bit_poll.profiles[0].connection_id, BITBROWSER_CONNECTION_ID);
    assert_eq!(
        bit_poll.profiles[0].group_id.as_deref(),
        Some(bit_folder.id.as_str())
    );
    assert_eq!(bit_poll.profiles[0].color.as_deref(), Some("#3366ff"));
    assert!(bit_poll.profiles[0].pinned);
    assert_eq!(bit_poll.profiles[0].tag_ids, vec!["tag-bit".to_string()]);

    let ads_poll = restarted.poll_workspace(&ads_conn.id).unwrap();
    assert!(ads_poll.probe.connected);
    assert_eq!(ads_poll.profiles.len(), 1);
    assert_eq!(ads_poll.profiles[0].id, ads_created.id);
    assert_eq!(ads_poll.profiles[0].connection_id, ads_conn.id);
    assert_eq!(
        ads_poll.profiles[0].group_id.as_deref(),
        Some(ads_folder.id.as_str())
    );
    assert_eq!(ads_poll.profiles[0].color.as_deref(), Some("#22aa66"));
    assert!(!ads_poll.profiles[0].pinned);
    assert_eq!(ads_poll.profiles[0].tag_ids, vec!["tag-ads".to_string()]);

    let bit_listed = restarted.list(Some(BITBROWSER_CONNECTION_ID)).unwrap();
    assert_eq!(bit_listed.len(), 1);
    assert_eq!(bit_listed[0].id, bit_created.id);

    let ads_listed = restarted.list(Some(&ads_conn.id)).unwrap();
    assert_eq!(ads_listed.len(), 1);
    assert_eq!(ads_listed[0].id, ads_created.id);

    // Re-confirm external AdsPower scope after restart, then run Start -> Running -> Stop -> Delete on both.
    let reconfirmed = restarted
        .confirm_connection(&ads_conn.id, "Ads Team")
        .unwrap();
    assert!(reconfirmed.connection.scope_confirmed);

    restarted.start_window(&bit_created.id).unwrap();
    restarted.start_window(&ads_created.id).unwrap();

    let bit_running = restarted.list(Some(BITBROWSER_CONNECTION_ID)).unwrap();
    assert_eq!(bit_running[0].state, WindowState::Running);
    assert_eq!(bit_running[0].activity.launches, 1);

    let ads_running = restarted.list(Some(&ads_conn.id)).unwrap();
    assert_eq!(ads_running[0].state, WindowState::Running);
    assert_eq!(ads_running[0].activity.launches, 1);

    restarted.stop(&bit_created.id).unwrap();
    restarted.stop(&ads_created.id).unwrap();

    assert_eq!(
        restarted.list(Some(BITBROWSER_CONNECTION_ID)).unwrap()[0].state,
        WindowState::Stopped
    );
    assert_eq!(
        restarted.list(Some(&ads_conn.id)).unwrap()[0].state,
        WindowState::Stopped
    );

    restarted.delete_window(&bit_created.id, true).unwrap();
    restarted.delete_window(&ads_created.id, true).unwrap();

    assert!(
        restarted
            .list(Some(BITBROWSER_CONNECTION_ID))
            .unwrap()
            .is_empty()
    );
    assert!(restarted.list(Some(&ads_conn.id)).unwrap().is_empty());
    assert!(bit_provider.profiles.lock().unwrap().is_empty());
    assert!(ads_provider.profiles.lock().unwrap().is_empty());
    assert_eq!(
        restarted_groups
            .list_for_connection(BITBROWSER_CONNECTION_ID)
            .unwrap()[0]
            .window_count,
        0
    );
    assert_eq!(
        restarted_groups.list_for_connection(&ads_conn.id).unwrap()[0].window_count,
        0
    );
}

#[test]
fn laboratory_gate_blocks_managed_enable_create_and_start_while_preserving_data_and_stop() {
    let root = tempfile::tempdir().unwrap();
    let db_path = root.path().join("raccoon.sqlite");
    super::super::database::open_database(&db_path).unwrap();
    let lab_gate = Arc::new(LaboratoryGate::new(db_path.clone(), None).unwrap());
    let license = LicenseStore::new(db_path).unwrap();
    let mut service = WindowService::with_runtime(
        root.path().join("profiles"),
        None,
        license,
        RuntimePaths::development(),
    )
    .unwrap()
    .with_laboratory_gate(Arc::clone(&lab_gate));
    let fake_camoufox = Arc::new(FakeProvider {
        provider_id: Some(BrowserProviderId::Camoufox),
        ..Default::default()
    });
    service.registry.register(fake_camoufox.clone());

    assert_eq!(
        service.set_managed_camoufox(true).err().unwrap().code,
        "auth_required"
    );
    assert_eq!(
        service.set_managed_shardbrowser(true).err().unwrap().code,
        "auth_required"
    );
    assert_eq!(
        service.set_managed_aliasmode(true).err().unwrap().code,
        "auth_required"
    );
    assert_eq!(
        service.set_managed_cloakbrowser(true).err().unwrap().code,
        "auth_required"
    );

    lab_gate.seed_test_pass().unwrap();
    let enabled = service.set_managed_camoufox(true).unwrap();
    assert!(enabled.connection.enabled);
    assert!(
        service
            .probe_connection(CAMOUFOX_CONNECTION_ID)
            .unwrap()
            .connected
    );

    let created = service
        .create(CreateWindowInput {
            operation_id: uuid::Uuid::new_v4().to_string(),
            connection_id: CAMOUFOX_CONNECTION_ID.into(),
            temporary: false,
            name: "Camoufox Lab Profile".into(),
            color: None,
            pinned: None,
            tag_ids: None,
            extension_ids: None,
            proxy_mode: ProxyMode::Direct,
            proxy: None,
            proxy_id: None,
            proxy_plugin: None,
            proxy_endpoint: None,
            settings: WindowSettings::default(),
            group_id: None,
            kernel_version: Some("135.0.1-beta.24".into()),
        })
        .unwrap();
    service.start_window(&created.id).unwrap();
    assert_eq!(
        service.list(Some(CAMOUFOX_CONNECTION_ID)).unwrap()[0].state,
        WindowState::Running
    );

    // Simulate lease revocation/clearance on an already-enabled workspace:
    // existing profiles stay visible and stoppable, while new writes/launches are blocked.
    lab_gate.clear_test_pass().unwrap();

    let degraded_probe = service.probe_connection(CAMOUFOX_CONNECTION_ID).unwrap();
    assert!(!degraded_probe.connected);
    assert!(!degraded_probe.capabilities.create);
    assert!(!degraded_probe.capabilities.update);
    assert_eq!(service.list(Some(CAMOUFOX_CONNECTION_ID)).unwrap().len(), 1);

    assert_eq!(
        service
            .create(CreateWindowInput {
                operation_id: uuid::Uuid::new_v4().to_string(),
                connection_id: CAMOUFOX_CONNECTION_ID.into(),
                temporary: false,
                name: "Blocked Second Profile".into(),
                color: None,
                pinned: None,
                tag_ids: None,
                extension_ids: None,
                proxy_mode: ProxyMode::Direct,
                proxy: None,
                proxy_id: None,
                proxy_plugin: None,
                proxy_endpoint: None,
                settings: WindowSettings::default(),
                group_id: None,
                kernel_version: Some("135.0.1-beta.24".into()),
            })
            .err()
            .unwrap()
            .code,
        "auth_required"
    );

    // Stopping an already-running browser and disabling the connection remain allowed.
    service.stop(&created.id).unwrap();
    assert_eq!(
        service.start_window(&created.id).err().unwrap().code,
        "auth_required"
    );
    let disabled = service.set_managed_camoufox(false).unwrap();
    assert!(!disabled.connection.enabled);
}

#[derive(Default)]
struct FakeRemoteGroupProvider {
    groups: Mutex<Vec<ProviderGroup>>,
    profiles: Mutex<Vec<RemoteProfile>>,
    assigned: Mutex<Vec<(String, Vec<String>)>>,
}

impl BrowserProvider for FakeRemoteGroupProvider {
    fn id(&self) -> BrowserProviderId {
        BrowserProviderId::BitBrowser
    }
    fn probe(&self, _: &BrowserConnection) -> BrowserResult<ProviderProbe> {
        Ok(ProviderProbe {
            connected: true,
            message: "ok".into(),
            scope_id: None,
            capabilities: self.capabilities(),
        })
    }
    fn supports_remote_groups(&self) -> bool {
        true
    }
    fn list_groups(&self, _: &BrowserConnection) -> BrowserResult<Vec<ProviderGroup>> {
        Ok(self.groups.lock().unwrap().clone())
    }
    fn create_group(&self, _: &BrowserConnection, name: &str) -> BrowserResult<ProviderGroup> {
        let mut groups = self.groups.lock().unwrap();
        let group = ProviderGroup {
            id: format!("rg-{}", groups.len() + 1),
            name: name.into(),
        };
        groups.push(group.clone());
        Ok(group)
    }
    fn update_group(&self, _: &BrowserConnection, group_id: &str, name: &str) -> BrowserResult<()> {
        let mut groups = self.groups.lock().unwrap();
        if let Some(found) = groups.iter_mut().find(|g| g.id == group_id) {
            found.name = name.into();
        }
        Ok(())
    }
    fn delete_group(&self, _: &BrowserConnection, group_id: &str) -> BrowserResult<()> {
        self.groups.lock().unwrap().retain(|g| g.id != group_id);
        Ok(())
    }
    fn assign_profiles_group(
        &self,
        _: &BrowserConnection,
        profile_ids: &[String],
        group_id: &str,
    ) -> BrowserResult<()> {
        self.assigned
            .lock()
            .unwrap()
            .push((group_id.into(), profile_ids.to_vec()));
        let mut profiles = self.profiles.lock().unwrap();
        for profile in profiles.iter_mut() {
            if profile_ids.contains(&profile.id) {
                profile.provider_config["raw"]["groupId"] = json!(group_id);
            }
        }
        Ok(())
    }
    fn list_profiles(&self, _: &BrowserConnection) -> BrowserResult<Vec<RemoteProfile>> {
        Ok(self.profiles.lock().unwrap().clone())
    }
    fn create_profile(
        &self,
        _: &BrowserConnection,
        record: &WindowRecord,
        _: &str,
    ) -> BrowserResult<CreatedProfile> {
        let gid = record
            .provider_config
            .get("targetGroupId")
            .and_then(Value::as_str)
            .unwrap_or("rg-1")
            .to_owned();
        let pid = format!("bit-created-{}", self.profiles.lock().unwrap().len() + 1);
        let remote = RemoteProfile {
            id: pid.clone(),
            name: record.name.clone(),
            kernel_version: record.kernel_version.clone(),
            created_at: Some(1),
            provider_config: json!({
                "identity": {"profileId": pid, "ownerId": "u1"},
                "raw": {"groupId": gid}
            }),
        };
        self.profiles.lock().unwrap().push(remote.clone());
        Ok(CreatedProfile {
            profile_id: pid,
            kernel_version: record.kernel_version.clone(),
            binary_path: None,
            provider_config: remote.provider_config,
        })
    }
    fn update_profile(
        &self,
        _: &BrowserConnection,
        _: &WindowRecord,
        _: &WindowRecord,
    ) -> BrowserResult<()> {
        Ok(())
    }
    fn prepare_update_evidence(
        &self,
        _: &WindowRecord,
        updated: &WindowRecord,
    ) -> BrowserResult<UpdateEvidence> {
        UpdateEvidence::from_fields(self.id(), &json!({"name": updated.name}))
    }
    fn reconcile_create(
        &self,
        _: &BrowserConnection,
        _: &str,
    ) -> BrowserResult<Option<RemoteProfile>> {
        Ok(None)
    }
    fn reconcile_update(
        &self,
        _: &BrowserConnection,
        _: &WindowRecord,
        _: &WindowRecord,
        evidence: &UpdateEvidence,
    ) -> BrowserResult<bool> {
        evidence.validate(self.id())?;
        Ok(true)
    }
    fn delete_profile(&self, _: &BrowserConnection, _: &WindowRecord) -> BrowserResult<()> {
        Ok(())
    }
    fn start_profile(
        &self,
        _: &BrowserConnection,
        _: &WindowRecord,
        _: &ResolvedProxy,
    ) -> BrowserResult<()> {
        Ok(())
    }
    fn stop_profile(&self, _: &BrowserConnection, _: &WindowRecord) -> BrowserResult<()> {
        Ok(())
    }
    fn observe_profiles(
        &self,
        _: &BrowserConnection,
        records: &[WindowRecord],
    ) -> BrowserResult<ObservedProfiles> {
        let profiles = self.profiles.lock().unwrap().clone();
        let states = records
            .iter()
            .map(|r| (r.binding.profile_id.clone(), WindowState::Stopped))
            .collect();
        Ok(ObservedProfiles { states, profiles })
    }
    fn capabilities(&self) -> BrowserCapabilities {
        BitBrowserProvider::new().capabilities()
    }
}

#[test]
fn bitbrowser_folders_sync_two_ways_and_preserve_explicit_all_profiles_move() {
    let root = tempfile::tempdir().unwrap();
    let db_path = root.path().join("raccoon.sqlite");
    let license = LicenseStore::new(db_path.clone()).unwrap();
    let mut service = WindowService::with_runtime(
        root.path().join("profiles"),
        None,
        license,
        RuntimePaths::development(),
    )
    .unwrap();
    let provider = Arc::new(FakeRemoteGroupProvider {
        groups: Mutex::new(vec![
            ProviderGroup {
                id: "rg-a".into(),
                name: "US Stores".into(),
            },
            ProviderGroup {
                id: "rg-b".into(),
                name: "EU Stores".into(),
            },
        ]),
        profiles: Mutex::new(vec![RemoteProfile {
            id: "bit-p1".into(),
            name: "Store 1".into(),
            kernel_version: Some("130".into()),
            created_at: Some(10),
            provider_config: json!({
                "identity": {"profileId": "bit-p1", "ownerId": "u1"},
                "raw": {"groupId": "rg-a"}
            }),
        }]),
        assigned: Mutex::new(Vec::new()),
    });
    service.registry.register(provider.clone());
    let group_store = crate::core::group_store::GroupStore::new(db_path).unwrap();

    // 1. Sync all external profiles pulls BitBrowser groups into Folders and maps groupId.
    let synced = service
        .sync_all_external_profiles(BITBROWSER_CONNECTION_ID)
        .unwrap();
    assert_eq!(synced.len(), 1);
    let folders = service
        .list_folders(&group_store, BITBROWSER_CONNECTION_ID)
        .unwrap();
    assert_eq!(folders.len(), 2);
    let us_folder = folders.iter().find(|f| f.name == "US Stores").unwrap();
    let eu_folder = folders.iter().find(|f| f.name == "EU Stores").unwrap();
    let listed = service.list(Some(BITBROWSER_CONNECTION_ID)).unwrap();
    assert_eq!(listed[0].group_id.as_deref(), Some(us_folder.id.as_str()));

    // 2. Creating, renaming, and moving folders in Raccoon syncs back to BitBrowser.
    let created_folder = service
        .create_folder(
            &group_store,
            BITBROWSER_CONNECTION_ID,
            "UK Stores",
            "",
            crate::core::group_store::FolderAppearance::default(),
        )
        .unwrap();
    assert!(created_folder.provider_group_id.is_some());
    service
        .update_folder(
            &group_store,
            BITBROWSER_CONNECTION_ID,
            &created_folder.id,
            "UK VIP",
            "",
            None,
        )
        .unwrap();
    assert!(
        provider
            .groups
            .lock()
            .unwrap()
            .iter()
            .any(|g| g.name == "UK VIP")
    );

    service
        .move_group(MoveWindowsGroupInput {
            connection_id: BITBROWSER_CONNECTION_ID.into(),
            ids: vec![listed[0].id.clone()],
            group_id: Some(eu_folder.id.clone()),
        })
        .unwrap();
    assert_eq!(
        provider.assigned.lock().unwrap().last().unwrap(),
        &("rg-b".to_string(), vec!["bit-p1".to_string()])
    );

    // 3. Moving a profile to "All Profiles" (None) does not snap back on the next poll,
    //    unless the profile is moved to a different group inside BitBrowser.
    service
        .move_group(MoveWindowsGroupInput {
            connection_id: BITBROWSER_CONNECTION_ID.into(),
            ids: vec![listed[0].id.clone()],
            group_id: None,
        })
        .unwrap();
    let polled = service.poll_workspace(BITBROWSER_CONNECTION_ID).unwrap();
    assert_eq!(polled.profiles[0].group_id, None);

    provider.profiles.lock().unwrap()[0].provider_config["raw"]["groupId"] = json!("rg-a");
    let polled_after_remote_move = service.poll_workspace(BITBROWSER_CONNECTION_ID).unwrap();
    assert_eq!(
        polled_after_remote_move.profiles[0].group_id.as_deref(),
        Some(us_folder.id.as_str())
    );
}

#[test]
fn bitbrowser_endpoint_detection_updates_configured_port_when_offline() {
    let root = tempfile::tempdir().unwrap();
    let license = LicenseStore::new(root.path().join("raccoon.sqlite")).unwrap();
    let service = WindowService::with_runtime(
        root.path().join("profiles"),
        None,
        license,
        RuntimePaths::development(),
    )
    .unwrap();
    let detected = service
        .detect_bitbrowser_endpoint_candidates(&[], Some(54346))
        .unwrap();
    assert!(detected.changed);
    assert_eq!(detected.endpoint, "http://127.0.0.1:54346");
    assert_eq!(
        service
            .connections
            .get(BITBROWSER_CONNECTION_ID)
            .unwrap()
            .endpoint,
        "http://127.0.0.1:54346"
    );
}
