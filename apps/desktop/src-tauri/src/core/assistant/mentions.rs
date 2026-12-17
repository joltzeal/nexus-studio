use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

use crate::core::browser::proxy_library::ProxyLibrary;
use crate::core::plugin_host::manifest::Capability;
use crate::core::workbench_tags::TagLibrary;

use super::dto::{AssistantEntityMention, AssistantError, AssistantResult};
use super::tools::WorkbenchTools;

pub async fn search_mentions(
    tools: &WorkbenchTools,
    connection_id: Option<&str>,
    query: &str,
    limit: usize,
) -> AssistantResult<Vec<AssistantEntityMention>> {
    let q = query.trim().to_lowercase();
    let max_items = limit.clamp(1, 50);
    let conn_opt = connection_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    // Run blocking SQLite queries and synchronous plugin RPC calls off Tokio async workers.
    let windows = Arc::clone(&tools.windows);
    let groups = tools.groups.clone();
    let plugins = Arc::clone(&tools.plugins);
    let script_tasks = tools.script_tasks.clone();
    let raccoon_db_path = tools.raccoon_db_path.clone();
    let conn_for_blocking = conn_opt.clone();
    let q_for_blocking = q.clone();

    let mut results = tokio::task::spawn_blocking(move || {
        let mut results = Vec::new();
        let q = q_for_blocking;

        // 1. Workspace-scoped Profiles, Folders, Tags
        if let Some(conn) = conn_for_blocking.as_deref() {
            if let Ok(profiles) = windows.list(Some(conn)) {
                for p in profiles {
                    if results.len() >= max_items {
                        break;
                    }
                    if !q.is_empty()
                        && !p.name.to_lowercase().contains(&q)
                        && !p.id.to_lowercase().contains(&q)
                    {
                        continue;
                    }
                    results.push(AssistantEntityMention {
                        kind: "profile".into(),
                        id: p.id,
                        label: p.name,
                        connection_id: Some(conn.to_string()),
                        plugin_id: None,
                        capability: None,
                        entity_type: None,
                        summary: Some(format!("状态: {:?}", p.state)),
                    });
                }
            }

            if results.len() < max_items
                && let Ok(folders) = windows.list_folders(&groups, conn)
            {
                for folder in folders {
                    if results.len() >= max_items {
                        break;
                    }
                    if !q.is_empty() && !folder.name.to_lowercase().contains(&q) {
                        continue;
                    }
                    results.push(AssistantEntityMention {
                        kind: "folder".into(),
                        id: folder.id,
                        label: folder.name,
                        connection_id: Some(conn.to_string()),
                        plugin_id: None,
                        capability: None,
                        entity_type: None,
                        summary: if folder.note.trim().is_empty() {
                            None
                        } else {
                            Some(folder.note)
                        },
                    });
                }
            }

            if results.len() < max_items
                && let Ok(tag_state) = TagLibrary::new(raccoon_db_path.clone()).list(conn)
            {
                for tag in tag_state.tags {
                    if results.len() >= max_items {
                        break;
                    }
                    if !q.is_empty() && !tag.name.to_lowercase().contains(&q) {
                        continue;
                    }
                    results.push(AssistantEntityMention {
                        kind: "tag".into(),
                        id: tag.id,
                        label: tag.name,
                        connection_id: Some(conn.to_string()),
                        plugin_id: None,
                        capability: None,
                        entity_type: None,
                        summary: None,
                    });
                }
            }
        }

        // 2. Global Proxy library (credentials stripped)
        if results.len() < max_items
            && let Ok(proxies) = ProxyLibrary::new(raccoon_db_path).list()
        {
            for proxy in proxies {
                if results.len() >= max_items {
                    break;
                }
                let display = if proxy.name.trim().is_empty() {
                    format!("{}:{}", proxy.host, proxy.port)
                } else {
                    proxy.name.clone()
                };
                if !q.is_empty()
                    && !display.to_lowercase().contains(&q)
                    && !proxy.host.to_lowercase().contains(&q)
                {
                    continue;
                }
                results.push(AssistantEntityMention {
                    kind: "proxy".into(),
                    id: proxy.id,
                    label: display,
                    connection_id: None,
                    plugin_id: None,
                    capability: None,
                    entity_type: None,
                    summary: Some(format!("{}:{}", proxy.host, proxy.port)),
                });
            }
        }

        // 3. Script tasks
        if results.len() < max_items
            && let Some(scripts) = &script_tasks
            && let Ok(packs) = scripts.catalog()
        {
            for pack in packs {
                for task in pack.tasks {
                    if results.len() >= max_items {
                        break;
                    }
                    let label = format!("{} / {}", pack.name, task.name);
                    if !q.is_empty() && !label.to_lowercase().contains(&q) {
                        continue;
                    }
                    results.push(AssistantEntityMention {
                        kind: "script_task".into(),
                        id: format!("{}:{}", pack.id, task.id),
                        label,
                        connection_id: None,
                        plugin_id: None,
                        capability: None,
                        entity_type: None,
                        summary: if task.description.trim().is_empty() {
                            None
                        } else {
                            Some(task.description)
                        },
                    });
                }
            }
        }

        // 4. Cross-plugin public entities via `@nexus/plugin-contracts/entity-ref` (best-effort)
        if results.len() < max_items
            && let Ok(catalog) = plugins.catalog()
        {
            for plugin in catalog {
                if results.len() >= max_items {
                    break;
                }
                if !plugin.enabled || plugin.state != "running" {
                    continue;
                }
                let Some(cap_str) = plugin.granted.first() else {
                    continue;
                };
                let Some(cap) = Capability::parse(cap_str) else {
                    continue;
                };
                let Ok(picker) = plugins.call(
                    &plugin.id,
                    cap,
                    "entity.picker.list",
                    json!({ "query": q, "limit": 8 }),
                    Duration::from_millis(800),
                ) else {
                    continue;
                };
                let Some(items) = picker.get("items").and_then(Value::as_array) else {
                    continue;
                };
                for item in items {
                    if results.len() >= max_items {
                        break;
                    }
                    let Some(entity_id) = item.get("entityId").and_then(Value::as_str) else {
                        continue;
                    };
                    let Some(title) = item.get("title").and_then(Value::as_str) else {
                        continue;
                    };
                    let entity_type = item
                        .get("entityType")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    let subtitle = item
                        .get("subtitle")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    results.push(AssistantEntityMention {
                        kind: "plugin_entity".into(),
                        id: entity_id.to_string(),
                        label: title.to_string(),
                        connection_id: None,
                        plugin_id: Some(plugin.id.clone()),
                        capability: Some(cap_str.clone()),
                        entity_type,
                        summary: subtitle,
                    });
                }
            }
        }

        results
    })
    .await
    .map_err(|_| AssistantError::new("task_join", "实体联想检索任务中断"))?;

    // 5. Async internal automation projects (workspace-scoped)
    if results.len() < max_items
        && let Some(conn) = conn_opt.as_deref()
        && let Some(auto) = &tools.automation
        && let Ok(projects) = auto.list_projects(conn.to_string()).await
    {
        for project in projects {
            if results.len() >= max_items {
                break;
            }
            if !q.is_empty() && !project.name.to_lowercase().contains(&q) {
                continue;
            }
            results.push(AssistantEntityMention {
                kind: "automation".into(),
                id: project.id,
                label: project.name,
                connection_id: Some(conn.to_string()),
                plugin_id: None,
                capability: None,
                entity_type: None,
                summary: Some("内部自动化项目".into()),
            });
        }
    }

    Ok(results)
}

pub fn format_mentions_for_prompt(mentions: &[AssistantEntityMention]) -> Option<String> {
    if mentions.is_empty() {
        return None;
    }
    let lines: Vec<String> = mentions
        .iter()
        .map(|m| {
            let mut meta = vec![format!("kind={}", m.kind), format!("id={}", m.id)];
            if let Some(conn) = &m.connection_id {
                meta.push(format!("connectionId={conn}"));
            }
            if let Some(pid) = &m.plugin_id {
                meta.push(format!("pluginId={pid}"));
            }
            if let Some(et) = &m.entity_type {
                meta.push(format!("entityType={et}"));
            }
            if let Some(sum) = &m.summary {
                meta.push(format!("summary={sum}"));
            }
            format!("- {} ({})", m.label, meta.join(", "))
        })
        .collect();
    Some(format!(
        "<referenced_entities>\n{}\n</referenced_entities>",
        lines.join("\n")
    ))
}
