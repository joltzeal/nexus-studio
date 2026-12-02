//! Client-side `raccoon-tls/1` HTTP Upgrade + Ed25519 Raw-Public-Key TLS 1.3 + `/wire/vouch`
//! transport for talking to `raccoon-sync-server`.

use bytes::Bytes;
use http::{Method, Request, StatusCode, header};
use http_body_util::{BodyExt, Full};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use jsonwebtoken::{Algorithm, DecodingKey, Validation};
use raccoon_sync_model::Grant;
use raccoon_sync_wire::{Key, Pin, Vouch, Vouched};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;
use tokio_rustls::rustls::pki_types::ServerName;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_UPGRADE_HEAD: usize = 4096;

#[derive(Debug, Clone)]
pub struct WireError {
    pub status: Option<u16>,
    pub code: String,
    pub message: String,
    pub raw: Option<Box<Value>>,
}

impl WireError {
    pub fn offline(detail: impl Into<String>) -> Self {
        Self {
            status: None,
            code: "offline".into(),
            message: detail.into(),
            raw: None,
        }
    }

    pub fn protocol(detail: impl Into<String>) -> Self {
        Self {
            status: None,
            code: "protocol_error".into(),
            message: detail.into(),
            raw: None,
        }
    }

    pub fn is_revoked(&self) -> bool {
        self.status == Some(401) && self.code == "unauthorized" || self.code == "switched_off"
    }

    pub fn is_token_replaced(&self) -> bool {
        self.code == "token_replaced"
    }
}

impl std::fmt::Display for WireError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedPermissionClaims {
    pub sub: String,
    pub server_id: String,
    pub epoch: u64,
    pub iat: u64,
    pub exp: u64,
    pub grants: Vec<Grant>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MeResponse {
    pub member_id: String,
    pub name: String,
    pub admin: bool,
    pub epoch: u64,
    pub server_id: String,
    pub server_name: String,
    pub public_key: String,
    #[serde(default)]
    pub personal_seq: u64,
    #[serde(default)]
    pub team_seq: u64,
    #[serde(default)]
    pub public_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PermissionEnvelope {
    pub permission: String,
    pub epoch: u64,
    pub expires_at: u64,
}

#[derive(Debug, Clone)]
pub struct BootstrapResult {
    pub me: MeResponse,
    pub claims: SignedPermissionClaims,
}

#[derive(Debug, Clone)]
pub struct WireClient {
    pub server: String,
    pub key: Key,
    pub token: String,
    pub device_id: String,
    pub device_name: String,
}

fn host_and_addr(server: &str) -> Result<(String, String), WireError> {
    let parsed = url::Url::parse(server).map_err(|_| WireError::protocol("服务端 URL 格式无效"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| WireError::protocol("服务端 URL 缺少主机名"))?;
    let port = parsed.port().unwrap_or(8787);
    let bracketed = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    let addr = format!("{bracketed}:{port}");
    Ok((addr.clone(), addr))
}

async fn open_upgraded_tls(server: &str, pin: Arc<Pin>) -> Result<TlsStream<TcpStream>, WireError> {
    let (host_header, addr) = host_and_addr(server)?;
    let mut tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(&addr))
        .await
        .map_err(|_| WireError::offline("连接同步服务端超时"))?
        .map_err(|e| WireError::offline(format!("无法连接同步服务端 ({addr})：{e}")))?;
    let _ = tcp.set_nodelay(true);

    let upgrade_req = format!(
        "GET {} HTTP/1.1\r\nHost: {host_header}\r\nConnection: Upgrade\r\nUpgrade: {}\r\n\r\n",
        raccoon_sync_wire::PATH,
        raccoon_sync_wire::UPGRADE
    );
    tokio::time::timeout(CONNECT_TIMEOUT, tcp.write_all(upgrade_req.as_bytes()))
        .await
        .map_err(|_| WireError::offline("发送协议升级请求超时"))?
        .map_err(|e| WireError::offline(format!("发送协议升级请求失败：{e}")))?;

    let mut head = Vec::with_capacity(128);
    let read_head = async {
        while !head.ends_with(b"\r\n\r\n") {
            if head.len() >= MAX_UPGRADE_HEAD {
                return Err(WireError::protocol("服务端协议升级响应头过长"));
            }
            let mut b = [0u8; 1];
            let n = tcp
                .read(&mut b)
                .await
                .map_err(|e| WireError::offline(format!("读取协议升级响应失败：{e}")))?;
            if n == 0 {
                return Err(WireError::offline("服务端在协议升级期间断开连接"));
            }
            head.push(b[0]);
        }
        Ok(())
    };
    tokio::time::timeout(CONNECT_TIMEOUT, read_head)
        .await
        .map_err(|_| WireError::offline("等待服务端协议升级超时"))??;

    if !head.starts_with(b"HTTP/1.1 101") {
        return Err(WireError::protocol(
            "目标地址不是有效的 Raccoon 同步服务端（未返回 101 raccoon-tls/1）",
        ));
    }

    let server_name = ServerName::try_from("raccoon.sync")
        .map_err(|_| WireError::protocol("TLS ServerName 构造失败"))?;
    let connector = TlsConnector::from(raccoon_sync_wire::client_config(pin.clone()));
    tokio::time::timeout(CONNECT_TIMEOUT, connector.connect(server_name, tcp))
        .await
        .map_err(|_| WireError::offline("TLS 1.3 握手超时"))?
        .map_err(|e| {
            if pin.saw_another() {
                WireError {
                    status: None,
                    code: "key_mismatch".into(),
                    message:
                        "服务端公钥与已绑定的团队公钥不一致（可能是另一台服务器或数据目录已重置）"
                            .into(),
                    raw: None,
                }
            } else {
                WireError::offline(format!("TLS 1.3 握手失败：{e}"))
            }
        })
}

#[allow(clippy::too_many_arguments)]
async fn send_over_tls(
    tls: TlsStream<TcpStream>,
    host_header: &str,
    method: Method,
    path_and_query: &str,
    token: Option<&str>,
    device: Option<(&str, &str)>,
    extra_headers: &[(&str, &str)],
    body_bytes: Bytes,
) -> Result<(StatusCode, Bytes), WireError> {
    let (mut sender, conn) = http1::handshake(TokioIo::new(tls))
        .await
        .map_err(|e| WireError::offline(format!("HTTP/1.1 通道初始化失败：{e}")))?;
    tokio::spawn(async move {
        let _ = conn.await;
    });

    let mut builder = Request::builder()
        .method(method)
        .uri(path_and_query)
        .header(header::HOST, host_header)
        .header(header::CONNECTION, "close");

    if let Some(tok) = token {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {tok}"));
    }
    if let Some((dev_id, dev_name)) = device {
        if !dev_id.is_empty() {
            builder = builder.header("x-device-id", dev_id);
        }
        if !dev_name.is_empty() {
            builder = builder.header("x-device-name", dev_name);
        }
    }
    for (k, v) in extra_headers {
        builder = builder.header(*k, *v);
    }
    if !body_bytes.is_empty() {
        builder = builder.header(header::CONTENT_LENGTH, body_bytes.len());
    }

    let req = builder
        .body(Full::new(body_bytes))
        .map_err(|e| WireError::protocol(format!("构造请求失败：{e}")))?;

    let res = tokio::time::timeout(REQUEST_TIMEOUT, sender.send_request(req))
        .await
        .map_err(|_| WireError::offline("同步请求响应超时"))?
        .map_err(|e| WireError::offline(format!("同步请求发送失败：{e}")))?;

    let status = res.status();
    let collected = tokio::time::timeout(REQUEST_TIMEOUT, res.into_body().collect())
        .await
        .map_err(|_| WireError::offline("读取响应体超时"))?
        .map_err(|e| WireError::offline(format!("读取响应体失败：{e}")))?
        .to_bytes();

    Ok((status, collected))
}

fn parse_error_response(status: StatusCode, body: &[u8]) -> WireError {
    if let Ok(val) = serde_json::from_slice::<Value>(body) {
        let code = val
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("request_failed")
            .to_owned();
        let message = val
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("服务端拒绝了请求")
            .to_owned();
        return WireError {
            status: Some(status.as_u16()),
            code,
            message,
            raw: Some(Box::new(val)),
        };
    }
    WireError {
        status: Some(status.as_u16()),
        code: "request_failed".into(),
        message: format!("服务端返回错误状态码 {}", status.as_u16()),
        raw: None,
    }
}

/// Verify an EdDSA (`Ed25519`) signed `/permission` token against the server's pinned 32-byte key.
pub fn verify_permission_jwt(
    server_key: &Key,
    jwt: &str,
    expected_member_id: &str,
    expected_server_id: &str,
) -> Result<SignedPermissionClaims, WireError> {
    let decoding = DecodingKey::from_ed_der(server_key);
    let mut validation = Validation::new(Algorithm::EdDSA);
    validation.set_required_spec_claims(&["exp"]);
    validation.validate_aud = false;
    let decoded = jsonwebtoken::decode::<SignedPermissionClaims>(jwt, &decoding, &validation)
        .map_err(|e| WireError::protocol(format!("团队权限签名校验失败：{e}")))?;
    if decoded.claims.sub != expected_member_id || decoded.claims.server_id != expected_server_id {
        return Err(WireError::protocol(
            "团队权限令牌主体与当前成员或服务端不匹配",
        ));
    }
    Ok(decoded.claims)
}

/// First-time connection flow: learn server Ed25519 key -> prove possession via `/wire/vouch`
/// *before* sending the bearer token -> fetch `/me` and verify signed `/permission`.
pub async fn bootstrap_server(
    server: &str,
    token: &str,
    device_id: &str,
    device_name: &str,
) -> Result<(Key, BootstrapResult), WireError> {
    let (host_header, _) = host_and_addr(server)?;
    let learn_pin = Pin::learn();
    let tls = open_upgraded_tls(server, learn_pin.clone()).await?;
    let server_key = learn_pin
        .key()
        .ok_or_else(|| WireError::protocol("未能从 TLS 握手提取服务端 Ed25519 公钥"))?;

    let chal = raccoon_sync_wire::challenge();
    let vouch_req = serde_json::to_vec(&Vouch::new(token, &chal))
        .map_err(|_| WireError::protocol("构造 Vouch 请求失败"))?;

    let (v_status, v_body) = send_over_tls(
        tls,
        &host_header,
        Method::POST,
        raccoon_sync_wire::VOUCH,
        None,
        None,
        &[("content-type", "application/json")],
        Bytes::from(vouch_req),
    )
    .await?;

    if !v_status.is_success() {
        let mut err = parse_error_response(v_status, &v_body);
        if err.code == raccoon_sync_wire::UNKNOWN_TOKEN {
            err.message = "此邀请码无效、已被撤销或已被更新的邀请码替换".into();
        }
        return Err(err);
    }

    let vouched: Vouched = serde_json::from_slice(&v_body)
        .map_err(|_| WireError::protocol("服务端 Vouch 响应格式无效"))?;
    if !vouched.holds(token, &chal, &server_key) {
        return Err(WireError::protocol(
            "服务端未能通过令牌持有证明（Vouch HMAC 校验失败，已阻断发送令牌）",
        ));
    }

    let client = WireClient {
        server: server.to_owned(),
        key: server_key,
        token: token.to_owned(),
        device_id: device_id.to_owned(),
        device_name: device_name.to_owned(),
    };

    let me: MeResponse = client.get_json("/me").await?;
    let shown_b64 = raccoon_sync_wire::key_text(&server_key);
    if me.public_key != shown_b64 {
        return Err(WireError::protocol(
            "服务端 /me 返回的公钥与 TLS 握手公钥不一致",
        ));
    }
    let perm_env: PermissionEnvelope = client.get_json("/permission").await?;
    let claims = verify_permission_jwt(
        &server_key,
        &perm_env.permission,
        &me.member_id,
        &me.server_id,
    )?;

    Ok((server_key, BootstrapResult { me, claims }))
}

impl WireClient {
    pub async fn request_raw(
        &self,
        method: Method,
        path_and_query: &str,
        extra_headers: &[(&str, &str)],
        body: Bytes,
    ) -> Result<(StatusCode, Bytes), WireError> {
        let (host_header, _) = host_and_addr(&self.server)?;
        let tls = open_upgraded_tls(&self.server, Pin::to(self.key)).await?;
        let (status, bytes) = send_over_tls(
            tls,
            &host_header,
            method,
            path_and_query,
            Some(&self.token),
            Some((&self.device_id, &self.device_name)),
            extra_headers,
            body,
        )
        .await?;
        if !status.is_success() {
            return Err(parse_error_response(status, &bytes));
        }
        Ok((status, bytes))
    }

    pub async fn get_json<T: DeserializeOwned>(
        &self,
        path_and_query: &str,
    ) -> Result<T, WireError> {
        let (_, bytes) = self
            .request_raw(Method::GET, path_and_query, &[], Bytes::new())
            .await?;
        serde_json::from_slice(&bytes)
            .map_err(|e| WireError::protocol(format!("解析服务端响应 JSON 失败：{e}")))
    }

    pub async fn send_json<B: Serialize, T: DeserializeOwned>(
        &self,
        method: Method,
        path_and_query: &str,
        payload: &B,
    ) -> Result<T, WireError> {
        let encoded = serde_json::to_vec(payload)
            .map_err(|e| WireError::protocol(format!("序列化请求 JSON 失败：{e}")))?;
        let (_, bytes) = self
            .request_raw(
                method,
                path_and_query,
                &[("content-type", "application/json")],
                Bytes::from(encoded),
            )
            .await?;
        serde_json::from_slice(&bytes)
            .map_err(|e| WireError::protocol(format!("解析服务端响应 JSON 失败：{e}")))
    }

    pub async fn delete_empty(&self, path_and_query: &str) -> Result<(), WireError> {
        let _ = self
            .request_raw(Method::DELETE, path_and_query, &[], Bytes::new())
            .await?;
        Ok(())
    }

    pub async fn open_live_websocket(
        &self,
    ) -> Result<tokio_tungstenite::WebSocketStream<TlsStream<TcpStream>>, WireError> {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        let tls = open_upgraded_tls(&self.server, Pin::to(self.key)).await?;
        let mut req = "ws://raccoon.sync/live"
            .into_client_request()
            .map_err(|e| WireError::protocol(format!("构造 /live WebSocket 请求失败：{e}")))?;
        if let Ok(auth) = format!("Bearer {}", self.token).parse() {
            req.headers_mut().insert(header::AUTHORIZATION, auth);
        }
        if !self.device_id.is_empty()
            && let Ok(dev_id) = self.device_id.parse()
        {
            req.headers_mut().insert("x-device-id", dev_id);
        }
        if !self.device_name.is_empty()
            && let Ok(dev_name) = self.device_name.parse()
        {
            req.headers_mut().insert("x-device-name", dev_name);
        }
        let (ws, _) =
            tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::client_async(req, tls))
                .await
                .map_err(|_| WireError::offline("连接 /live 实时通道超时"))?
                .map_err(|e| WireError::offline(format!("连接 /live 实时通道失败：{e}")))?;
        Ok(ws)
    }
}
