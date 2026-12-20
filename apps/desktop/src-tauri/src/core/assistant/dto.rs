use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use url::Url;

pub const ASSISTANT_DEFAULT_SHORTCUT: &str = "Mod+J";
pub const ASSISTANT_DEFAULT_MAX_STEPS: u32 = 25;
pub const ASSISTANT_DEFAULT_COMPACTION_RATIO: f64 = 0.75;
pub const ASSISTANT_DEFAULT_VOICE_MODEL: &str = "whisper-1";
pub const ASSISTANT_MAX_AUDIO_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantError {
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub retryable: bool,
}

impl AssistantError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable: false,
        }
    }

    pub fn retryable(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable: true,
        }
    }
}

pub type AssistantResult<T> = Result<T, AssistantError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssistantProviderDriver {
    Openai,
    Anthropic,
    Google,
    OpenaiCompatible,
}

impl AssistantProviderDriver {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Openai => "openai",
            Self::Anthropic => "anthropic",
            Self::Google => "google",
            Self::OpenaiCompatible => "openai_compatible",
        }
    }

    pub fn parse(raw: &str) -> AssistantResult<Self> {
        match raw {
            "openai" => Ok(Self::Openai),
            "anthropic" => Ok(Self::Anthropic),
            "google" => Ok(Self::Google),
            "openai_compatible" => Ok(Self::OpenaiCompatible),
            other => Err(AssistantError::new(
                "invalid_provider_driver",
                format!("不支持的模型驱动类型: {other}"),
            )),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantModelDescriptor {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub vision: bool,
    #[serde(default)]
    pub reasoning: bool,
    #[serde(default = "default_context_window")]
    pub context_window: u32,
}

fn default_context_window() -> u32 {
    128_000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantHeaderInput {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantMaskedHeader {
    pub name: String,
    pub masked_value: String,
    pub has_value: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantProviderView {
    pub id: String,
    pub name: String,
    pub driver: AssistantProviderDriver,
    pub base_url: Option<String>,
    pub has_api_key: bool,
    pub api_key_mask: Option<String>,
    pub custom_headers: Vec<AssistantMaskedHeader>,
    pub proxy_url: Option<String>,
    pub has_proxy_auth: bool,
    pub models: Vec<AssistantModelDescriptor>,
    pub enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantProviderSaveInput {
    pub id: Option<String>,
    pub name: String,
    pub driver: AssistantProviderDriver,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    pub custom_headers: Option<Vec<AssistantHeaderInput>>,
    pub proxy_url: Option<String>,
    #[serde(default)]
    pub clear_proxy_auth: bool,
    pub models: Vec<AssistantModelDescriptor>,
    pub enabled: bool,
}

/// Internal credentials passed strictly over stdio to the managed Node AI Worker.
/// Never returned directly to the WebView.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerProviderCredentials {
    pub id: String,
    pub name: String,
    pub driver: AssistantProviderDriver,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub custom_headers: Vec<AssistantHeaderInput>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proxy_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantProviderTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models_count: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AssistantApprovalMode {
    #[default]
    Strict,
    AutoRoutine,
}

impl AssistantApprovalMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Strict => "strict",
            Self::AutoRoutine => "auto_routine",
        }
    }

    pub fn parse(raw: &str) -> Self {
        match raw {
            "auto_routine" => Self::AutoRoutine,
            _ => Self::Strict,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AssistantReasoningEffort {
    None,
    Low,
    #[default]
    Medium,
    High,
}

impl AssistantReasoningEffort {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }

    pub fn parse(raw: &str) -> Self {
        match raw {
            "none" => Self::None,
            "low" => Self::Low,
            "high" => Self::High,
            _ => Self::Medium,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantCustomPrompt {
    pub id: String,
    pub command: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub template: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AssistantWebSearchProvider {
    #[default]
    Builtin,
    Tavily,
    Bocha,
    Brave,
    Exa,
    Custom,
}

impl AssistantWebSearchProvider {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Builtin => "builtin",
            Self::Tavily => "tavily",
            Self::Bocha => "bocha",
            Self::Brave => "brave",
            Self::Exa => "exa",
            Self::Custom => "custom",
        }
    }

    pub fn parse(raw: &str) -> Self {
        match raw {
            "tavily" => Self::Tavily,
            "bocha" => Self::Bocha,
            "brave" => Self::Brave,
            "exa" => Self::Exa,
            "custom" => Self::Custom,
            _ => Self::Builtin,
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone)]
pub struct WebSearchCredentials {
    pub provider: AssistantWebSearchProvider,
    pub api_key: Option<String>,
    pub base_url: Option<String>,
    pub proxy_url: Option<String>,
    pub web_fetch_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantSettings {
    pub primary_provider_id: Option<String>,
    pub primary_model_id: Option<String>,
    pub aux_provider_id: Option<String>,
    pub aux_model_id: Option<String>,
    #[serde(default)]
    pub voice_provider_id: Option<String>,
    #[serde(default)]
    pub voice_model_id: Option<String>,
    #[serde(default)]
    pub voice_language: Option<String>,
    #[serde(default)]
    pub voice_auto_send: bool,
    #[serde(default)]
    pub web_search_provider: AssistantWebSearchProvider,
    #[serde(default)]
    pub has_web_search_api_key: bool,
    #[serde(default)]
    pub web_search_api_key_mask: Option<String>,
    #[serde(default)]
    pub web_search_base_url: Option<String>,
    #[serde(default)]
    pub web_search_proxy_url: Option<String>,
    #[serde(default)]
    pub has_web_search_proxy_auth: bool,
    #[serde(default = "default_true")]
    pub web_fetch_enabled: bool,
    pub approval_mode: AssistantApprovalMode,
    pub show_floating_button: bool,
    pub shortcut: String,
    pub max_steps_per_run: u32,
    pub compaction_threshold_ratio: f64,
    pub reasoning_effort: AssistantReasoningEffort,
    pub custom_prompts: Vec<AssistantCustomPrompt>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantSettingsSaveInput {
    pub primary_provider_id: Option<String>,
    pub primary_model_id: Option<String>,
    pub aux_provider_id: Option<String>,
    pub aux_model_id: Option<String>,
    #[serde(default)]
    pub voice_provider_id: Option<String>,
    #[serde(default)]
    pub voice_model_id: Option<String>,
    #[serde(default)]
    pub voice_language: Option<String>,
    #[serde(default)]
    pub voice_auto_send: bool,
    #[serde(default)]
    pub web_search_provider: Option<AssistantWebSearchProvider>,
    #[serde(default)]
    pub web_search_api_key: Option<String>,
    #[serde(default)]
    pub clear_web_search_api_key: bool,
    #[serde(default)]
    pub web_search_base_url: Option<String>,
    #[serde(default)]
    pub web_search_proxy_url: Option<String>,
    #[serde(default)]
    pub clear_web_search_proxy_auth: bool,
    #[serde(default)]
    pub web_fetch_enabled: Option<bool>,
    pub approval_mode: AssistantApprovalMode,
    pub show_floating_button: bool,
    pub shortcut: String,
    pub max_steps_per_run: u32,
    pub compaction_threshold_ratio: f64,
    pub reasoning_effort: AssistantReasoningEffort,
    pub custom_prompts: Vec<AssistantCustomPrompt>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantAudioTranscribeInput {
    pub mime_type: String,
    pub data_base64: String,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantAudioTranscribeResult {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub duration_ms: u64,
    pub model_id: String,
    pub provider_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantStorageStats {
    pub db_path: String,
    pub db_bytes: u64,
    pub attachments_dir: String,
    pub attachments_bytes: u64,
    pub exports_dir: String,
    pub exports_bytes: u64,
    pub session_count: u64,
    pub message_count: u64,
    pub audit_log_count: u64,
    pub memory_count: u64,
    pub schedule_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cached_tokens: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMessageRecord {
    pub id: String,
    pub session_id: String,
    pub parent_id: Option<String>,
    pub role: String,
    pub parts: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<AssistantUsage>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantSessionSummary {
    pub id: String,
    pub title: String,
    pub scope_connection_id: Option<String>,
    pub active_branch_leaf_id: Option<String>,
    pub pinned: bool,
    pub message_count: u64,
    pub pending_approval_count: u64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantApprovalRecord {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub run_id: String,
    pub tool_call_id: String,
    pub tool_name: String,
    pub risk_level: String,
    pub operation_id: String,
    pub connection_id: Option<String>,
    pub title: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    #[serde(default)]
    pub items: Vec<Value>,
    pub display_args: Value,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decision_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decided_at: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantPlanStep {
    pub id: String,
    pub title: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantSubagentTaskProgress {
    pub id: String,
    pub title: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantSessionDetail {
    pub session: AssistantSessionSummary,
    pub messages: Vec<AssistantMessageRecord>,
    pub pending_approvals: Vec<AssistantApprovalRecord>,
    #[serde(default)]
    pub plan: Vec<AssistantPlanStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantMemoryRecord {
    pub id: String,
    pub title: String,
    pub content: String,
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub scope_connection_id: Option<String>,
    pub pinned: bool,
    pub source: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantMemorySaveInput {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    pub content: String,
    #[serde(default = "default_memory_category")]
    pub category: String,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub scope_connection_id: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub source: Option<String>,
}

fn default_memory_category() -> String {
    "general".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantWebhookView {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub has_url: bool,
    pub url_mask: Option<String>,
    pub has_secret: bool,
    pub secret_mask: Option<String>,
    pub chat_id: Option<String>,
    pub enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantWebhookSaveInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub clear_secret: bool,
    #[serde(default)]
    pub chat_id: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone)]
pub struct AssistantWebhookCredentials {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub url: String,
    pub secret: Option<String>,
    pub chat_id: Option<String>,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantWebhookTestResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_code: Option<u16>,
    pub latency_ms: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantScheduleRecord {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub connection_id: Option<String>,
    pub schedule_kind: String,
    pub interval_minutes: Option<u32>,
    pub daily_time: Option<String>,
    pub cron_expr: Option<String>,
    pub timezone: Option<String>,
    pub webhook_id: Option<String>,
    pub notify_condition: String,
    pub enabled: bool,
    pub last_run_at: Option<i64>,
    pub next_run_at: Option<i64>,
    pub last_status: String,
    pub last_summary: Option<String>,
    pub last_session_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantScheduleSaveInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub prompt: String,
    #[serde(default)]
    pub connection_id: Option<String>,
    pub schedule_kind: String,
    #[serde(default)]
    pub interval_minutes: Option<u32>,
    #[serde(default)]
    pub daily_time: Option<String>,
    #[serde(default)]
    pub cron_expr: Option<String>,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default)]
    pub webhook_id: Option<String>,
    #[serde(default = "default_notify_condition")]
    pub notify_condition: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_notify_condition() -> String {
    "always".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantScheduleRunRecord {
    pub id: String,
    pub schedule_id: String,
    pub session_id: Option<String>,
    pub status: String,
    pub summary: Option<String>,
    pub error_message: Option<String>,
    pub notified: bool,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantExportFileItem {
    pub file_name: String,
    pub rel_path: String,
    pub format: String,
    pub byte_size: u64,
    pub modified_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantExportPreview {
    pub file_name: String,
    pub rel_path: String,
    pub format: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_rows: Option<u64>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantAuditLogRecord {
    pub id: String,
    pub session_id: Option<String>,
    pub run_id: Option<String>,
    pub tool_name: String,
    pub source: String,
    pub connection_id: Option<String>,
    pub operation_id: Option<String>,
    pub approval_id: Option<String>,
    pub redacted_args: Value,
    pub outcome: String,
    pub duration_ms: u64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantAuditLogPage {
    pub items: Vec<AssistantAuditLogRecord>,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantSessionLeaseItem {
    pub lease_id: String,
    pub profile_id: String,
    pub connection_id: String,
    pub profile_name: String,
    pub owner_label: String,
    pub idle_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantActivePeekContext {
    pub kind: String,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantWorkspaceContextSnapshot {
    pub connection_id: Option<String>,
    pub provider_id: Option<String>,
    pub workspace_name: Option<String>,
    pub active_section: String,
    #[serde(default)]
    pub selected_profile_ids: Vec<String>,
    #[serde(default)]
    pub selected_profile_total: u64,
    #[serde(default)]
    pub active_peek: Option<AssistantActivePeekContext>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantEntityMention {
    pub kind: String,
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub connection_id: Option<String>,
    #[serde(default)]
    pub plugin_id: Option<String>,
    #[serde(default)]
    pub capability: Option<String>,
    #[serde(default)]
    pub entity_type: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantRunStartInput {
    pub session_id: String,
    #[serde(default)]
    pub parent_message_id: Option<String>,
    pub text: String,
    #[serde(default)]
    pub mentions: Vec<AssistantEntityMention>,
    #[serde(default)]
    pub attachment_ids: Vec<String>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<AssistantReasoningEffort>,
    #[serde(default)]
    pub context: Option<AssistantWorkspaceContextSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantRunRegenerateInput {
    pub session_id: String,
    pub target_message_id: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<AssistantReasoningEffort>,
    #[serde(default)]
    pub context: Option<AssistantWorkspaceContextSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantApprovalDecisionInput {
    pub approval_id: String,
    pub decision: String,
    #[serde(default)]
    pub decision_note: Option<String>,
    #[serde(default)]
    pub selected_item_ids: Option<Vec<String>>,
    #[serde(default)]
    pub allow_similar_in_session: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantTakeoverResumeInput {
    pub takeover_id: String,
    pub action: String,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantMcpEnvInput {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMcpServerView {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub transport: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: Vec<AssistantMaskedHeader>,
    pub url: Option<String>,
    pub headers: Vec<AssistantMaskedHeader>,
    pub enabled: bool,
    pub trust_readonly_annotations: bool,
    pub tool_overrides: BTreeMap<String, String>,
    pub timeout_ms: u32,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantMcpServerSaveInput {
    #[serde(default)]
    pub id: Option<String>,
    pub slug: String,
    pub name: String,
    pub transport: String,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Option<Vec<AssistantMcpEnvInput>>,
    #[serde(default)]
    pub clear_env: bool,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: Option<Vec<AssistantHeaderInput>>,
    #[serde(default)]
    pub clear_headers: bool,
    pub enabled: bool,
    #[serde(default)]
    pub trust_readonly_annotations: bool,
    #[serde(default)]
    pub tool_overrides: Option<BTreeMap<String, String>>,
    #[serde(default = "default_mcp_timeout_ms")]
    pub timeout_ms: u32,
}

fn default_mcp_timeout_ms() -> u32 {
    30_000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerMcpServerConfig {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub transport: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: Vec<AssistantMcpEnvInput>,
    pub url: Option<String>,
    pub headers: Vec<AssistantHeaderInput>,
    pub enabled: bool,
    pub trust_readonly_annotations: bool,
    pub tool_overrides: BTreeMap<String, String>,
    pub timeout_ms: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMcpToolDescriptor {
    pub name: String,
    pub namespaced_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_only_hint: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destructive_hint: Option<bool>,
    #[serde(default = "default_mcp_override")]
    pub r#override: String,
}

fn default_mcp_override() -> String {
    "inherit".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMcpProbeResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
    #[serde(default)]
    pub tools: Vec<AssistantMcpToolDescriptor>,
}

pub fn validate_mcp_slug(raw: &str) -> AssistantResult<String> {
    let clean = raw.trim().to_ascii_lowercase();
    let valid = !clean.is_empty()
        && clean.len() <= 48
        && clean
            .as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && clean
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-');
    if !valid {
        return Err(AssistantError::new(
            "invalid_mcp_slug",
            "MCP Slug 必须以小写字母或数字开头，仅支持 a-z、0-9、_、-，长度 1–48",
        ));
    }
    Ok(clean)
}

pub fn parse_mcp_namespaced_tool(namespaced: &str) -> Option<(String, String)> {
    let rest = namespaced.strip_prefix("mcp__")?;
    let idx = rest.find("__")?;
    if idx == 0 {
        return None;
    }
    let slug = &rest[..idx];
    let tool = &rest[idx + 2..];
    if tool.is_empty() || validate_mcp_slug(slug).is_err() {
        return None;
    }
    Some((slug.to_string(), tool.to_string()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantAttachmentSaveInput {
    pub session_id: String,
    #[serde(default)]
    pub kind: Option<String>,
    pub mime_type: String,
    pub data_base64: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantAttachmentMeta {
    pub id: String,
    pub session_id: String,
    #[serde(default = "default_attachment_kind")]
    pub kind: String,
    pub mime_type: String,
    pub byte_size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub created_at: i64,
}

fn default_attachment_kind() -> String {
    "image".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantAttachmentData {
    pub meta: AssistantAttachmentMeta,
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssistantRunStartResponse {
    pub run_id: String,
    pub session_id: String,
    pub user_message_id: String,
    pub assistant_message_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AssistantEvent {
    #[serde(rename_all = "camelCase")]
    RunStarted {
        run_id: String,
        session_id: String,
        message_id: String,
        parent_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    StepStarted { run_id: String, step_index: u32 },
    #[serde(rename_all = "camelCase")]
    ThinkingDelta {
        run_id: String,
        part_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    TextDelta {
        run_id: String,
        part_id: String,
        delta: String,
    },
    #[serde(rename_all = "camelCase")]
    ToolCallStart {
        run_id: String,
        tool_call_id: String,
        tool_name: String,
        source: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        risk_level: Option<String>,
        display_args: Value,
    },
    #[serde(rename_all = "camelCase")]
    ApprovalRequired {
        run_id: String,
        approval: Box<AssistantApprovalRecord>,
    },
    #[serde(rename_all = "camelCase")]
    HumanTakeoverRequired {
        run_id: String,
        takeover_id: String,
        profile_id: String,
        connection_id: String,
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        url: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ToolCallResult {
        run_id: String,
        tool_call_id: String,
        outcome: String,
        summary: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<Value>,
        duration_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    UiIntent { run_id: String, intent: Value },
    #[serde(rename_all = "camelCase")]
    PlanUpdated {
        run_id: String,
        session_id: String,
        steps: Vec<AssistantPlanStep>,
    },
    #[serde(rename_all = "camelCase")]
    SubagentProgress {
        run_id: String,
        tool_call_id: String,
        tasks: Vec<AssistantSubagentTaskProgress>,
    },
    #[serde(rename_all = "camelCase")]
    Usage {
        run_id: String,
        usage: AssistantUsage,
    },
    #[serde(rename_all = "camelCase")]
    RunFinished {
        run_id: String,
        finish_reason: String,
        message_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        session_title: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    RunCancelled { run_id: String, reason: String },
    #[serde(rename_all = "camelCase")]
    RunError {
        run_id: String,
        code: String,
        message: String,
        #[serde(default)]
        retryable: bool,
    },
}

pub fn mask_secret(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "••••••••".into();
    }
    let prefix: String = chars.iter().take(3).collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}••••{suffix}")
}

pub fn validate_http_url(raw: &str, field_label: &str) -> AssistantResult<String> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed).map_err(|_| {
        AssistantError::new(
            "invalid_url",
            format!("{field_label} 格式无效，请填写 http:// 或 https:// 地址"),
        )
    })?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(AssistantError::new(
            "invalid_url",
            format!("{field_label} 仅支持 http:// 或 https:// 协议"),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_proxy_url(raw: &str) -> AssistantResult<String> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed).map_err(|_| {
        AssistantError::new(
            "invalid_proxy_url",
            "代理地址格式无效，支持 http://、https://、socks5://、socks5h://",
        )
    })?;
    if !matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h")
        || parsed.host_str().is_none()
    {
        return Err(AssistantError::new(
            "invalid_proxy_url",
            "代理协议仅支持 http://、https://、socks5://、socks5h://",
        ));
    }
    Ok(trimmed.to_string())
}

/// Strip embedded proxy credentials before sending a provider view to the WebView.
pub fn scrub_proxy_url_for_display(raw: &str) -> (String, bool) {
    let Ok(mut parsed) = Url::parse(raw.trim()) else {
        return (raw.trim().to_string(), false);
    };
    let has_auth = !parsed.username().is_empty() || parsed.password().is_some();
    if has_auth {
        let _ = parsed.set_username("");
        let _ = parsed.set_password(None);
    }
    (parsed.to_string(), has_auth)
}

pub fn truncate_chars(raw: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let count = raw.chars().count();
    if count <= max_chars {
        return raw.to_string();
    }
    let mut out: String = raw.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

pub fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
