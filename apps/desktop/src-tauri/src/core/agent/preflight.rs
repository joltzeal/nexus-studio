use rusqlite::params;
use serde_json::{Value, json};

use super::dto::*;
use super::service::{AgentService, browser_error, parse_window, validate_listing_product};
use super::sql::read_u64;
use super::{AgentResult, invalid, storage_error};

impl AgentService {
    pub fn preflight(&self, input: BatchCreateInput) -> AgentResult<Value> {
        validate_create(&input)?;
        let mut checks = Vec::new();
        let is_patrol_preset = matches!(input.preset, Preset::InspectAccounts | Preset::Warmup);
        let settings = self.resolve_effective_settings(is_patrol_preset);
        checks.push(check(
            None,
            None,
            "SETTINGS",
            settings.is_ok(),
            "settings",
            match &settings {
                Ok(_) if is_patrol_preset => {
                    "已就绪（巡店与零暴露预热可直接运行；需要 AI 时自动复用主项目 AI 设置）"
                }
                Ok(_) => "已直接复用主项目「设置 → AI 助手」中的默认模型与执行设置",
                Err(err) => err.message.as_str(),
            },
        ));
        let mut total_bytes = 0u64;
        let mut payload_budget = true;
        let mut account_ids = std::collections::HashSet::new();
        let mut identities = std::collections::HashSet::new();
        for assignment in &input.assignments {
            let window = self
                .windows()
                .and_then(|windows| {
                    windows
                        .agent_window_snapshot(&assignment.window_id)
                        .map_err(browser_error)
                })
                .and_then(parse_window);
            let account = self.account_snapshot(&assignment.window_id);
            let ready = window.as_ref().is_ok_and(|w| {
                input.preset == Preset::PostListing
                    || !matches!(
                        w.state.as_str(),
                        "unknown" | "missing" | "starting" | "stopping"
                    )
            });
            let allow_blocked = matches!(input.preset, Preset::InspectAccounts | Preset::Warmup);
            let (account_ready, account_message) = match &account {
                Err(err) => (false, format!("账号绑定核对失败：{}", err.message)),
                Ok((a, _)) => {
                    let blocked = !allow_blocked && a["status"] == "blocked";
                    let dup_account = a["accountId"]
                        .as_str()
                        .is_some_and(|id| !account_ids.insert(id.to_owned()));
                    let dup_identity = a["platformUserId"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .is_some_and(|uid| {
                            !identities.insert(uid.trim_start_matches('0').to_owned())
                        });
                    if blocked {
                        (
                            false,
                            "关联账号已封禁（blocked），不允许执行此任务".to_owned(),
                        )
                    } else if dup_account || dup_identity {
                        (
                            false,
                            "同批次存在多个 Profile 绑定了相同的账号或平台身份".to_owned(),
                        )
                    } else if a["platformUserId"].is_null() {
                        (
                            true,
                            "已绑定账号；首次执行将由 Agent 自动识别平台 ID 与主页并回写账号池"
                                .to_owned(),
                        )
                    } else {
                        (
                            true,
                            "已保存的账号身份有效；启动浏览器后再核对在线登录状态".to_owned(),
                        )
                    }
                }
            };
            checks.push(check(
                Some(&assignment.window_id),
                None,
                "WINDOW",
                ready,
                "window",
                if ready {
                    "已保存的窗口接入可用"
                } else {
                    "请先核对窗口状态与浏览器接入"
                },
            ));
            checks.push(check(
                Some(&assignment.window_id),
                None,
                "ACCOUNT_BINDING",
                account_ready,
                "account",
                &account_message,
            ));
            let mut products = Vec::new();
            for id in &assignment.product_ids {
                let result = self.read_product(id).and_then(|mut product| {
                    if let Some(amendment) =
                        assignment.overrides.iter().find(|o| &o.product_id == id)
                    {
                        let value = serde_json::to_value(amendment).map_err(storage_error)?;
                        for (key, value) in value
                            .as_object()
                            .ok_or_else(|| invalid("Invalid product override"))?
                        {
                            if key != "productId" {
                                product[key] = value.clone();
                            }
                        }
                    }
                    validate_listing_product(&product)?;
                    let images = product["images"]
                        .as_array()
                        .ok_or_else(|| invalid("Product images are missing"))?;
                    let mut seen = std::collections::HashSet::new();
                    for image in images {
                        let image_id = image["id"]
                            .as_str()
                            .ok_or_else(|| invalid("Product image ID is missing"))?;
                        uuid(image_id)?;
                        if !seen.insert(image_id) {
                            return Err(invalid("Duplicate product image ID"));
                        }
                        text(image["name"].as_str().unwrap_or(""), 1, 200)?;
                        let size = image["bytes"]
                            .as_u64()
                            .ok_or_else(|| invalid("Invalid image size"))?;
                        if size == 0
                            || size > MAX_IMAGE_BYTES
                            || !matches!(
                                image["mime"].as_str(),
                                Some("image/png" | "image/jpeg" | "image/webp")
                            )
                            || image["sha256"].as_str().is_none_or(|s| {
                                s.len() != 64
                                    || !s
                                        .bytes()
                                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                            })
                        {
                            return Err(invalid("Stored image metadata is invalid"));
                        }
                        total_bytes = total_bytes.saturating_add(size);
                    }
                    if let Some(images) = product["images"].as_array_mut() {
                        for image in images {
                            image["artifactId"] = json!("00000000-0000-4000-8000-000000000000");
                        }
                    }
                    Ok(product)
                });
                checks.push(check(
                    Some(&assignment.window_id),
                    Some(id),
                    "PRODUCT",
                    result.is_ok(),
                    "product",
                    match &result {
                        Ok(_) => "商品资料与图片信息有效；创建任务时会再次校验图片内容",
                        Err(error) => &error.message,
                    },
                ));
                if let Ok(product) = result {
                    products.push(product);
                }
            }
            if let (Ok(window), Ok((account, origin))) = (window, account) {
                let snapshot = JobSnapshot {
                    window_id: window.id,
                    window_name: window.name,
                    provider_id: window.provider_id,
                    connection_id: window.connection_id,
                    profile_id: window.profile_id,
                    confirm_direct: input.confirm_direct,
                    platform_origin: origin,
                    account,
                    products,
                    messages: assignment.messages.clone(),
                };
                if let Ok(settings) = &settings {
                    payload_budget &=
                        super::canonical(&json!({"snapshot":snapshot,"settings":settings})).len()
                            <= 800 * 1024;
                }
                let free = self
                    .store
                    .preflight_resources(&snapshot, input.preset == Preset::PostListing)?;
                checks.push(check(
                    Some(&assignment.window_id),
                    None,
                    "OWNERSHIP",
                    free,
                    "window",
                    if free {
                        "没有冲突的任务占用或已确认发布记录"
                    } else {
                        "商品正被任务占用、提交结果未核对，或该账号已有确认发布；请查看执行记录"
                    },
                ));
            }
        }
        checks.push(check(
            None,
            None,
            "ARTIFACT_BUDGET",
            total_bytes <= MAX_ARTIFACT_BYTES,
            "product",
            if total_bytes <= MAX_ARTIFACT_BYTES {
                "图片总大小符合批次存储限制"
            } else {
                "本批次图片超过存储限制，请拆分商品分配"
            },
        ));
        checks.push(check(
            None,
            None,
            "PAYLOAD_BUDGET",
            payload_budget,
            "product",
            if payload_budget {
                "任务资料符合单窗口快照大小限制"
            } else {
                "单窗口资料过大，请拆分商品分配后再运行"
            },
        ));
        checks.push(json!({"code":"ONLINE_LOGIN","severity":"warning","message":
            "运行前检查仅核对已保存资料。浏览器登录状态、平台身份与账号当前状态会在执行时核对。",
            "action":"none"}));
        let db = self.store.open()?;
        let checked = super::schema::timestamp(&db, super::now_ms())?;
        Ok(
            json!({"ready":!checks.iter().any(|c|c["severity"]=="error"),"checkedAt":checked,"checks":checks}),
        )
    }

    pub fn artifact_preview(&self, job_id: &str, artifact_id: &str) -> AgentResult<Value> {
        use base64::Engine;
        uuid(job_id)?;
        uuid(artifact_id)?;
        let db = self.store.open()?;
        let (batch, mime, size, digest): (String, String, u64, String) = db
            .query_row(
                "SELECT batch_id,mime,size,sha256 FROM agent_artifacts WHERE id=?1 AND job_id=?2",
                rusqlite::params![artifact_id, job_id],
                |r| Ok((r.get(0)?, r.get(1)?, read_u64(r, 2)?, r.get(3)?)),
            )
            .map_err(storage_error)?;
        let path = self
            .artifacts
            .resolve(&batch, artifact_id, &mime, size, &digest)?;
        let bytes = std::fs::read(path).map_err(storage_error)?;
        use sha2::Digest;
        if bytes.len() as u64 != size
            || size > MAX_IMAGE_BYTES
            || format!("{:x}", sha2::Sha256::digest(&bytes)) != digest
        {
            return Err(invalid("Artifact preview size changed"));
        }
        Ok(
            json!({"dataUrl":format!("data:{mime};base64,{}",base64::engine::general_purpose::STANDARD.encode(bytes))}),
        )
    }
}

impl super::store::AgentStore {
    pub fn preflight_resources(
        &self,
        snapshot: &JobSnapshot,
        preparation: bool,
    ) -> AgentResult<bool> {
        let db = self.open()?;
        for key in if preparation {
            vec![]
        } else {
            snapshot.resources()?
        } {
            let occupied: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM agent_resources WHERE resource_key=?1)",
                    [key],
                    |r| r.get(0),
                )
                .map_err(storage_error)?;
            if occupied {
                return Ok(false);
            }
        }
        for product in &snapshot.products {
            let found:bool=db.query_row(
                "SELECT EXISTS(SELECT 1 FROM agent_product_assignments p JOIN agent_jobs j ON j.id=p.job_id
                  WHERE p.product_id=?1 AND (j.state NOT IN ('completed','blocked','cancelled','skipped','failed')
                    OR j.actor_owned=1 OR EXISTS(SELECT 1 FROM agent_resources retained WHERE retained.job_id=j.id)
                    OR EXISTS(SELECT 1 FROM agent_actions uncertain WHERE uncertain.job_id=j.id
                      AND uncertain.state IN ('prepared','unknown'))))
                 OR EXISTS(SELECT 1 FROM agent_actions a JOIN agent_jobs j ON j.id=a.job_id
                   WHERE a.kind='listing' AND a.state='confirmed'
                     AND json_extract(a.result_json,'$.productId')=?1
                     AND json_extract(j.snapshot_json,'$.account.accountId')=?2)
                 OR EXISTS(SELECT 1 FROM agent_archived_publications
                   WHERE product_id=?1 AND (json_extract(result_json,'$.accountId')=?2
                     OR json_extract(result_json,'$.accountId') IS NULL))",
                params![product["id"].as_str(), snapshot.account_id()?],|r|r.get(0),
            ).map_err(storage_error)?;
            if found {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn check(
    window: Option<&str>,
    product: Option<&str>,
    code: &str,
    ok: bool,
    action: &str,
    message: &str,
) -> Value {
    let mut value =
        json!({"code":code,"severity":if ok{"ok"}else{"error"},"message":message,"action":action});
    if let Some(id) = window {
        value["windowId"] = json!(id);
    }
    if let Some(id) = product {
        value["productId"] = json!(id);
    }
    value
}
