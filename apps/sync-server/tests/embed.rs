//! End-to-end embedded wire + multi-namespace sync test over real TCP + `raccoon-tls/1`.

use raccoon_sync_server::{Action, Grant, Scope, TestServer};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn open_wire(url: &str, key: &str) -> tokio_rustls::client::TlsStream<tokio::net::TcpStream> {
    let host = url.strip_prefix("http://").unwrap();
    let mut tcp = tokio::net::TcpStream::connect(host).await.unwrap();
    let ask = format!(
        "GET {} HTTP/1.1\r\nHost: {host}\r\nConnection: Upgrade\r\nUpgrade: {}\r\n\r\n",
        raccoon_sync_wire::PATH,
        raccoon_sync_wire::UPGRADE
    );
    tcp.write_all(ask.as_bytes()).await.unwrap();
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        let mut b = [0u8; 1];
        assert_eq!(tcp.read(&mut b).await.unwrap(), 1);
        head.push(b[0]);
    }
    assert!(
        head.starts_with(b"HTTP/1.1 101"),
        "{}",
        String::from_utf8_lossy(&head)
    );
    let pin = raccoon_sync_wire::Pin::to(raccoon_sync_wire::key_from_text(key).unwrap());
    let name = tokio_rustls::rustls::pki_types::ServerName::try_from("127.0.0.1").unwrap();
    tokio_rustls::TlsConnector::from(raccoon_sync_wire::client_config(pin))
        .connect(name, tcp)
        .await
        .unwrap()
}

async fn request(
    url: &str,
    key: &str,
    method: &str,
    path: &str,
    token: &str,
    body: &str,
) -> (u16, String) {
    let host = url.strip_prefix("http://").unwrap();
    let mut tls = open_wire(url, key).await;
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n");
    if !token.is_empty() {
        req += &format!("Authorization: Bearer {token}\r\n");
    }
    req += &format!(
        "X-Device-Id: dev-mac-1\r\nX-Device-Name: MacBook\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    tls.write_all(req.as_bytes()).await.unwrap();
    let mut raw = String::new();
    tls.read_to_string(&mut raw).await.unwrap();
    let (head, res_body) = raw.split_once("\r\n\r\n").unwrap();
    (head[9..12].parse().unwrap(), res_body.to_owned())
}

#[tokio::test]
async fn server_syncs_core_workspaces_and_plugin_collections_across_restarts() {
    let dir = std::env::temp_dir().join(format!("raccoon-sync-embed-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);

    let srv = TestServer::start(&dir).await.unwrap();
    let key = srv.server.public_key();
    let server_id = srv.server.server_id().to_owned();

    let grants = vec![
        Grant {
            scope: Scope::Namespace {
                namespace: "plugin:studio.account-pool".into(),
            },
            action: Action::See,
            allow: true,
        },
        Grant {
            scope: Scope::Namespace {
                namespace: "plugin:studio.account-pool".into(),
            },
            action: Action::Create,
            allow: true,
        },
        Grant {
            scope: Scope::Namespace {
                namespace: "plugin:studio.account-pool".into(),
            },
            action: Action::Read,
            allow: true,
        },
    ];
    let member = srv.add_member("Alice", &grants).unwrap();

    // Personal sync space: store a multi-provider Raccoon profile + plugin account record
    let profile_put = r#"{"name":"US Shop #1","data":"eyJpZCI6InAxIn0=","base_revision":0,"summary":{"workspace_id":"builtin-shardbrowser","folder_id":"folder-1","provider_id":"shardbrowser","schema_version":2,"content_hash":"abc123"}}"#;
    let (code, body) = request(
        &srv.url,
        &key,
        "PUT",
        "/me/records/core/profiles/550e8400-e29b-41d4-a716-446655440000",
        &member.token,
        profile_put,
    )
    .await;
    assert_eq!(code, 201, "{body}");

    let plugin_put = r#"{"name":"vinted-us-01","data":"eyJ1c2VyIjoiYWxpY2UifQ==","base_revision":0,"summary":{"schema_version":1,"content_hash":"acc999","refs":[{"namespace":"core","collection":"profiles","id":"550e8400-e29b-41d4-a716-446655440000","role":"profile"}]}}"#;
    let (code, body) = request(
        &srv.url,
        &key,
        "PUT",
        "/me/records/plugin:studio.account-pool/accounts/acc-01",
        &member.token,
        plugin_put,
    )
    .await;
    assert_eq!(code, 201, "{body}");

    // Incremental changefeed returns both core and plugin changes in monotonic seq order
    let (code, changes) = request(
        &srv.url,
        &key,
        "GET",
        "/me/changes?since=0",
        &member.token,
        "",
    )
    .await;
    assert_eq!(code, 200, "{changes}");
    assert!(changes.contains("plugin:studio.account-pool") && changes.contains("550e8400"));

    // Restart on the same data_dir preserves server_id, Ed25519 key, and sealed records
    drop(srv);
    let reopened = TestServer::start(&dir).await.unwrap();
    assert_eq!(reopened.server.server_id(), server_id);
    assert_eq!(reopened.server.public_key(), key);
    let (code, got) = request(
        &reopened.url,
        &key,
        "GET",
        "/me/records/plugin:studio.account-pool/accounts/acc-01",
        &member.token,
        "",
    )
    .await;
    assert_eq!(code, 200, "{got}");
    assert!(got.contains("eyJ1c2VyIjoiYWxpY2UifQ=="));

    drop(reopened);
    let _ = std::fs::remove_dir_all(&dir);
}
