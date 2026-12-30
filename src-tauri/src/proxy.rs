use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use base64::Engine;
use bytes::Bytes;
use chrono::Local;
use dashmap::DashMap;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode, Version};
use hyper_util::rt::{TokioExecutor, TokioIo};
use tauri::{AppHandle, Emitter};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, watch, Mutex};
use tokio_rustls::TlsAcceptor;

use crate::ca::CertificateAuthority;
use crate::filter::{
    matches_intercept_rule, should_bypass_connect_tunnel, should_capture_request,
    should_capture_response,
};
use crate::http_utils::{
    connect_tcp_stream, execute_http_wire_request, format_request_raw_display,
    parse_raw_http_request, parse_raw_http_response, ParsedHttpRequest, RawHttpResponse,
    UpstreamProxy,
};
use crate::models::{
    AppConfig, ConditionalBehavior, HttpRecordSummary, InterceptDecision, InterceptItem,
    InterceptMode, InterceptPhase, StoredHttpRecord, TrafficSearchHit,
};

pub struct PendingIntercept {
    pub item: InterceptItem,
    pub tx: oneshot::Sender<InterceptDecision>,
}

pub struct ProxyRuntime {
    pub config: RwLock<AppConfig>,
    pub intercept_mode: RwLock<InterceptMode>,
    pub ca: Arc<CertificateAuthority>,
    pub records: RwLock<VecDeque<StoredHttpRecord>>,
    pub pending_intercepts: DashMap<u64, PendingIntercept>,
    pub next_flow_id: AtomicU64,
    pub next_intercept_order: AtomicU64,
    shutdown_tx: Mutex<Option<watch::Sender<bool>>>,
    running: std::sync::atomic::AtomicBool,
    app_handle: RwLock<Option<AppHandle>>,
}

impl ProxyRuntime {
    pub fn new(config: AppConfig, ca: Arc<CertificateAuthority>) -> Self {
        Self {
            config: RwLock::new(config),
            intercept_mode: RwLock::new(InterceptMode::Pass),
            ca,
            records: RwLock::new(VecDeque::with_capacity(1024)),
            pending_intercepts: DashMap::new(),
            next_flow_id: AtomicU64::new(1),
            next_intercept_order: AtomicU64::new(1),
            shutdown_tx: Mutex::new(None),
            running: std::sync::atomic::AtomicBool::new(false),
            app_handle: RwLock::new(None),
        }
    }

    pub fn set_app_handle(&self, handle: AppHandle) {
        if let Ok(mut guard) = self.app_handle.write() {
            *guard = Some(handle);
        }
    }

    pub fn emit_event<S: serde::Serialize + Clone>(&self, event: &str, payload: S) {
        if let Ok(guard) = self.app_handle.read() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit(event, payload);
            }
        }
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn get_intercept_mode(&self) -> InterceptMode {
        *self.intercept_mode.read().unwrap()
    }

    pub fn set_intercept_mode(&self, mode: InterceptMode) {
        {
            let mut guard = self.intercept_mode.write().unwrap();
            *guard = mode;
        }
        self.emit_event("relay://intercept-mode-changed", mode);
        if mode == InterceptMode::Pass {
            self.forward_all_intercepts();
        }
    }

    pub fn list_pending_intercepts(&self) -> Vec<InterceptItem> {
        let mut items: Vec<InterceptItem> = self
            .pending_intercepts
            .iter()
            .map(|entry| entry.value().item.clone())
            .collect();
        items.sort_by_key(|i| i.order);
        items
    }

    pub fn resolve_intercept(&self, id: u64, decision: InterceptDecision) -> bool {
        if let Some((_, pending)) = self.pending_intercepts.remove(&id) {
            let _ = pending.tx.send(decision);
            self.emit_event("relay://intercept-resolved", id);
            true
        } else {
            false
        }
    }

    pub fn forward_all_intercepts(&self) {
        let keys: Vec<u64> = self.pending_intercepts.iter().map(|e| *e.key()).collect();
        for id in keys {
            self.resolve_intercept(id, InterceptDecision::Forward(None));
        }
    }

    pub fn drop_all_intercepts(&self) {
        let keys: Vec<u64> = self.pending_intercepts.iter().map(|e| *e.key()).collect();
        for id in keys {
            self.resolve_intercept(id, InterceptDecision::Drop);
        }
    }

    pub fn push_record(&self, record: StoredHttpRecord) {
        let max_history = self.config.read().unwrap().max_history.max(100);
        let summary = record.summary.clone();
        {
            let mut guard = self.records.write().unwrap();
            while guard.len() >= max_history {
                guard.pop_front();
            }
            guard.push_back(record);
        }
        self.emit_event("relay://traffic-new", summary);
    }

    pub fn clear_records(&self) {
        if let Ok(mut guard) = self.records.write() {
            guard.clear();
        }
    }

    pub fn list_summaries(&self) -> Vec<HttpRecordSummary> {
        self.records
            .read()
            .unwrap()
            .iter()
            .map(|r| r.summary.clone())
            .collect()
    }

    pub fn get_record_detail(&self, id: u64) -> Option<crate::models::HttpRecordDetail> {
        self.records
            .read()
            .unwrap()
            .iter()
            .find(|r| r.summary.id == id)
            .map(|r| r.to_detail())
    }

    pub fn record_count(&self) -> usize {
        self.records.read().unwrap().len()
    }

    pub fn get_stored_record(&self, id: u64) -> Option<StoredHttpRecord> {
        self.records
            .read()
            .unwrap()
            .iter()
            .find(|r| r.summary.id == id)
            .cloned()
    }

    pub fn host_stats(&self) -> Vec<(String, usize)> {
        let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        for rec in self.records.read().unwrap().iter() {
            *counts.entry(rec.summary.host.clone()).or_insert(0) += 1;
        }
        let mut list: Vec<(String, usize)> = counts.into_iter().collect();
        list.sort_by(|a, b| b.1.cmp(&a.1));
        list
    }

    /// Full-text case-insensitive search across URL, request raw, and decoded response raw/body.
    /// Searches newest-first and returns compact snippets.
    pub fn search_records(
        &self,
        query: &str,
        include_body: bool,
        host_filter: Option<&str>,
        limit: usize,
    ) -> Vec<TrafficSearchHit> {
        let needle = query.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return Vec::new();
        }
        let host_f = host_filter
            .map(|h| h.trim().to_ascii_lowercase())
            .filter(|h| !h.is_empty());

        let guard = self.records.read().unwrap();
        let mut hits = Vec::new();
        let cap = limit.clamp(1, 5000);

        for rec in guard.iter().rev() {
            if let Some(ref hf) = host_f {
                if !rec.summary.host.to_ascii_lowercase().contains(hf) {
                    continue;
                }
            }

            if let Some(snippet) = rec
                .summary
                .purpose
                .as_deref()
                .and_then(|p| find_snippet(p, &needle))
            {
                hits.push(TrafficSearchHit {
                    id: rec.summary.id,
                    matched_in: "purpose".to_string(),
                    snippet,
                });
            } else if let Some(snippet) = find_snippet(&rec.summary.url, &needle) {
                hits.push(TrafficSearchHit {
                    id: rec.summary.id,
                    matched_in: "url".to_string(),
                    snippet,
                });
            } else if include_body {
                if let Some(snippet) = find_snippet(&rec.response_body_text, &needle) {
                    hits.push(TrafficSearchHit {
                        id: rec.summary.id,
                        matched_in: "response_body".to_string(),
                        snippet,
                    });
                } else if let Some(snippet) = find_snippet(&rec.response_raw, &needle) {
                    hits.push(TrafficSearchHit {
                        id: rec.summary.id,
                        matched_in: "response".to_string(),
                        snippet,
                    });
                } else if let Some(snippet) = find_snippet(&rec.request_raw, &needle) {
                    hits.push(TrafficSearchHit {
                        id: rec.summary.id,
                        matched_in: "request".to_string(),
                        snippet,
                    });
                }
            }

            if hits.len() >= cap {
                break;
            }
        }

        hits
    }

    pub async fn start(self: &Arc<Self>) -> Result<()> {
        if self.is_running() {
            return Ok(());
        }

        let (host, port) = {
            let cfg = self.config.read().unwrap();
            (cfg.listen_host.clone(), cfg.listen_port)
        };

        let addr = format!("{}:{}", host, port);
        let listener = TcpListener::bind(&addr)
            .await
            .map_err(|e| anyhow!("无法监听 {} ({})", addr, e))?;

        let (tx, mut rx) = watch::channel(false);
        {
            let mut guard = self.shutdown_tx.lock().await;
            *guard = Some(tx);
        }
        self.running.store(true, Ordering::SeqCst);

        let runtime = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = rx.changed() => {
                        if *rx.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        match accepted {
                            Ok((stream, _peer)) => {
                                let _ = stream.set_nodelay(true);
                                let rt = Arc::clone(&runtime);
                                tokio::spawn(async move {
                                    let io = TokioIo::new(stream);
                                    let svc = service_fn(move |req| {
                                        let rt_inner = Arc::clone(&rt);
                                        async move { handle_outer_request(req, rt_inner).await }
                                    });
                                    let _ = hyper::server::conn::http1::Builder::new()
                                        .preserve_header_case(true)
                                        .title_case_headers(false)
                                        .serve_connection(io, svc)
                                        .with_upgrades()
                                        .await;
                                });
                            }
                            Err(_) => {
                                tokio::time::sleep(Duration::from_millis(20)).await;
                            }
                        }
                    }
                }
            }
            runtime.running.store(false, Ordering::SeqCst);
            runtime.forward_all_intercepts();
        });

        Ok(())
    }

    pub async fn stop(&self) {
        if let Some(tx) = self.shutdown_tx.lock().await.take() {
            let _ = tx.send(true);
        }
        self.running.store(false, Ordering::SeqCst);
        self.forward_all_intercepts();
    }
}

fn current_upstream(runtime: &ProxyRuntime) -> Option<UpstreamProxy> {
    let cfg = runtime.config.read().unwrap();
    if !cfg.upstream_enabled || cfg.upstream_proxy.trim().is_empty() {
        return None;
    }
    UpstreamProxy::parse(&cfg.upstream_proxy).ok().flatten()
}

fn parse_host_port(authority: &str, default_port: u16) -> (String, u16) {
    let trimmed = authority.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some((ip, after)) = rest.split_once(']') {
            let port = after
                .strip_prefix(':')
                .and_then(|p| p.parse::<u16>().ok())
                .unwrap_or(default_port);
            return (format!("[{}]", ip), port);
        }
    }
    if let Some((h, p)) = trimmed.rsplit_once(':') {
        if let Ok(port) = p.parse::<u16>() {
            return (h.to_string(), port);
        }
    }
    (trimmed.to_string(), default_port)
}

async fn handle_outer_request(
    req: Request<Incoming>,
    runtime: Arc<ProxyRuntime>,
) -> std::result::Result<Response<Full<Bytes>>, hyper::Error> {
    if req.method() == Method::CONNECT {
        return handle_connect(req, runtime).await;
    }

    // Plain HTTP proxy request
    let uri = req.uri().clone();
    let host_header = req
        .headers()
        .get(hyper::header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let authority = uri
        .authority()
        .map(|a| a.as_str())
        .unwrap_or(host_header);
    let (host, port) = parse_host_port(authority, 80);

    if host.is_empty() {
        return Ok(text_error_response(
            StatusCode::BAD_REQUEST,
            "Relay Proxy: 缺少目标 Host 头",
        ));
    }

    let resp = process_mitm_http_request(req, "http", &host, port, runtime).await;
    Ok(resp)
}

async fn handle_connect(
    req: Request<Incoming>,
    runtime: Arc<ProxyRuntime>,
) -> std::result::Result<Response<Full<Bytes>>, hyper::Error> {
    let authority = req.uri().authority().map(|a| a.to_string()).unwrap_or_default();
    if authority.is_empty() {
        return Ok(text_error_response(
            StatusCode::BAD_REQUEST,
            "Invalid CONNECT authority",
        ));
    }
    let (host, port) = parse_host_port(&authority, 443);

    let (bypass_mitm, http2_enabled) = {
        let cfg = runtime.config.read().unwrap();
        (
            should_bypass_connect_tunnel(&cfg.capture_filter, &host),
            cfg.http2_enabled,
        )
    };

    tokio::spawn(async move {
        let upgraded = match hyper::upgrade::on(req).await {
            Ok(u) => u,
            Err(_) => return,
        };
        let mut client_io = TokioIo::new(upgraded);

        if bypass_mitm {
            let upstream = current_upstream(&runtime);
            if let Ok((mut server_io, _)) = connect_tcp_stream(
                &host,
                port,
                upstream.as_ref(),
                true,
                Duration::from_secs(15),
            )
            .await
            {
                let _ = tokio::io::copy_bidirectional(&mut client_io, &mut server_io).await;
            }
            return;
        }

        let server_cfg = match runtime.ca.server_config_for_host(&host, http2_enabled) {
            Ok(c) => c,
            Err(_) => return,
        };
        let acceptor = TlsAcceptor::from(server_cfg);
        let tls_stream = match acceptor.accept(client_io).await {
            Ok(s) => s,
            Err(_) => return,
        };

        let tls_io = TokioIo::new(tls_stream);
        let host_arc = Arc::new(host);
        let svc = service_fn(move |inner_req| {
            let rt = Arc::clone(&runtime);
            let h = Arc::clone(&host_arc);
            async move {
                let resp = process_mitm_http_request(inner_req, "https", &h, port, rt).await;
                Ok::<_, hyper::Error>(resp)
            }
        });

        if http2_enabled {
            let _ = hyper_util::server::conn::auto::Builder::new(TokioExecutor::new())
                .serve_connection(tls_io, svc)
                .await;
        } else {
            let _ = hyper::server::conn::http1::Builder::new()
                .preserve_header_case(true)
                .title_case_headers(false)
                .serve_connection(tls_io, svc)
                .await;
        }
    });

    Ok(Response::builder()
        .status(StatusCode::OK)
        .body(Full::new(Bytes::new()))
        .unwrap())
}

async fn process_mitm_http_request(
    req: Request<Incoming>,
    scheme: &str,
    default_host: &str,
    default_port: u16,
    runtime: Arc<ProxyRuntime>,
) -> Response<Full<Bytes>> {
    let method = req.method().as_str().to_string();
    let version_str = match req.version() {
        Version::HTTP_10 => "HTTP/1.0",
        Version::HTTP_2 => "HTTP/1.1", // Normalize display & upstream wire to HTTP/1.1
        _ => "HTTP/1.1",
    }
    .to_string();

    let path = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());

    let mut headers: Vec<(String, String)> = Vec::new();
    let mut has_host_header = false;
    for (k, v) in req.headers().iter() {
        let name = k.as_str().to_string();
        if name.eq_ignore_ascii_case("host") {
            has_host_header = true;
        }
        if name.eq_ignore_ascii_case("proxy-connection") {
            continue;
        }
        let val = String::from_utf8_lossy(v.as_bytes()).into_owned();
        headers.push((name, val));
    }

    let (host, port) = (default_host.to_string(), default_port);
    if !has_host_header {
        let host_val = if (scheme == "https" && port == 443) || (scheme == "http" && port == 80) {
            host.clone()
        } else {
            format!("{}:{}", host, port)
        };
        headers.insert(0, ("Host".to_string(), host_val));
    }

    let req_body_bytes = match req.into_body().collect().await {
        Ok(collected) => collected.to_bytes().to_vec(),
        Err(e) => {
            return text_error_response(
                StatusCode::BAD_REQUEST,
                &format!("读取请求体失败: {}", e),
            );
        }
    };

    let mut parsed_req = ParsedHttpRequest {
        method: method.clone(),
        path: path.clone(),
        version: version_str,
        headers,
        body: req_body_bytes,
    };

    let capture_cfg = runtime.config.read().unwrap().capture_filter.clone();
    let should_capture = should_capture_request(&capture_cfg, &host, &path, &method);

    // Stage 1: Filtered out -> forward straight without intercepting or recording
    if !should_capture {
        let upstream = current_upstream(&runtime);
        return match execute_http_wire_request(
            &parsed_req,
            &host,
            port,
            scheme == "https",
            true,
            upstream.as_ref(),
            Duration::from_secs(30),
        )
        .await
        {
            Ok(resp) => raw_response_to_hyper(&resp),
            Err(e) => text_error_response(StatusCode::BAD_GATEWAY, &e.to_string()),
        };
    }

    let flow_id = runtime.next_flow_id.fetch_add(1, Ordering::Relaxed);
    let url = build_display_url(scheme, &host, port, &parsed_req.path);
    let (mut req_raw_text, mut req_raw_bytes) = format_request_raw_display(
        &parsed_req.method,
        &parsed_req.path,
        &parsed_req.version,
        &parsed_req.headers,
        &parsed_req.body,
    );

    // Stage 2: Request Interception check
    let mut intercepted = false;
    let mut want_intercept_response = false;

    let mode = runtime.get_intercept_mode();
    let should_intercept_req = match mode {
        InterceptMode::Pass => false,
        InterceptMode::Manual => true,
        InterceptMode::Conditional => {
            let rule = runtime.config.read().unwrap().intercept_rule.clone();
            let matched = matches_intercept_rule(&rule, &host, &parsed_req.path, &parsed_req.method, None);
            if matched && rule.behavior == ConditionalBehavior::SwitchToManual {
                runtime.set_intercept_mode(InterceptMode::Manual);
            }
            matched
        }
    };

    if should_intercept_req {
        intercepted = true;
        let order = runtime.next_intercept_order.fetch_add(1, Ordering::Relaxed);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&req_raw_bytes);
        let item = InterceptItem {
            id: flow_id,
            order,
            phase: InterceptPhase::Request,
            method: parsed_req.method.clone(),
            scheme: scheme.to_string(),
            host: host.clone(),
            port,
            url: url.clone(),
            raw_text: req_raw_text.clone(),
            raw_b64: b64,
        };

        let (tx, rx) = oneshot::channel();
        runtime
            .pending_intercepts
            .insert(flow_id, PendingIntercept { item: item.clone(), tx });
        runtime.emit_event("relay://intercept-added", item);

        let decision = rx.await.unwrap_or(InterceptDecision::Forward(None));
        match decision {
            InterceptDecision::Drop => {
                return text_error_response(
                    StatusCode::BAD_GATEWAY,
                    "Relay: 该请求已被手动丢弃 (Dropped)",
                );
            }
            InterceptDecision::Forward(modified) => {
                if let Some(new_raw) = modified {
                    if let Ok(new_parsed) = parse_raw_http_request(&new_raw) {
                        parsed_req = new_parsed;
                        let (txt, raw_b) = format_request_raw_display(
                            &parsed_req.method,
                            &parsed_req.path,
                            &parsed_req.version,
                            &parsed_req.headers,
                            &parsed_req.body,
                        );
                        req_raw_text = txt;
                        req_raw_bytes = raw_b;
                    }
                }
            }
            InterceptDecision::InterceptResponse(modified) => {
                want_intercept_response = true;
                if let Some(new_raw) = modified {
                    if let Ok(new_parsed) = parse_raw_http_request(&new_raw) {
                        parsed_req = new_parsed;
                        let (txt, raw_b) = format_request_raw_display(
                            &parsed_req.method,
                            &parsed_req.path,
                            &parsed_req.version,
                            &parsed_req.headers,
                            &parsed_req.body,
                        );
                        req_raw_text = txt;
                        req_raw_bytes = raw_b;
                    }
                }
            }
        }
    }

    // Forward to target
    let start = Instant::now();
    let upstream = current_upstream(&runtime);
    let forward_res = execute_http_wire_request(
        &parsed_req,
        &host,
        port,
        scheme == "https",
        true,
        upstream.as_ref(),
        Duration::from_secs(30),
    )
    .await;
    let duration_ms = start.elapsed().as_millis() as u64;
    let timestamp = Local::now().format("%H:%M:%S%.3f").to_string();
    let final_url = build_display_url(scheme, &host, port, &parsed_req.path);

    let mut raw_resp = match forward_res {
        Ok(r) => r,
        Err(e) => {
            let err_msg = e.to_string();
            let summary = HttpRecordSummary {
                id: flow_id,
                timestamp,
                method: parsed_req.method.clone(),
                scheme: scheme.to_string(),
                host,
                port,
                path: parsed_req.path.clone(),
                url: final_url,
                status: None,
                content_type: String::new(),
                req_size: req_raw_bytes.len(),
                res_size: 0,
                duration_ms,
                intercepted,
                source: "proxy".to_string(),
                purpose: None,
                error: Some(err_msg.clone()),
            };
            runtime.push_record(StoredHttpRecord {
                summary,
                request_raw: req_raw_text,
                request_bytes: req_raw_bytes,
                response_raw: String::new(),
                response_bytes: Vec::new(),
                response_body_text: String::new(),
            });
            return text_error_response(StatusCode::BAD_GATEWAY, &err_msg);
        }
    };

    let content_type = raw_resp.header_value("content-type");

    // Stage 1b: Post-response Content-Type capture filter (only skip if NOT manually intercepted)
    if !intercepted && !should_capture_response(&capture_cfg, &content_type) {
        return raw_response_to_hyper(&raw_resp);
    }

    // Stage 2b: Response Interception (when user clicked "劫持响应")
    if want_intercept_response {
        let editable_resp = raw_resp.format_editable_decoded_raw();
        let order = runtime.next_intercept_order.fetch_add(1, Ordering::Relaxed);
        let b64 = base64::engine::general_purpose::STANDARD.encode(editable_resp.as_bytes());
        let item = InterceptItem {
            id: flow_id,
            order,
            phase: InterceptPhase::Response,
            method: parsed_req.method.clone(),
            scheme: scheme.to_string(),
            host: host.clone(),
            port,
            url: final_url.clone(),
            raw_text: editable_resp,
            raw_b64: b64,
        };

        let (tx, rx) = oneshot::channel();
        runtime
            .pending_intercepts
            .insert(flow_id, PendingIntercept { item: item.clone(), tx });
        runtime.emit_event("relay://intercept-added", item);

        let decision = rx.await.unwrap_or(InterceptDecision::Forward(None));
        match decision {
            InterceptDecision::Drop => {
                return text_error_response(
                    StatusCode::BAD_GATEWAY,
                    "Relay: 该响应已被手动丢弃 (Dropped)",
                );
            }
            InterceptDecision::Forward(modified)
            | InterceptDecision::InterceptResponse(modified) => {
                if let Some(new_raw) = modified {
                    if let Ok(new_resp) = parse_raw_http_response(&new_raw) {
                        raw_resp = new_resp;
                    }
                }
            }
        }
    }

    let final_ct = raw_resp.header_value("content-type");
    let resp_display_body = raw_resp.display_body();
    let resp_display_raw = raw_resp.format_display_raw();
    let res_size = raw_resp.raw_body.len();
    let status = raw_resp.status;
    let hyper_resp = raw_response_to_hyper(&raw_resp);

    let summary = HttpRecordSummary {
        id: flow_id,
        timestamp,
        method: parsed_req.method.clone(),
        scheme: scheme.to_string(),
        host,
        port,
        path: parsed_req.path.clone(),
        url: final_url,
        status: Some(status),
        content_type: final_ct,
        req_size: req_raw_bytes.len(),
        res_size,
        duration_ms,
        intercepted,
        source: "proxy".to_string(),
        purpose: None,
        error: None,
    };

    runtime.push_record(StoredHttpRecord {
        summary,
        request_raw: req_raw_text,
        request_bytes: req_raw_bytes,
        response_raw: resp_display_raw,
        response_bytes: raw_resp.raw_wire_bytes,
        response_body_text: resp_display_body,
    });

    hyper_resp
}

fn build_display_url(scheme: &str, host: &str, port: u16, path: &str) -> String {
    let default_port = if scheme == "https" { 443 } else { 80 };
    if port == default_port {
        format!("{}://{}{}", scheme, host, path)
    } else {
        format!("{}://{}:{}{}", scheme, host, port, path)
    }
}

fn raw_response_to_hyper(raw: &RawHttpResponse) -> Response<Full<Bytes>> {
    let status = StatusCode::from_u16(raw.status).unwrap_or(StatusCode::OK);
    let mut builder = Response::builder().status(status);
    for (k, v) in &raw.headers {
        let lower = k.to_ascii_lowercase();
        // Strip hop-by-hop & transfer-encoding since body is already unchunked contiguous Bytes
        if matches!(
            lower.as_str(),
            "transfer-encoding" | "connection" | "keep-alive" | "proxy-connection"
        ) {
            continue;
        }
        if lower == "content-length" {
            continue;
        }
        builder = builder.header(k.as_str(), v.as_str());
    }
    if status != StatusCode::NO_CONTENT
        && status != StatusCode::NOT_MODIFIED
        && !status.is_informational()
    {
        builder = builder.header("content-length", raw.raw_body.len().to_string());
    }
    builder
        .body(Full::new(Bytes::from(raw.raw_body.clone())))
        .unwrap_or_else(|_| text_error_response(StatusCode::INTERNAL_SERVER_ERROR, "响应封装失败"))
}

fn text_error_response(status: StatusCode, msg: &str) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header("content-type", "text/plain; charset=utf-8")
        .body(Full::new(Bytes::from(msg.to_string())))
        .unwrap()
}

fn find_snippet(haystack: &str, needle_lower: &str) -> Option<String> {
    if haystack.is_empty() || needle_lower.is_empty() {
        return None;
    }
    let hay_lower = haystack.to_ascii_lowercase();
    let byte_pos = hay_lower.find(needle_lower)?;
    // Map byte_pos safely onto UTF-8 char boundaries in original string
    let start_approx = byte_pos.saturating_sub(60);
    let end_approx = (byte_pos + needle_lower.len() + 100).min(haystack.len());
    let mut start = start_approx.min(haystack.len());
    while start > 0 && !haystack.is_char_boundary(start) {
        start -= 1;
    }
    let mut end = end_approx.min(haystack.len());
    while end < haystack.len() && !haystack.is_char_boundary(end) {
        end += 1;
    }
    let raw_slice = haystack[start..end].replace('\r', "").replace('\n', " ");
    let prefix = if start > 0 { "..." } else { "" };
    let suffix = if end < haystack.len() { "..." } else { "" };
    Some(format!("{}{}{}", prefix, raw_slice, suffix))
}
