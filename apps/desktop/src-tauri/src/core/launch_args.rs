//! Operator-supplied Chromium switches, applied after Raccoon's own arguments.
//!
//! Whitespace separates, single or double quotes group a value, and switches
//! must use the `--` prefix to match SDK launch validation. Switches that
//! define Profile identity, networking, automation, extensions, sandboxing,
//! subprocess launchers, or cache escapes remain owned/blocked and are refused.

const MAX_RAW_BYTES: usize = 8 * 1024;
const MAX_ARGS: usize = 64;
const MAX_ALLOW_RULES: usize = 64;
const MAX_ALLOW_RULE_BYTES: usize = 512;

const MANAGED: &[&str] = &[
    "--user-data-dir",
    "--fingerprint",
    "--fingerprint-profile",
    "--license-route",
    "--raccoon-session-id",
    "--proxy-server",
    "--proxy-bypass-list",
    "--no-proxy-server",
    "--proxy-pac-url",
    "--proxy-auto-detect",
    "--remote-debugging-port",
    "--remote-debugging-address",
    "--remote-debugging-pipe",
    "--load-extension",
    "--disable-extensions-except",
    "--shardx-extension-library",
    "--headless",
    "--shardx-automation",
    "--shardx-bus",
    "--shardx-bus-token",
    "--shardx-helper",
    "--shardx-sync-profile",
    "--shardx-sync-group",
    "--shardx-change-ip",
    "--shardx-change-ip-key",
    "--shardx-profile-icon",
    "--shardx-profile-pill-color",
    "--shardx-hide-profile-name",
    "--shardx-camera",
    "--shardx-real-screen",
    "--shardx-android-media",
    "--restore-last-session",
    "--ozone-platform",
    "--use-mock-keychain",
    "--password-store",
    "--lang",
    "--window-size",
    "--start-maximized",
    "--renderer-cmd-prefix",
    "--gpu-launcher",
    "--utility-cmd-prefix",
    "--ppapi-plugin-launcher",
    "--browser-subprocess-path",
    "--nacl-loader-cmd-prefix",
    "--no-sandbox",
    "--disable-setuid-sandbox",
    "--disable-gpu-sandbox",
    "--no-zygote",
    "--host-resolver-rules",
    "--host-rules",
    "--ignore-certificate-errors",
    "--ignore-certificate-errors-spki-list",
    "--allow-running-insecure-content",
    "--disable-web-security",
    "--disk-cache-dir",
    "--media-cache-dir",
    "--log-net-log",
    "--net-log-capture-mode",
    "--sslkeylogfile",
    "--ssl-key-log-file",
];

fn tokenize(raw: &str) -> Result<Vec<String>, String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for character in raw.chars() {
        if let Some(opening) = quote {
            if character == opening {
                quote = None;
            } else {
                current.push(character);
            }
        } else if character == '\'' || character == '"' {
            quote = Some(character);
        } else if character.is_whitespace() {
            if !current.is_empty() {
                tokens.push(std::mem::take(&mut current));
            }
        } else {
            current.push(character);
        }
    }
    if quote.is_some() {
        return Err("额外启动参数的引号未闭合".into());
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    Ok(tokens)
}

fn switch_name(argument: &str) -> Option<&str> {
    let rest = argument.strip_prefix("--")?;
    Some(rest.split_once('=').map_or(rest, |(name, _)| name))
}

fn managed(name: &str) -> bool {
    MANAGED.contains(&name)
        || name.starts_with("--shardx-")
        || name.starts_with("--aliasmode-")
        || name.starts_with("--remote-debugging-")
        || name.starts_with("--proxy-")
        || name.starts_with("--fingerprint-")
}

fn normalized_argument(argument: &str) -> Option<(&str, String)> {
    let name = switch_name(argument)?;
    Some((name, format!("--{}", name.to_ascii_lowercase())))
}

enum AllowValue {
    Exact(String),
    Prefix(String),
}

struct AllowRule {
    switch: String,
    value: Option<AllowValue>,
}

fn allow_rule(rule: &str) -> Result<AllowRule, String> {
    let rule = rule.trim();
    if rule.is_empty() {
        return Err("启动参数允许清单包含空项".into());
    }
    let rest = rule.strip_prefix("--");
    let (name, value): (Option<&str>, Option<&str>) =
        rest.map_or((None, None), |rest| match rest.split_once('=') {
            Some((name, value)) => (Some(name), Some(value)),
            None => (Some(rest), None),
        });
    if rule.len() > MAX_ALLOW_RULE_BYTES
        || rule.chars().any(char::is_control)
        || !rule.starts_with("--")
        || name.is_none_or(|name| {
            name.is_empty()
                || !name
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
        || rule.matches('*').count() > 1
        || (rule.contains('*') && !rule.ends_with('*'))
    {
        return Err(format!("启动参数允许项格式无效：{rule}"));
    }
    let value = value.map(|value| {
        if let Some(prefix) = value.strip_suffix('*') {
            AllowValue::Prefix(prefix.to_string())
        } else {
            AllowValue::Exact(value.to_string())
        }
    });
    Ok(AllowRule {
        // Switch names are case-insensitive; values stay byte-for-byte exact.
        switch: format!("--{}", name.unwrap_or_default().to_ascii_lowercase()),
        value,
    })
}

/// Validate the local allowlist notation. Each non-empty line is either a
/// switch (`--flag`), an exact value (`--flag=value`), or a trailing-wildcard
/// prefix (`--flag=prefix*`). An empty policy keeps the normal managed-switch
/// guard but does not narrow unmanaged switches.
pub fn validate_allowlist(raw: &str) -> Result<(), String> {
    let rules = raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>();
    if rules.len() > MAX_ALLOW_RULES {
        return Err("启动参数允许清单最多 64 项".into());
    }
    for rule in rules {
        allow_rule(rule)?;
    }
    Ok(())
}

fn allowed(argument: &str, name: &str, rules: &[AllowRule]) -> bool {
    let switch = format!("--{}", name.to_ascii_lowercase());
    let value = argument.split_once('=').map(|(_, value)| value);
    rules.iter().any(|rule| {
        if rule.switch != switch {
            return false;
        }
        match &rule.value {
            None => true,
            Some(AllowValue::Exact(expected)) => value == Some(expected.as_str()),
            Some(AllowValue::Prefix(prefix)) => {
                value.is_some_and(|value| value.starts_with(prefix.as_str()))
            }
        }
    })
}

/// Parse operator switches. Empty input is allowed. The returned arguments
/// are appended verbatim after every managed argument.
pub fn parse(raw: &str) -> Result<Vec<String>, String> {
    parse_with_allowlist(raw, "")
}

/// Parse operator switches and apply a local ShardBrowser allowlist. Managed
/// switches are refused even when named by the policy.
pub fn parse_with_allowlist(raw: &str, allowlist: &str) -> Result<Vec<String>, String> {
    if raw.len() > MAX_RAW_BYTES {
        return Err("额外启动参数过长".into());
    }
    validate_allowlist(allowlist)?;
    let allowlist = allowlist
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(allow_rule)
        .collect::<Result<Vec<_>, _>>()?;
    let tokens = tokenize(raw)?;
    if tokens.len() > MAX_ARGS {
        return Err("额外启动参数最多 64 项".into());
    }
    let mut parsed = Vec::with_capacity(tokens.len());
    for (index, argument) in tokens.into_iter().enumerate() {
        let position = index + 1;
        let (name, _) = normalized_argument(&argument)
            .ok_or_else(|| format!("第 {position} 项必须是一个以 -- 开头的启动参数"))?;
        if name.is_empty()
            || !name
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            || argument.len() > 2048
            || argument.chars().any(|character| character.is_control())
        {
            return Err(format!("第 {position} 项的启动参数格式无效"));
        }
        let normalized = format!("--{}", name.to_ascii_lowercase());
        if managed(&normalized) {
            return Err(format!("第 {position} 项不能覆盖受管参数 {normalized}"));
        }
        if !allowlist.is_empty() && !allowed(&argument, name, &allowlist) {
            return Err(format!(
                "第 {position} 项不在 ShardBrowser 启动参数允许清单中"
            ));
        }
        parsed.push(argument);
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_whitespace_and_quoted_values_like_the_launcher() {
        assert_eq!(
            parse(
                "--disable-background-timer-throttling\n\
                 --force-device-scale-factor=1.25\n\
                 --flag=\"value with spaces\""
            )
            .unwrap(),
            vec![
                "--disable-background-timer-throttling".to_string(),
                "--force-device-scale-factor=1.25".to_string(),
                "--flag=value with spaces".to_string(),
            ]
        );
        assert!(parse("-single-prefix=yes").is_err());
    }

    #[test]
    fn refuses_positional_values_and_unclosed_quotes() {
        for raw in [
            "https://example.com",
            "--flag=\"unclosed",
            "/proxy-server=http://127.0.0.1:8080",
            "-flag",
            "-single-prefix=yes",
            "--",
            "---flag",
        ] {
            assert!(parse(raw).is_err(), "{raw:?}");
        }
    }

    #[test]
    fn refuses_every_managed_identity_networking_and_extension_switch() {
        for argument in [
            "--user-data-dir=/tmp/other",
            "-user-data-dir=/tmp/other",
            "--fingerprint-profile=/tmp/fp.json",
            "--proxy-server=http://127.0.0.1:8080",
            "-proxy-server=http://127.0.0.1:8080",
            "--proxy-bypass-list=*",
            "--no-proxy-server",
            "--proxy-pac-url=http://example.com/proxy.pac",
            "--proxy-auto-detect",
            "--proxy-resolver=other",
            "--fingerprint-other",
            "--remote-debugging-port=9222",
            "--remote-debugging-address=0.0.0.0",
            "--remote-debugging-pipe",
            "--remote-debugging-socket-name=raccoon",
            "--load-extension=/tmp/ext",
            "--disable-extensions-except=/tmp/ext",
            "--shardx-extension-library=/tmp/ext",
            "--headless=new",
            "--shardx-automation",
            "--shardx-bus=127.0.0.1:1",
            "--shardx-bus-token=unknown",
            "--shardx-helper",
            "--shardx-sync-profile=other",
            "--shardx-sync-group=other",
            "--shardx-change-ip",
            "--shardx-change-ip-key=Ctrl+1",
            "--shardx-profile-icon=/tmp/icon.png",
            "--shardx-profile-pill-color=#000000",
            "--shardx-hide-profile-name",
            "--shardx-camera",
            "--shardx-real-screen",
            "--shardx-android-media",
            "--restore-last-session",
            "--ozone-platform=wayland",
            "--use-mock-keychain",
            "--password-store=basic",
            "--lang=en-US",
            "--window-size=1280,800",
            "--start-maximized",
            "--renderer-cmd-prefix=sh",
            "--gpu-launcher=sh",
            "--utility-cmd-prefix=sh",
            "--ppapi-plugin-launcher=sh",
            "--browser-subprocess-path=/tmp/bin",
            "--nacl-loader-cmd-prefix=sh",
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-gpu-sandbox",
            "--no-zygote",
            "--host-resolver-rules=MAP * 127.0.0.1",
            "--host-rules=MAP * 127.0.0.1",
            "--ignore-certificate-errors",
            "--ignore-certificate-errors-spki-list=abc",
            "--allow-running-insecure-content",
            "--disable-web-security",
            "--disk-cache-dir=/tmp/cache",
            "--media-cache-dir=/tmp/media",
            "--log-net-log=/tmp/net.json",
            "--net-log-capture-mode=Everything",
            "--SSLKeyLogFile=/tmp/keys",
            "--ssl-key-log-file=/tmp/keys",
        ] {
            assert!(parse(argument).is_err(), "{argument}");
        }
    }

    #[test]
    fn accepts_unmanaged_switches_and_rejects_oversized_input() {
        assert_eq!(
            parse("--disable-background-timer-throttling").unwrap(),
            vec!["--disable-background-timer-throttling"]
        );
        assert!(parse(&"--x".repeat(MAX_RAW_BYTES + 1)).is_err());
        let many = (0..=MAX_ARGS)
            .map(|index| format!("--flag-{index}"))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(parse(&many).is_err());
    }

    #[test]
    fn local_allowlist_supports_switches_exact_values_and_prefixes() {
        let policy = "--disable-background-timer-throttling\n\
                      --force-device-scale-factor=1.25\n\
                      --disable-features=*";
        assert_eq!(
            parse_with_allowlist(
                "--disable-background-timer-throttling \
                 --force-device-scale-factor=1.25 \
                 --disable-features=Foo,Bar",
                policy
            )
            .unwrap(),
            vec![
                "--disable-background-timer-throttling".to_string(),
                "--force-device-scale-factor=1.25".to_string(),
                "--disable-features=Foo,Bar".to_string()
            ]
        );
        assert!(parse_with_allowlist("--force-device-scale-factor=2", policy).is_err());
        assert!(parse_with_allowlist("--new-flag", policy).is_err());
    }

    #[test]
    fn local_allowlist_keeps_switch_values_case_sensitive() {
        assert!(parse_with_allowlist("--flag=Value", "--flag=Value").is_ok());
        assert!(parse_with_allowlist("--FLAG=Value", "--flag=Value").is_ok());
        assert!(parse_with_allowlist("--flag=value", "--flag=Value").is_err());
        assert!(parse_with_allowlist("--flag=prefix", "--flag=Prefix*").is_err());
        assert!(parse_with_allowlist("--flag=Prefix", "--flag=Prefix*").is_ok());
    }

    #[test]
    fn local_allowlist_never_authorises_a_managed_switch() {
        assert!(parse_with_allowlist("--shardx-camera", "--shardx-camera").is_err());
        assert!(
            parse_with_allowlist(
                "--proxy-server=http://127.0.0.1:1",
                "--proxy-server=http://127.0.0.1:1"
            )
            .is_err()
        );
    }

    #[test]
    fn local_allowlist_notation_is_bounded_and_unambiguous() {
        assert!(validate_allowlist("--flag\n--flag=value\n--flag=prefix*").is_ok());
        for raw in [
            "-flag",
            "---flag",
            "flag",
            "--",
            "--flag=pre*fix",
            "--flag=**",
            "--flag value",
        ] {
            assert!(validate_allowlist(raw).is_err(), "{raw:?}");
        }
        let many = (0..=MAX_ALLOW_RULES)
            .map(|index| format!("--flag-{index}"))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(validate_allowlist(&many).is_err());
    }
}
