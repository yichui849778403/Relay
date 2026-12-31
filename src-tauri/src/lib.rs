mod ca;
mod chrome;
mod config;
mod filter;
mod http_utils;
mod mcp;
mod models;
mod proxy;
mod workbench;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::ca::CertificateAuthority;
use crate::chrome::ChromeManager;
use crate::config::{
    detect_lan_ips, generate_auth_token, is_loopback_host, load_config, parse_bind_ip,
    save_config, validate_auth_token,
};
use crate::http_utils::test_upstream_proxy;
use crate::mcp::McpServer;
use crate::models::{
    AppConfig, CaptureFilterConfig, FuzzRunRequest, HttpRecordDetail, HttpRecordSummary,
    InterceptDecision, InterceptDecisionPayload, InterceptItem, InterceptMode, InterceptRuleConfig,
    ProxyStatus, ProxyTestResult, TrafficSearchHit, WorkbenchResponse, WorkbenchSendRequest,
};
use crate::proxy::ProxyRuntime;
use crate::workbench::{run_single_send, start_fuzz_task, FuzzManager};

pub struct AppState {
    pub proxy: Arc<ProxyRuntime>,
    pub chrome: Arc<ChromeManager>,
    pub fuzz: Arc<FuzzManager>,
    pub mcp: Arc<McpServer>,
}

fn normalize_and_validate_mcp_config(cfg: &mut AppConfig) -> Result<(), String> {
    let bind_ip = parse_bind_ip(&cfg.mcp_bind_host)?;
    cfg.mcp_bind_host = bind_ip.to_string();
    cfg.mcp_auth_token = cfg.mcp_auth_token.trim().to_string();
    if cfg.mcp_port < 1024 {
        return Err("MCP 端口建议设置在 1024–65535 之间".to_string());
    }
    if !bind_ip.is_loopback() {
        if cfg.mcp_auth_token.is_empty() {
            cfg.mcp_auth_token = generate_auth_token();
        } else {
            validate_auth_token(&cfg.mcp_auth_token)?;
        }
    } else if !cfg.mcp_auth_token.is_empty() {
        validate_auth_token(&cfg.mcp_auth_token)?;
    }
    Ok(())
}

#[tauri::command]
fn get_config(state: State<'_, AppState>) -> AppConfig {
    state.proxy.config.read().unwrap().clone()
}

#[tauri::command]
fn get_lan_ips() -> Vec<String> {
    detect_lan_ips()
}

#[tauri::command]
fn generate_mcp_token() -> String {
    generate_auth_token()
}

#[tauri::command]
async fn save_app_config(
    state: State<'_, AppState>,
    mut config: AppConfig,
) -> Result<AppConfig, String> {
    normalize_and_validate_mcp_config(&mut config)?;
    let prev = {
        let mut guard = state.proxy.config.write().unwrap();
        let prev = guard.clone();
        *guard = config.clone();
        prev
    };
    if config.mcp_enabled {
        if let Err(e) = state
            .mcp
            .start(&config.mcp_bind_host, config.mcp_port)
            .await
        {
            *state.proxy.config.write().unwrap() = prev.clone();
            if prev.mcp_enabled && !state.mcp.is_running() {
                let _ = state.mcp.start(&prev.mcp_bind_host, prev.mcp_port).await;
            }
            return Err(e.to_string());
        }
    } else {
        state.mcp.stop().await;
    }
    save_config(&config).map_err(|e| e.to_string())?;
    Ok(config)
}

#[tauri::command]
fn update_capture_filter(
    state: State<'_, AppState>,
    capture_filter: CaptureFilterConfig,
) -> Result<AppConfig, String> {
    let cfg = {
        let mut guard = state.proxy.config.write().unwrap();
        guard.capture_filter = capture_filter;
        guard.clone()
    };
    save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn update_intercept_rule(
    state: State<'_, AppState>,
    intercept_rule: InterceptRuleConfig,
) -> Result<AppConfig, String> {
    let cfg = {
        let mut guard = state.proxy.config.write().unwrap();
        guard.intercept_rule = intercept_rule;
        guard.clone()
    };
    save_config(&cfg).map_err(|e| e.to_string())?;
    Ok(cfg)
}

#[tauri::command]
fn get_proxy_status(state: State<'_, AppState>) -> ProxyStatus {
    let cfg = state.proxy.config.read().unwrap();
    let mcp_running = state.mcp.is_running();
    let (mcp_bind_host, mcp_port, mcp_auth_required) = if mcp_running {
        (
            state.mcp.active_bind_host(),
            state.mcp.active_port(),
            state.mcp.active_auth_required(),
        )
    } else {
        (
            cfg.mcp_bind_host.clone(),
            cfg.mcp_port,
            !is_loopback_host(&cfg.mcp_bind_host),
        )
    };
    ProxyStatus {
        running: state.proxy.is_running(),
        listen_host: cfg.listen_host.clone(),
        listen_port: cfg.listen_port,
        intercept_mode: state.proxy.get_intercept_mode(),
        pending_intercepts: state.proxy.pending_intercepts.len(),
        total_records: state.proxy.record_count(),
        detected_chrome_path: ChromeManager::detect_chrome_path(&cfg.chrome_path),
        mcp_running,
        mcp_bind_host,
        mcp_port,
        mcp_auth_required,
        mcp_allow_send: cfg.mcp_allow_send,
    }
}

#[tauri::command]
async fn set_mcp_settings(
    state: State<'_, AppState>,
    enabled: bool,
    bind_host: String,
    port: u16,
    auth_token: String,
    allow_send: bool,
) -> Result<(AppConfig, ProxyStatus), String> {
    let prev = state.proxy.config.read().unwrap().clone();
    let mut next = prev.clone();
    next.mcp_enabled = enabled;
    next.mcp_bind_host = bind_host;
    next.mcp_port = port;
    next.mcp_auth_token = auth_token;
    next.mcp_allow_send = allow_send;
    normalize_and_validate_mcp_config(&mut next)?;

    {
        let mut guard = state.proxy.config.write().unwrap();
        *guard = next.clone();
    }

    if enabled {
        if let Err(e) = state.mcp.start(&next.mcp_bind_host, next.mcp_port).await {
            *state.proxy.config.write().unwrap() = prev.clone();
            if prev.mcp_enabled && !state.mcp.is_running() {
                let _ = state.mcp.start(&prev.mcp_bind_host, prev.mcp_port).await;
            }
            return Err(e.to_string());
        }
    } else {
        state.mcp.stop().await;
    }

    save_config(&next).map_err(|e| e.to_string())?;
    let st = get_proxy_status(state);
    Ok((next, st))
}

#[tauri::command]
async fn start_proxy(state: State<'_, AppState>) -> Result<ProxyStatus, String> {
    state.proxy.start().await.map_err(|e| e.to_string())?;
    Ok(get_proxy_status(state))
}

#[tauri::command]
async fn stop_proxy(state: State<'_, AppState>) -> Result<ProxyStatus, String> {
    state.proxy.stop().await;
    Ok(get_proxy_status(state))
}

#[tauri::command]
async fn restart_proxy(state: State<'_, AppState>) -> Result<ProxyStatus, String> {
    state.proxy.stop().await;
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    state.proxy.start().await.map_err(|e| e.to_string())?;
    Ok(get_proxy_status(state))
}

#[tauri::command]
async fn launch_chrome(
    state: State<'_, AppState>,
    keep_session: Option<bool>,
) -> Result<ProxyStatus, String> {
    // Auto-start proxy if not running so one click is truly zero-config!
    if !state.proxy.is_running() {
        state.proxy.start().await.map_err(|e| e.to_string())?;
    }
    let (chrome_path, host, port, default_keep) = {
        let cfg = state.proxy.config.read().unwrap();
        (
            cfg.chrome_path.clone(),
            cfg.listen_host.clone(),
            cfg.listen_port,
            cfg.chrome_keep_session,
        )
    };
    state
        .chrome
        .launch_isolated_chrome(&chrome_path, &host, port, keep_session.unwrap_or(default_keep))
        .map_err(|e| e.to_string())?;
    Ok(get_proxy_status(state))
}

#[tauri::command]
fn clear_chrome_session() {
    ChromeManager::clear_persistent_session();
}

#[tauri::command]
fn set_intercept_mode(state: State<'_, AppState>, mode: InterceptMode) -> InterceptMode {
    state.proxy.set_intercept_mode(mode);
    mode
}

#[tauri::command]
fn list_pending_intercepts(state: State<'_, AppState>) -> Vec<InterceptItem> {
    state.proxy.list_pending_intercepts()
}

#[tauri::command]
fn resolve_intercept(
    state: State<'_, AppState>,
    payload: InterceptDecisionPayload,
) -> Result<bool, String> {
    let decision = match payload.action.as_str() {
        "drop" => InterceptDecision::Drop,
        "interceptResponse" => InterceptDecision::InterceptResponse(payload.modified_raw),
        _ => InterceptDecision::Forward(payload.modified_raw),
    };
    Ok(state.proxy.resolve_intercept(payload.id, decision))
}

#[tauri::command]
fn forward_all_intercepts(state: State<'_, AppState>) {
    state.proxy.forward_all_intercepts();
}

#[tauri::command]
fn drop_all_intercepts(state: State<'_, AppState>) {
    state.proxy.drop_all_intercepts();
}

#[tauri::command]
fn list_traffic(state: State<'_, AppState>) -> Vec<HttpRecordSummary> {
    state.proxy.list_summaries()
}

#[tauri::command]
fn get_traffic_detail(state: State<'_, AppState>, id: u64) -> Option<HttpRecordDetail> {
    state.proxy.get_record_detail(id)
}

#[tauri::command]
fn clear_traffic(state: State<'_, AppState>) {
    state.proxy.clear_records();
}

#[tauri::command]
fn search_traffic(
    state: State<'_, AppState>,
    query: String,
    include_body: bool,
) -> Vec<TrafficSearchHit> {
    state.proxy.search_records(&query, include_body, None, 2000)
}

#[tauri::command]
async fn test_proxy_connectivity(proxy_url: String) -> ProxyTestResult {
    test_upstream_proxy(&proxy_url).await
}

#[tauri::command]
fn export_ca_cert(state: State<'_, AppState>, target_path: String) -> Result<String, String> {
    let p = PathBuf::from(&target_path);
    state
        .proxy
        .ca
        .export_ca_pem(&p)
        .map_err(|e| e.to_string())?;
    Ok(target_path)
}

#[tauri::command]
fn get_ca_cert_pem(state: State<'_, AppState>) -> String {
    state.proxy.ca.ca_cert_pem().to_string()
}

#[tauri::command]
async fn workbench_send(
    state: State<'_, AppState>,
    req: WorkbenchSendRequest,
) -> Result<WorkbenchResponse, String> {
    let (enabled, proxy_url) = {
        let cfg = state.proxy.config.read().unwrap();
        (cfg.upstream_enabled, cfg.upstream_proxy.clone())
    };
    Ok(run_single_send(req, enabled, &proxy_url).await)
}

#[tauri::command]
async fn workbench_start_fuzz(
    app: AppHandle,
    state: State<'_, AppState>,
    req: FuzzRunRequest,
) -> Result<usize, String> {
    let (enabled, proxy_url) = {
        let cfg = state.proxy.config.read().unwrap();
        (cfg.upstream_enabled, cfg.upstream_proxy.clone())
    };
    start_fuzz_task(req, app, Arc::clone(&state.fuzz), enabled, proxy_url)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn workbench_cancel_fuzz(state: State<'_, AppState>, task_id: String) {
    state.fuzz.cancel_task(&task_id);
}

#[allow(deprecated)]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Install rustls ring crypto provider globally once
    let _ = rustls::crypto::ring::default_provider().install_default();

    let mut cfg = load_config();
    if cfg.mcp_enabled && !is_loopback_host(&cfg.mcp_bind_host) && cfg.mcp_auth_token.trim().is_empty() {
        cfg.mcp_auth_token = generate_auth_token();
        let _ = save_config(&cfg);
    }
    let auto_mcp = cfg.mcp_enabled;
    let auto_mcp_bind_host = cfg.mcp_bind_host.clone();
    let auto_mcp_port = cfg.mcp_port;
    let ca = Arc::new(CertificateAuthority::load_or_create().expect("init Relay Root CA"));
    let proxy = Arc::new(ProxyRuntime::new(cfg, ca));
    let chrome = Arc::new(ChromeManager::new());
    let fuzz = Arc::new(FuzzManager::new());
    let mcp = Arc::new(McpServer::new(Arc::clone(&proxy)));

    let chrome_for_exit = Arc::clone(&chrome);
    let mcp_for_setup = Arc::clone(&mcp);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            proxy: Arc::clone(&proxy),
            chrome,
            fuzz,
            mcp,
        })
        .setup(move |app| {
            proxy.set_app_handle(app.handle().clone());
            if auto_mcp {
                tauri::async_runtime::spawn(async move {
                    let _ = mcp_for_setup.start(&auto_mcp_bind_host, auto_mcp_port).await;
                });
            }
            Ok(())
        })
        .on_window_event(move |_window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                chrome_for_exit.cleanup_temp_profiles();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            get_lan_ips,
            generate_mcp_token,
            save_app_config,
            update_capture_filter,
            update_intercept_rule,
            get_proxy_status,
            set_mcp_settings,
            start_proxy,
            stop_proxy,
            restart_proxy,
            launch_chrome,
            clear_chrome_session,
            set_intercept_mode,
            list_pending_intercepts,
            resolve_intercept,
            forward_all_intercepts,
            drop_all_intercepts,
            list_traffic,
            get_traffic_detail,
            clear_traffic,
            search_traffic,
            test_proxy_connectivity,
            export_ca_cert,
            get_ca_cert_pem,
            workbench_send,
            workbench_start_fuzz,
            workbench_cancel_fuzz,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Relay");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::filter::{matches_intercept_rule, should_bypass_connect_tunnel, should_capture_request};
    use crate::http_utils::{execute_http_wire_request, parse_raw_http_request, UpstreamProxy};
    use crate::models::{CaptureFilterConfig, InterceptDecision, InterceptMode, InterceptRuleConfig};
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn test_capture_filter_and_browser_noise() {
        let cfg = CaptureFilterConfig::default();
        assert!(should_bypass_connect_tunnel(&cfg, "beacons.gcp.gvt2.com"));
        assert!(!should_bypass_connect_tunnel(&cfg, "api.target.local"));
        assert!(!should_capture_request(&cfg, "api.target.local", "/static/logo.png", "GET"));
        assert!(!should_capture_request(
            &cfg,
            "www.google.com",
            "/complete/s?client=chrome-omni&q=www",
            "GET"
        ));
        assert!(should_capture_request(&cfg, "api.target.local", "/api/v1/login", "POST"));
    }

    #[test]
    fn test_conditional_intercept_matching() {
        let mut rule = InterceptRuleConfig::default();
        rule.include_hosts = vec!["*.target.local".to_string()];
        rule.include_paths = vec!["/api/".to_string()];
        assert!(matches_intercept_rule(&rule, "app.target.local", "/api/order", "POST", None));
        assert!(!matches_intercept_rule(&rule, "app.target.local", "/api/order", "OPTIONS", None));
        assert!(!matches_intercept_rule(&rule, "other.com", "/api/order", "POST", None));
    }

    #[test]
    fn test_raw_http_parse_and_auto_content_length() {
        let raw = "POST /submit HTTP/1.1\nHost: example.com\nContent-Length: 1\n\nhello=world";
        let parsed = parse_raw_http_request(raw).unwrap();
        let wire = String::from_utf8(parsed.to_wire_bytes(true, None)).unwrap();
        assert!(wire.contains("Content-Length: 11\r\n"));
        assert!(wire.ends_with("\r\n\r\nhello=world"));
    }

    #[allow(deprecated)]
    #[tokio::test]
    async fn test_live_proxy_capture_and_manual_intercept() {
        let _ = rustls::crypto::ring::default_provider().install_default();

        // 1. Spawn a mock HTTP target server echoing the X-Injected header
        let target_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_port = target_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut sock, _)) = target_listener.accept().await {
                    let mut buf = vec![0u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req_str = String::from_utf8_lossy(&buf[..n]);
                    let body = if req_str.contains("X-Relay-Edited: yes") {
                        "{\"modified\":true}"
                    } else {
                        "{\"modified\":false}"
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                }
            }
        });

        // 2. Start Relay ProxyRuntime on an unused local port
        let probe = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_port = probe.local_addr().unwrap().port();
        drop(probe);

        let mut cfg = AppConfig::default();
        cfg.listen_host = "127.0.0.1".to_string();
        cfg.listen_port = proxy_port;
        let ca = Arc::new(CertificateAuthority::load_or_create().unwrap());
        let runtime = Arc::new(ProxyRuntime::new(cfg, ca));
        runtime.start().await.unwrap();

        let upstream = UpstreamProxy::parse(&format!("http://127.0.0.1:{}", proxy_port))
            .unwrap()
            .unwrap();

        // 3. Pass-through capture test
        let req1 = parse_raw_http_request(&format!(
            "GET /api/ping HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
            target_port
        ))
        .unwrap();
        let resp1 = execute_http_wire_request(
            &req1,
            "127.0.0.1",
            target_port,
            false,
            true,
            Some(&upstream),
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(resp1.status, 200);
        assert_eq!(resp1.display_body(), "{\"modified\":false}");
        assert_eq!(runtime.record_count(), 1);

        // 4. Manual Intercept + Modify + Forward test
        runtime.set_intercept_mode(InterceptMode::Manual);
        let rt_bg = Arc::clone(&runtime);
        let resolver = tokio::spawn(async move {
            for _ in 0..50 {
                let pending = rt_bg.list_pending_intercepts();
                if let Some(item) = pending.first() {
                    let modified = item.raw_text.replace(
                        "\r\n\r\n",
                        "\r\nX-Relay-Edited: yes\r\n\r\n",
                    );
                    rt_bg.resolve_intercept(item.id, InterceptDecision::Forward(Some(modified)));
                    return;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        });

        let resp2 = execute_http_wire_request(
            &req1,
            "127.0.0.1",
            target_port,
            false,
            true,
            Some(&upstream),
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        resolver.await.unwrap();
        assert_eq!(resp2.status, 200);
        assert_eq!(resp2.display_body(), "{\"modified\":true}");
        assert_eq!(runtime.record_count(), 2);

        // 5. Dynamic Leaf Certificate generation check for HTTPS MITM
        let server_cfg = runtime.ca.server_config_for_host("api.example.com", false).unwrap();
        assert_eq!(server_cfg.alpn_protocols, vec![b"http/1.1".to_vec()]);
        let ip_cfg = runtime.ca.server_config_for_host("127.0.0.1", true).unwrap();
        assert_eq!(ip_cfg.alpn_protocols, vec![b"h2".to_vec(), b"http/1.1".to_vec()]);

        // 6. Full-text response body search check
        let hits = runtime.search_records("modified\":true", true, None, 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].matched_in, "response_body");

        runtime.stop().await;
    }

    #[allow(deprecated)]
    #[tokio::test]
    async fn test_mcp_streamable_http_tools_and_audit_log() {
        let _ = rustls::crypto::ring::default_provider().install_default();

        // Mock target server for AI relay_send_request
        let target_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_port = target_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            if let Ok((mut sock, _)) = target_listener.accept().await {
                let mut buf = vec![0u8; 4096];
                let _ = sock.read(&mut buf).await;
                let body = "{\"secret_token\":\"RELAY_OK_999\"}";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let probe = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mcp_port = probe.local_addr().unwrap().port();
        drop(probe);

        let cfg = AppConfig::default();
        let ca = Arc::new(CertificateAuthority::load_or_create().unwrap());
        let runtime = Arc::new(ProxyRuntime::new(cfg, ca));
        let mcp = Arc::new(McpServer::new(Arc::clone(&runtime)));
        mcp.start("127.0.0.1", mcp_port).await.unwrap();

        let post_mcp = |body: serde_json::Value| async move {
            let body_str = serde_json::to_string(&body).unwrap();
            let raw = format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                mcp_port,
                body_str.len(),
                body_str
            );
            let parsed = parse_raw_http_request(&raw).unwrap();
            let resp = execute_http_wire_request(
                &parsed,
                "127.0.0.1",
                mcp_port,
                false,
                true,
                None,
                Duration::from_secs(5),
            )
            .await
            .unwrap();
            assert_eq!(resp.status, 200);
            serde_json::from_str::<serde_json::Value>(&resp.display_body()).unwrap()
        };

        // 1. initialize
        let init_res = post_mcp(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-03-26" }
        }))
        .await;
        assert_eq!(init_res["result"]["serverInfo"]["name"], "relay-mcp");

        // 2. tools/list -> 6 tools
        let list_res = post_mcp(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        }))
        .await;
        assert_eq!(list_res["result"]["tools"].as_array().unwrap().len(), 6);

        // 3. relay_send_request blocked when mcp_allow_send == false
        let denied = post_mcp(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "relay_send_request",
                "arguments": {
                    "rawHttp": format!("GET /check HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", target_port),
                    "host": "127.0.0.1",
                    "port": target_port,
                    "useHttps": false
                }
            }
        }))
        .await;
        assert_eq!(denied["result"]["isError"], true);
        assert_eq!(runtime.record_count(), 0);

        // 4a. Enable mcp_allow_send -> missing purpose is rejected for traceability
        runtime.config.write().unwrap().mcp_allow_send = true;
        let missing_purpose = post_mcp(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "relay_send_request",
                "arguments": {
                    "rawHttp": format!("GET /check HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", target_port),
                    "host": "127.0.0.1",
                    "port": target_port,
                    "useHttps": false
                }
            }
        }))
        .await;
        assert_eq!(missing_purpose["result"]["isError"], true);
        assert_eq!(runtime.record_count(), 0);

        // 4b. With purpose -> AI sends request & it is logged with source="mcp" and purpose
        let sent = post_mcp(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "relay_send_request",
                "arguments": {
                    "purpose": "验证健康接口回显",
                    "rawHttp": format!("GET /check HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n", target_port),
                    "host": "127.0.0.1",
                    "port": target_port,
                    "useHttps": false
                }
            }
        }))
        .await;
        assert_eq!(sent["result"]["isError"], false);
        assert_eq!(runtime.record_count(), 1);
        let summaries = runtime.list_summaries();
        assert_eq!(summaries[0].source, "mcp");
        assert_eq!(summaries[0].purpose.as_deref(), Some("验证健康接口回显"));

        // 5. relay_search_traffic finds response body token & AI purpose from the AI-sent request!
        let search_res = post_mcp(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "relay_search_traffic",
                "arguments": { "query": "RELAY_OK_999" }
            }
        }))
        .await;
        let text = search_res["result"]["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("RELAY_OK_999"));
        assert!(text.contains("验证健康接口回显"));

        let purpose_search = post_mcp(serde_json::json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "relay_search_traffic",
                "arguments": { "query": "健康接口回显" }
            }
        }))
        .await;
        let p_text = purpose_search["result"]["content"][0]["text"].as_str().unwrap();
        assert!(p_text.contains("\"matchedIn\": \"purpose\""));

        mcp.stop().await;
    }

    #[allow(deprecated)]
    #[tokio::test]
    async fn test_mcp_lan_token_authentication_and_sse_forwarding() {
        let _ = rustls::crypto::ring::default_provider().install_default();

        let probe = TcpListener::bind("0.0.0.0:0").await.unwrap();
        let mcp_port = probe.local_addr().unwrap().port();
        drop(probe);

        let token = generate_auth_token();
        let mut cfg = AppConfig::default();
        cfg.mcp_bind_host = "0.0.0.0".to_string();
        cfg.mcp_port = mcp_port;
        cfg.mcp_auth_token = token.clone();

        let ca = Arc::new(CertificateAuthority::load_or_create().unwrap());
        let runtime = Arc::new(ProxyRuntime::new(cfg, ca));
        let mcp = Arc::new(McpServer::new(Arc::clone(&runtime)));
        let (bound_host, bound_port, auth_required) = mcp.start("0.0.0.0", mcp_port).await.unwrap();
        assert_eq!(bound_host, "0.0.0.0");
        assert_eq!(bound_port, mcp_port);
        assert!(auth_required);

        let ping_body = serde_json::to_string(&serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "ping"
        }))
        .unwrap();

        // 1. POST /mcp without token -> 401
        let raw_no_auth = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{mcp_port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ping_body}",
            ping_body.len()
        );
        let parsed = parse_raw_http_request(&raw_no_auth).unwrap();
        let resp = execute_http_wire_request(
            &parsed,
            "127.0.0.1",
            mcp_port,
            false,
            true,
            None,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(resp.status, 401);

        // 2. POST /mcp with wrong token -> 401
        let raw_bad_auth = format!(
            "POST /mcp?token=wrongtoken123 HTTP/1.1\r\nHost: 127.0.0.1:{mcp_port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ping_body}",
            ping_body.len()
        );
        let parsed = parse_raw_http_request(&raw_bad_auth).unwrap();
        let resp = execute_http_wire_request(
            &parsed,
            "127.0.0.1",
            mcp_port,
            false,
            true,
            None,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(resp.status, 401);

        // 3. POST /mcp with ?token=... -> 200
        let raw_query_auth = format!(
            "POST /mcp?token={token} HTTP/1.1\r\nHost: 127.0.0.1:{mcp_port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ping_body}",
            ping_body.len()
        );
        let parsed = parse_raw_http_request(&raw_query_auth).unwrap();
        let resp = execute_http_wire_request(
            &parsed,
            "127.0.0.1",
            mcp_port,
            false,
            true,
            None,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(resp.status, 200);

        // 4. POST /mcp with Authorization: Bearer <token> -> 200
        let raw_bearer_auth = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{mcp_port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{ping_body}",
            ping_body.len()
        );
        let parsed = parse_raw_http_request(&raw_bearer_auth).unwrap();
        let resp = execute_http_wire_request(
            &parsed,
            "127.0.0.1",
            mcp_port,
            false,
            true,
            None,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(resp.status, 200);

        // 5. GET /health without token returns minimal info without leaking bind/allowSend details
        let raw_health_unauth = format!(
            "GET /health HTTP/1.1\r\nHost: 127.0.0.1:{mcp_port}\r\nConnection: close\r\n\r\n"
        );
        let parsed = parse_raw_http_request(&raw_health_unauth).unwrap();
        let resp = execute_http_wire_request(
            &parsed,
            "127.0.0.1",
            mcp_port,
            false,
            true,
            None,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(resp.status, 200);
        let health_json: serde_json::Value = serde_json::from_str(&resp.display_body()).unwrap();
        assert_eq!(health_json["authRequired"], true);
        assert!(health_json.get("mcpAllowSend").is_none());

        // 6. GET /sse without token -> 401; with ?token= -> endpoint event includes &token=
        let raw_sse_unauth = format!(
            "GET /sse HTTP/1.1\r\nHost: 127.0.0.1:{mcp_port}\r\nConnection: close\r\n\r\n"
        );
        let parsed = parse_raw_http_request(&raw_sse_unauth).unwrap();
        let resp = execute_http_wire_request(
            &parsed,
            "127.0.0.1",
            mcp_port,
            false,
            true,
            None,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(resp.status, 401);

        let mut sse_sock = tokio::net::TcpStream::connect(("127.0.0.1", mcp_port))
            .await
            .unwrap();
        let sse_req = format!(
            "GET /sse?token={token} HTTP/1.1\r\nHost: 127.0.0.1:{mcp_port}\r\n\r\n"
        );
        sse_sock.write_all(sse_req.as_bytes()).await.unwrap();
        let mut sse_buf = vec![0u8; 2048];
        let n = tokio::time::timeout(Duration::from_secs(3), sse_sock.read(&mut sse_buf))
            .await
            .unwrap()
            .unwrap();
        let sse_chunk = String::from_utf8_lossy(&sse_buf[..n]);
        assert!(sse_chunk.contains("200 OK"));
        assert!(sse_chunk.contains("event: endpoint"));
        assert!(sse_chunk.contains(&format!("&token={token}")));

        mcp.stop().await;
    }
}
