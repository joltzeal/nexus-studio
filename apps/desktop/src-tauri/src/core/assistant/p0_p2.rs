use base64::Engine as _;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;

use super::dto::*;
use super::policy::is_subagent_allowed_tool;
use super::store::AssistantStore;
use super::tools::{ToolExecutionOutput, WorkbenchTools};
use super::worker::AssistantWorkerSupervisor;

pub fn is_p0_p2_tool(tool_name: &str) -> bool {
    matches!(
        tool_name,
        "web_search"
            | "web_fetch"
            | "calculate"
            | "get_current_time"
            | "parse_attachment"
            | "query_table"
            | "export_artifact"
            | "plan_steps"
            | "memory_search"
            | "memory_save"
            | "memory_delete"
            | "spawn_subagents"
            | "list_webhooks"
            | "notify_webhook"
            | "list_schedules"
            | "save_schedule"
            | "toggle_schedule"
            | "delete_schedule"
            | "run_schedule_now"
    )
}

pub fn p0_p2_tool_definitions() -> Vec<Value> {
    vec![
        // ── P0.1 Lightweight Web Search & Fetch ──
        json!({
            "name": "web_search",
            "description": "Fast, browser-free live web search (L0). ALWAYS use this first for weather, FX rates, news, public docs, industry/e-commerce niche discovery, and general facts instead of opening a browser Profile.",
            "inputSchema": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string", "description": "Search query keywords" },
                    "maxResults": { "type": "integer", "minimum": 1, "maximum": 10 },
                    "topic": { "type": "string", "enum": ["general", "news"] }
                }
            }
        }),
        json!({
            "name": "web_fetch",
            "description": "Fetch and extract readable Markdown/text from a public http/https URL without launching a browser (L0, SSRF-protected). Output is wrapped in <untrusted_web_content>.",
            "inputSchema": {
                "type": "object",
                "required": ["url"],
                "properties": {
                    "url": { "type": "string" },
                    "maxChars": { "type": "integer", "minimum": 500, "maximum": 24000 }
                }
            }
        }),
        // ── P0.2 Precision Math & Time ──
        json!({
            "name": "calculate",
            "description": "Deterministic safe math & e-commerce finance evaluator (L0). Supports + - * / ^ %, variables, functions (round, floor, ceil, abs, min, max, sum, avg, sqrt, pow, log, ln, margin(price, cost), roi(profit, cost), markup(price, cost)), and batch expressions. Always use instead of mental arithmetic.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "expression": { "type": "string" },
                    "expressions": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["expression"],
                            "properties": {
                                "label": { "type": "string" },
                                "expression": { "type": "string" }
                            }
                        }
                    },
                    "variables": { "type": "object", "additionalProperties": { "type": "number" } },
                    "precision": { "type": "integer", "minimum": 0, "maximum": 10 }
                }
            }
        }),
        json!({
            "name": "get_current_time",
            "description": "Get exact current date/time across local and international e-commerce timezones (Asia/Shanghai, America/Los_Angeles, America/New_York, Europe/London, Asia/Tokyo, or custom IANA zones), or convert a given timestamp.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "timezones": { "type": "array", "items": { "type": "string" } },
                    "timestamp": { "type": "string", "description": "Optional ISO date/timestamp to convert" }
                }
            }
        }),
        // ── P0.3 Document Parsing, Table Querying & Artifact Export ──
        json!({
            "name": "parse_attachment",
            "description": "Parse an uploaded CSV, TSV, XLSX, JSON, Markdown, TXT, or PDF attachment by attachmentId and return schema/columns, row count, and preview rows or text (L0).",
            "inputSchema": {
                "type": "object",
                "required": ["attachmentId"],
                "properties": {
                    "attachmentId": { "type": "string" },
                    "sheet": { "type": "string", "description": "Optional Excel worksheet name" },
                    "maxRows": { "type": "integer", "minimum": 1, "maximum": 100 },
                    "maxChars": { "type": "integer", "minimum": 500, "maximum": 20000 }
                }
            }
        }),
        json!({
            "name": "query_table",
            "description": "Deterministically filter, deduplicate, group, aggregate (count/sum/avg/min/max), sort, select columns, and paginate over an uploaded CSV/TSV/XLSX/JSON table attachment (L0).",
            "inputSchema": {
                "type": "object",
                "required": ["attachmentId"],
                "properties": {
                    "attachmentId": { "type": "string" },
                    "sheet": { "type": "string" },
                    "filters": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["column", "op"],
                            "properties": {
                                "column": { "type": "string" },
                                "op": {
                                    "type": "string",
                                    "enum": ["eq", "neq", "contains", "not_contains", "gt", "gte", "lt", "lte", "in", "is_empty", "not_empty"]
                                },
                                "value": {}
                            }
                        }
                    },
                    "dedupeBy": { "type": "array", "items": { "type": "string" } },
                    "groupBy": { "type": "array", "items": { "type": "string" } },
                    "aggregations": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["op", "alias"],
                            "properties": {
                                "op": { "type": "string", "enum": ["count", "sum", "avg", "min", "max"] },
                                "column": { "type": "string" },
                                "alias": { "type": "string" }
                            }
                        }
                    },
                    "sortBy": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["column"],
                            "properties": {
                                "column": { "type": "string" },
                                "direction": { "type": "string", "enum": ["asc", "desc"] }
                            }
                        }
                    },
                    "select": { "type": "array", "items": { "type": "string" } },
                    "offset": { "type": "integer", "minimum": 0 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
                }
            }
        }),
        json!({
            "name": "export_artifact",
            "description": "Export a structured research report or product scorecard into the assistant exports folder as Markdown (.md), UTF-8 BOM CSV (.csv), JSON (.json), or Excel (.xlsx). Returns file metadata with open/reveal actions.",
            "inputSchema": {
                "type": "object",
                "required": ["format", "fileName"],
                "properties": {
                    "format": { "type": "string", "enum": ["markdown", "csv", "json", "xlsx"] },
                    "fileName": { "type": "string" },
                    "title": { "type": "string" },
                    "content": { "type": "string", "description": "Markdown body text" },
                    "columns": { "type": "array", "items": { "type": "string" } },
                    "rows": { "type": "array", "items": { "type": "object" } },
                    "data": {}
                }
            }
        }),
        // ── P1.1 Structured Task Plan ──
        json!({
            "name": "plan_steps",
            "description": "Create or update the live visual step-by-step checklist for the current multi-step task (L0). Always send the full ordered step list (2-12 steps) and update statuses as you progress.",
            "inputSchema": {
                "type": "object",
                "required": ["steps"],
                "properties": {
                    "steps": {
                        "type": "array",
                        "maxItems": 20,
                        "items": {
                            "type": "object",
                            "required": ["title", "status"],
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" },
                                "status": { "type": "string", "enum": ["pending", "in_progress", "completed", "failed", "skipped"] },
                                "note": { "type": "string" }
                            }
                        }
                    }
                }
            }
        }),
        // ── P1.2 Cross-Session Business Memory ──
        json!({
            "name": "memory_search",
            "description": "Search persisted cross-session user preferences, e-commerce sourcing rules, and workflow memories (L0).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "category": { "type": "string", "enum": ["preference", "sourcing", "ecommerce", "workflow", "general"] },
                    "connectionId": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "memory_save",
            "description": "Save or update a cross-session user preference or business rule in the memory store (e.g., target marketplace, price band, margin floor, excluded categories).",
            "inputSchema": {
                "type": "object",
                "required": ["title", "content"],
                "properties": {
                    "id": { "type": "string" },
                    "title": { "type": "string" },
                    "content": { "type": "string" },
                    "category": { "type": "string", "enum": ["preference", "sourcing", "ecommerce", "workflow", "general"] },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "scopeConnectionId": { "type": "string" },
                    "pinned": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "memory_delete",
            "description": "Delete a saved business memory by ID (L2 approval required).",
            "inputSchema": {
                "type": "object",
                "required": ["memoryId"],
                "properties": {
                    "memoryId": { "type": "string" }
                }
            }
        }),
        // ── P2.1 Parallel Research Sub-Agents ──
        json!({
            "name": "spawn_subagents",
            "description": "Fan out 1-5 independent read-only research tasks in parallel using lightweight sub-agents (L0). Ideal for researching multiple competitors, niches, or data sources simultaneously without bloating main context. Sub-agents can only use read-only web/math/table/workbench tools.",
            "inputSchema": {
                "type": "object",
                "required": ["tasks"],
                "properties": {
                    "tasks": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 5,
                        "items": {
                            "type": "object",
                            "required": ["title", "prompt"],
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" },
                                "prompt": { "type": "string" },
                                "context": { "type": "string" }
                            }
                        }
                    },
                    "maxStepsPerTask": { "type": "integer", "minimum": 1, "maximum": 8 }
                }
            }
        }),
        // ── P2.2 Webhook Notifications & Scheduled Tasks ──
        json!({
            "name": "list_webhooks",
            "description": "List saved notification webhook channels (Feishu, WeCom, DingTalk, Telegram, Slack, Generic) with masked URLs (L0).",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "notify_webhook",
            "description": "Send a formatted notification to a saved webhook channel (by webhookId, L1) or an ad-hoc HTTPS webhook URL (L2 approval required).",
            "inputSchema": {
                "type": "object",
                "required": ["title", "content"],
                "properties": {
                    "webhookId": { "type": "string", "description": "ID of a saved webhook channel from list_webhooks" },
                    "url": { "type": "string", "description": "Ad-hoc HTTPS webhook URL (triggers L2 approval)" },
                    "kind": { "type": "string", "enum": ["feishu", "wecom", "dingtalk", "telegram", "slack", "generic"] },
                    "chatId": { "type": "string" },
                    "title": { "type": "string" },
                    "content": { "type": "string" },
                    "level": { "type": "string", "enum": ["info", "warning", "error", "success"] }
                }
            }
        }),
        json!({
            "name": "list_schedules",
            "description": "List configured recurring background inspection/research schedules (L0).",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "save_schedule",
            "description": "Create or update a recurring in-app background schedule (interval, daily HH:MM, or 5-field cron) with optional webhook notification (L2 approval required).",
            "inputSchema": {
                "type": "object",
                "required": ["name", "prompt", "scheduleKind"],
                "properties": {
                    "id": { "type": "string" },
                    "name": { "type": "string" },
                    "prompt": { "type": "string" },
                    "connectionId": { "type": "string" },
                    "scheduleKind": { "type": "string", "enum": ["interval", "daily", "cron"] },
                    "intervalMinutes": { "type": "integer", "minimum": 5, "maximum": 10080 },
                    "dailyTime": { "type": "string", "description": "HH:MM in schedule timezone" },
                    "cronExpr": { "type": "string", "description": "5-field cron: min hour dom mon dow" },
                    "timezone": { "type": "string" },
                    "webhookId": { "type": "string" },
                    "notifyCondition": { "type": "string", "enum": ["always", "on_error", "never"] },
                    "enabled": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "toggle_schedule",
            "description": "Enable or pause a recurring background schedule by scheduleId.",
            "inputSchema": {
                "type": "object",
                "required": ["scheduleId", "enabled"],
                "properties": {
                    "scheduleId": { "type": "string" },
                    "enabled": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "delete_schedule",
            "description": "Permanently delete a recurring background schedule by scheduleId (L2 approval required).",
            "inputSchema": {
                "type": "object",
                "required": ["scheduleId"],
                "properties": {
                    "scheduleId": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "run_schedule_now",
            "description": "Trigger an immediate headless run of a saved schedule by scheduleId (L2 approval required).",
            "inputSchema": {
                "type": "object",
                "required": ["scheduleId"],
                "properties": {
                    "scheduleId": { "type": "string" }
                }
            }
        }),
    ]
}

fn require_str<'a>(args: &'a Value, key: &str) -> AssistantResult<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AssistantError::new("invalid_args", format!("缺少必填参数 `{key}`")))
}

fn optional_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub type SubagentProgressCache = Arc<Mutex<HashMap<String, Vec<AssistantSubagentTaskProgress>>>>;

#[allow(clippy::too_many_arguments)]
pub async fn execute_p0_p2_tool(
    tool_name: &str,
    run_id: &str,
    tool_call_id: &str,
    session_id: &str,
    args: &Value,
    store: &Arc<AssistantStore>,
    worker: &Arc<AssistantWorkerSupervisor>,
    tools: &Arc<WorkbenchTools>,
    channel: &Option<Channel<AssistantEvent>>,
    subagent_provider: &WorkerProviderCredentials,
    subagent_model: &AssistantModelDescriptor,
    provider_proxy_url: Option<&str>,
    schedule_trigger: Option<Arc<dyn Fn(String) + Send + Sync>>,
    subagent_progress_cache: Option<&SubagentProgressCache>,
) -> AssistantResult<ToolExecutionOutput> {
    match tool_name {
        "web_search" => {
            let query = require_str(args, "query")?;
            let max_results = args.get("maxResults").and_then(Value::as_u64).unwrap_or(6);
            let topic = optional_str(args, "topic").unwrap_or("general");
            let creds = store.get_web_search_credentials()?;
            let effective_proxy = creds
                .proxy_url
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(provider_proxy_url);
            let res = worker
                .request_with_timeout(
                    "web.search",
                    json!({
                        "query": query,
                        "maxResults": max_results,
                        "topic": topic,
                        "provider": creds.provider.as_str(),
                        "apiKey": creds.api_key,
                        "baseUrl": creds.base_url,
                        "proxyUrl": effective_proxy,
                    }),
                    Duration::from_secs(25),
                )
                .await?;
            let count = res
                .get("results")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            let provider_name = res
                .get("provider")
                .and_then(Value::as_str)
                .unwrap_or(creds.provider.as_str());
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!(
                    "联网搜索「{}」返回 {count} 条结果（{provider_name}）",
                    truncate_chars(query, 40)
                ),
                model_content: res.clone(),
                detail: Some(res),
                ui_intent: None,
            })
        }
        "web_fetch" => {
            let creds = store.get_web_search_credentials()?;
            if !creds.web_fetch_enabled {
                return Err(AssistantError::new(
                    "web_fetch_disabled",
                    "网页正文抓取（web_fetch）已在设置中关闭，可在「设置 → AI 助手 → 联网搜索」重新开启",
                ));
            }
            let url = require_str(args, "url")?;
            let max_chars = args
                .get("maxChars")
                .and_then(Value::as_u64)
                .unwrap_or(10_000);
            let effective_proxy = creds
                .proxy_url
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(provider_proxy_url);
            let res = worker
                .request_with_timeout(
                    "web.fetch",
                    json!({
                        "url": url,
                        "maxChars": max_chars,
                        "proxyUrl": effective_proxy,
                    }),
                    Duration::from_secs(30),
                )
                .await?;
            let title = res.get("title").and_then(Value::as_str).unwrap_or("");
            let summary = if title.is_empty() {
                format!("已读取网页正文：{}", truncate_chars(url, 80))
            } else {
                format!("已读取网页「{}」", truncate_chars(title, 60))
            };
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary,
                model_content: res.clone(),
                detail: Some(json!({
                    "url": res.get("url"),
                    "finalUrl": res.get("finalUrl"),
                    "title": res.get("title"),
                    "contentType": res.get("contentType"),
                    "truncated": res.get("truncated"),
                })),
                ui_intent: None,
            })
        }
        "calculate" => {
            let res = worker.request("tools.calculate", args.clone()).await?;
            let items = res
                .get("results")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let summary = if items.len() == 1 {
                let first = &items[0];
                format!(
                    "计算结果：{} = {}",
                    first
                        .get("expression")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                    first.get("formatted").and_then(Value::as_str).unwrap_or("")
                )
            } else {
                format!("已完成 {} 项精确计算", items.len())
            };
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary,
                model_content: res.clone(),
                detail: Some(res),
                ui_intent: None,
            })
        }
        "get_current_time" => {
            let res = worker.request("tools.currentTime", args.clone()).await?;
            let primary = res
                .get("zones")
                .and_then(Value::as_array)
                .and_then(|z| z.first())
                .and_then(|z| z.get("formatted"))
                .and_then(Value::as_str)
                .unwrap_or("");
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("当前时间：{primary}"),
                model_content: res.clone(),
                detail: Some(res),
                ui_intent: None,
            })
        }
        "parse_attachment" => {
            let att_id = require_str(args, "attachmentId")?;
            let loaded = store.read_attachment(att_id)?;
            if loaded.meta.session_id != session_id {
                return Err(AssistantError::new(
                    "invalid_attachment_session",
                    "无权读取其他会话的附件",
                ));
            }
            let res = worker
                .request(
                    "tools.parseDocument",
                    json!({
                        "dataBase64": loaded.data_base64,
                        "mimeType": loaded.meta.mime_type,
                        "fileName": loaded.meta.name,
                        "sheet": optional_str(args, "sheet"),
                        "maxRows": args.get("maxRows").and_then(Value::as_u64),
                        "maxChars": args.get("maxChars").and_then(Value::as_u64),
                    }),
                )
                .await?;
            let name = loaded.meta.name.as_deref().unwrap_or(att_id);
            let summary = if res.get("kind").and_then(Value::as_str) == Some("table") {
                let rows = res.get("totalRows").and_then(Value::as_u64).unwrap_or(0);
                let cols = res
                    .get("columns")
                    .and_then(Value::as_array)
                    .map(|c| c.len())
                    .unwrap_or(0);
                format!("已解析表格「{name}」（{rows} 行 × {cols} 列）")
            } else {
                let chars = res.get("totalChars").and_then(Value::as_u64).unwrap_or(0);
                format!("已解析文档「{name}」（约 {chars} 字符）")
            };
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary,
                model_content: res.clone(),
                detail: Some(res),
                ui_intent: None,
            })
        }
        "query_table" => {
            let att_id = require_str(args, "attachmentId")?;
            let loaded = store.read_attachment(att_id)?;
            if loaded.meta.session_id != session_id {
                return Err(AssistantError::new(
                    "invalid_attachment_session",
                    "无权查询其他会话的附件",
                ));
            }
            let res = worker
                .request(
                    "tools.queryTable",
                    json!({
                        "dataBase64": loaded.data_base64,
                        "mimeType": loaded.meta.mime_type,
                        "query": {
                            "sheet": optional_str(args, "sheet"),
                            "filters": args.get("filters"),
                            "dedupeBy": args.get("dedupeBy"),
                            "groupBy": args.get("groupBy"),
                            "aggregations": args.get("aggregations"),
                            "sortBy": args.get("sortBy"),
                            "select": args.get("select"),
                            "offset": args.get("offset"),
                            "limit": args.get("limit"),
                        }
                    }),
                )
                .await?;
            let matched = res.get("matchedRows").and_then(Value::as_u64).unwrap_or(0);
            let returned = res.get("returnedRows").and_then(Value::as_u64).unwrap_or(0);
            let total = res.get("totalRows").and_then(Value::as_u64).unwrap_or(0);
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!(
                    "表格查询完成：总计 {total} 行，命中 {matched} 行，返回 {returned} 行"
                ),
                model_content: res.clone(),
                detail: Some(res),
                ui_intent: None,
            })
        }
        "export_artifact" => {
            let format = require_str(args, "format")?;
            let file_name = require_str(args, "fileName")?;
            let built = worker
                .request(
                    "tools.buildExport",
                    json!({
                        "format": format,
                        "fileName": file_name,
                        "title": optional_str(args, "title"),
                        "content": args.get("content"),
                        "columns": args.get("columns"),
                        "rows": args.get("rows"),
                        "data": args.get("data"),
                    }),
                )
                .await?;
            let out_name = built
                .get("fileName")
                .and_then(Value::as_str)
                .unwrap_or(file_name);
            let b64 = built
                .get("dataBase64")
                .and_then(Value::as_str)
                .ok_or_else(|| AssistantError::new("export_failed", "生成导出文件数据失败"))?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|_| AssistantError::new("export_failed", "解码导出文件数据失败"))?;
            let (rel_path, full_path, byte_size) = store.save_export_artifact(out_name, &bytes)?;
            let row_count = built.get("rowCount").and_then(Value::as_u64);
            let detail = json!({
                "exportArtifact": {
                    "fileName": out_name,
                    "relPath": rel_path,
                    "fullPath": full_path.to_string_lossy(),
                    "format": format,
                    "byteSize": byte_size,
                    "rowCount": row_count,
                }
            });
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("已导出报告文件「{out_name}」（{} 字节）", byte_size),
                model_content: detail.clone(),
                detail: Some(detail),
                ui_intent: None,
            })
        }
        "plan_steps" => {
            let raw_steps = args
                .get("steps")
                .and_then(Value::as_array)
                .ok_or_else(|| AssistantError::new("invalid_args", "缺少 steps 数组"))?;
            let mut steps = Vec::new();
            for (idx, item) in raw_steps.iter().take(20).enumerate() {
                let title = item
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| truncate_chars(s, 160));
                let Some(title) = title else {
                    continue;
                };
                let status = match item
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("pending")
                {
                    "pending" | "in_progress" | "completed" | "failed" | "skipped" => item
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap()
                        .to_string(),
                    _ => "pending".to_string(),
                };
                let id = item
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("step-{}", idx + 1));
                let note = item
                    .get("note")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| truncate_chars(s, 400));
                steps.push(AssistantPlanStep {
                    id,
                    title,
                    status,
                    note,
                });
            }
            store.set_session_plan(session_id, &steps)?;
            if let Some(ch) = channel {
                let _ = ch.send(AssistantEvent::PlanUpdated {
                    run_id: run_id.to_string(),
                    session_id: session_id.to_string(),
                    steps: steps.clone(),
                });
            }
            let done = steps.iter().filter(|s| s.status == "completed").count();
            let total = steps.len();
            let val = serde_json::to_value(&steps).unwrap_or(Value::Null);
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("已更新任务清单（已完成 {done}/{total} 步）"),
                model_content: json!({ "steps": val, "completed": done, "total": total }),
                detail: Some(json!({ "steps": val })),
                ui_intent: None,
            })
        }
        "memory_search" => {
            let query = optional_str(args, "query");
            let category = optional_str(args, "category");
            let conn_id = optional_str(args, "connectionId");
            let list = store.list_memories(query, category, conn_id)?;
            let count = list.len();
            let val = serde_json::to_value(&list).unwrap_or(json!([]));
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("检索到 {count} 条业务记忆"),
                model_content: val.clone(),
                detail: Some(val),
                ui_intent: None,
            })
        }
        "memory_save" => {
            let title = require_str(args, "title")?.to_string();
            let content = require_str(args, "content")?.to_string();
            let category = optional_str(args, "category")
                .unwrap_or("general")
                .to_string();
            let tags: Option<Vec<String>> = args.get("tags").and_then(Value::as_array).map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            });
            let saved = store.save_memory(AssistantMemorySaveInput {
                id: optional_str(args, "id").map(str::to_string),
                title,
                content,
                category,
                tags,
                scope_connection_id: optional_str(args, "scopeConnectionId").map(str::to_string),
                pinned: args.get("pinned").and_then(Value::as_bool),
                source: Some("assistant".into()),
            })?;
            let val = serde_json::to_value(&saved).unwrap_or(Value::Null);
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("已记住业务规则「{}」", saved.title),
                model_content: val.clone(),
                detail: Some(val),
                ui_intent: None,
            })
        }
        "memory_delete" => {
            let memory_id = require_str(args, "memoryId")?;
            store.delete_memory(memory_id)?;
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("已删除业务记忆 ({memory_id})"),
                model_content: json!({ "deleted": true, "memoryId": memory_id }),
                detail: None,
                ui_intent: None,
            })
        }
        "spawn_subagents" => {
            let raw_tasks = args
                .get("tasks")
                .and_then(Value::as_array)
                .ok_or_else(|| AssistantError::new("invalid_args", "缺少 tasks 数组"))?;
            let mut tasks = Vec::new();
            for (idx, item) in raw_tasks.iter().take(5).enumerate() {
                let title = item
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| truncate_chars(s, 120));
                let prompt = item
                    .get("prompt")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let (Some(title), Some(prompt)) = (title, prompt) {
                    let id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("sub-{}", idx + 1));
                    let context = item
                        .get("context")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    tasks.push(json!({
                        "id": id,
                        "title": title,
                        "prompt": prompt,
                        "context": context,
                    }));
                }
            }
            if tasks.is_empty() {
                return Err(AssistantError::new(
                    "invalid_args",
                    "至少需要 1 个有效子任务",
                ));
            }
            let max_steps = args
                .get("maxStepsPerTask")
                .and_then(Value::as_u64)
                .unwrap_or(5)
                .clamp(1, 8);
            let allowed_defs: Vec<Value> = tools
                .tool_definitions()
                .into_iter()
                .filter(|def| {
                    def.get("name")
                        .and_then(Value::as_str)
                        .is_some_and(is_subagent_allowed_tool)
                })
                .collect();

            let res = worker
                .request_with_timeout(
                    "subagents.run",
                    json!({
                        "runId": run_id,
                        "toolCallId": tool_call_id,
                        "provider": subagent_provider,
                        "model": subagent_model,
                        "tasks": tasks,
                        "tools": allowed_defs,
                        "maxStepsPerTask": max_steps,
                        "concurrency": tasks.len().min(4),
                        "timeoutMsPerTask": 45_000,
                    }),
                    Duration::from_secs(120),
                )
                .await?;
            let completed = res
                .get("completedCount")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let failed = res.get("failedCount").and_then(Value::as_u64).unwrap_or(0);
            let progress_snapshot = subagent_progress_cache.and_then(|cache| {
                let lock = cache.lock().unwrap_or_else(|e| e.into_inner());
                lock.get(tool_call_id).cloned()
            });
            let detail = json!({
                "completedCount": completed,
                "failedCount": failed,
                "subagentTasks": progress_snapshot,
                "results": res.get("results"),
            });
            Ok(ToolExecutionOutput {
                outcome: if completed > 0 || failed == 0 {
                    "ok".into()
                } else {
                    "error".into()
                },
                summary: format!(
                    "并行调研完成：成功 {completed} 项{}",
                    if failed > 0 {
                        format!("，失败 {failed} 项")
                    } else {
                        String::new()
                    }
                ),
                model_content: res,
                detail: Some(detail),
                ui_intent: None,
            })
        }
        "list_webhooks" => {
            let list = store.list_webhooks()?;
            let count = list.len();
            let val = serde_json::to_value(&list).unwrap_or(json!([]));
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("共配置 {count} 个通知 Webhook 通道"),
                model_content: val.clone(),
                detail: Some(val),
                ui_intent: None,
            })
        }
        "notify_webhook" => {
            let title = require_str(args, "title")?;
            let content = require_str(args, "content")?;
            let level = optional_str(args, "level").unwrap_or("info");
            let creds_web = store.get_web_search_credentials().ok();
            let proxy = creds_web
                .as_ref()
                .and_then(|c| c.proxy_url.as_deref())
                .filter(|s| !s.trim().is_empty())
                .or(provider_proxy_url);

            let (kind, url, secret, chat_id, target_label) =
                if let Some(webhook_id) = optional_str(args, "webhookId") {
                    let hook = store.get_webhook_credentials(webhook_id)?;
                    if !hook.enabled {
                        return Err(AssistantError::new(
                            "webhook_disabled",
                            format!("通知通道「{}」当前已禁用", hook.name),
                        ));
                    }
                    (hook.kind, hook.url, hook.secret, hook.chat_id, hook.name)
                } else {
                    let raw_url = require_str(args, "url")?;
                    let valid_url = validate_http_url(raw_url, "Webhook 地址")?;
                    let kind = optional_str(args, "kind").unwrap_or("generic").to_string();
                    let chat_id = optional_str(args, "chatId").map(str::to_string);
                    (kind, valid_url, None, chat_id, "自定义 Webhook".to_string())
                };

            let res = worker
                .request_with_timeout(
                    "webhook.send",
                    json!({
                        "kind": kind,
                        "url": url,
                        "secret": secret,
                        "chatId": chat_id,
                        "title": title,
                        "content": content,
                        "level": level,
                        "proxyUrl": proxy,
                    }),
                    Duration::from_secs(20),
                )
                .await?;
            let ok = res.get("ok").and_then(Value::as_bool).unwrap_or(false);
            let message = res.get("message").and_then(Value::as_str).unwrap_or(if ok {
                "通知发送成功"
            } else {
                "通知发送失败"
            });
            if !ok {
                return Err(AssistantError::new("webhook_send_failed", message));
            }
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("已向「{target_label}」推送通知：{title}"),
                model_content: res.clone(),
                detail: Some(res),
                ui_intent: None,
            })
        }
        "list_schedules" => {
            let list = store.list_schedules()?;
            let count = list.len();
            let val = serde_json::to_value(&list).unwrap_or(json!([]));
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("共配置 {count} 个后台定时巡检任务"),
                model_content: val.clone(),
                detail: Some(val),
                ui_intent: None,
            })
        }
        "save_schedule" => {
            let name = require_str(args, "name")?.to_string();
            let prompt = require_str(args, "prompt")?.to_string();
            let schedule_kind = require_str(args, "scheduleKind")?.to_string();
            let saved = store.save_schedule(AssistantScheduleSaveInput {
                id: optional_str(args, "id").map(str::to_string),
                name,
                prompt,
                connection_id: optional_str(args, "connectionId").map(str::to_string),
                schedule_kind,
                interval_minutes: args
                    .get("intervalMinutes")
                    .and_then(Value::as_u64)
                    .map(|v| v as u32),
                daily_time: optional_str(args, "dailyTime").map(str::to_string),
                cron_expr: optional_str(args, "cronExpr").map(str::to_string),
                timezone: optional_str(args, "timezone").map(str::to_string),
                webhook_id: optional_str(args, "webhookId").map(str::to_string),
                notify_condition: optional_str(args, "notifyCondition")
                    .unwrap_or("always")
                    .to_string(),
                enabled: args.get("enabled").and_then(Value::as_bool).unwrap_or(true),
            })?;
            let val = serde_json::to_value(&saved).unwrap_or(Value::Null);
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("已保存定时巡检任务「{}」", saved.name),
                model_content: val.clone(),
                detail: Some(val),
                ui_intent: None,
            })
        }
        "toggle_schedule" => {
            let schedule_id = require_str(args, "scheduleId")?;
            let enabled = args
                .get("enabled")
                .and_then(Value::as_bool)
                .ok_or_else(|| AssistantError::new("invalid_args", "缺少布尔参数 `enabled`"))?;
            let updated = store.toggle_schedule(schedule_id, enabled)?;
            let val = serde_json::to_value(&updated).unwrap_or(Value::Null);
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!(
                    "已{}定时任务「{}」",
                    if enabled { "启用" } else { "暂停" },
                    updated.name
                ),
                model_content: val.clone(),
                detail: Some(val),
                ui_intent: None,
            })
        }
        "delete_schedule" => {
            let schedule_id = require_str(args, "scheduleId")?;
            store.delete_schedule(schedule_id)?;
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("已删除定时任务 ({schedule_id})"),
                model_content: json!({ "deleted": true, "scheduleId": schedule_id }),
                detail: None,
                ui_intent: None,
            })
        }
        "run_schedule_now" => {
            let schedule_id = require_str(args, "scheduleId")?;
            let sched = store.get_schedule(schedule_id)?;
            if let Some(trigger) = schedule_trigger {
                trigger(sched.id.clone());
            } else {
                return Err(AssistantError::new(
                    "scheduler_unavailable",
                    "后台调度器尚未就绪",
                ));
            }
            Ok(ToolExecutionOutput {
                outcome: "ok".into(),
                summary: format!("已触发定时任务「{}」立即在后台运行", sched.name),
                model_content: json!({ "triggered": true, "scheduleId": sched.id, "name": sched.name }),
                detail: None,
                ui_intent: None,
            })
        }
        _ => Err(AssistantError::new(
            "unknown_tool",
            format!("未知工具: {tool_name}"),
        )),
    }
}

pub fn open_exported_file(path: &Path) -> AssistantResult<()> {
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(path).status();
    #[cfg(target_os = "windows")]
    let status = Command::new("cmd")
        .args(["/C", "start", "", &path.to_string_lossy()])
        .status();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let status = Command::new("xdg-open").arg(path).status();

    match status {
        Ok(s) if s.success() => Ok(()),
        _ => Err(AssistantError::new("open_file_failed", "无法打开导出文件")),
    }
}

pub fn reveal_exported_file(path: &Path) -> AssistantResult<()> {
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg("-R").arg(path).status();
    #[cfg(target_os = "windows")]
    let status = Command::new("explorer")
        .arg(format!("/select,{}", path.to_string_lossy()))
        .status();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let status = Command::new("xdg-open")
        .arg(path.parent().unwrap_or(path))
        .status();

    match status {
        Ok(s) if s.success() => Ok(()),
        _ => Err(AssistantError::new(
            "reveal_file_failed",
            "无法在文件管理器中定位该文件",
        )),
    }
}
