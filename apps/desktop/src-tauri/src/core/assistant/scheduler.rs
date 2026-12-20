use super::dto::{AssistantError, AssistantResult};

// Pure zero-dependency schedule calculator supporting:
// - `interval`: fixed interval in minutes (5..=10080)
// - `daily`: `HH:MM` in configured timezone (default UTC+8 / Asia/Shanghai)
// - `cron`: standard 5-field cron (`minute hour day-of-month month day-of-week`)

const MS_PER_MINUTE: i64 = 60_000;
const MS_PER_DAY: i64 = 86_400_000;

/// Resolve a timezone label (IANA name or `UTC±HH[:MM]` / `±HH:MM`) to UTC offset in minutes.
pub fn timezone_offset_minutes(tz: Option<&str>) -> i32 {
    let Some(raw) = tz.map(str::trim).filter(|s| !s.is_empty()) else {
        // Default to UTC+8 (Asia/Shanghai) when unspecified.
        return 8 * 60;
    };
    let lower = raw.to_ascii_lowercase();
    match lower.as_str() {
        "utc" | "gmt" | "etc/utc" | "etc/gmt" | "europe/london" => return 0,
        "asia/shanghai" | "asia/chongqing" | "asia/hong_kong" | "asia/taipei"
        | "asia/singapore" | "asia/kuala_lumpur" | "asia/manila" | "australia/perth" => {
            return 8 * 60;
        }
        "asia/tokyo" | "asia/seoul" => return 9 * 60,
        "asia/bangkok" | "asia/ho_chi_minh" | "asia/jakarta" => return 7 * 60,
        "asia/kolkata" | "asia/calcutta" => return 5 * 60 + 30,
        "asia/dubai" => return 4 * 60,
        "europe/berlin" | "europe/paris" | "europe/madrid" | "europe/rome" | "europe/amsterdam"
        | "europe/warsaw" => return 60,
        "europe/athens" | "europe/kyiv" | "europe/helsinki" => return 2 * 60,
        "europe/moscow" | "europe/istanbul" => return 3 * 60,
        "america/new_york" | "america/toronto" | "est" | "edt" => return -5 * 60,
        "america/chicago" | "america/mexico_city" | "cst" => return -6 * 60,
        "america/denver" | "mst" => return -7 * 60,
        "america/los_angeles" | "america/vancouver" | "pst" | "pdt" => return -8 * 60,
        "america/sao_paulo" => return -3 * 60,
        "australia/sydney" | "australia/melbourne" => return 10 * 60,
        "pacific/auckland" => return 12 * 60,
        _ => {}
    }

    // Parse UTC+8, UTC-05:00, GMT+08:00, +08:00, -07:00
    let stripped = lower
        .strip_prefix("utc")
        .or_else(|| lower.strip_prefix("gmt"))
        .unwrap_or(&lower)
        .trim();
    if let Some(sign) = stripped
        .starts_with('+')
        .then_some(1)
        .or_else(|| stripped.starts_with('-').then_some(-1))
    {
        let rest = &stripped[1..];
        let (h_str, m_str) = match rest.split_once(':') {
            Some((h, m)) => (h, m),
            None => (rest, "0"),
        };
        if let (Ok(h), Ok(m)) = (h_str.parse::<i32>(), m_str.parse::<i32>())
            && (0..=14).contains(&h)
            && (0..=59).contains(&m)
        {
            return sign * (h * 60 + m);
        }
    }
    8 * 60
}

#[derive(Debug, Clone)]
struct CronField {
    allowed: Vec<bool>,
    min: u32,
}

impl CronField {
    fn matches(&self, value: u32) -> bool {
        if value < self.min {
            return false;
        }
        self.allowed
            .get((value - self.min) as usize)
            .copied()
            .unwrap_or(false)
    }

    fn is_wildcard(&self) -> bool {
        self.allowed.iter().all(|&b| b)
    }
}

#[derive(Debug, Clone)]
pub struct ParsedCron {
    minute: CronField,
    hour: CronField,
    dom: CronField,
    month: CronField,
    dow: CronField,
}

fn parse_cron_field(raw: &str, min: u32, max: u32, is_dow: bool) -> AssistantResult<CronField> {
    let len = (max - min + 1) as usize;
    let mut allowed = vec![false; len];
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AssistantError::new("invalid_cron", "Cron 字段不能为空"));
    }

    for part in trimmed.split(',') {
        let part = part.trim();
        let (range_part, step) = match part.split_once('/') {
            Some((lhs, rhs)) => {
                let s = rhs.trim().parse::<u32>().map_err(|_| {
                    AssistantError::new("invalid_cron", format!("无效的 Cron 步长: {part}"))
                })?;
                if s == 0 {
                    return Err(AssistantError::new("invalid_cron", "Cron 步长必须大于 0"));
                }
                (lhs.trim(), s)
            }
            None => (part, 1),
        };

        let (start, end) = if range_part == "*" {
            (min, max)
        } else if let Some((a, b)) = range_part.split_once('-') {
            let mut s = a.trim().parse::<u32>().map_err(|_| {
                AssistantError::new("invalid_cron", format!("无效的 Cron 起始值: {part}"))
            })?;
            let mut e = b.trim().parse::<u32>().map_err(|_| {
                AssistantError::new("invalid_cron", format!("无效的 Cron 结束值: {part}"))
            })?;
            if is_dow {
                if s == 7 {
                    s = 0;
                }
                if e == 7 {
                    e = 6;
                }
            }
            if s < min || e > max || s > e {
                return Err(AssistantError::new(
                    "invalid_cron",
                    format!("Cron 区间越界: {part}（允许 {min}-{max}）"),
                ));
            }
            (s, e)
        } else {
            let mut v = range_part.parse::<u32>().map_err(|_| {
                AssistantError::new("invalid_cron", format!("无效的 Cron 数值: {part}"))
            })?;
            if is_dow && v == 7 {
                v = 0;
            }
            if v < min || v > max {
                return Err(AssistantError::new(
                    "invalid_cron",
                    format!("Cron 数值越界: {part}（允许 {min}-{max}）"),
                ));
            }
            if step == 1 { (v, v) } else { (v, max) }
        };

        let mut cur = start;
        while cur <= end {
            allowed[(cur - min) as usize] = true;
            cur = cur.saturating_add(step);
            if cur == u32::MAX {
                break;
            }
        }
    }

    if !allowed.iter().any(|&b| b) {
        return Err(AssistantError::new(
            "invalid_cron",
            format!("Cron 字段未匹配任何有效值: {raw}"),
        ));
    }

    Ok(CronField { allowed, min })
}

pub fn parse_cron(expr: &str) -> AssistantResult<ParsedCron> {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        return Err(AssistantError::new(
            "invalid_cron",
            "Cron 表达式必须包含 5 段（分 时 日 月 周），例如 `0 9 * * *`",
        ));
    }
    Ok(ParsedCron {
        minute: parse_cron_field(parts[0], 0, 59, false)?,
        hour: parse_cron_field(parts[1], 0, 23, false)?,
        dom: parse_cron_field(parts[2], 1, 31, false)?,
        month: parse_cron_field(parts[3], 1, 12, false)?,
        dow: parse_cron_field(parts[4], 0, 6, true)?,
    })
}

/// Howard Hinnant civil-from-days algorithm (days since 1970-01-01 -> (year, month 1..12, day 1..31, dow 0=Sun..6=Sat)).
fn civil_from_unix_days(days: i64) -> (i32, u32, u32, u32) {
    let dow = (days + 4).rem_euclid(7) as u32;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = (y + if m <= 2 { 1 } else { 0 }) as i32;
    (year, m as u32, d as u32, dow)
}

fn decompose_local_ms(local_ms: i64) -> (i32, u32, u32, u32, u32, u32) {
    let days = local_ms.div_euclid(MS_PER_DAY);
    let rem_ms = local_ms.rem_euclid(MS_PER_DAY);
    let total_minutes = (rem_ms / MS_PER_MINUTE) as u32;
    let hour = total_minutes / 60;
    let minute = total_minutes % 60;
    let (year, month, day, dow) = civil_from_unix_days(days);
    (year, month, day, dow, hour, minute)
}

fn next_cron_ms(cron: &ParsedCron, from_ms: i64, tz_offset_min: i32) -> AssistantResult<i64> {
    let offset_ms = (tz_offset_min as i64) * MS_PER_MINUTE;
    // Start at the next whole minute strictly after `from_ms`.
    let mut candidate_local = ((from_ms + offset_ms).div_euclid(MS_PER_MINUTE) + 1) * MS_PER_MINUTE;
    let max_iterations = 366 * 24 * 60; // up to 1 year ahead

    let dom_wild = cron.dom.is_wildcard();
    let dow_wild = cron.dow.is_wildcard();

    for _ in 0..max_iterations {
        let (_year, month, day, dow, hour, minute) = decompose_local_ms(candidate_local);
        if !cron.month.matches(month) {
            // Advance by 1 day at 00:00
            let next_day = (candidate_local.div_euclid(MS_PER_DAY) + 1) * MS_PER_DAY;
            candidate_local = next_day;
            continue;
        }
        let day_match = if dom_wild && dow_wild {
            true
        } else if dom_wild {
            cron.dow.matches(dow)
        } else if dow_wild {
            cron.dom.matches(day)
        } else {
            // Standard Vixie cron semantics: OR when both DOM and DOW are restricted.
            cron.dom.matches(day) || cron.dow.matches(dow)
        };
        if !day_match {
            let next_day = (candidate_local.div_euclid(MS_PER_DAY) + 1) * MS_PER_DAY;
            candidate_local = next_day;
            continue;
        }
        if !cron.hour.matches(hour) {
            candidate_local += (60 - minute as i64) * MS_PER_MINUTE;
            continue;
        }
        if !cron.minute.matches(minute) {
            candidate_local += MS_PER_MINUTE;
            continue;
        }
        return Ok(candidate_local - offset_ms);
    }

    Err(AssistantError::new(
        "invalid_cron",
        "该 Cron 表达式在未来 1 年内无触发时间",
    ))
}

pub fn parse_daily_time(raw: &str) -> AssistantResult<(u32, u32)> {
    let Some((h_str, m_str)) = raw.trim().split_once(':') else {
        return Err(AssistantError::new(
            "invalid_schedule",
            "每日触发时间格式必须为 HH:MM（例如 09:00）",
        ));
    };
    let h = h_str
        .parse::<u32>()
        .map_err(|_| AssistantError::new("invalid_schedule", "无效的小时数值"))?;
    let m = m_str
        .parse::<u32>()
        .map_err(|_| AssistantError::new("invalid_schedule", "无效的分钟数值"))?;
    if h > 23 || m > 59 {
        return Err(AssistantError::new(
            "invalid_schedule",
            "每日触发时间需在 00:00 – 23:59 之间",
        ));
    }
    Ok((h, m))
}

pub fn compute_next_run_at(
    schedule_kind: &str,
    interval_minutes: Option<u32>,
    daily_time: Option<&str>,
    cron_expr: Option<&str>,
    timezone: Option<&str>,
    from_ms: i64,
) -> AssistantResult<i64> {
    let tz_offset_min = timezone_offset_minutes(timezone);
    match schedule_kind {
        "interval" => {
            let mins = interval_minutes.ok_or_else(|| {
                AssistantError::new("invalid_schedule", "间隔调度需要填写 intervalMinutes")
            })?;
            if !(5..=10_080).contains(&mins) {
                return Err(AssistantError::new(
                    "invalid_schedule",
                    "间隔分钟数需在 5 – 10080（7 天）之间",
                ));
            }
            Ok(from_ms + (mins as i64) * MS_PER_MINUTE)
        }
        "daily" => {
            let raw = daily_time.ok_or_else(|| {
                AssistantError::new("invalid_schedule", "每日调度需要填写 dailyTime (HH:MM)")
            })?;
            let (hour, minute) = parse_daily_time(raw)?;
            let expr = format!("{minute} {hour} * * *");
            let cron = parse_cron(&expr)?;
            next_cron_ms(&cron, from_ms, tz_offset_min)
        }
        "cron" => {
            let expr = cron_expr
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AssistantError::new("invalid_schedule", "Cron 调度需要填写 5 段 cronExpr")
                })?;
            let cron = parse_cron(expr)?;
            next_cron_ms(&cron, from_ms, tz_offset_min)
        }
        other => Err(AssistantError::new(
            "invalid_schedule",
            format!("不支持的调度类型: {other}"),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_interval_daily_and_cron_next_runs() {
        // 2026-12-18T00:30:00Z = 2026-12-18 08:30:00 UTC+8
        let base_ms: i64 = 1_797_553_800_000;

        let interval_next =
            compute_next_run_at("interval", Some(30), None, None, None, base_ms).unwrap();
        assert_eq!(interval_next, base_ms + 30 * MS_PER_MINUTE);

        // Daily 09:00 UTC+8 -> 30 minutes later (01:00Z)
        let daily_next = compute_next_run_at(
            "daily",
            None,
            Some("09:00"),
            None,
            Some("Asia/Shanghai"),
            base_ms,
        )
        .unwrap();
        assert_eq!(daily_next, base_ms + 30 * MS_PER_MINUTE);

        // Cron every 15 minutes
        let cron_next = compute_next_run_at(
            "cron",
            None,
            None,
            Some("*/15 * * * *"),
            Some("UTC"),
            base_ms,
        )
        .unwrap();
        assert_eq!(cron_next, base_ms + 15 * MS_PER_MINUTE);
    }

    #[test]
    fn rejects_invalid_cron_and_bounds() {
        assert!(parse_cron("0 9 * *").is_err());
        assert!(parse_cron("60 9 * * *").is_err());
        assert!(compute_next_run_at("interval", Some(2), None, None, None, 0).is_err());
    }
}
