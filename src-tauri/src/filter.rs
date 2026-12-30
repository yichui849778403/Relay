use crate::models::{CaptureFilterConfig, InterceptRuleConfig};

/// Common Chrome / Chromium background telemetry domains that clutter security testing.
const BROWSER_NOISE_DOMAINS: &[&str] = &[
    "gvt2.com",
    "gvt1.com",
    "googleapis.com",
    "gstatic.com",
    "clients1.google.com",
    "clients2.google.com",
    "clients3.google.com",
    "clients4.google.com",
    "clients5.google.com",
    "clients6.google.com",
    "accounts.google.com",
    "safebrowsing.google.com",
    "sb-ssl.google.com",
    "update.google.com",
    "dl.google.com",
    "redirector.gvt1.com",
    "chrome.google.com",
    "google-analytics.com",
    "googletagmanager.com",
    "doubleclick.net",
    "msedge.net",
    "edge.microsoft.com",
    "activity.windows.com",
];

fn normalize_host(host: &str) -> String {
    host.split(':')
        .next()
        .unwrap_or(host)
        .trim()
        .to_ascii_lowercase()
}

fn host_matches_pattern(host: &str, pattern: &str) -> bool {
    let h = normalize_host(host);
    let p = pattern.trim().to_ascii_lowercase();
    if p.is_empty() {
        return false;
    }
    if let Some(suffix) = p.strip_prefix("*.") {
        return h == suffix || h.ends_with(&format!(".{}", suffix));
    }
    h.contains(&p)
}

fn is_browser_noise_host(host: &str) -> bool {
    let h = normalize_host(host);
    BROWSER_NOISE_DOMAINS
        .iter()
        .any(|d| h == *d || h.ends_with(&format!(".{}", d)))
}

/// Surgical filter for Chrome Omnibox autocomplete / warmup / connectivity probes.
fn is_browser_noise_request(host: &str, path: &str) -> bool {
    let h = normalize_host(host);
    let p = path.to_ascii_lowercase();
    if p.starts_with("/complete/s?") && p.contains("client=chrome") {
        return true;
    }
    if p == "/search/warmup.html" || p.starts_with("/async/folae") || p == "/generate_204" {
        return true;
    }
    if (h == "www.google.com" || h == "google.com")
        && (p.starts_with("/complete/s") || p.starts_with("/gen_204"))
    {
        return true;
    }
    false
}

fn extract_path_without_query(path: &str) -> &str {
    path.split('?').next().unwrap_or(path)
}

fn matches_extension(path: &str, ext: &str) -> bool {
    let clean = extract_path_without_query(path).to_ascii_lowercase();
    let e = ext.trim().to_ascii_lowercase();
    if e.is_empty() {
        return false;
    }
    let normalized = if e.starts_with('.') {
        e
    } else {
        format!(".{}", e)
    };
    clean.ends_with(&normalized)
}

fn matches_content_type(content_type: &str, pattern: &str) -> bool {
    let ct = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let p = pattern.trim().to_ascii_lowercase();
    if ct.is_empty() || p.is_empty() {
        return false;
    }
    if p.starts_with('*') && p.ends_with('*') && p.len() > 2 {
        return ct.contains(&p[1..p.len() - 1]);
    }
    if let Some(prefix) = p.strip_suffix('*') {
        return ct.starts_with(prefix);
    }
    if let Some(suffix) = p.strip_prefix('*') {
        return ct.ends_with(suffix);
    }
    ct == p || ct.contains(&p)
}

fn any_non_empty(list: &[String]) -> bool {
    list.iter().any(|s| !s.trim().is_empty())
}

/// Fast check during HTTPS CONNECT: if true, bypass MITM completely and tunnel TCP directly.
pub fn should_bypass_connect_tunnel(cfg: &CaptureFilterConfig, host: &str) -> bool {
    if !cfg.enabled {
        return false;
    }
    // If include_hosts is explicitly configured, only MITM hosts matching include_hosts.
    if any_non_empty(&cfg.include_hosts) {
        let included = cfg
            .include_hosts
            .iter()
            .any(|p| host_matches_pattern(host, p));
        if !included {
            return true;
        }
        // Explicitly included host overrides browser noise check
    } else if cfg.block_browser_noise && is_browser_noise_host(host) {
        return true;
    }

    if cfg
        .exclude_hosts
        .iter()
        .any(|p| host_matches_pattern(host, p))
    {
        return true;
    }

    false
}

/// Stage 1 (pre-request): Decide whether a request should be captured/recorded.
pub fn should_capture_request(
    cfg: &CaptureFilterConfig,
    host: &str,
    path: &str,
    method: &str,
) -> bool {
    if !cfg.enabled {
        return true;
    }

    // Include hosts (whitelist)
    let explicitly_included_host = if any_non_empty(&cfg.include_hosts) {
        let ok = cfg
            .include_hosts
            .iter()
            .any(|p| host_matches_pattern(host, p));
        if !ok {
            return false;
        }
        true
    } else {
        false
    };

    if !explicitly_included_host
        && cfg.block_browser_noise
        && (is_browser_noise_host(host) || is_browser_noise_request(host, path))
    {
        return false;
    }

    if cfg
        .exclude_hosts
        .iter()
        .any(|p| host_matches_pattern(host, p))
    {
        return false;
    }

    // Paths
    let path_lower = path.to_ascii_lowercase();
    if any_non_empty(&cfg.include_paths) {
        let ok = cfg
            .include_paths
            .iter()
            .filter(|p| !p.trim().is_empty())
            .any(|p| path_lower.contains(&p.trim().to_ascii_lowercase()));
        if !ok {
            return false;
        }
    }
    if cfg
        .exclude_paths
        .iter()
        .filter(|p| !p.trim().is_empty())
        .any(|p| path_lower.contains(&p.trim().to_ascii_lowercase()))
    {
        return false;
    }

    // Extensions
    if any_non_empty(&cfg.include_extensions) {
        let ok = cfg
            .include_extensions
            .iter()
            .any(|ext| matches_extension(path, ext));
        if !ok {
            return false;
        }
    }
    if cfg
        .exclude_extensions
        .iter()
        .any(|ext| matches_extension(path, ext))
    {
        return false;
    }

    if cfg.block_static_js && matches_extension(path, ".js") {
        return false;
    }

    // Methods
    let m = method.trim().to_ascii_uppercase();
    if cfg
        .exclude_methods
        .iter()
        .any(|ex| ex.trim().to_ascii_uppercase() == m)
    {
        return false;
    }

    true
}

/// Stage 1b (post-response): Decide whether response Content-Type should be dropped from recording.
pub fn should_capture_response(cfg: &CaptureFilterConfig, content_type: &str) -> bool {
    if !cfg.enabled {
        return true;
    }
    if cfg
        .exclude_content_types
        .iter()
        .any(|p| matches_content_type(content_type, p))
    {
        return false;
    }
    true
}

/// Stage 2 (Conditional Intercept): Decide whether a captured request matches interception rules.
pub fn matches_intercept_rule(
    rule: &InterceptRuleConfig,
    host: &str,
    path: &str,
    method: &str,
    content_type: Option<&str>,
) -> bool {
    // Exclude checks always reject first
    if rule
        .exclude_hosts
        .iter()
        .any(|p| host_matches_pattern(host, p))
    {
        return false;
    }

    let path_lower = path.to_ascii_lowercase();
    if rule
        .exclude_paths
        .iter()
        .filter(|p| !p.trim().is_empty())
        .any(|p| path_lower.contains(&p.trim().to_ascii_lowercase()))
    {
        return false;
    }

    if rule
        .exclude_extensions
        .iter()
        .any(|ext| matches_extension(path, ext))
    {
        return false;
    }

    let m = method.trim().to_ascii_uppercase();
    if rule
        .exclude_methods
        .iter()
        .any(|ex| ex.trim().to_ascii_uppercase() == m)
    {
        return false;
    }

    if let Some(ct) = content_type {
        if rule
            .exclude_content_types
            .iter()
            .any(|p| matches_content_type(ct, p))
        {
            return false;
        }
    }

    // Include checks (if any are provided, they must match)
    if any_non_empty(&rule.include_hosts) {
        if !rule
            .include_hosts
            .iter()
            .any(|p| host_matches_pattern(host, p))
        {
            return false;
        }
    }

    if any_non_empty(&rule.include_paths) {
        if !rule
            .include_paths
            .iter()
            .filter(|p| !p.trim().is_empty())
            .any(|p| path_lower.contains(&p.trim().to_ascii_lowercase()))
        {
            return false;
        }
    }

    if any_non_empty(&rule.include_extensions) {
        if !rule
            .include_extensions
            .iter()
            .any(|ext| matches_extension(path, ext))
        {
            return false;
        }
    }

    true
}
