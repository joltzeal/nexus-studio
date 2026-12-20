use serde_json::{Value, json};

#[derive(Debug, Clone, Copy)]
pub(crate) struct SiteSpec {
    pub(crate) platform_id: &'static str,
    pub(crate) code: &'static str,
    pub(crate) label: &'static str,
    pub(crate) domain: &'static str,
    pub(crate) origin: &'static str,
    pub(crate) currency: &'static str,
    pub(crate) locale: &'static str,
}

pub(crate) const SITES: &[SiteSpec] = &[
    // Vinted — 27 active regional marketplaces
    SiteSpec {
        platform_id: "vinted",
        code: "US",
        label: "美国 (US)",
        domain: "vinted.com",
        origin: "https://www.vinted.com",
        currency: "USD",
        locale: "en-US",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "GB",
        label: "英国 (GB)",
        domain: "vinted.co.uk",
        origin: "https://www.vinted.co.uk",
        currency: "GBP",
        locale: "en-GB",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "FR",
        label: "法国 (FR)",
        domain: "vinted.fr",
        origin: "https://www.vinted.fr",
        currency: "EUR",
        locale: "fr-FR",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "DE",
        label: "德国 (DE)",
        domain: "vinted.de",
        origin: "https://www.vinted.de",
        currency: "EUR",
        locale: "de-DE",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "ES",
        label: "西班牙 (ES)",
        domain: "vinted.es",
        origin: "https://www.vinted.es",
        currency: "EUR",
        locale: "es-ES",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "IT",
        label: "意大利 (IT)",
        domain: "vinted.it",
        origin: "https://www.vinted.it",
        currency: "EUR",
        locale: "it-IT",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "NL",
        label: "荷兰 (NL)",
        domain: "vinted.nl",
        origin: "https://www.vinted.nl",
        currency: "EUR",
        locale: "nl-NL",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "BE",
        label: "比利时 (BE)",
        domain: "vinted.be",
        origin: "https://www.vinted.be",
        currency: "EUR",
        locale: "fr-BE",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "PL",
        label: "波兰 (PL)",
        domain: "vinted.pl",
        origin: "https://www.vinted.pl",
        currency: "PLN",
        locale: "pl-PL",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "PT",
        label: "葡萄牙 (PT)",
        domain: "vinted.pt",
        origin: "https://www.vinted.pt",
        currency: "EUR",
        locale: "pt-PT",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "AT",
        label: "奥地利 (AT)",
        domain: "vinted.at",
        origin: "https://www.vinted.at",
        currency: "EUR",
        locale: "de-AT",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "CZ",
        label: "捷克 (CZ)",
        domain: "vinted.cz",
        origin: "https://www.vinted.cz",
        currency: "CZK",
        locale: "cs-CZ",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "SK",
        label: "斯洛伐克 (SK)",
        domain: "vinted.sk",
        origin: "https://www.vinted.sk",
        currency: "EUR",
        locale: "sk-SK",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "LT",
        label: "立陶宛 (LT)",
        domain: "vinted.lt",
        origin: "https://www.vinted.lt",
        currency: "EUR",
        locale: "lt-LT",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "LU",
        label: "卢森堡 (LU)",
        domain: "vinted.lu",
        origin: "https://www.vinted.lu",
        currency: "EUR",
        locale: "fr-LU",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "SE",
        label: "瑞典 (SE)",
        domain: "vinted.se",
        origin: "https://www.vinted.se",
        currency: "SEK",
        locale: "sv-SE",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "DK",
        label: "丹麦 (DK)",
        domain: "vinted.dk",
        origin: "https://www.vinted.dk",
        currency: "DKK",
        locale: "da-DK",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "FI",
        label: "芬兰 (FI)",
        domain: "vinted.fi",
        origin: "https://www.vinted.fi",
        currency: "EUR",
        locale: "fi-FI",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "HU",
        label: "匈牙利 (HU)",
        domain: "vinted.hu",
        origin: "https://www.vinted.hu",
        currency: "HUF",
        locale: "hu-HU",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "RO",
        label: "罗马尼亚 (RO)",
        domain: "vinted.ro",
        origin: "https://www.vinted.ro",
        currency: "RON",
        locale: "ro-RO",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "HR",
        label: "克罗地亚 (HR)",
        domain: "vinted.hr",
        origin: "https://www.vinted.hr",
        currency: "EUR",
        locale: "hr-HR",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "GR",
        label: "希腊 (GR)",
        domain: "vinted.gr",
        origin: "https://www.vinted.gr",
        currency: "EUR",
        locale: "el-GR",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "IE",
        label: "爱尔兰 (IE)",
        domain: "vinted.ie",
        origin: "https://www.vinted.ie",
        currency: "EUR",
        locale: "en-IE",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "EE",
        label: "爱沙尼亚 (EE)",
        domain: "vinted.ee",
        origin: "https://www.vinted.ee",
        currency: "EUR",
        locale: "et-EE",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "LV",
        label: "拉脱维亚 (LV)",
        domain: "vinted.lv",
        origin: "https://www.vinted.lv",
        currency: "EUR",
        locale: "lv-LV",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "SI",
        label: "斯洛文尼亚 (SI)",
        domain: "vinted.si",
        origin: "https://www.vinted.si",
        currency: "EUR",
        locale: "sl-SI",
    },
    SiteSpec {
        platform_id: "vinted",
        code: "AU",
        label: "澳大利亚 (AU)",
        domain: "vinted.com.au",
        origin: "https://www.vinted.com.au",
        currency: "AUD",
        locale: "en-AU",
    },
    // Poshmark — active markets (UK/AU/IN closed)
    SiteSpec {
        platform_id: "poshmark",
        code: "US",
        label: "美国 (US)",
        domain: "poshmark.com",
        origin: "https://poshmark.com",
        currency: "USD",
        locale: "en-US",
    },
    SiteSpec {
        platform_id: "poshmark",
        code: "CA",
        label: "加拿大 (CA)",
        domain: "poshmark.ca",
        origin: "https://poshmark.ca",
        currency: "CAD",
        locale: "en-CA",
    },
    // Depop — primary markets
    SiteSpec {
        platform_id: "depop",
        code: "US",
        label: "美国 (US)",
        domain: "depop.com",
        origin: "https://www.depop.com",
        currency: "USD",
        locale: "en-US",
    },
    SiteSpec {
        platform_id: "depop",
        code: "GB",
        label: "英国 (GB)",
        domain: "depop.com/uk",
        origin: "https://www.depop.com",
        currency: "GBP",
        locale: "en-GB",
    },
    SiteSpec {
        platform_id: "depop",
        code: "AU",
        label: "澳大利亚 (AU)",
        domain: "depop.com/au",
        origin: "https://www.depop.com",
        currency: "AUD",
        locale: "en-AU",
    },
    // Mercari
    SiteSpec {
        platform_id: "mercari",
        code: "JP",
        label: "日本 (JP)",
        domain: "jp.mercari.com",
        origin: "https://jp.mercari.com",
        currency: "JPY",
        locale: "ja-JP",
    },
    SiteSpec {
        platform_id: "mercari",
        code: "US",
        label: "美国 (US)",
        domain: "mercari.com",
        origin: "https://www.mercari.com",
        currency: "USD",
        locale: "en-US",
    },
    SiteSpec {
        platform_id: "mercari",
        code: "TW",
        label: "中国台湾 (TW)",
        domain: "mercari.com/tw",
        origin: "https://www.mercari.com",
        currency: "TWD",
        locale: "zh-TW",
    },
    SiteSpec {
        platform_id: "mercari",
        code: "HK",
        label: "中国香港 (HK)",
        domain: "mercari.com/hk",
        origin: "https://www.mercari.com",
        currency: "HKD",
        locale: "zh-HK",
    },
    // eBay — major regional sites
    SiteSpec {
        platform_id: "ebay",
        code: "US",
        label: "美国 (US)",
        domain: "ebay.com",
        origin: "https://www.ebay.com",
        currency: "USD",
        locale: "en-US",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "GB",
        label: "英国 (GB)",
        domain: "ebay.co.uk",
        origin: "https://www.ebay.co.uk",
        currency: "GBP",
        locale: "en-GB",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "DE",
        label: "德国 (DE)",
        domain: "ebay.de",
        origin: "https://www.ebay.de",
        currency: "EUR",
        locale: "de-DE",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "CA",
        label: "加拿大 (CA)",
        domain: "ebay.ca",
        origin: "https://www.ebay.ca",
        currency: "CAD",
        locale: "en-CA",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "AU",
        label: "澳大利亚 (AU)",
        domain: "ebay.com.au",
        origin: "https://www.ebay.com.au",
        currency: "AUD",
        locale: "en-AU",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "FR",
        label: "法国 (FR)",
        domain: "ebay.fr",
        origin: "https://www.ebay.fr",
        currency: "EUR",
        locale: "fr-FR",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "IT",
        label: "意大利 (IT)",
        domain: "ebay.it",
        origin: "https://www.ebay.it",
        currency: "EUR",
        locale: "it-IT",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "ES",
        label: "西班牙 (ES)",
        domain: "ebay.es",
        origin: "https://www.ebay.es",
        currency: "EUR",
        locale: "es-ES",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "NL",
        label: "荷兰 (NL)",
        domain: "ebay.nl",
        origin: "https://www.ebay.nl",
        currency: "EUR",
        locale: "nl-NL",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "BE",
        label: "比利时 (BE)",
        domain: "ebay.be",
        origin: "https://www.ebay.be",
        currency: "EUR",
        locale: "fr-BE",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "AT",
        label: "奥地利 (AT)",
        domain: "ebay.at",
        origin: "https://www.ebay.at",
        currency: "EUR",
        locale: "de-AT",
    },
    SiteSpec {
        platform_id: "ebay",
        code: "CH",
        label: "瑞士 (CH)",
        domain: "ebay.ch",
        origin: "https://www.ebay.ch",
        currency: "CHF",
        locale: "de-CH",
    },
    // Grailed
    SiteSpec {
        platform_id: "grailed",
        code: "US",
        label: "全球 (US)",
        domain: "grailed.com",
        origin: "https://www.grailed.com",
        currency: "USD",
        locale: "en-US",
    },
];

pub(crate) fn normalize_platform_id(raw: &str) -> String {
    let cleaned = raw.trim().to_ascii_lowercase();
    if cleaned.is_empty()
        || cleaned.len() > 32
        || !cleaned
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
    {
        "vinted".to_owned()
    } else {
        cleaned
    }
}

pub(crate) fn normalize_site_code(platform_id: &str, raw: &str) -> String {
    let cleaned = raw.trim().to_ascii_uppercase();
    let code = if cleaned == "UK" {
        "GB"
    } else {
        cleaned.as_str()
    };
    if code.len() == 2 && code.bytes().all(|b| b.is_ascii_uppercase()) {
        return code.to_owned();
    }
    match platform_id {
        "mercari" => "JP".to_owned(),
        _ => "US".to_owned(),
    }
}

pub(crate) fn find_site(platform_id: &str, site_code: &str) -> Option<&'static SiteSpec> {
    let plat = normalize_platform_id(platform_id);
    let code = normalize_site_code(&plat, site_code);
    SITES
        .iter()
        .find(|s| s.platform_id == plat && s.code == code)
}

pub(crate) fn site_origin(platform_id: &str, site_code: &str) -> String {
    find_site(platform_id, site_code)
        .map(|s| s.origin.to_owned())
        .unwrap_or_else(|| "https://www.vinted.com".to_owned())
}

pub(crate) fn infer_site_from_url(platform_id: &str, raw_url: &str) -> Option<&'static SiteSpec> {
    let parsed = url::Url::parse(raw_url.trim()).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let bare = host.strip_prefix("www.").unwrap_or(&host);
    let plat = normalize_platform_id(platform_id);
    if plat == "depop" && bare == "depop.com" {
        let path = parsed.path().to_ascii_lowercase();
        if path.starts_with("/uk") {
            return find_site("depop", "GB");
        }
        if path.starts_with("/au") {
            return find_site("depop", "AU");
        }
        return find_site("depop", "US");
    }
    if plat == "mercari" && bare == "mercari.com" {
        let path = parsed.path().to_ascii_lowercase();
        if path.starts_with("/tw") {
            return find_site("mercari", "TW");
        }
        if path.starts_with("/hk") {
            return find_site("mercari", "HK");
        }
        return find_site("mercari", "US");
    }
    SITES
        .iter()
        .find(|s| s.platform_id == plat && (bare == s.domain || host == s.domain))
}

pub(crate) fn is_valid_vinted_origin(origin: &str) -> bool {
    let Ok(url) = url::Url::parse(origin) else {
        return false;
    };
    if origin != url.origin().ascii_serialization()
        || url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    SITES
        .iter()
        .any(|s| s.platform_id == "vinted" && s.origin == format!("https://{host}"))
}

pub(crate) fn catalog_json() -> Value {
    let items: Vec<Value> = SITES
        .iter()
        .map(|s| {
            json!({
                "platformId": s.platform_id,
                "code": s.code,
                "label": s.label,
                "domain": s.domain,
                "origin": s.origin,
                "currency": s.currency,
                "locale": s.locale,
            })
        })
        .collect();
    json!({ "items": items })
}
