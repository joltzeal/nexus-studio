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

#[tokio::test]
async fn team_plugin_version_lock_and_atomic_bundle_enforce_invariants_end_to_end() {
    let dir = std::env::temp_dir().join(format!("raccoon-sync-bundle-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);

    let srv = TestServer::start(&dir).await.unwrap();
    let key = srv.server.public_key();
    let admin = srv.admin_token.clone();

    let grants = vec![
        Grant {
            scope: Scope::Team,
            action: Action::See,
            allow: true,
        },
        Grant {
            scope: Scope::Team,
            action: Action::Read,
            allow: true,
        },
        Grant {
            scope: Scope::Team,
            action: Action::Create,
            allow: true,
        },
        Grant {
            scope: Scope::Team,
            action: Action::Edit,
            allow: true,
        },
        Grant {
            scope: Scope::Team,
            action: Action::TakeOut,
            allow: true,
        },
    ];
    let member = srv.add_member("Bob", &grants).unwrap();

    // 1. Admin locks studio.account-pool to >= 1.3.0 (schema 2).
    let (code, lock_body) = request(
        &srv.url,
        &key,
        "PUT",
        "/admin/plugins/studio.account-pool",
        &admin,
        r#"{"min_plugin_version":"1.3.0","min_schema_version":2}"#,
    )
    .await;
    assert_eq!(code, 200, "{lock_body}");

    // 2. Member on 1.2.0 is refused with 409 plugin_outdated.
    let outdated = r#"{"name":"old-acc","data":"e30=","base_revision":0,"summary":{"schema_version":2,"plugin_version":"1.2.0"}}"#;
    let (code, err_body) = request(
        &srv.url,
        &key,
        "PUT",
        "/records/plugin:studio.account-pool/accounts/acc-old",
        &member.token,
        outdated,
    )
    .await;
    assert_eq!(code, 409, "{err_body}");
    assert!(err_body.contains("plugin_outdated"), "{err_body}");

    // 3. Non-admin member cannot unilaterally escalate team schema_version from 2 -> 3.
    let escalate = r#"{"name":"v3-acc","data":"e30=","base_revision":0,"summary":{"schema_version":3,"plugin_version":"2.0.0"}}"#;
    let (code, esc_body) = request(
        &srv.url,
        &key,
        "PUT",
        "/records/plugin:studio.account-pool/accounts/acc-v3",
        &member.token,
        escalate,
    )
    .await;
    assert_eq!(code, 409, "{esc_body}");
    assert!(esc_body.contains("plugin_schema_locked"), "{esc_body}");

    // 4. Atomic POST /bundle rolls back completely when item #1 fails base_revision.
    let bad_bundle = r#"{"ops":[
        {"op":"put","namespace":"core","collection":"folders","id":"f-rollback","name":"Temp","data":"e30=","base_revision":0},
        {"op":"put","namespace":"plugin:studio.account-pool","collection":"accounts","id":"acc-bad","name":"Bad","data":"e30=","base_revision":99,"summary":{"schema_version":2,"plugin_version":"1.3.0"}}
    ]}"#;
    let (code, b_err) = request(&srv.url, &key, "POST", "/bundle", &member.token, bad_bundle).await;
    assert_eq!(code, 409, "{b_err}");
    assert!(
        b_err.contains("bundle_failed") && b_err.contains(r#""failed_index":1"#),
        "{b_err}"
    );
    let (code, _) = request(
        &srv.url,
        &key,
        "GET",
        "/records/core/folders/f-rollback",
        &member.token,
        "",
    )
    .await;
    assert_eq!(code, 404);

    // 5. Valid POST /bundle commits folder + profile + plugin account atomically, then archives via /bundle-to-me.
    let good_bundle = r#"{"ops":[
        {"op":"put","namespace":"core","collection":"folders","id":"f-shop","name":"US Shops","data":"e30=","base_revision":0,"summary":{"workspace_id":"ws-1","schema_version":1}},
        {"op":"put","namespace":"core","collection":"profiles","id":"p-shop","name":"Shop #1","data":"e30=","base_revision":0,"summary":{"workspace_id":"ws-1","folder_id":"f-shop","schema_version":2}},
        {"op":"put","namespace":"plugin:studio.account-pool","collection":"accounts","id":"acc-shop","name":"shop_01","data":"e30=","base_revision":0,"summary":{"schema_version":2,"plugin_version":"1.3.2"}}
    ]}"#;
    let (code, b_ok) = request(
        &srv.url,
        &key,
        "POST",
        "/bundle",
        &member.token,
        good_bundle,
    )
    .await;
    assert_eq!(code, 200, "{b_ok}");

    let archive = r#"{"mode":"copy","items":[
        {"namespace":"core","collection":"folders","id":"f-shop","target_id":"local-f-shop"},
        {"namespace":"core","collection":"profiles","id":"p-shop","target_id":"local-p-shop"},
        {"namespace":"plugin:studio.account-pool","collection":"accounts","id":"acc-shop","target_id":"local-acc-shop"}
    ]}"#;
    let (code, arch_ok) = request(&srv.url, &key, "POST", "/bundle-to-me", &admin, archive).await;
    assert_eq!(code, 200, "{arch_ok}");

    let (code, local_got) = request(
        &srv.url,
        &key,
        "GET",
        "/me/records/plugin:studio.account-pool/accounts/local-acc-shop",
        &admin,
        "",
    )
    .await;
    assert_eq!(code, 200, "{local_got}");

    drop(srv);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn script_packs_and_extensions_blobs_follow_owning_collection_rbac_and_transfer() {
    let dir = std::env::temp_dir().join(format!("raccoon-sync-blobs-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);

    let srv = TestServer::start(&dir).await.unwrap();
    let key = srv.server.public_key();
    let admin = srv.admin_token.clone();

    // Member granted ONLY `core/script_packs` (see/read/create/edit) and `core/extensions` (see/read).
    // Before blob_owner_collection resolution, `/blobs/core/script_pack/*` and `/blobs/core/package/*`
    // checked the blob kind slug instead of the owning collection and wrongly denied these members.
    let member_grants = vec![
        Grant {
            scope: Scope::Collection {
                namespace: "core".into(),
                collection: "script_packs".into(),
            },
            action: Action::See,
            allow: true,
        },
        Grant {
            scope: Scope::Collection {
                namespace: "core".into(),
                collection: "script_packs".into(),
            },
            action: Action::Read,
            allow: true,
        },
        Grant {
            scope: Scope::Collection {
                namespace: "core".into(),
                collection: "script_packs".into(),
            },
            action: Action::Create,
            allow: true,
        },
        Grant {
            scope: Scope::Collection {
                namespace: "core".into(),
                collection: "script_packs".into(),
            },
            action: Action::Edit,
            allow: true,
        },
        Grant {
            scope: Scope::Collection {
                namespace: "core".into(),
                collection: "extensions".into(),
            },
            action: Action::See,
            allow: true,
        },
        Grant {
            scope: Scope::Collection {
                namespace: "core".into(),
                collection: "extensions".into(),
            },
            action: Action::Read,
            allow: true,
        },
    ];
    let member = srv.add_member("Bob", &member_grants).unwrap();

    // 1. Admin creates a script pack + primary `script_pack` blob in Personal space, then moves to Team.
    let pack_rec = r#"{"name":"Warmup Pack","data":"eyJpZCI6Indhcm11cCJ9","base_revision":0,"summary":{"schema_version":1,"content_hash":"sp1"}}"#;
    let (code, body) = request(
        &srv.url,
        &key,
        "PUT",
        "/me/records/core/script_packs/warmup-pack",
        &admin,
        pack_rec,
    )
    .await;
    assert_eq!(code, 201, "{body}");

    let (code, body) = request(
        &srv.url,
        &key,
        "PUT",
        "/me/blobs/core/script_pack/warmup-pack",
        &admin,
        "ARCHIVE-PAYLOAD-V1",
    )
    .await;
    assert_eq!(code, 200, "{body}");

    let (code, body) = request(
        &srv.url,
        &key,
        "POST",
        "/me/records/core/script_packs/warmup-pack/to-team",
        &admin,
        r#"{"mode":"copy"}"#,
    )
    .await;
    assert_eq!(code, 200, "{body}");

    // 2. Member with `core/script_packs` grant can HEAD, GET, and update the `script_pack` blob in Team.
    let (code, body) = request(
        &srv.url,
        &key,
        "GET",
        "/blobs/core/script_pack/warmup-pack",
        &member.token,
        "",
    )
    .await;
    assert_eq!(code, 200, "{body}");
    assert_eq!(body, "ARCHIVE-PAYLOAD-V1");

    let (code, body) = request(
        &srv.url,
        &key,
        "PUT",
        "/blobs/core/script_pack/warmup-pack",
        &member.token,
        "ARCHIVE-PAYLOAD-V2",
    )
    .await;
    assert_eq!(code, 200, "{body}");

    // 3. Admin uploads an extension + `package` blob; member with read-only `core/extensions` can GET but cannot PUT.
    let ext_rec = r#"{"name":"Helper Ext","data":"eyJpZCI6ImV4dDEifQ==","base_revision":0,"summary":{"workspace_id":"builtin-shardbrowser","schema_version":1,"content_hash":"ex1"}}"#;
    let (code, body) = request(
        &srv.url,
        &key,
        "PUT",
        "/records/core/extensions/ext-1",
        &admin,
        ext_rec,
    )
    .await;
    assert_eq!(code, 201, "{body}");

    let (code, body) = request(
        &srv.url,
        &key,
        "PUT",
        "/blobs/core/package/ext-1",
        &admin,
        "EXT-CRX-BYTES",
    )
    .await;
    assert_eq!(code, 200, "{body}");

    let (code, body) = request(
        &srv.url,
        &key,
        "GET",
        "/blobs/core/package/ext-1",
        &member.token,
        "",
    )
    .await;
    assert_eq!(code, 200, "{body}");
    assert_eq!(body, "EXT-CRX-BYTES");

    let (code, body) = request(
        &srv.url,
        &key,
        "PUT",
        "/blobs/core/package/ext-1",
        &member.token,
        "TAMPERED",
    )
    .await;
    assert_eq!(code, 403, "{body}");

    drop(srv);
    let _ = std::fs::remove_dir_all(&dir);
}
