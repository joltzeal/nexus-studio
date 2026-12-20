use serde_json::{Value, json};
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex as StdMutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{Mutex as AsyncMutex, oneshot};
use uuid::Uuid;

use crate::core::runtime_paths::RuntimePaths;

use super::dto::{AssistantError, AssistantEvent, AssistantResult};

pub type EventCallback = Arc<dyn Fn(AssistantEvent) + Send + Sync>;
pub type MetaCallback =
    Arc<dyn Fn(String, Option<String>, Option<String>, Option<String>) + Send + Sync>;
pub type DisconnectCallback = Arc<dyn Fn(Vec<String>) + Send + Sync>;

#[derive(Debug, Clone)]
pub struct WorkerToolRequest {
    pub run_id: String,
    pub tool_call_id: String,
    pub tool_name: String,
    pub args: Value,
    pub subagent: bool,
    pub subagent_task_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct WorkerToolReply {
    pub outcome: String,
    pub summary: String,
    pub model_content: Value,
    pub detail: Option<Value>,
    pub duration_ms: u64,
}

pub type ToolRequestHandler = Arc<
    dyn Fn(WorkerToolRequest) -> Pin<Box<dyn Future<Output = WorkerToolReply> + Send>>
        + Send
        + Sync,
>;

struct ActiveWorker {
    child: Child,
    stdin: Arc<AsyncMutex<ChildStdin>>,
}

struct SharedDispatch {
    pending_rpc: HashMap<String, oneshot::Sender<AssistantResult<Value>>>,
    run_listeners: HashMap<String, EventCallback>,
    meta_callback: Option<MetaCallback>,
    tool_handler: Option<ToolRequestHandler>,
    disconnect_handler: Option<DisconnectCallback>,
}

pub struct AssistantWorkerSupervisor {
    runtime: RuntimePaths,
    active: Arc<AsyncMutex<Option<ActiveWorker>>>,
    dispatch: Arc<StdMutex<SharedDispatch>>,
}

impl AssistantWorkerSupervisor {
    pub fn new(runtime: RuntimePaths, meta_callback: MetaCallback) -> Self {
        Self {
            runtime,
            active: Arc::new(AsyncMutex::new(None)),
            dispatch: Arc::new(StdMutex::new(SharedDispatch {
                pending_rpc: HashMap::new(),
                run_listeners: HashMap::new(),
                meta_callback: Some(meta_callback),
                tool_handler: None,
                disconnect_handler: None,
            })),
        }
    }

    pub fn set_tool_handler(&self, handler: ToolRequestHandler) {
        let mut lock = self.dispatch.lock().unwrap_or_else(|e| e.into_inner());
        lock.tool_handler = Some(handler);
    }

    pub fn set_disconnect_handler(&self, handler: DisconnectCallback) {
        let mut lock = self.dispatch.lock().unwrap_or_else(|e| e.into_inner());
        lock.disconnect_handler = Some(handler);
    }

    pub async fn is_running(&self) -> bool {
        let mut guard = self.active.lock().await;
        if let Some(worker) = guard.as_mut() {
            match worker.child.try_wait() {
                Ok(None) => return true,
                _ => {
                    *guard = None;
                }
            }
        }
        false
    }

    async fn ensure_started(&self) -> AssistantResult<Arc<AsyncMutex<ChildStdin>>> {
        let mut guard = self.active.lock().await;
        if let Some(worker) = guard.as_mut() {
            match worker.child.try_wait() {
                Ok(None) => return Ok(Arc::clone(&worker.stdin)),
                _ => {
                    *guard = None;
                }
            }
        }

        let assistant_script = self.runtime.assistant_script();
        if !assistant_script.is_file() {
            return Err(AssistantError::new(
                "assistant_runtime_missing",
                format!(
                    "未找到 AI 助手运行时入口（{}），开发模式请先执行 pnpm build:packages 或检查安装包",
                    assistant_script.display()
                ),
            ));
        }

        let mut cmd = Command::new(&self.runtime.node);
        cmd.arg(&assistant_script)
            .env(
                "RACCOON_RUNTIME_PACKAGE_JSON",
                self.runtime.browser_runtime_package_json(),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|err| {
            AssistantError::new(
                "worker_spawn_failed",
                format!("无法启动受管 Node AI Worker: {err}"),
            )
        })?;

        let stdin = child.stdin.take().ok_or_else(|| {
            AssistantError::new("worker_io_error", "无法获取 AI Worker 标准输入管道")
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            AssistantError::new("worker_io_error", "无法获取 AI Worker 标准输出管道")
        })?;
        if let Some(stderr) = child.stderr.take() {
            tokio::spawn(async move {
                let mut err_reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = err_reader.next_line().await {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        eprintln!("[assistant-worker] {trimmed}");
                    }
                }
            });
        }

        let stdin_arc = Arc::new(AsyncMutex::new(stdin));
        let dispatch_clone = Arc::clone(&self.dispatch);
        let stdin_for_reader = Arc::clone(&stdin_arc);
        let active_clone = Arc::clone(&self.active);

        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(frame) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };

                if let Some(event_val) = frame.get("event") {
                    if let Ok(event) = serde_json::from_value::<AssistantEvent>(event_val.clone()) {
                        let run_id = match &event {
                            AssistantEvent::RunStarted { run_id, .. }
                            | AssistantEvent::StepStarted { run_id, .. }
                            | AssistantEvent::ThinkingDelta { run_id, .. }
                            | AssistantEvent::TextDelta { run_id, .. }
                            | AssistantEvent::ToolCallStart { run_id, .. }
                            | AssistantEvent::ApprovalRequired { run_id, .. }
                            | AssistantEvent::HumanTakeoverRequired { run_id, .. }
                            | AssistantEvent::ToolCallResult { run_id, .. }
                            | AssistantEvent::UiIntent { run_id, .. }
                            | AssistantEvent::PlanUpdated { run_id, .. }
                            | AssistantEvent::SubagentProgress { run_id, .. }
                            | AssistantEvent::Usage { run_id, .. }
                            | AssistantEvent::RunFinished { run_id, .. }
                            | AssistantEvent::RunCancelled { run_id, .. }
                            | AssistantEvent::RunError { run_id, .. } => run_id.clone(),
                        };
                        let is_terminal = matches!(
                            event,
                            AssistantEvent::RunFinished { .. }
                                | AssistantEvent::RunCancelled { .. }
                                | AssistantEvent::RunError { .. }
                        );
                        let callback = {
                            let mut lock = dispatch_clone.lock().unwrap_or_else(|e| e.into_inner());
                            if is_terminal {
                                lock.run_listeners.remove(&run_id)
                            } else {
                                lock.run_listeners.get(&run_id).cloned()
                            }
                        };
                        if let Some(cb) = callback {
                            cb(event);
                        }
                    }
                    continue;
                }

                if let Some(meta_val) = frame.get("meta") {
                    if let Some(session_id) = meta_val.get("sessionId").and_then(Value::as_str) {
                        let title = meta_val
                            .get("title")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let summary_text = meta_val
                            .get("summaryText")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let summary_upto = meta_val
                            .get("summaryUptoMessageId")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let cb = {
                            let lock = dispatch_clone.lock().unwrap_or_else(|e| e.into_inner());
                            lock.meta_callback.clone()
                        };
                        if let Some(cb) = cb {
                            cb(session_id.to_string(), title, summary_text, summary_upto);
                        }
                    }
                    continue;
                }

                if let Some(req_id) = frame.get("requestId").and_then(Value::as_str) {
                    let req_id_owned = req_id.to_string();
                    let params = frame.get("params").cloned().unwrap_or(Value::Null);
                    let run_id = params
                        .get("runId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let tool_call_id = params
                        .get("toolCallId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let tool_name = params
                        .get("toolName")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let args = params.get("args").cloned().unwrap_or(Value::Null);
                    let subagent = params
                        .get("subagent")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let subagent_task_id = params
                        .get("subagentTaskId")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    let handler = {
                        let lock = dispatch_clone.lock().unwrap_or_else(|e| e.into_inner());
                        lock.tool_handler.clone()
                    };
                    let writer_arc = Arc::clone(&stdin_for_reader);
                    tokio::spawn(async move {
                        let reply_payload = match handler {
                            Some(h) => {
                                h(WorkerToolRequest {
                                    run_id,
                                    tool_call_id,
                                    tool_name,
                                    args,
                                    subagent,
                                    subagent_task_id,
                                })
                                .await
                            }
                            None => WorkerToolReply {
                                outcome: "error".into(),
                                summary: "工具分发器未初始化".into(),
                                model_content: json!({ "error": "tool_handler_missing" }),
                                detail: None,
                                duration_ms: 0,
                            },
                        };
                        let reply = json!({
                            "id": Uuid::new_v4().to_string(),
                            "replyTo": req_id_owned,
                            "ok": true,
                            "result": {
                                "outcome": reply_payload.outcome,
                                "summary": reply_payload.summary,
                                "modelContent": reply_payload.model_content,
                                "detail": reply_payload.detail,
                                "durationMs": reply_payload.duration_ms,
                            }
                        });
                        if let Ok(mut serialized) = serde_json::to_string(&reply) {
                            serialized.push('\n');
                            let mut writer = writer_arc.lock().await;
                            let _ = writer.write_all(serialized.as_bytes()).await;
                            let _ = writer.flush().await;
                        }
                    });
                    continue;
                }

                if let Some(id) = frame.get("id").and_then(Value::as_str) {
                    let sender = {
                        let mut lock = dispatch_clone.lock().unwrap_or_else(|e| e.into_inner());
                        lock.pending_rpc.remove(id)
                    };
                    if let Some(tx) = sender {
                        let ok = frame.get("ok").and_then(Value::as_bool).unwrap_or(false);
                        if ok {
                            let result = frame.get("result").cloned().unwrap_or(Value::Null);
                            let _ = tx.send(Ok(result));
                        } else {
                            let code = frame
                                .get("error")
                                .and_then(|e| e.get("code"))
                                .and_then(Value::as_str)
                                .unwrap_or("worker_rpc_error");
                            let message = frame
                                .get("error")
                                .and_then(|e| e.get("message"))
                                .and_then(Value::as_str)
                                .unwrap_or("AI Worker 执行失败");
                            let _ = tx.send(Err(AssistantError::new(code, message)));
                        }
                    }
                }
            }

            let (pending, listeners, disconnect_cb) = {
                let mut lock = dispatch_clone.lock().unwrap_or_else(|e| e.into_inner());
                let pending: Vec<_> = lock.pending_rpc.drain().collect();
                let listeners: Vec<_> = lock.run_listeners.drain().collect();
                let disconnect_cb = lock.disconnect_handler.clone();
                (pending, listeners, disconnect_cb)
            };
            let affected_runs: Vec<String> = listeners.iter().map(|(id, _)| id.clone()).collect();
            for (_, tx) in pending {
                let _ = tx.send(Err(AssistantError::retryable(
                    "worker_disconnected",
                    "AI Worker 进程已意外退出，请重试",
                )));
            }
            for (run_id, cb) in listeners {
                cb(AssistantEvent::RunError {
                    run_id,
                    code: "worker_disconnected".into(),
                    message: "AI Worker 进程已中断连接".into(),
                    retryable: true,
                });
            }
            if let Some(cb) = disconnect_cb {
                cb(affected_runs);
            }
            let mut active_guard = active_clone.lock().await;
            *active_guard = None;
        });

        *guard = Some(ActiveWorker {
            child,
            stdin: Arc::clone(&stdin_arc),
        });
        Ok(stdin_arc)
    }

    pub fn register_run_listener(&self, run_id: String, callback: EventCallback) {
        let mut lock = self.dispatch.lock().unwrap_or_else(|e| e.into_inner());
        lock.run_listeners.insert(run_id, callback);
    }

    pub fn remove_run_listener(&self, run_id: &str) {
        let mut lock = self.dispatch.lock().unwrap_or_else(|e| e.into_inner());
        lock.run_listeners.remove(run_id);
    }

    pub async fn request(&self, method: &str, params: Value) -> AssistantResult<Value> {
        self.request_with_timeout(method, params, std::time::Duration::from_secs(30))
            .await
    }

    pub async fn request_with_timeout(
        &self,
        method: &str,
        params: Value,
        timeout: std::time::Duration,
    ) -> AssistantResult<Value> {
        let stdin = self.ensure_started().await?;
        let id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        {
            let mut lock = self.dispatch.lock().unwrap_or_else(|e| e.into_inner());
            lock.pending_rpc.insert(id.clone(), tx);
        }

        let frame = json!({
            "id": id,
            "method": method,
            "params": params,
        });
        let mut line = serde_json::to_string(&frame)
            .map_err(|_| AssistantError::new("serialize_error", "编码 Worker 请求失败"))?;
        line.push('\n');

        {
            let mut writer = stdin.lock().await;
            if let Err(err) = writer.write_all(line.as_bytes()).await {
                let mut lock = self.dispatch.lock().unwrap_or_else(|e| e.into_inner());
                lock.pending_rpc.remove(&id);
                return Err(AssistantError::retryable(
                    "worker_write_failed",
                    format!("向 AI Worker 发送指令失败: {err}"),
                ));
            }
            let _ = writer.flush().await;
        }

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err(AssistantError::retryable(
                "worker_closed",
                "AI Worker 通道已关闭",
            )),
            Err(_) => {
                let mut lock = self.dispatch.lock().unwrap_or_else(|e| e.into_inner());
                lock.pending_rpc.remove(&id);
                Err(AssistantError::retryable(
                    "worker_timeout",
                    "AI Worker 响应超时",
                ))
            }
        }
    }

    pub fn shutdown(&self) {
        let active = Arc::clone(&self.active);
        let dispatch = Arc::clone(&self.dispatch);
        let task = async move {
            let mut guard = active.lock().await;
            if let Some(mut worker) = guard.take() {
                let frame = format!(
                    "{}\n",
                    json!({
                        "id": Uuid::new_v4().to_string(),
                        "method": "shutdown",
                        "params": {}
                    })
                );
                {
                    let mut writer = worker.stdin.lock().await;
                    let _ = writer.write_all(frame.as_bytes()).await;
                    let _ = writer.flush().await;
                }
                let _ =
                    tokio::time::timeout(std::time::Duration::from_secs(2), worker.child.wait())
                        .await;
                let _ = worker.child.kill().await;
            }
            let mut lock = dispatch.lock().unwrap_or_else(|e| e.into_inner());
            lock.pending_rpc.clear();
            lock.run_listeners.clear();
        };
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(task);
        } else {
            tauri::async_runtime::spawn(task);
        }
    }
}
