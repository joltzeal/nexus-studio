use std::sync::Arc;
use tauri::State;
use tauri::ipc::Channel;

use super::dto::*;
use super::service::AssistantService;

#[tauri::command]
pub fn assistant_provider_list(
    service: State<'_, Arc<AssistantService>>,
) -> AssistantResult<Vec<AssistantProviderView>> {
    service.store().list_providers()
}

#[tauri::command]
pub fn assistant_provider_save(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantProviderSaveInput,
) -> AssistantResult<AssistantProviderView> {
    service.store().save_provider(input)
}

#[tauri::command]
pub fn assistant_provider_delete(
    service: State<'_, Arc<AssistantService>>,
    provider_id: String,
) -> AssistantResult<()> {
    service.store().delete_provider(&provider_id)
}

#[tauri::command]
pub async fn assistant_provider_test(
    service: State<'_, Arc<AssistantService>>,
    provider_id: String,
) -> AssistantResult<AssistantProviderTestResult> {
    let service = Arc::clone(&service);
    service.provider_test(&provider_id).await
}

#[tauri::command]
pub async fn assistant_provider_models_fetch(
    service: State<'_, Arc<AssistantService>>,
    provider_id: String,
) -> AssistantResult<Vec<AssistantModelDescriptor>> {
    let service = Arc::clone(&service);
    service.provider_models_fetch(&provider_id).await
}

#[tauri::command]
pub async fn assistant_audio_transcribe(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantAudioTranscribeInput,
) -> AssistantResult<AssistantAudioTranscribeResult> {
    let service = Arc::clone(&service);
    service.transcribe_audio(input).await
}

#[tauri::command]
pub fn assistant_settings_get(
    service: State<'_, Arc<AssistantService>>,
) -> AssistantResult<AssistantSettings> {
    service.store().get_settings()
}

#[tauri::command]
pub fn assistant_settings_save(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantSettingsSaveInput,
) -> AssistantResult<AssistantSettings> {
    service.store().save_settings(input)
}

#[tauri::command]
pub fn assistant_storage_stats(
    service: State<'_, Arc<AssistantService>>,
) -> AssistantResult<AssistantStorageStats> {
    service.store().storage_stats()
}

#[tauri::command]
pub async fn assistant_history_clear(
    service: State<'_, Arc<AssistantService>>,
) -> AssistantResult<()> {
    let service = Arc::clone(&service);
    service.clear_history().await
}

#[tauri::command]
pub fn assistant_session_list(
    service: State<'_, Arc<AssistantService>>,
    connection_id: Option<String>,
) -> AssistantResult<Vec<AssistantSessionSummary>> {
    service.store().list_sessions(connection_id.as_deref())
}

#[tauri::command]
pub fn assistant_session_create(
    service: State<'_, Arc<AssistantService>>,
    title: Option<String>,
    scope_connection_id: Option<String>,
) -> AssistantResult<AssistantSessionSummary> {
    service
        .store()
        .create_session(title.as_deref(), scope_connection_id.as_deref())
}

#[tauri::command]
pub fn assistant_session_rename(
    service: State<'_, Arc<AssistantService>>,
    session_id: String,
    title: String,
) -> AssistantResult<AssistantSessionSummary> {
    service.store().rename_session(&session_id, &title)
}

#[tauri::command]
pub fn assistant_session_pin(
    service: State<'_, Arc<AssistantService>>,
    session_id: String,
    pinned: bool,
) -> AssistantResult<AssistantSessionSummary> {
    service.store().pin_session(&session_id, pinned)
}

#[tauri::command]
pub async fn assistant_session_delete(
    service: State<'_, Arc<AssistantService>>,
    session_id: String,
) -> AssistantResult<()> {
    let service = Arc::clone(&service);
    service.delete_session(&session_id).await
}

#[tauri::command]
pub fn assistant_session_messages_get(
    service: State<'_, Arc<AssistantService>>,
    session_id: String,
) -> AssistantResult<AssistantSessionDetail> {
    service.store().get_session_detail(&session_id)
}

#[tauri::command]
pub async fn assistant_run_start(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantRunStartInput,
    on_event: Channel<AssistantEvent>,
) -> AssistantResult<AssistantRunStartResponse> {
    let service = Arc::clone(&service);
    service.run_start(input, on_event).await
}

#[tauri::command]
pub async fn assistant_run_regenerate(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantRunRegenerateInput,
    on_event: Channel<AssistantEvent>,
) -> AssistantResult<AssistantRunStartResponse> {
    let service = Arc::clone(&service);
    service.run_regenerate(input, on_event).await
}

#[tauri::command]
pub async fn assistant_run_cancel(
    service: State<'_, Arc<AssistantService>>,
    run_id: String,
    reason: Option<String>,
) -> AssistantResult<bool> {
    let service = Arc::clone(&service);
    service.run_cancel(&run_id, reason).await
}

#[tauri::command]
pub fn assistant_approval_decide(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantApprovalDecisionInput,
) -> AssistantResult<AssistantApprovalRecord> {
    service.decide_approval(input)
}

#[tauri::command]
pub async fn assistant_mention_search(
    service: State<'_, Arc<AssistantService>>,
    connection_id: Option<String>,
    query: Option<String>,
    limit: Option<usize>,
) -> AssistantResult<Vec<AssistantEntityMention>> {
    let service = Arc::clone(&service);
    service
        .search_mentions(
            connection_id.as_deref(),
            query.as_deref().unwrap_or(""),
            limit.unwrap_or(24),
        )
        .await
}

#[tauri::command]
pub fn assistant_attachment_save(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantAttachmentSaveInput,
) -> AssistantResult<AssistantAttachmentMeta> {
    service.store().save_attachment(input)
}

#[tauri::command]
pub fn assistant_attachment_read(
    service: State<'_, Arc<AssistantService>>,
    attachment_id: String,
) -> AssistantResult<AssistantAttachmentData> {
    service.store().read_attachment(&attachment_id)
}

#[tauri::command]
pub fn assistant_takeover_resume(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantTakeoverResumeInput,
) -> AssistantResult<serde_json::Value> {
    service.takeover_resume(input)
}

#[tauri::command]
pub fn assistant_mcp_list(
    service: State<'_, Arc<AssistantService>>,
) -> AssistantResult<Vec<AssistantMcpServerView>> {
    service.store().list_mcp_servers()
}

#[tauri::command]
pub async fn assistant_mcp_save(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantMcpServerSaveInput,
) -> AssistantResult<AssistantMcpServerView> {
    let service = Arc::clone(&service);
    service.mcp_save(input).await
}

#[tauri::command]
pub async fn assistant_mcp_delete(
    service: State<'_, Arc<AssistantService>>,
    server_id: String,
) -> AssistantResult<()> {
    let service = Arc::clone(&service);
    service.mcp_delete(&server_id).await
}

#[tauri::command]
pub async fn assistant_mcp_toggle(
    service: State<'_, Arc<AssistantService>>,
    server_id: String,
    enabled: bool,
) -> AssistantResult<AssistantMcpServerView> {
    let service = Arc::clone(&service);
    service.mcp_toggle(&server_id, enabled).await
}

#[tauri::command]
pub async fn assistant_mcp_probe(
    service: State<'_, Arc<AssistantService>>,
    server_id: String,
) -> AssistantResult<AssistantMcpProbeResult> {
    let service = Arc::clone(&service);
    service.mcp_probe(&server_id).await
}

#[tauri::command]
pub async fn assistant_mcp_tools_list(
    service: State<'_, Arc<AssistantService>>,
    server_id: String,
) -> AssistantResult<Vec<AssistantMcpToolDescriptor>> {
    let service = Arc::clone(&service);
    service.mcp_tools_list(&server_id).await
}

#[tauri::command]
pub fn assistant_export_open(
    service: State<'_, Arc<AssistantService>>,
    rel_path: String,
) -> AssistantResult<()> {
    service.open_export(&rel_path)
}

#[tauri::command]
pub fn assistant_export_reveal(
    service: State<'_, Arc<AssistantService>>,
    rel_path: String,
) -> AssistantResult<()> {
    service.reveal_export(&rel_path)
}

#[tauri::command]
pub fn assistant_export_list(
    service: State<'_, Arc<AssistantService>>,
) -> AssistantResult<Vec<AssistantExportFileItem>> {
    service.store().list_export_artifacts()
}

#[tauri::command]
pub async fn assistant_export_preview(
    service: State<'_, Arc<AssistantService>>,
    rel_path: String,
) -> AssistantResult<AssistantExportPreview> {
    let service = Arc::clone(&service);
    service.preview_export(&rel_path).await
}

#[tauri::command]
pub fn assistant_export_delete(
    service: State<'_, Arc<AssistantService>>,
    rel_path: String,
) -> AssistantResult<()> {
    service.store().delete_export_artifact(&rel_path)
}

#[tauri::command]
pub fn assistant_export_attach_to_session(
    service: State<'_, Arc<AssistantService>>,
    rel_path: String,
    session_id: String,
) -> AssistantResult<AssistantAttachmentMeta> {
    service.attach_export_to_session(&rel_path, &session_id)
}

#[tauri::command]
pub fn assistant_session_export_markdown(
    service: State<'_, Arc<AssistantService>>,
    session_id: String,
) -> AssistantResult<AssistantExportFileItem> {
    service.export_session_markdown(&session_id)
}

#[tauri::command]
pub fn assistant_audit_list(
    service: State<'_, Arc<AssistantService>>,
    query: Option<String>,
    outcome: Option<String>,
    session_id: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> AssistantResult<AssistantAuditLogPage> {
    service.store().list_audit_logs(
        query.as_deref(),
        outcome.as_deref(),
        session_id.as_deref(),
        limit.unwrap_or(50),
        offset.unwrap_or(0),
    )
}

#[tauri::command]
pub fn assistant_session_l1_allows_list(
    service: State<'_, Arc<AssistantService>>,
    session_id: String,
) -> AssistantResult<Vec<String>> {
    Ok(service.list_session_l1_allows(&session_id))
}

#[tauri::command]
pub fn assistant_session_l1_allows_revoke(
    service: State<'_, Arc<AssistantService>>,
    session_id: String,
    tool_name: Option<String>,
) -> AssistantResult<Vec<String>> {
    Ok(service.revoke_session_l1_allow(&session_id, tool_name.as_deref()))
}

#[tauri::command]
pub async fn assistant_session_leases_list(
    service: State<'_, Arc<AssistantService>>,
    session_id: String,
) -> AssistantResult<Vec<AssistantSessionLeaseItem>> {
    let service = Arc::clone(&service);
    service.list_session_leases(&session_id).await
}

#[tauri::command]
pub async fn assistant_session_lease_release(
    service: State<'_, Arc<AssistantService>>,
    session_id: String,
    profile_id: String,
) -> AssistantResult<bool> {
    let service = Arc::clone(&service);
    service
        .release_session_lease(&session_id, &profile_id)
        .await
}

#[tauri::command]
pub fn assistant_memory_list(
    service: State<'_, Arc<AssistantService>>,
    query: Option<String>,
    category: Option<String>,
    connection_id: Option<String>,
) -> AssistantResult<Vec<AssistantMemoryRecord>> {
    service.store().list_memories(
        query.as_deref(),
        category.as_deref(),
        connection_id.as_deref(),
    )
}

#[tauri::command]
pub fn assistant_memory_save(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantMemorySaveInput,
) -> AssistantResult<AssistantMemoryRecord> {
    service.store().save_memory(input)
}

#[tauri::command]
pub fn assistant_memory_delete(
    service: State<'_, Arc<AssistantService>>,
    memory_id: String,
) -> AssistantResult<()> {
    service.store().delete_memory(&memory_id)
}

#[tauri::command]
pub fn assistant_webhook_list(
    service: State<'_, Arc<AssistantService>>,
) -> AssistantResult<Vec<AssistantWebhookView>> {
    service.store().list_webhooks()
}

#[tauri::command]
pub fn assistant_webhook_save(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantWebhookSaveInput,
) -> AssistantResult<AssistantWebhookView> {
    service.store().save_webhook(input)
}

#[tauri::command]
pub fn assistant_webhook_delete(
    service: State<'_, Arc<AssistantService>>,
    webhook_id: String,
) -> AssistantResult<()> {
    service.store().delete_webhook(&webhook_id)
}

#[tauri::command]
pub async fn assistant_webhook_test(
    service: State<'_, Arc<AssistantService>>,
    webhook_id: String,
) -> AssistantResult<AssistantWebhookTestResult> {
    let service = Arc::clone(&service);
    service.webhook_test(&webhook_id).await
}

#[tauri::command]
pub fn assistant_schedule_list(
    service: State<'_, Arc<AssistantService>>,
) -> AssistantResult<Vec<AssistantScheduleRecord>> {
    service.store().list_schedules()
}

#[tauri::command]
pub fn assistant_schedule_save(
    service: State<'_, Arc<AssistantService>>,
    input: AssistantScheduleSaveInput,
) -> AssistantResult<AssistantScheduleRecord> {
    service.store().save_schedule(input)
}

#[tauri::command]
pub fn assistant_schedule_toggle(
    service: State<'_, Arc<AssistantService>>,
    schedule_id: String,
    enabled: bool,
) -> AssistantResult<AssistantScheduleRecord> {
    service.store().toggle_schedule(&schedule_id, enabled)
}

#[tauri::command]
pub fn assistant_schedule_delete(
    service: State<'_, Arc<AssistantService>>,
    schedule_id: String,
) -> AssistantResult<()> {
    service.store().delete_schedule(&schedule_id)
}

#[tauri::command]
pub fn assistant_schedule_run_now(
    service: State<'_, Arc<AssistantService>>,
    schedule_id: String,
) -> AssistantResult<bool> {
    let service = Arc::clone(&service);
    service.trigger_schedule_now(&schedule_id)
}

#[tauri::command]
pub fn assistant_schedule_runs_list(
    service: State<'_, Arc<AssistantService>>,
    schedule_id: String,
    limit: Option<usize>,
) -> AssistantResult<Vec<AssistantScheduleRunRecord>> {
    service
        .store()
        .list_schedule_runs(&schedule_id, limit.unwrap_or(20))
}
