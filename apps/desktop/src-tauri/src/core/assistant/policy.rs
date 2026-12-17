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

pub fn redact_sensitive_json(value: &Value) -> Value {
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
                    next.insert(k.clone(), redact_sensitive_json(v));
                }
            }
            Value::Object(next)
        }
        Value::Array(items) => Value::Array(items.iter().map(redact_sensitive_json).collect()),
        other => other.clone(),
    }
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
        | "list_folders"
        | "list_tags"
        | "list_trash"
        | "list_proxies"
        | "proxy_usage"
        | "test_proxy"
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
        | "browser_close_lease" => (
            ToolRiskLevel::L0,
            format!("只读查询：{tool_name}"),
            "读取当前工作台或浏览器状态，不会修改持久化数据。".into(),
            None,
        ),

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
        "update_profile_note" | "pin_profile" | "assign_tags" => (
            if is_batch {
                ToolRiskLevel::L2
            } else {
                ToolRiskLevel::L1
            },
            format!("更新 Profile 元数据（{tool_name}）"),
            "修改指定 Profile 的备注、置顶或标签绑定。".into(),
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
        "create_folder" | "restore_trash_profile" | "change_proxy_ip" => (
            ToolRiskLevel::L1,
            format!("执行常规工作台操作：{tool_name}"),
            "该操作会修改当前 Workspace 或触发单次代理轮换。".into(),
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
                "在受控租约浏览器页面内执行交互动作。".into(),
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
        "run_automation_project" | "stop_automation_project" => (
            ToolRiskLevel::L2,
            format!("控制内部自动化流程：{tool_name}"),
            "触发或停止 Raccoon 内部自动化执行器。".into(),
            Some("自动化流程可能启动浏览器并产生外部网站副作用。".into()),
        ),
        "run_script_task" => (
            ToolRiskLevel::L2,
            format!("控制脚本任务：{tool_name}"),
            "通过独占 CDP 租约运行或取消本地脚本任务。".into(),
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
        "browser_evaluate" | "browser_restart_for_cdp" => (
            ToolRiskLevel::L2,
            format!("高风险浏览器控制：{tool_name}"),
            "执行自定义页面脚本或重启手动运行中的浏览器以开启受控 CDP 通道。".into(),
            Some("可能影响当前打开的页面未保存内容，请确认后再继续。".into()),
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
}
