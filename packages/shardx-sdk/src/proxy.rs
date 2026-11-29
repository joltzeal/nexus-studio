//! Proxy URL parsing + SOCKS5 UDP_ASSOCIATE probe. Mirrors the launcher's
//! pre-launch UDP check that gates QUIC + WebRTC policy.

use std::net::SocketAddr;

use anyhow::{anyhow, Context, Result};
use url::Url;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProxyScheme {
    Socks5,
    Http,
    Https,
}

impl ProxyScheme {
    pub fn as_str(self) -> &'static str {
        match self {
            ProxyScheme::Socks5 => "socks5",
            ProxyScheme::Http => "http",
            ProxyScheme::Https => "https",
        }
    }
}

#[derive(Clone, Debug)]
pub struct ParsedProxy {
    pub scheme: ProxyScheme,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

pub fn parse_proxy(url: &str) -> Result<ParsedProxy> {
    let u = Url::parse(url).context("invalid proxy URL")?;
    if !matches!(u.path(), "" | "/") || u.query().is_some() || u.fragment().is_some() {
        anyhow::bail!("proxy URL must only contain authority");
    }
    let scheme = match u.scheme() {
        "socks5" | "socks5h" => ProxyScheme::Socks5,
        "http" => ProxyScheme::Http,
        "https" => ProxyScheme::Https,
        other => return Err(anyhow!("Unsupported proxy scheme: {other}")),
    };
    let host = u
        .host_str()
        .ok_or_else(|| anyhow!("proxy URL missing host"))?;
    let port = u
        .port_or_known_default()
        .filter(|port| *port != 0)
        .ok_or_else(|| anyhow!("proxy URL missing port"))?;
    let decode = |s: &str| percent_decode(s);
    Ok(ParsedProxy {
        scheme,
        host: host.to_string(),
        port,
        username: decode(u.username()),
        password: decode(u.password().unwrap_or("")),
    })
}

/// "%2C" back to ",". Anything that is not a well-formed escape stands as it
/// is, so a password with a per-cent sign in it survives.
///
/// Form decoding was used here, and it reads "&" as the end of a field and
/// "+" as a space — so a password containing either came back cut short or
/// altered. Userinfo is percent-encoded, not form-encoded.
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0usize;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hi = (b[i + 1] as char).to_digit(16);
            let lo = (b[i + 2] as char).to_digit(16);
            if let (Some(hi), Some(lo)) = (hi, lo) {
                let byte = (hi * 16 + lo) as u8;
                if byte >= 0x20 {
                    out.push(byte);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

/// Everything outside the unreserved set, percent-encoded.
///
/// Form encoding writes a space as "+", which is a plus sign to whoever
/// reads the string back, so a password with a space arrived at the proxy
/// wrong. The engine's `--proxy-server` is also a list of rules where ",",
/// ";" and "=" are punctuation, and providers put all three in usernames.
fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        let c = *b as char;
        if c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_' | '~') {
            out.push(c);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Format as the ShardX engine's `--proxy-server` argument (URL-encoded
/// `user:pass@` when present). Mirrors the launcher's
/// `ProxyEntry::to_proxy_server_arg`.
pub fn proxy_to_arg(p: &ParsedProxy) -> String {
    let host_port = format!("{}:{}", p.host, p.port);
    if p.username.is_empty() && p.password.is_empty() {
        format!("{}://{host_port}", p.scheme.as_str())
    } else {
        format!(
            "{}://{}:{}@{host_port}",
            p.scheme.as_str(),
            encode(&p.username),
            encode(&p.password)
        )
    }
}

fn normalize_stun_target(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix("stun://")
        .or_else(|| trimmed.strip_prefix("stuns://"))
        .or_else(|| trimmed.strip_prefix("stun:"))
        .or_else(|| trimmed.strip_prefix("stuns:"))
        .unwrap_or(trimmed)
        .trim_end_matches('/');
    if stripped.is_empty()
        || stripped.len() > 255
        || stripped
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || "/?#@\\".contains(c))
    {
        return None;
    }
    if let Some((host, port)) = stripped.rsplit_once(':') {
        let port = port.parse::<u16>().ok().filter(|p| *p != 0)?;
        (!host.is_empty()).then(|| format!("{host}:{port}"))
    } else {
        Some(format!("{stripped}:3478"))
    }
}

/// Resolve a public STUN server to IPv4 (probe target for the UDP relay).
async fn resolve_stun_ipv4(custom_stun: Option<&str>) -> Result<(std::net::Ipv4Addr, u16)> {
    const HOSTS: &[&str] = &[
        "stun.l.google.com:19302",
        "stun1.l.google.com:19302",
        "stun.cloudflare.com:3478",
    ];
    if let Some(custom) = custom_stun.and_then(normalize_stun_target) {
        if let Ok(addrs) = tokio::net::lookup_host(&custom).await {
            for a in addrs {
                if let std::net::IpAddr::V4(v4) = a.ip() {
                    return Ok((v4, a.port()));
                }
            }
        }
    }
    for h in HOSTS {
        if let Ok(addrs) = tokio::net::lookup_host(*h).await {
            for a in addrs {
                if let std::net::IpAddr::V4(v4) = a.ip() {
                    return Ok((v4, a.port()));
                }
            }
        }
    }
    Err(anyhow!("no STUN server resolved to IPv4"))
}

/// Detailed outcome of a SOCKS5 `UDP_ASSOCIATE` + STUN Binding Request probe.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UdpProbeOutcome {
    /// Proxy relayed a STUN Binding Request and returned a valid reply in `ms`.
    Supported(u128),
    /// Proxy TCP handshake, auth, or `UDP_ASSOCIATE` explicitly failed/refused.
    RefusedByProxy,
    /// `UDP_ASSOCIATE` succeeded, but STUN DNS or UDP reply timed out / failed.
    Unreachable,
}

/// Build a 20-byte RFC 5389 STUN Binding Request (type=0x0001, magic 0x2112A442, 12B txid).
fn build_stun_binding_request() -> [u8; 20] {
    let mut req = [0u8; 20];
    req[0..8].copy_from_slice(&[0x00, 0x01, 0x00, 0x00, 0x21, 0x12, 0xA4, 0x42]);
    let txid: [u8; 12] = rand::random();
    req[8..20].copy_from_slice(&txid);
    req
}

/// Direct host-network STUN UDP reachability check (bypasses any proxy).
/// Used only when a SOCKS5 `UDP_ASSOCIATE` relay probe times out, so we can
/// distinguish a proxy that drops UDP from a launcher host network that blocks
/// STUN UDP outright.
pub async fn host_can_send_stun_udp(timeout_ms: u64) -> bool {
    host_can_send_stun_udp_with_stun(timeout_ms, None).await
}

pub async fn host_can_send_stun_udp_with_stun(timeout_ms: u64, custom_stun: Option<&str>) -> bool {
    use tokio::net::UdpSocket;
    use tokio::time::{timeout, Duration};

    let cap = Duration::from_millis(timeout_ms.min(1500));
    let probe = async {
        let (stun_ip, stun_port) = resolve_stun_ipv4(custom_stun).await.ok()?;
        let udp = UdpSocket::bind("0.0.0.0:0").await.ok()?;
        udp.connect(SocketAddr::from((stun_ip, stun_port)))
            .await
            .ok()?;
        let req = build_stun_binding_request();
        udp.send(&req).await.ok()?;
        let mut buf = [0u8; 512];
        let n = udp.recv(&mut buf).await.ok()?;
        Some(n >= 20)
    };
    matches!(timeout(cap, probe).await, Ok(Some(true)))
}

/// Detailed SOCKS5 `UDP_ASSOCIATE` probe distinguishing proxy refusal from
/// downstream STUN unreachability.
#[cfg(test)]
pub(crate) async fn probe_udp_detailed(entry: &ParsedProxy, timeout_ms: u64) -> UdpProbeOutcome {
    probe_udp_detailed_with_stun(entry, timeout_ms, None).await
}

pub(crate) async fn probe_udp_detailed_with_stun(
    entry: &ParsedProxy,
    timeout_ms: u64,
    custom_stun: Option<&str>,
) -> UdpProbeOutcome {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpStream, UdpSocket};
    use tokio::time::{timeout, Duration, Instant};

    if entry.scheme != ProxyScheme::Socks5
        || entry.username.len() > 255
        || entry.password.len() > 255
    {
        return UdpProbeOutcome::RefusedByProxy;
    }

    let dur = Duration::from_millis(timeout_ms);
    let started = Instant::now();

    let handshake = async {
        let mut tcp = TcpStream::connect(format!("{}:{}", entry.host, entry.port))
            .await
            .ok()?;
        let auth_method: u8 = if entry.username.is_empty() {
            0x00
        } else {
            0x02
        };
        tcp.write_all(&[0x05, 0x01, auth_method]).await.ok()?;
        let mut greet = [0u8; 2];
        tcp.read_exact(&mut greet).await.ok()?;
        if greet[0] != 0x05 || greet[1] == 0xFF {
            return None;
        }
        if greet[1] == 0x02 {
            let mut buf = Vec::with_capacity(3 + entry.username.len() + entry.password.len());
            buf.push(0x01);
            buf.push(entry.username.len() as u8);
            buf.extend_from_slice(entry.username.as_bytes());
            buf.push(entry.password.len() as u8);
            buf.extend_from_slice(entry.password.as_bytes());
            tcp.write_all(&buf).await.ok()?;
            let mut ar = [0u8; 2];
            tcp.read_exact(&mut ar).await.ok()?;
            if ar[1] != 0x00 {
                return None;
            }
        } else if greet[1] != 0x00 {
            return None;
        }
        // UDP_ASSOCIATE: cmd=0x03, ATYP=IPv4, addr=0.0.0.0, port=0
        tcp.write_all(&[0x05, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
            .await
            .ok()?;
        let mut hdr = [0u8; 4];
        tcp.read_exact(&mut hdr).await.ok()?;
        if hdr[1] != 0x00 {
            return None;
        }
        let bind_addr: SocketAddr = match hdr[3] {
            0x01 => {
                let mut ip = [0u8; 4];
                tcp.read_exact(&mut ip).await.ok()?;
                let mut p = [0u8; 2];
                tcp.read_exact(&mut p).await.ok()?;
                let port = u16::from_be_bytes(p);
                if port == 0 {
                    return None;
                }
                let v4 = std::net::Ipv4Addr::from(ip);
                if v4.is_unspecified() {
                    let peer = tcp.peer_addr().ok()?;
                    SocketAddr::new(peer.ip(), port)
                } else {
                    SocketAddr::new(std::net::IpAddr::V4(v4), port)
                }
            }
            0x04 => {
                let mut ip = [0u8; 16];
                tcp.read_exact(&mut ip).await.ok()?;
                let mut p = [0u8; 2];
                tcp.read_exact(&mut p).await.ok()?;
                let port = u16::from_be_bytes(p);
                if port == 0 {
                    return None;
                }
                let v6 = std::net::Ipv6Addr::from(ip);
                if v6.is_unspecified() {
                    let peer = tcp.peer_addr().ok()?;
                    SocketAddr::new(peer.ip(), port)
                } else {
                    SocketAddr::new(std::net::IpAddr::V6(v6), port)
                }
            }
            _ => return None,
        };
        Some((tcp, bind_addr))
    };

    let Ok(Some((tcp, bind_addr))) = timeout(dur, handshake).await else {
        return UdpProbeOutcome::RefusedByProxy;
    };

    let remaining = dur.saturating_sub(started.elapsed());
    if remaining.is_zero() {
        return UdpProbeOutcome::Unreachable;
    }

    let relay_probe = async {
        let (stun_ip, stun_port) = resolve_stun_ipv4(custom_stun).await.ok()?;
        let local_bind = if bind_addr.is_ipv6() {
            "[::]:0"
        } else {
            "0.0.0.0:0"
        };
        let udp = UdpSocket::bind(local_bind).await.ok()?;
        udp.connect(bind_addr).await.ok()?;
        let mut pkt: Vec<u8> = Vec::with_capacity(30);
        // SOCKS5 UDP header: RSV(2)=0, FRAG=0, ATYP=IPv4, DST=<stun>, PORT.
        pkt.extend_from_slice(&[0, 0, 0, 0x01]);
        pkt.extend_from_slice(&stun_ip.octets());
        pkt.extend_from_slice(&stun_port.to_be_bytes());
        pkt.extend_from_slice(&build_stun_binding_request());
        udp.send(&pkt).await.ok()?;

        let mut buf = [0u8; 1500];
        let n = udp.recv(&mut buf).await.ok()?;
        (n >= 20).then(|| started.elapsed().as_millis())
    };

    let result = timeout(remaining, relay_probe).await;
    drop(tcp);
    match result {
        Ok(Some(ms)) => UdpProbeOutcome::Supported(ms),
        _ => UdpProbeOutcome::Unreachable,
    }
}

/// UDP RTT (ms) through the SOCKS5 relay. Err when unavailable (caller maps
/// to `None`). Only valid for SOCKS5.
pub async fn probe_udp(entry: &ParsedProxy, timeout_ms: u64) -> Result<u128> {
    probe_udp_with_stun(entry, timeout_ms, None).await
}

pub async fn probe_udp_with_stun(
    entry: &ParsedProxy,
    timeout_ms: u64,
    custom_stun: Option<&str>,
) -> Result<u128> {
    if entry.scheme != ProxyScheme::Socks5 {
        return Err(anyhow!("UDP probe only supported for SOCKS5"));
    }
    match probe_udp_detailed_with_stun(entry, timeout_ms, custom_stun).await {
        UdpProbeOutcome::Supported(ms) => Ok(ms),
        UdpProbeOutcome::RefusedByProxy => Err(anyhow!("UDP_ASSOCIATE refused by proxy")),
        UdpProbeOutcome::Unreachable => Err(anyhow!("UDP reply timeout — proxy doesn't relay UDP")),
    }
}

#[cfg(test)]
mod managed_proxy_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn proxy_authority_is_required_and_default_http_ports_are_supported() {
        assert_eq!(parse_proxy("http://localhost").unwrap().port, 80);
        assert_eq!(parse_proxy("https://localhost").unwrap().port, 443);
        for input in [
            "http://localhost/path",
            "http://localhost?proxy=direct",
            "socks5://localhost:0",
            "direct://localhost:80",
        ] {
            assert!(parse_proxy(input).is_err());
        }
        let parsed = parse_proxy("socks5://user%2Bname:p%26ss@localhost:1080").unwrap();
        assert_eq!(parsed.username, "user+name");
        assert_eq!(parsed.password, "p&ss");
    }

    #[tokio::test]
    async fn socks5_udp_associate_refusal_reports_refused_by_proxy() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut greet = [0u8; 3];
            stream.read_exact(&mut greet).await.unwrap();
            stream.write_all(&[0x05, 0x00]).await.unwrap();
            let mut req = [0u8; 10];
            stream.read_exact(&mut req).await.unwrap();
            // Reply rep=0x07 (Command not supported) to UDP_ASSOCIATE
            stream
                .write_all(&[0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await
                .unwrap();
        });

        let parsed = parse_proxy(&format!("socks5://127.0.0.1:{port}")).unwrap();
        let outcome = probe_udp_detailed(&parsed, 1000).await;
        assert_eq!(outcome, UdpProbeOutcome::RefusedByProxy);
        assert!(probe_udp(&parsed, 1000).await.is_err());
        server.await.unwrap();
    }

    #[tokio::test]
    async fn socks5_udp_associate_silent_relay_reports_unreachable() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let tcp_port = listener.local_addr().unwrap().port();
        let udp_relay = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let relay_port = udp_relay.local_addr().unwrap().port();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut greet = [0u8; 3];
            stream.read_exact(&mut greet).await.unwrap();
            stream.write_all(&[0x05, 0x00]).await.unwrap();
            let mut req = [0u8; 10];
            stream.read_exact(&mut req).await.unwrap();
            let mut reply = vec![0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1];
            reply.extend_from_slice(&relay_port.to_be_bytes());
            stream.write_all(&reply).await.unwrap();
            // Keep TCP control connection open while relay silently drops UDP
            let mut hold = [0u8; 1];
            let _ = stream.read(&mut hold).await;
            drop(udp_relay);
        });

        let parsed = parse_proxy(&format!("socks5://127.0.0.1:{tcp_port}")).unwrap();
        let outcome = probe_udp_detailed(&parsed, 150).await;
        assert_eq!(outcome, UdpProbeOutcome::Unreachable);
        server.await.unwrap();
    }
}
