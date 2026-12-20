use serde_json::{Map, Value, json};
use std::collections::HashSet;

use super::dto::AssistantApprovalMode;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolRiskLevel {
    L0,
    L1,
    L2,
    Mcp,
}

impl ToolRiskLevel {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::L0 => "L0",
            Self::L1 => "L1",
            Self::L2 => "L2",
            Self::Mcp => "mcp",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PolicyVerdict {
    AutoAllow,
    RequireApproval,
}

#[derive(Debug, Clone)]
pub struct ToolPolicyAssessment {
    pub source: &'static str,
    pub risk_level: ToolRiskLevel,
    pub verdict: PolicyVerdict,
    pub title: String,
    pub description: String,
    pub warning: Option<String>,
    pub items: Vec<Value>,
}

const SENSITIVE_KEY_FRAGMENTS: &[&str] = &[
    "password",
    "passwd",
    "secret",
    "token",
    "apikey",
    "api_key",
    "authorization",
    "cookie",
    "totp",
    "seed",
    "privatekey",
    "private_key",
];

const SENSITIVE_QUERY_KEYS: &[&str] = &[
    "token",
    "key",
    "apikey",
    "api_key",
    "secret",
    "password",
    "passwd",
    "pass",
    "auth",
    "signature",
    "sig",
];

fn redact_url_line(line: &str) -> String {
    let mut out = if let Some(scheme_idx) = line.find("://") {
        let after_scheme = &line[scheme_idx + 3..];
        let auth_end = after_scheme
            .find(|c: char| matches!(c, '/' | '?' | '#') || c.is_whitespace())
            .unwrap_or(after_scheme.len());
        let authority = &after_scheme[..auth_end];
        if let Some(at_idx) = authority.rfind('@') {
            format!(
                "{}://[REDACTED]@{}",
                &line[..scheme_idx],
                &after_scheme[at_idx + 1..]
            )
        } else {
            line.to_string()
        }
    } else {
        line.to_string()
    };

    if let Some(q_idx) = out.find('?') {
        let after_q = &out[q_idx + 1..];
        let frag_idx = after_q.find('#');
        let (query_part, frag_part) = match frag_idx {
            Some(idx) => (&after_q[..idx], &after_q[idx..]),
            None => (after_q, ""),
        };
        let mut changed = false;
        let scrubbed_pairs: Vec<String> = query_part
            .split('&')
            .map(|pair| {
                if let Some((k, _)) = pair.split_once('=') {
                    let kl = k.to_ascii_lowercase();
                    if SENSITIVE_QUERY_KEYS.iter().any(|frag| kl.contains(frag)) {
                        changed = true;
                        return format!("{k}=[REDACTED]");
                    }
                }
                pair.to_string()
            })
            .collect();
        if changed {
            out = format!(
                "{}?{}{}",
                &out[..q_idx],
                scrubbed_pairs.join("&"),
                frag_part
            );
        }
    }

    out
}

fn redact_proxy_quad_line(line: &str) -> String {
    let (body, suffix) = match line.split_once("  # ") {
        Some((addr, label)) => (addr.trim(), Some(label)),
        None => (line.trim(), None),
    };
    if body.contains("://") {
        let scrubbed = redact_url_line(body);
        return match suffix {
            Some(label) => format!("{scrubbed}  # {label}"),
            None => scrubbed,
        };
    }
    if body.starts_with('[')
        && let Some((host, rest)) = body.split_once(']')
        && let Some(after_bracket) = rest.strip_prefix(':')
    {
        let mut parts = after_bracket.splitn(3, ':');
        let port = parts.next().unwrap_or("");
        let has_auth = parts.next().is_some();
        if port.parse::<u16>().is_ok() && has_auth {
            return match suffix {
                Some(label) => format!("{host}]:{port}:[REDACTED]  # {label}"),
                None => format!("{host}]:{port}:[REDACTED]"),
            };
        }
    } else {
        let mut parts = body.splitn(4, ':');
        let host = parts.next().unwrap_or("");
        let port = parts.next().unwrap_or("");
        let has_auth = parts.next().is_some();
        if !host.is_empty() && port.parse::<u16>().is_ok() && has_auth {
            return match suffix {
                Some(label) => format!("{host}:{port}:[REDACTED]  # {label}"),
                None => format!("{host}:{port}:[REDACTED]"),
            };
        }
    }
    line.to_string()
}

fn redact_string_value(key_lower: Option<&str>, text: &str) -> String {
    let scrub_proxy_lines = key_lower.is_some_and(|k| {
        matches!(
            k,
            "proxy" | "url" | "raw" | "text" | "lines" | "rotationurl" | "rotation_url"
        )
    });
    if !scrub_proxy_lines && !text.contains("://") {
        return text.to_string();
    }
    text.split('\n')
        .map(|line| {
            if scrub_proxy_lines {
                redact_proxy_quad_line(line)
            } else {
                redact_url_line(line)
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn redact_sensitive_json_with_key(value: &Value, key_lower: Option<&str>) -> Value {
    match value {
        Value::Object(map) => {
            let mut next = Map::with_capacity(map.len());
            for (k, v) in map {
                let lower = k.to_ascii_lowercase();
                if SENSITIVE_KEY_FRAGMENTS
                    .iter()
                    .any(|frag| lower.contains(frag))
                {
                    next.insert(k.clone(), Value::String("[REDACTED]".into()));
                } else {
                    next.insert(k.clone(), redact_sensitive_json_with_key(v, Some(&lower)));
                }
            }
            Value::Object(next)
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| redact_sensitive_json_with_key(item, key_lower))
                .collect(),
        ),
        Value::String(text) => Value::String(redact_string_value(key_lower, text)),
        other => other.clone(),
    }
}

pub fn redact_sensitive_json(value: &Value) -> Value {
    redact_sensitive_json_with_key(value, None)
}

fn target_ids_from_args(args: &Value) -> Vec<String> {
    if let Some(arr) = args.get("ids").and_then(Value::as_array) {
        return arr
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
    }
    if let Some(arr) = args.get("profileIds").and_then(Value::as_array) {
        return arr
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
    }
    if let Some(id) = args
        .get("profileId")
        .or_else(|| args.get("id"))
        .and_then(Value::as_str)
    {
        return vec![id.to_string()];
    }
    Vec::new()
}

pub fn classify_tool_source(tool_name: &str) -> &'static str {
    if tool_name.starts_with("mcp__") {
        "mcp"
    } else if tool_name.starts_with("browser_") {
        "browser"
    } else if matches!(tool_name, "list_plugins" | "call_plugin") {
        "plugin"
    } else {
        "builtin"
    }
}

pub fn assess_tool_policy(
    tool_name: &str,
    args: &Value,
    mode: AssistantApprovalMode,
    session_allowed_l1: &HashSet<String>,
    mcp_trusted_readonly: bool,
) -> ToolPolicyAssessment {
    let source = classify_tool_source(tool_name);
    let ids = target_ids_from_args(args);
    let is_batch = ids.len() >= 3
        || args
            .get("count")
            .and_then(Value::as_u64)
            .is_some_and(|c| c >= 3);
    let confirm_direct = args
        .get("confirmDirect")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let items: Vec<Value> = ids
        .iter()
        .map(|id| {
            json!({
                "id": id,
                "label": id,
                "selectedByDefault": true
            })
        })
        .collect();

    if source == "mcp" {
        let verdict = if mode == AssistantApprovalMode::AutoRoutine && mcp_trusted_readonly {
            PolicyVerdict::AutoAllow
        } else {
            PolicyVerdict::RequireApproval
        };
        return ToolPolicyAssessment {
            source,
            risk_level: ToolRiskLevel::Mcp,
            verdict,
            title: format!("调用外部 MCP 工具：{tool_name}"),
            description: "该工具由用户挂载的外部 MCP Server 提供，请确认入参安全后再执行。".into(),
            warning: Some("外部 MCP 工具不在操作系统沙箱内运行，请核对参数与目标范围。".into()),
            items,
        };
    }

    let (base_risk, title, description, warning) = match tool_name {
        // L0 read-only observation & UI focus intents
        "list_connections"
        | "probe_connection"
        | "list_profiles"
        | "get_profile"
        | "inspect_profile_cookies"
        | "list_folders"
        | "list_tags"
        | "list_trash"
        | "list_proxies"
        | "proxy_usage"
        | "test_proxy"
        | "proxy_test_history"
        | "verify_payment_proxies"
        | "list_extensions"
        | "check_extension_updates"
        | "list_bookmarks"
        | "list_profile_templates"
        | "list_automation_projects"
        | "get_automation_status"
        | "list_script_packs"
        | "list_script_runs"
        | "list_plugins"
        | "sales_agent_list_batches"
        | "sales_agent_get_batch"
        | "sales_agent_events"
        | "workbench_navigate"
        | "browser_tabs_list"
        | "browser_snapshot"
        | "browser_screenshot"
        | "browser_extract_text"
        | "browser_request_human_takeover"
        | "browser_close_lease"
        | "web_search"
        | "web_fetch"
        | "calculate"
        | "get_current_time"
        | "parse_attachment"
        | "query_table"
        | "plan_steps"
        | "memory_search"
        | "spawn_subagents"
        | "list_webhooks"
        | "list_schedules" => (
            ToolRiskLevel::L0,
            format!("只读查询：{tool_name}"),
            "执行只读信息检索、计算、分析或任务规划，不会修改工作台或外部业务数据。".into(),
            None,
        ),
        "verify_payment_profile" => {
            let live = args
                .get("mode")
                .and_then(Value::as_str)
                .is_some_and(|m| m.eq_ignore_ascii_case("live"));
            if live {
                (
                    ToolRiskLevel::L1,
                    "浏览器支付表单实测".into(),
                    "在运行中的 Profile 打开隔离标签页并验证 Stripe 支付组件加载。".into(),
                    None,
                )
            } else {
                (
                    ToolRiskLevel::L0,
                    "只读查询：verify_payment_profile".into(),
                    "通过 Profile 代理配置快速探测支付网关连通性。".into(),
                    None,
                )
            }
        }

        // L1 routine single-target writes & normal browsing
        "create_profile" => (
            if is_batch {
                ToolRiskLevel::L2
            } else {
                ToolRiskLevel::L1
            },
            "新建浏览器 Profile".into(),
            "将在指定 Workspace 中持久化创建新的浏览器环境。".into(),
            None,
        ),
        "update_profile" => (
            if is_batch {
                ToolRiskLevel::L2
            } else {
                ToolRiskLevel::L1
            },
            "更新浏览器 Profile 配置".into(),
            "修改指定 Profile 的名称、代理、扩展、标签、Folder 或启动选项。".into(),
            None,
        ),
        "update_profile_note" | "pin_profile" | "set_profile_color" | "assign_tags" => (
            if is_batch {
                ToolRiskLevel::L2
            } else {
                ToolRiskLevel::L1
            },
            format!("更新 Profile 元数据（{tool_name}）"),
            "修改指定 Profile 的备注、置顶、颜色或标签绑定。".into(),
            None,
        ),
        "move_profiles_to_folder" => (
            if is_batch {
                ToolRiskLevel::L2
            } else {
                ToolRiskLevel::L1
            },
            "移动 Profile 所属 Folder".into(),
            format!("将 {} 个 Profile 移动到目标 Folder。", ids.len().max(1)),
            if is_batch {
                Some("涉及批量修改（≥3 个 Profile），强制需要人工确认。".into())
            } else {
                None
            },
        ),
        "start_profile" => (
            if confirm_direct || is_batch {
                ToolRiskLevel::L2
            } else {
                ToolRiskLevel::L1
            },
            "启动浏览器 Profile".into(),
            "按当前配置快照启动指定浏览器环境。".into(),
            if confirm_direct {
                Some("本次启动启用了无代理直连确认（confirmDirect），请核对是否允许暴露本机出口 IP。".into())
            } else {
                None
            },
        ),
        "stop_profile" => (
            if is_batch {
                ToolRiskLevel::L2
            } else {
                ToolRiskLevel::L1
            },
            "停止浏览器 Profile".into(),
            "优雅关闭运行中的浏览器环境进程。".into(),
            None,
        ),
        "save_proxy" | "set_proxy_rotation_url" => (
            ToolRiskLevel::L1,
            format!("更新全局代理库：{tool_name}"),
            "保存或更新全局代理条目或换 IP 链接（敏感凭据已自动脱敏）。".into(),
            None,
        ),
        "bulk_import_proxies" => {
            let line_count = args
                .get("text")
                .and_then(Value::as_str)
                .map(|raw| {
                    raw.lines()
                        .map(str::trim)
                        .filter(|line| !line.is_empty() && !line.starts_with('#'))
                        .count()
                })
                .unwrap_or(0);
            let bulk_batch = line_count >= 3;
            (
                if bulk_batch {
                    ToolRiskLevel::L2
                } else {
                    ToolRiskLevel::L1
                },
                "批量导入代理到全局代理库".into(),
                format!(
                    "解析并保存 {} 条代理记录到全局代理库（凭据已脱敏）。",
                    line_count.max(1)
                ),
                if bulk_batch {
                    Some("单次导入 ≥3 条代理，强制需要人工确认。".into())
                } else {
                    None
                },
            )
        }
        "import_extension_from_url" | "import_extension_from_path" => (
            ToolRiskLevel::L1,
            format!("导入浏览器扩展：{tool_name}"),
            "下载或从本机导入受管 Chromium 扩展并校验包结构。".into(),
            None,
        ),
        "set_extension_auto_add" => (
            ToolRiskLevel::L1,
            "设置扩展自动添加规则".into(),
            "切换扩展在当前 Workspace 新建 Profile 时是否默认附带。".into(),
            None,
        ),
        "set_extension_folders" => {
            let folder_count = args
                .get("folderIds")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            let apply_existing = args
                .get("applyExisting")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let bulk_folders = apply_existing && folder_count >= 3;
            (
                if bulk_folders {
                    ToolRiskLevel::L2
                } else {
                    ToolRiskLevel::L1
                },
                "配置扩展关联的 Folder 规则".into(),
                "更新扩展绑定的 Folder 范围并按选项同步到该目录下已停止的 Profile。".into(),
                if bulk_folders {
                    Some("将把扩展应用到 ≥3 个 Folder 内的既有 Profile，强制需要人工确认。".into())
                } else {
                    None
                },
            )
        }
        "update_extension" => {
            let confirmed = args
                .get("confirmed")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            (
                if confirmed {
                    ToolRiskLevel::L2
                } else {
                    ToolRiskLevel::L1
                },
                "更新扩展库中的扩展版本".into(),
                "从已链接的 Chrome Web Store 下载并应用扩展更新。".into(),
                if confirmed {
                    Some("本次更新包含权限变更确认（confirmed=true），强制需要人工批准。".into())
                } else {
                    None
                },
            )
        }
        "create_folder"
        | "update_folder"
        | "save_tag"
        | "save_bookmark"
        | "save_profile_template"
        | "restore_trash_profile"
        | "change_proxy_ip" => (
            ToolRiskLevel::L1,
            format!("执行常规工作台操作：{tool_name}"),
            "该操作会修改当前 Workspace 配置或触发单次代理轮换。".into(),
            None,
        ),
        "browser_navigate" | "browser_tab_open" | "browser_tab_switch" | "browser_tab_close"
        | "browser_click" | "browser_hover" | "browser_scroll" | "browser_wait"
        | "browser_select" | "browser_press_key" | "browser_type" => {
            let risky_submit = args
                .get("riskySubmit")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            (
                if risky_submit || confirm_direct {
                    ToolRiskLevel::L2
                } else {
                    ToolRiskLevel::L1
                },
                format!("浏览器页面交互：{tool_name}"),
                "在当前浏览器页面内执行操作。".into(),
                if risky_submit {
                    Some("该交互涉及表单提交、发布、删除或支付确认，强制需要人工批准。".into())
                } else if confirm_direct {
                    Some(
                        "本次操作允许无代理直连启动 Profile（confirmDirect），强制需要人工确认。"
                            .into(),
                    )
                } else {
                    None
                },
            )
        }

        // L2 destructive, irreversible, external side effects, automation/scripts/plugins/sales agent
        "trash_profiles" => (
            ToolRiskLevel::L2,
            "将 Profile 移入回收站".into(),
            format!(
                "即将把 {} 个 Profile 移入当前 Workspace 回收站。",
                ids.len().max(1)
            ),
            Some("移入回收站会停止并隐藏目标环境，请确认目标列表无误。".into()),
        ),
        "purge_trash_profile" => (
            ToolRiskLevel::L2,
            "永久删除回收站 Profile".into(),
            "永久删除目标 Profile 及其本地/远端环境数据。".into(),
            Some("此操作不可逆，删除后无法恢复。".into()),
        ),
        "delete_folder" => (
            ToolRiskLevel::L2,
            "删除 Folder".into(),
            "删除指定 Folder 组织目录。".into(),
            Some("请确认该目录下 Profile 的保留方式。".into()),
        ),
        "delete_proxy" => (
            ToolRiskLevel::L2,
            "删除全局代理".into(),
            "从全局代理库中永久移除指定代理条目（如仍被 Profile 引用将被后端拒绝）。".into(),
            Some("删除后无法恢复该代理条目。".into()),
        ),
        "delete_extension" => (
            ToolRiskLevel::L2,
            "删除扩展库中的扩展".into(),
            "从扩展库移除目标扩展，并自动解除已停止 Profile 对该扩展的引用。".into(),
            Some("删除后需要重新导入才能再次使用。".into()),
        ),
        "delete_bookmark" | "delete_tag" | "delete_profile_template" => (
            ToolRiskLevel::L2,
            format!("删除工作台资源：{tool_name}"),
            "永久删除目标书签、标签或 Profile 模板配置。".into(),
            Some("删除操作不可撤销，请确认目标 ID 无误。".into()),
        ),
        "import_profile_cookies" => (
            ToolRiskLevel::L2,
            "导入 Profile Cookie".into(),
            "向指定浏览器环境写入 Cookie 会话数据（Cookie 载荷已自动脱敏）。".into(),
            Some("导入 Cookie 会覆盖或变更目标站点的登录态，强制需要人工确认。".into()),
        ),
        "clear_profile_local_data" => (
            ToolRiskLevel::L2,
            "清理 Profile 本地数据".into(),
            "清理指定已停止 ShardBrowser Profile 所选的 Cookie、缓存、站点存储或历史记录，保留指纹配置、书签与扩展。".into(),
            Some("本地浏览器数据清理后无法恢复，强制需要人工确认。".into()),
        ),
        "run_automation_project" | "stop_automation_project" => (
            ToolRiskLevel::L2,
            format!("控制内部自动化流程：{tool_name}"),
            "触发或停止 Raccoon 内部自动化执行器。".into(),
            Some("自动化流程可能启动浏览器并产生外部网站副作用。".into()),
        ),
        "run_script_task" => (
            ToolRiskLevel::L2,
            format!("控制脚本任务：{tool_name}"),
            "在目标浏览器窗口中运行或取消本地脚本任务。".into(),
            Some("脚本任务将直接操作浏览器与插件数据，请核对参数与预演（dryRun）开关。".into()),
        ),
        "call_plugin" => (
            ToolRiskLevel::L2,
            "调用已安装插件 RPC".into(),
            "经由 Rust PluginHost 权限与删除守卫调用插件业务方法。".into(),
            Some("请确认目标插件 ID、方法名与入参不会引发意外业务写入。".into()),
        ),
        "sales_agent_control" => (
            ToolRiskLevel::L2,
            "控制 Sales Agent 电商批次".into(),
            "向确定性 Sales Agent 协调器发送暂停、继续或停止指令。".into(),
            Some("涉及多账号电商任务状态变更，强制人工确认。".into()),
        ),
        "browser_restart_for_cdp" => (
            ToolRiskLevel::L2,
            "重新打开浏览器窗口".into(),
            "该浏览器窗口当前是手动打开的，需要重新打开一次，助手才能操作里面的网页。".into(),
            Some("重新打开会关闭当前窗口已打开的标签页，请确认页面内没有未保存的内容。".into()),
        ),
        "browser_evaluate" => (
            ToolRiskLevel::L2,
            "在网页内执行检查脚本".into(),
            "在当前打开的网页中运行只读检查脚本并读取结果。".into(),
            Some("该操作会在当前页面上下文中执行脚本，请确认后再继续。".into()),
        ),
        "export_artifact" => (
            ToolRiskLevel::L1,
            "导出调研报告文件".into(),
            "将整理好的 Markdown / CSV / JSON / Excel 文件保存到助手导出目录。".into(),
            None,
        ),
        "memory_save" => (
            ToolRiskLevel::L1,
            "保存业务偏好记忆".into(),
            "将你的业务规则或偏好写入跨会话记忆库，供后续对话自动复用。".into(),
            None,
        ),
        "memory_delete" => (
            ToolRiskLevel::L2,
            "删除业务记忆".into(),
            "从跨会话记忆库中永久删除指定条目。".into(),
            Some("删除后无法恢复该条记忆。".into()),
        ),
        "notify_webhook" => {
            let has_saved_id = args
                .get("webhookId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            if has_saved_id {
                (
                    ToolRiskLevel::L1,
                    "发送 Webhook 通知".into(),
                    "向已配置的消息通知通道推送汇报或告警消息。".into(),
                    None,
                )
            } else {
                (
                    ToolRiskLevel::L2,
                    "向临时 Webhook 地址发送通知".into(),
                    "向未预存的外部 HTTPS Webhook 地址推送消息。".into(),
                    Some("目标地址不在已保存通知通道列表中，强制需要人工确认。".into()),
                )
            }
        }
        "toggle_schedule" => (
            ToolRiskLevel::L1,
            "切换定时巡检任务状态".into(),
            "启用或暂停指定的后台定时巡检任务。".into(),
            None,
        ),
        "save_schedule" => (
            ToolRiskLevel::L2,
            "创建或修改定时巡检任务".into(),
            "保存一个在应用运行期间按周期自动执行的后台巡检任务。".into(),
            Some("定时任务会在后台按设定周期自动触发并消耗模型额度，请确认触发频率与指令。".into()),
        ),
        "delete_schedule" => (
            ToolRiskLevel::L2,
            "删除定时巡检任务".into(),
            "永久删除指定的定时巡检任务及其运行记录。".into(),
            Some("删除后无法恢复。".into()),
        ),
        "run_schedule_now" => (
            ToolRiskLevel::L2,
            "立即运行定时巡检任务".into(),
            "立刻以无头后台模式执行一次指定的定时巡检任务。".into(),
            Some("如配置了通知通道，执行完成后将自动推送结果。".into()),
        ),

        // Unknown tools default conservatively to L2
        _ => (
            ToolRiskLevel::L2,
            format!("执行受控工具：{tool_name}"),
            "未在自动放行列表中的工具默认需要人工确认。".into(),
            Some("请仔细核对工具名称与参数后再批准执行。".into()),
        ),
    };

    let verdict = match base_risk {
        ToolRiskLevel::L0 => PolicyVerdict::AutoAllow,
        ToolRiskLevel::L1 => match mode {
            AssistantApprovalMode::AutoRoutine => PolicyVerdict::AutoAllow,
            AssistantApprovalMode::Strict => {
                if session_allowed_l1.contains(tool_name) {
                    PolicyVerdict::AutoAllow
                } else {
                    PolicyVerdict::RequireApproval
                }
            }
        },
        ToolRiskLevel::L2 | ToolRiskLevel::Mcp => PolicyVerdict::RequireApproval,
    };

    ToolPolicyAssessment {
        source,
        risk_level: base_risk,
        verdict,
        title,
        description,
        warning,
        items,
    }
}

/// Strict allowlist of read-only tools permitted inside parallel research sub-agents.
/// Never allows recursion (`spawn_subagents`), mutations, or browser CDP control.
pub fn is_subagent_allowed_tool(tool_name: &str) -> bool {
    matches!(
        tool_name,
        "web_search"
            | "web_fetch"
            | "calculate"
            | "get_current_time"
            | "parse_attachment"
            | "query_table"
            | "memory_search"
            | "list_connections"
            | "probe_connection"
            | "list_profiles"
            | "get_profile"
            | "inspect_profile_cookies"
            | "list_folders"
            | "list_tags"
            | "list_proxies"
            | "proxy_usage"
            | "proxy_test_history"
            | "verify_payment_proxies"
            | "list_extensions"
            | "check_extension_updates"
            | "list_bookmarks"
            | "list_profile_templates"
            | "list_automation_projects"
            | "get_automation_status"
            | "list_script_packs"
            | "list_script_runs"
            | "list_plugins"
            | "sales_agent_list_batches"
            | "sales_agent_get_batch"
            | "sales_agent_events"
    )
}

/// Strict allowlist for headless background schedule runs (never blocks on UI approval).
pub fn is_headless_schedule_allowed_tool(tool_name: &str, args: &Value) -> bool {
    if is_subagent_allowed_tool(tool_name)
        || matches!(
            tool_name,
            "test_proxy" | "list_webhooks" | "list_schedules" | "plan_steps" | "export_artifact"
        )
    {
        return true;
    }
    if tool_name == "notify_webhook" {
        return args
            .get("webhookId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_vs_auto_routine_policy_matrix_enforces_l2_and_batch_escalation() {
        let empty = HashSet::new();
        let single = json!({ "connectionId": "c1", "ids": ["p1"] });
        let batch = json!({ "connectionId": "c1", "ids": ["p1", "p2", "p3"] });

        assert_eq!(
            assess_tool_policy(
                "list_profiles",
                &single,
                AssistantApprovalMode::Strict,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::AutoAllow
        );
        assert_eq!(
            assess_tool_policy(
                "move_profiles_to_folder",
                &single,
                AssistantApprovalMode::Strict,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::RequireApproval
        );
        assert_eq!(
            assess_tool_policy(
                "move_profiles_to_folder",
                &single,
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::AutoAllow
        );
        // Batch >= 3 escalates to L2 even in auto_routine mode!
        let batch_eval = assess_tool_policy(
            "move_profiles_to_folder",
            &batch,
            AssistantApprovalMode::AutoRoutine,
            &empty,
            false,
        );
        assert_eq!(batch_eval.risk_level, ToolRiskLevel::L2);
        assert_eq!(batch_eval.verdict, PolicyVerdict::RequireApproval);
        assert_eq!(batch_eval.items.len(), 3);

        // L2 destructive actions never auto-allow.
        assert_eq!(
            assess_tool_policy(
                "purge_trash_profile",
                &single,
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::RequireApproval
        );
        // External MCP requires explicit trusted readonly opt-in even under auto_routine.
        assert_eq!(
            assess_tool_policy(
                "mcp__git__status",
                &json!({}),
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::RequireApproval
        );
        assert_eq!(
            assess_tool_policy(
                "mcp__git__status",
                &json!({}),
                AssistantApprovalMode::AutoRoutine,
                &empty,
                true
            )
            .verdict,
            PolicyVerdict::AutoAllow
        );
    }

    #[test]
    fn redacts_sensitive_fields_recursively() {
        let raw = json!({
            "name": "p1",
            "apiKey": "sk-1234",
            "nested": {
                "proxyPassword": "secret",
                "totpSeed": "JBSWY3DPEHPK3PXP",
                "safe": "visible"
            }
        });
        let clean = redact_sensitive_json(&raw);
        assert_eq!(clean["name"], "p1");
        assert_eq!(clean["apiKey"], "[REDACTED]");
        assert_eq!(clean["nested"]["proxyPassword"], "[REDACTED]");
        assert_eq!(clean["nested"]["totpSeed"], "[REDACTED]");
        assert_eq!(clean["nested"]["safe"], "visible");
    }

    #[test]
    fn classifies_browser_page_tools_across_l0_l1_l2() {
        let empty = HashSet::new();
        let base = json!({ "connectionId": "c1", "profileId": "p1" });

        assert_eq!(
            assess_tool_policy(
                "browser_snapshot",
                &base,
                AssistantApprovalMode::Strict,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::AutoAllow
        );
        assert_eq!(
            assess_tool_policy(
                "browser_request_human_takeover",
                &base,
                AssistantApprovalMode::Strict,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::AutoAllow
        );
        assert_eq!(
            assess_tool_policy(
                "browser_close_lease",
                &base,
                AssistantApprovalMode::Strict,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::AutoAllow
        );
        assert_eq!(
            assess_tool_policy(
                "browser_click",
                &base,
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::AutoAllow
        );
        assert_eq!(
            assess_tool_policy(
                "browser_click",
                &json!({ "connectionId": "c1", "profileId": "p1", "riskySubmit": true }),
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .risk_level,
            ToolRiskLevel::L2
        );
        assert_eq!(
            assess_tool_policy(
                "browser_restart_for_cdp",
                &base,
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::RequireApproval
        );
        assert_eq!(
            assess_tool_policy(
                "browser_evaluate",
                &base,
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::RequireApproval
        );
    }

    #[test]
    fn redacts_proxy_urls_colon_quads_and_query_tokens() {
        let raw = json!({
            "url": "socks5://alice:p@ssword@155.254.117.28:443",
            "proxy": "http://bob:secret@10.0.0.1:8080",
            "text": "155.254.117.28:443:user1:pass1  # US\n[::1]:1080:user2:pass2\nsocks5://u:p@1.2.3.4:1080",
            "rotationUrl": "https://api.example.com/rotate?token=abc123&id=42",
            "storeUrl": "https://chromewebstore.google.com/detail/ublock/cjpalhdlnbpafiamejdnhcphjbkeiagm",
            "password": "plain"
        });
        let clean = redact_sensitive_json(&raw);
        assert_eq!(clean["url"], "socks5://[REDACTED]@155.254.117.28:443");
        assert_eq!(clean["proxy"], "http://[REDACTED]@10.0.0.1:8080");
        assert_eq!(
            clean["text"],
            "155.254.117.28:443:[REDACTED]  # US\n[::1]:1080:[REDACTED]\nsocks5://[REDACTED]@1.2.3.4:1080"
        );
        assert_eq!(
            clean["rotationUrl"],
            "https://api.example.com/rotate?token=[REDACTED]&id=42"
        );
        assert_eq!(
            clean["storeUrl"],
            "https://chromewebstore.google.com/detail/ublock/cjpalhdlnbpafiamejdnhcphjbkeiagm"
        );
        assert_eq!(clean["password"], "[REDACTED]");
    }

    #[test]
    fn classifies_new_proxy_extension_bookmark_and_profile_tools() {
        let empty = HashSet::new();
        assert_eq!(
            assess_tool_policy(
                "list_extensions",
                &json!({ "connectionId": "c1" }),
                AssistantApprovalMode::Strict,
                &empty,
                false
            )
            .risk_level,
            ToolRiskLevel::L0
        );
        assert_eq!(
            assess_tool_policy(
                "save_proxy",
                &json!({ "host": "1.2.3.4", "port": 443 }),
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::AutoAllow
        );
        assert_eq!(
            assess_tool_policy(
                "bulk_import_proxies",
                &json!({ "text": "1.1.1.1:80\n2.2.2.2:80\n3.3.3.3:80" }),
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .risk_level,
            ToolRiskLevel::L2
        );
        assert_eq!(
            assess_tool_policy(
                "delete_extension",
                &json!({ "connectionId": "c1", "extensionId": "ext1" }),
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::RequireApproval
        );
        assert_eq!(
            assess_tool_policy(
                "import_extension_from_url",
                &json!({ "connectionId": "c1", "url": "cjpalhdlnbpafiamejdnhcphjbkeiagm" }),
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .verdict,
            PolicyVerdict::AutoAllow
        );
        assert_eq!(
            assess_tool_policy(
                "import_profile_cookies",
                &json!({ "connectionId": "c1", "profileId": "p1", "cookies": [] }),
                AssistantApprovalMode::AutoRoutine,
                &empty,
                false
            )
            .risk_level,
            ToolRiskLevel::L2
        );
        let clear_decision = assess_tool_policy(
            "clear_profile_local_data",
            &json!({ "connectionId": "c1", "profileId": "p1", "cookies": true, "cache": true }),
            AssistantApprovalMode::AutoRoutine,
            &empty,
            false,
        );
        assert_eq!(clear_decision.risk_level, ToolRiskLevel::L2);
        assert_eq!(clear_decision.verdict, PolicyVerdict::RequireApproval);
    }
}
