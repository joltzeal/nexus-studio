use std::sync::Arc;

use serde_json::Value;
use tauri::State;

use super::AgentService;
use super::dto::*;
use crate::core::plugin_host::process::PluginErrorPayload;

fn interrupted() -> PluginErrorPayload {
    PluginErrorPayload::new("UNAVAILABLE", "Agent command was interrupted", false)
}

fn require_connection(
    service: &AgentService,
    input: &BatchCreateInput,
    connection_id: &str,
) -> Result<(), PluginErrorPayload> {
    if connection_id.trim().is_empty() || connection_id.len() > 128 {
        return Err(super::invalid("Agent Workspace is required"));
    }
    validate_create(input)?;
    let windows = service.windows()?;
    for assignment in &input.assignments {
        windows
            .automation_record(connection_id, &assignment.window_id)
            .map_err(super::service::browser_error)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn sales_agent_batch_create(
    state: State<'_, Arc<AgentService>>,
    input: BatchCreateInput,
    connection_id: String,
) -> Result<Value, PluginErrorPayload> {
    let service = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        require_connection(&service, &input, &connection_id)?;
        service.create(input)
    })
    .await
    .map_err(|_| interrupted())?
}

#[tauri::command]
pub async fn sales_agent_batch_list(
    state: State<'_, Arc<AgentService>>,
    page: Option<u32>,
    page_size: Option<u32>,
    connection_id: Option<String>,
) -> Result<Value, PluginErrorPayload> {
    let service = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        service.list_for_connection(
            PageInput {
                page: page.unwrap_or(1),
                page_size: page_size.unwrap_or(20),
            },
            connection_id,
        )
    })
    .await
    .map_err(|_| interrupted())?
}

#[tauri::command]
pub async fn sales_agent_batch_get(
    state: State<'_, Arc<AgentService>>,
    id: String,
    page: Option<u32>,
    page_size: Option<u32>,
) -> Result<Value, PluginErrorPayload> {
    let service = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        service.get(BatchGetInput {
            batch_id: id,
            page: page.unwrap_or(1),
            page_size: page_size.unwrap_or(20),
        })
    })
    .await
    .map_err(|_| interrupted())?
}

#[tauri::command]
pub async fn sales_agent_batch_control(
    state: State<'_, Arc<AgentService>>,
    id: String,
    action: ControlAction,
) -> Result<Value, PluginErrorPayload> {
    let service = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        service.control(ControlInput {
            batch_id: id,
            action,
        })
    })
    .await
    .map_err(|_| interrupted())?
}

#[tauri::command]
pub async fn sales_agent_events(
    state: State<'_, Arc<AgentService>>,
    id: String,
    cursor: Option<u64>,
    limit: Option<u32>,
) -> Result<Value, PluginErrorPayload> {
    let service = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        service.events(EventsInput {
            batch_id: id,
            cursor: cursor.unwrap_or(0),
            limit: limit.unwrap_or(100),
        })
    })
    .await
    .map_err(|_| interrupted())?
}

async fn run_agent<F>(
    state: State<'_, Arc<AgentService>>,
    work: F,
) -> Result<Value, PluginErrorPayload>
where
    F: FnOnce(Arc<AgentService>) -> Result<Value, PluginErrorPayload> + Send + 'static,
{
    let service = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || work(service))
        .await
        .map_err(|_| interrupted())?
}

#[tauri::command]
pub async fn sales_agent_preflight(
    state: State<'_, Arc<AgentService>>,
    input: BatchCreateInput,
    connection_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        require_connection(&s, &input, &connection_id)?;
        s.preflight(input)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_job_control(
    state: State<'_, Arc<AgentService>>,
    id: String,
    action: ControlAction,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.job_control(&id, action)).await
}

#[tauri::command]
pub async fn sales_agent_items(
    state: State<'_, Arc<AgentService>>,
    id: String,
    page: Option<u32>,
    page_size: Option<u32>,
    attention_only: Option<bool>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.items(
            &id,
            page.unwrap_or(1),
            page_size.unwrap_or(20),
            attention_only.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_item_control(
    state: State<'_, Arc<AgentService>>,
    job_id: String,
    product_id: String,
    action: String,
    r#override: Option<Value>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.item_control(&ItemControlInput {
            job_id,
            product_id,
            action,
            r#override,
        })
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_artifact_preview(
    state: State<'_, Arc<AgentService>>,
    job_id: String,
    artifact_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.artifact_preview(&job_id, &artifact_id)).await
}

#[tauri::command]
pub async fn sales_agent_workspace_list(
    state: State<'_, Arc<AgentService>>,
    kind: Option<String>,
    page: Option<u32>,
    page_size: Option<u32>,
    connection_id: Option<String>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.workspace_list_for_connection(
            kind.as_deref(),
            connection_id.as_deref(),
            page.unwrap_or(1),
            page_size.unwrap_or(20),
        )
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_workspace_get(
    state: State<'_, Arc<AgentService>>,
    id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.workspace_get(&id)).await
}

#[tauri::command]
pub async fn sales_agent_workspace_save(
    state: State<'_, Arc<AgentService>>,
    input: WorkspaceSave,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.workspace_save(&input)).await
}

#[tauri::command]
pub async fn sales_agent_workspace_delete(
    state: State<'_, Arc<AgentService>>,
    id: String,
    expected_revision: u64,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.workspace_delete(&id, expected_revision)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_usage(
    state: State<'_, Arc<AgentService>>,
    id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.usage(&id)).await
}

#[tauri::command]
pub async fn sales_agent_model_requests(
    state: State<'_, Arc<AgentService>>,
    id: String,
    page: Option<u32>,
    page_size: Option<u32>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store
            .model_requests(&id, page.unwrap_or(1), page_size.unwrap_or(20))
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_retention_preview(
    state: State<'_, Arc<AgentService>>,
    days: u32,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.retention_preview(days)).await
}

#[tauri::command]
pub async fn sales_agent_retention_clean(
    state: State<'_, Arc<AgentService>>,
    token: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.retention_clean(&token)).await
}

#[tauri::command]
pub async fn sales_agent_attention(
    state: State<'_, Arc<AgentService>>,
    page: Option<u32>,
    page_size: Option<u32>,
    connection_id: Option<String>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.related_for_connection(
            "attention",
            "",
            connection_id.as_deref(),
            page.unwrap_or(1),
            page_size.unwrap_or(20),
        )
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_related(
    state: State<'_, Arc<AgentService>>,
    kind: String,
    id: String,
    page: Option<u32>,
    page_size: Option<u32>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        if !matches!(kind.as_str(), "product" | "window" | "account") {
            return Err(super::invalid("Unsupported execution relation"));
        }
        s.store
            .related(&kind, &id, page.unwrap_or(1), page_size.unwrap_or(20))
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_schedule_list(
    state: State<'_, Arc<AgentService>>,
    connection_id: Option<String>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.schedule_list(connection_id)).await
}

#[tauri::command]
pub async fn sales_agent_schedule_save(
    state: State<'_, Arc<AgentService>>,
    input: Value,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.schedule_save(input)).await
}

#[tauri::command]
pub async fn sales_agent_schedule_delete(
    state: State<'_, Arc<AgentService>>,
    id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.schedule_delete(&id)).await
}

#[tauri::command]
pub async fn sales_agent_schedule_run_now(
    state: State<'_, Arc<AgentService>>,
    id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.schedule_run_now(&id)).await
}

#[tauri::command]
pub async fn sales_agent_batch_retry_attention(
    state: State<'_, Arc<AgentService>>,
    id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.retry_attention_batch(&id)).await
}

#[tauri::command]
pub async fn sales_agent_store_profiles(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    platform_id: Option<String>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store
            .storefront_profiles(&connection_id, platform_id.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_store_listings(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    platform_id: Option<String>,
    account_id: Option<String>,
    status: Option<String>,
    query: Option<String>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.storefront_listings(
            &connection_id,
            platform_id.as_deref(),
            account_id.as_deref(),
            status.as_deref(),
            query.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_store_conversations(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    platform_id: Option<String>,
    account_id: Option<String>,
    filter: Option<String>,
    query: Option<String>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.storefront_conversations(
            &connection_id,
            platform_id.as_deref(),
            account_id.as_deref(),
            filter.as_deref(),
            query.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_store_messages(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    platform_id: String,
    account_id: String,
    conversation_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store
            .storefront_messages(&connection_id, &platform_id, &account_id, &conversation_id)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_site_catalog(
    state: State<'_, Arc<AgentService>>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |_| Ok(super::markets::catalog_json())).await
}

#[tauri::command]
pub async fn sales_agent_accounts_list(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    platform_id: Option<String>,
    site_code: Option<String>,
    status: Option<String>,
    query: Option<String>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.accounts_list(
            &connection_id,
            platform_id.as_deref(),
            site_code.as_deref(),
            status.as_deref(),
            query.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_account_get(
    state: State<'_, Arc<AgentService>>,
    account_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.account_get(&account_id)).await
}

#[tauri::command]
pub async fn sales_agent_account_save(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    input: Value,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.account_save(&connection_id, &input)).await
}

#[tauri::command]
pub async fn sales_agent_account_delete(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    account_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.account_delete(&connection_id, &account_id)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_account_import(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    rows: Value,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.account_import_batch(&connection_id, &rows)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_account_bind(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    account_id: String,
    window_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store
            .account_bind(&connection_id, &account_id, &window_id)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_account_unbind(
    state: State<'_, Arc<AgentService>>,
    window_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.account_unbind(&window_id)).await
}

#[tauri::command]
pub async fn sales_agent_account_bindings(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.account_bindings(&connection_id)).await
}

#[tauri::command]
pub async fn sales_agent_account_set_mailbox(
    state: State<'_, Arc<AgentService>>,
    account_id: String,
    mailbox: Option<Value>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.account_set_mailbox(&account_id, mailbox.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_account_set_address(
    state: State<'_, Arc<AgentService>>,
    account_id: String,
    address: Option<Value>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.account_set_address(&account_id, address.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_account_set_phone(
    state: State<'_, Arc<AgentService>>,
    account_id: String,
    phone: String,
    sms_otp_url: Option<String>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store
            .account_set_phone(&account_id, &phone, sms_otp_url.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_account_delete_batch(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    account_ids: Vec<String>,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.account_delete_batch(&connection_id, &account_ids)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_account_bind_batch(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    pairs: Value,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.account_bind_batch(&connection_id, &pairs)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_account_fetch_otp(
    state: State<'_, Arc<AgentService>>,
    url: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.account_fetch_otp(&url)).await
}

#[tauri::command]
pub async fn sales_agent_order_watch_get(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| s.store.order_watch_get(&connection_id)).await
}

#[tauri::command]
pub async fn sales_agent_order_watch_save(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    input: Value,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.order_watch_save(&connection_id, &input)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_order_watch_set_enabled(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
    account_id: String,
    enabled: bool,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store
            .order_watch_set_enabled(&connection_id, &account_id, enabled)
    })
    .await
}

#[tauri::command]
pub async fn sales_agent_order_watch_bark_test(
    state: State<'_, Arc<AgentService>>,
    connection_id: String,
) -> Result<Value, PluginErrorPayload> {
    run_agent(state, move |s| {
        s.store.order_watch_bark_test(&connection_id)
    })
    .await
}
