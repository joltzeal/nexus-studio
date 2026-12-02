//! `raccoon-sync-server` binary entry point.
//!
//! Environment configuration:
//! - `RACCOON_SYNC_DATA_DIR`: directory holding `sync.sqlite` and `server.key` (default `./data`).
//! - `RACCOON_SYNC_BIND`: listen `host:port` (default `127.0.0.1:8787`; `0.0.0.0:8787` in Docker).
//! - `RACCOON_SYNC_NAME`: server display name set on first bootstrap (default `Raccoon Sync`).
//! - `RACCOON_SYNC_TRASH_DAYS`: retention days for soft-deleted team items (default `30`).
//! - `RACCOON_SYNC_PUBLIC_URL`: external URL prefix embedded in printed invites (`<url>#<token>`).

use std::io::IsTerminal;
use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use raccoon_sync_server::{Config, DEFAULT_TRASH_DAYS, PublicUrl, Server};
use tokio::net::TcpListener;

const ENV_DATA_DIR: &str = "RACCOON_SYNC_DATA_DIR";
const ENV_BIND: &str = "RACCOON_SYNC_BIND";
const ENV_NAME: &str = "RACCOON_SYNC_NAME";
const ENV_TRASH_DAYS: &str = "RACCOON_SYNC_TRASH_DAYS";
const ENV_PUBLIC_URL: &str = "RACCOON_SYNC_PUBLIC_URL";

const DEFAULT_DATA_DIR: &str = "./data";
const DEFAULT_BIND: &str = "127.0.0.1:8787";

const USAGE: &str = "\
Usage: raccoon-sync-server [--print-invite]

  (no flag)       serve the Raccoon sync instance in RACCOON_SYNC_DATA_DIR on RACCOON_SYNC_BIND
  --print-invite  mint and print a fresh admin invite for the existing data directory, then exit
  -h, --help      show this usage help
";

#[derive(Debug, PartialEq, Eq)]
enum Mode {
    Serve,
    PrintInvite,
    Help,
}

fn parse_mode(args: impl IntoIterator<Item = String>) -> Result<Mode> {
    let mut m = Mode::Serve;
    for a in args {
        m = match (m, a.as_str()) {
            (_, "-h" | "--help") => Mode::Help,
            (Mode::Help, _) => Mode::Help,
            (_, "--print-invite") => Mode::PrintInvite,
            (_, other) => bail!("unknown argument {other:?}\n\n{USAGE}"),
        };
    }
    Ok(m)
}

fn parse_trash_days(raw: Option<&str>) -> Result<u64> {
    match raw.map(str::trim) {
        None | Some("") => Ok(DEFAULT_TRASH_DAYS),
        Some(v) => v
            .parse()
            .with_context(|| format!("{ENV_TRASH_DAYS} must be a non-negative integer, got {v:?}")),
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let m = parse_mode(std::env::args().skip(1))?;
    if m == Mode::Help {
        print!("{USAGE}");
        return Ok(());
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .with_ansi(std::io::stdout().is_terminal())
        .init();

    let bind = std::env::var(ENV_BIND).unwrap_or_else(|_| DEFAULT_BIND.to_string());
    let url = PublicUrl::new(std::env::var(ENV_PUBLIC_URL).ok().as_deref(), &bind)?;
    let cfg = Config {
        data_dir: PathBuf::from(
            std::env::var(ENV_DATA_DIR).unwrap_or_else(|_| DEFAULT_DATA_DIR.to_string()),
        ),
        server_name: std::env::var(ENV_NAME).ok(),
        trash_days: parse_trash_days(std::env::var(ENV_TRASH_DAYS).ok().as_deref())?,
        url: Some(url.clone()),
    };

    if m == Mode::PrintInvite {
        let db = cfg.data_dir.join("sync.sqlite");
        if !db.exists() {
            bail!(
                "no initialized Raccoon sync database in {}: point {ENV_DATA_DIR} at the active data directory",
                cfg.data_dir.display()
            );
        }
        let server = Server::open(&cfg, &mut std::io::sink()).context("open sync server")?;
        return server.print_invite(&url, &mut std::io::stdout().lock());
    }

    let server = Server::open(&cfg, &mut std::io::stdout().lock())
        .context("initialize raccoon-sync-server")?;
    let listener = TcpListener::bind(&bind)
        .await
        .with_context(|| format!("bind {bind}"))?;

    tracing::info!(
        "raccoon-sync-server {} listening on {} — {}",
        server.server_id(),
        listener.local_addr()?,
        server.db_path().display()
    );

    server
        .serve(listener, async {
            wait_for_shutdown_signal().await;
            tracing::info!("shutting down: draining in-flight requests");
        })
        .await
        .context("serve")?;

    tracing::info!("stopped");
    Ok(())
}

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = term.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_mode_and_trash_days_parsing() {
        let args = |a: &[&str]| parse_mode(a.iter().map(|s| (*s).to_owned()));
        assert_eq!(args(&[]).unwrap(), Mode::Serve);
        assert_eq!(args(&["--print-invite"]).unwrap(), Mode::PrintInvite);
        assert_eq!(args(&["-h"]).unwrap(), Mode::Help);
        assert!(args(&["--unknown"]).is_err());

        assert_eq!(parse_trash_days(None).unwrap(), DEFAULT_TRASH_DAYS);
        assert_eq!(parse_trash_days(Some(" 14 ")).unwrap(), 14);
        assert!(parse_trash_days(Some("-3")).is_err());
    }
}
