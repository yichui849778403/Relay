use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ThemeMode {
    System,
    Light,
    Dark,
}

impl Default for ThemeMode {
    fn default() -> Self {
        Self::System
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InterceptMode {
    Pass,
    Conditional,
    Manual,
}

impl Default for InterceptMode {
    fn default() -> Self {
        Self::Pass
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ConditionalBehavior {
    MatchOnly,
    SwitchToManual,
}

impl Default for ConditionalBehavior {
    fn default() -> Self {
        Self::MatchOnly
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureFilterConfig {
    pub enabled: bool,
    pub block_browser_noise: bool,
    pub block_static_js: bool,
    pub include_hosts: Vec<String>,
    pub exclude_hosts: Vec<String>,
    pub include_paths: Vec<String>,
    pub exclude_paths: Vec<String>,
    pub include_extensions: Vec<String>,
    pub exclude_extensions: Vec<String>,
    pub exclude_content_types: Vec<String>,
    pub exclude_methods: Vec<String>,
}

impl Default for CaptureFilterConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            block_browser_noise: true,
            block_static_js: false,
            include_hosts: vec![],
            exclude_hosts: vec![],
            include_paths: vec![],
            exclude_paths: vec![],
            include_extensions: vec![],
            exclude_extensions: vec![
                ".css", ".jpg", ".jpeg", ".png", ".gif", ".svg", ".ico", ".webp", ".bmp",
                ".woff", ".woff2", ".ttf", ".eot", ".mp3", ".mp4", ".flv", ".avi", ".aac",
                ".ogg", ".pdf", ".doc", ".docx", ".ppt", ".pptx", ".zip",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            exclude_content_types: vec![
                "image/*",
                "audio/*",
                "video/*",
                "font/*",
                "application/pdf",
                "application/msword",
                "application/x-ppt",
                "application/x-ico",
                "application/zip",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
            exclude_methods: vec![],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterceptRuleConfig {
    pub behavior: ConditionalBehavior,
    pub include_hosts: Vec<String>,
    pub exclude_hosts: Vec<String>,
    pub include_paths: Vec<String>,
    pub exclude_paths: Vec<String>,
    pub include_extensions: Vec<String>,
    pub exclude_extensions: Vec<String>,
    pub exclude_content_types: Vec<String>,
    pub exclude_methods: Vec<String>,
}

impl Default for InterceptRuleConfig {
    fn default() -> Self {
        Self {
            behavior: ConditionalBehavior::MatchOnly,
            include_hosts: vec![],
            exclude_hosts: vec![],
            include_paths: vec![],
            exclude_paths: vec![],
            include_extensions: vec![],
            exclude_extensions: vec![],
            exclude_content_types: vec![],
            exclude_methods: vec!["OPTIONS".to_string()],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub listen_host: String,
    pub listen_port: u16,
    pub upstream_proxy: String,
    pub upstream_enabled: bool,
    pub http2_enabled: bool,
    pub chrome_path: String,
    pub chrome_keep_session: bool,
    pub max_history: usize,
    pub theme: ThemeMode,
    pub capture_filter: CaptureFilterConfig,
    pub intercept_rule: InterceptRuleConfig,
    #[serde(default)]
    pub mcp_enabled: bool,
    #[serde(default = "default_mcp_bind_host")]
    pub mcp_bind_host: String,
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
    #[serde(default)]
    pub mcp_auth_token: String,
    #[serde(default)]
    pub mcp_allow_send: bool,
}

fn default_mcp_bind_host() -> String {
    "127.0.0.1".to_string()
}

fn default_mcp_port() -> u16 {
    18083
}

fn default_record_source() -> String {
    "proxy".to_string()
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            listen_host: "127.0.0.1".to_string(),
            listen_port: 8083,
            upstream_proxy: String::new(),
            upstream_enabled: false,
            http2_enabled: false,
            chrome_path: String::new(),
            chrome_keep_session: false,
            max_history: 5000,
            theme: ThemeMode::System,
            capture_filter: CaptureFilterConfig::default(),
            intercept_rule: InterceptRuleConfig::default(),
            mcp_enabled: false,
            mcp_bind_host: default_mcp_bind_host(),
            mcp_port: 18083,
            mcp_auth_token: String::new(),
            mcp_allow_send: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatus {
    pub running: bool,
    pub listen_host: String,
    pub listen_port: u16,
    pub intercept_mode: InterceptMode,
    pub pending_intercepts: usize,
    pub total_records: usize,
    pub detected_chrome_path: Option<String>,
    pub mcp_running: bool,
    pub mcp_bind_host: String,
    pub mcp_port: u16,
    pub mcp_auth_required: bool,
    pub mcp_allow_send: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRecordSummary {
    pub id: u64,
    pub timestamp: String,
    pub method: String,
    pub scheme: String,
    pub host: String,
    pub port: u16,
    pub path: String,
    pub url: String,
    pub status: Option<u16>,
    pub content_type: String,
    pub req_size: usize,
    pub res_size: usize,
    pub duration_ms: u64,
    pub intercepted: bool,
    #[serde(default = "default_record_source")]
    pub source: String, // "proxy" | "mcp"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficSearchHit {
    pub id: u64,
    pub matched_in: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchPushPayload {
    pub title: String,
    pub raw_http: String,
    pub host: String,
    pub port: u16,
    pub use_https: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRecordDetail {
    pub summary: HttpRecordSummary,
    pub request_raw: String,
    pub request_raw_b64: String,
    pub response_raw: String,
    pub response_raw_b64: String,
    pub response_body_text: String,
}

#[derive(Debug, Clone)]
pub struct StoredHttpRecord {
    pub summary: HttpRecordSummary,
    pub request_raw: String,
    pub request_bytes: Vec<u8>,
    pub response_raw: String,
    pub response_bytes: Vec<u8>,
    pub response_body_text: String,
}

impl StoredHttpRecord {
    pub fn to_detail(&self) -> HttpRecordDetail {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD;
        HttpRecordDetail {
            summary: self.summary.clone(),
            request_raw: self.request_raw.clone(),
            request_raw_b64: b64.encode(&self.request_bytes),
            response_raw: self.response_raw.clone(),
            response_raw_b64: b64.encode(&self.response_bytes),
            response_body_text: self.response_body_text.clone(),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InterceptPhase {
    Request,
    Response,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterceptItem {
    pub id: u64,
    pub order: u64,
    pub phase: InterceptPhase,
    pub method: String,
    pub scheme: String,
    pub host: String,
    pub port: u16,
    pub url: String,
    pub raw_text: String,
    pub raw_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterceptDecisionPayload {
    pub id: u64,
    pub action: String, // "forward" | "interceptResponse" | "drop"
    pub modified_raw: Option<String>,
}

#[derive(Debug, Clone)]
pub enum InterceptDecision {
    Forward(Option<String>),
    InterceptResponse(Option<String>),
    Drop,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchSendRequest {
    pub raw_http: String,
    pub host: String,
    pub port: u16,
    pub use_https: bool,
    pub auto_fix_content_length: bool,
    pub follow_redirects: bool,
    pub timeout_ms: u64,
    pub proxy_override: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchResponse {
    pub status: u16,
    pub status_text: String,
    pub duration_ms: u64,
    pub res_size: usize,
    pub content_type: String,
    pub raw_text: String,
    pub raw_b64: String,
    pub body_text: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzPayloadSpec {
    pub kind: String, // "list" | "numbers" | "file"
    pub items: Vec<String>,
    pub start: i64,
    pub end: i64,
    pub step: i64,
    pub pad_width: usize,
    pub file_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzRunRequest {
    pub task_id: String,
    pub raw_template: String,
    pub host: String,
    pub port: u16,
    pub use_https: bool,
    pub mode: String, // "clusterBomb" | "pitchfork"
    pub payloads: Vec<FuzzPayloadSpec>,
    pub concurrency: usize,
    pub timeout_ms: u64,
    pub auto_fix_content_length: bool,
    pub follow_redirects: bool,
    pub proxy_override: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzResultItem {
    pub task_id: String,
    pub index: usize,
    pub payloads: Vec<String>,
    pub status: u16,
    pub res_size: usize,
    pub duration_ms: u64,
    pub content_type: String,
    pub request_raw: String,
    pub response_raw: String,
    pub response_body_text: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FuzzProgressEvent {
    pub task_id: String,
    pub completed: usize,
    pub total: usize,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
}
