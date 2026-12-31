use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::task::{Context, Poll};
use std::time::Duration;

use anyhow::{anyhow, Result};
use base64::Engine;
use bytes::Bytes;
use chrono::Local;
use dashmap::DashMap;
use http_body_util::{BodyExt, Full};
use hyper::body::{Body, Frame, Incoming};
use hyper::service::service_fn;
use hyper::{HeaderMap, Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch, Mutex};

use crate::config::{is_loopback_host, parse_bind_ip, DEFAULT_MCP_BIND_HOST};
use crate::http_utils::{parse_raw_http_request, send_workbench_http, UpstreamProxy};
use crate::models::{HttpRecordSummary, StoredHttpRecord, WorkbenchPushPayload};
use crate::proxy::ProxyRuntime;

enum McpBody {
    Full(Full<Bytes>),
    Stream(mpsc::UnboundedReceiver<Bytes>),
}

impl Body for McpBody {
    type Data = Bytes;
    type Error = std::convert::Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<std::result::Result<Frame<Self::Data>, Self::Error>>> {
        match &mut *self {
            McpBody::Full(f) => Pin::new(f).poll_frame(cx),
            McpBody::Stream(rx) => match Pin::new(rx).poll_recv(cx) {
                Poll::Ready(Some(chunk)) => Poll::Ready(Some(Ok(Frame::data(chunk)))),
                Poll::Ready(None) => Poll::Ready(None),
                Poll::Pending => Poll::Pending,
            },
        }
    }
}

pub struct McpServer {
    proxy: Arc<ProxyRuntime>,
    running: AtomicBool,
    active_bind: RwLock<(String, u16, bool)>,
    shutdown_tx: Mutex<Option<watch::Sender<bool>>>,
    sse_sessions: Arc<DashMap<String, mpsc::UnboundedSender<Bytes>>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum AuthSource {
    NotRequired,
    Query(String),
    BearerHeader,
}

impl McpServer {
    pub fn new(proxy: Arc<ProxyRuntime>) -> Self {
        Self {
            proxy,
            running: AtomicBool::new(false),
            active_bind: RwLock::new((DEFAULT_MCP_BIND_HOST.to_string(), 18083, false)),
            shutdown_tx: Mutex::new(None),
            sse_sessions: Arc::new(DashMap::new()),
        }
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn active_bind_host(&self) -> String {
        self.active_bind.read().unwrap().0.clone()
    }

    pub fn active_port(&self) -> u16 {
        self.active_bind.read().unwrap().1
    }

    pub fn active_auth_required(&self) -> bool {
        self.active_bind.read().unwrap().2
    }

    /// Start MCP server on configured `bind_host:port` (Streamable HTTP + Legacy SSE).
    /// Non-loopback bind hosts automatically enforce Token authentication (`?token=` or `Authorization: Bearer`).
    pub async fn start(
        self: &Arc<Self>,
        bind_host: &str,
        port: u16,
    ) -> Result<(String, u16, bool)> {
        let bind_ip = parse_bind_ip(bind_host).map_err(|e| anyhow!(e))?;
        let normalized_host = bind_ip.to_string();
        let auth_required = !bind_ip.is_loopback();

        if self.is_running() {
            let current = self.active_bind.read().unwrap().clone();
            if current.0 == normalized_host && current.1 == port && current.2 == auth_required {
                return Ok(current);
            }
            self.stop().await;
            tokio::time::sleep(Duration::from_millis(60)).await;
        }

        let addr = SocketAddr::new(bind_ip, port);
        let listener = TcpListener::bind(addr).await.map_err(|e| {
            anyhow!(
                "无法启动 MCP 服务监听 {}:{}（端口可能被占用或该地址不可用）: {}",
                normalized_host,
                port,
                e
            )
        })?;

        let (tx, mut rx) = watch::channel(false);
        {
            let mut guard = self.shutdown_tx.lock().await;
            *guard = Some(tx);
        }
        *self.active_bind.write().unwrap() = (normalized_host.clone(), port, auth_required);
        self.running.store(true, Ordering::SeqCst);

        let server = Arc::clone(self);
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
                                let srv = Arc::clone(&server);
                                tokio::spawn(async move {
                                    let io = TokioIo::new(stream);
                                    let svc = service_fn(move |req| {
                                        let s = Arc::clone(&srv);
                                        async move { handle_mcp_http(req, s).await }
                                    });
                                    let _ = hyper::server::conn::http1::Builder::new()
                                        .serve_connection(io, svc)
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
            server.sse_sessions.clear();
            server.running.store(false, Ordering::SeqCst);
        });

        Ok((normalized_host, port, auth_required))
    }

    pub async fn stop(&self) {
        if let Some(tx) = self.shutdown_tx.lock().await.take() {
            let _ = tx.send(true);
        }
        self.sse_sessions.clear();
        self.running.store(false, Ordering::SeqCst);
    }
}

fn with_cors(builder: hyper::http::response::Builder) -> hyper::http::response::Builder {
    builder
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        .header(
            "Access-Control-Allow-Headers",
            "Content-Type, Accept, Authorization, Mcp-Session-Id, Last-Event-ID",
        )
        .header("Access-Control-Expose-Headers", "Mcp-Session-Id")
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_bearer_token(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get("authorization")?.to_str().ok()?.trim();
    if raw.len() > 7 && raw[..7].eq_ignore_ascii_case("bearer ") {
        let tok = raw[7..].trim();
        if !tok.is_empty() {
            return Some(tok);
        }
    }
    None
}

fn verify_request_auth(
    server: &McpServer,
    headers: &HeaderMap,
    query_token: Option<&str>,
) -> std::result::Result<AuthSource, Response<McpBody>> {
    if !server.active_auth_required() {
        return Ok(AuthSource::NotRequired);
    }

    let expected = server
        .proxy
        .config
        .read()
        .unwrap()
        .mcp_auth_token
        .trim()
        .to_string();

    if !expected.is_empty() {
        if let Some(qtok) = query_token.map(str::trim).filter(|s| !s.is_empty()) {
            if constant_time_eq(qtok.as_bytes(), expected.as_bytes()) {
                return Ok(AuthSource::Query(qtok.to_string()));
            }
        }
        if let Some(htok) = extract_bearer_token(headers) {
            if constant_time_eq(htok.as_bytes(), expected.as_bytes()) {
                return Ok(AuthSource::BearerHeader);
            }
        }
    }

    Err(json_response(
        StatusCode::UNAUTHORIZED,
        &json!({
            "error": "未授权：局域网监听模式下请在 URL 附加 ?token=<token> 或在请求头携带 Authorization: Bearer <token>"
        }),
        None,
    ))
}

fn json_response(status: StatusCode, body: &Value, session_id: Option<&str>) -> Response<McpBody> {
    let bytes = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let mut b = with_cors(Response::builder())
        .status(status)
        .header("Content-Type", "application/json; charset=utf-8");
    if let Some(sid) = session_id {
        b = b.header("Mcp-Session-Id", sid);
    }
    b.body(McpBody::Full(Full::new(Bytes::from(bytes)))).unwrap()
}

fn empty_response(status: StatusCode) -> Response<McpBody> {
    with_cors(Response::builder())
        .status(status)
        .body(McpBody::Full(Full::new(Bytes::new())))
        .unwrap()
}

fn parse_query_param(query: Option<&str>, key: &str) -> Option<String> {
    let q = query?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v.to_string());
            }
        }
    }
    None
}

async fn handle_mcp_http(
    req: Request<Incoming>,
    server: Arc<McpServer>,
) -> std::result::Result<Response<McpBody>, std::convert::Infallible> {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let query = req.uri().query().map(String::from);

    if method == Method::OPTIONS {
        return Ok(empty_response(StatusCode::NO_CONTENT));
    }

    let query_token = parse_query_param(query.as_deref(), "token");

    // Health check (minimal response when LAN auth is required and caller is unauthenticated)
    if method == Method::GET && path == "/health" {
        let auth_required = server.active_auth_required();
        let authorized =
            verify_request_auth(&server, req.headers(), query_token.as_deref()).is_ok();
        if auth_required && !authorized {
            return Ok(json_response(
                StatusCode::OK,
                &json!({
                    "ok": true,
                    "server": "relay-mcp",
                    "authRequired": true
                }),
                None,
            ));
        }
        let allow_send = server.proxy.config.read().unwrap().mcp_allow_send;
        return Ok(json_response(
            StatusCode::OK,
            &json!({
                "ok": true,
                "server": "relay-mcp",
                "version": env!("CARGO_PKG_VERSION"),
                "mcpBindHost": server.active_bind_host(),
                "mcpPort": server.active_port(),
                "authRequired": auth_required,
                "mcpAllowSend": allow_send
            }),
            None,
        ));
    }

    // Legacy SSE endpoint: GET /sse
    if method == Method::GET && path == "/sse" {
        let auth_src = match verify_request_auth(&server, req.headers(), query_token.as_deref()) {
            Ok(src) => src,
            Err(resp) => return Ok(resp),
        };
        let session_id = uuid::Uuid::new_v4().simple().to_string();
        let (tx, rx) = mpsc::unbounded_channel::<Bytes>();
        let endpoint_uri = match auth_src {
            AuthSource::Query(tok) => format!("/messages?sessionId={}&token={}", session_id, tok),
            _ => format!("/messages?sessionId={}", session_id),
        };
        let endpoint_evt = format!("event: endpoint\ndata: {}\n\n", endpoint_uri);
        let _ = tx.send(Bytes::from(endpoint_evt));
        server.sse_sessions.insert(session_id.clone(), tx.clone());

        // Spawn heartbeat to keep SSE alive & clean up when client disconnects
        let sessions = Arc::clone(&server.sse_sessions);
        let sid_bg = session_id.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(20));
            interval.tick().await;
            loop {
                interval.tick().await;
                if tx.send(Bytes::from_static(b": ping\n\n")).is_err() {
                    sessions.remove(&sid_bg);
                    break;
                }
            }
        });

        let resp = with_cors(Response::builder())
            .status(StatusCode::OK)
            .header("Content-Type", "text/event-stream")
            .header("Cache-Control", "no-cache")
            .header("Connection", "keep-alive")
            .body(McpBody::Stream(rx))
            .unwrap();
        return Ok(resp);
    }

    // Streamable HTTP notification stream: GET /mcp
    if method == Method::GET && path == "/mcp" {
        if let Err(resp) = verify_request_auth(&server, req.headers(), query_token.as_deref()) {
            return Ok(resp);
        }
        let (tx, rx) = mpsc::unbounded_channel::<Bytes>();
        let _ = tx.send(Bytes::from_static(b": connected\n\n"));
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(20));
            interval.tick().await;
            loop {
                interval.tick().await;
                if tx.send(Bytes::from_static(b": ping\n\n")).is_err() {
                    break;
                }
            }
        });
        let resp = with_cors(Response::builder())
            .status(StatusCode::OK)
            .header("Content-Type", "text/event-stream")
            .header("Cache-Control", "no-cache")
            .header("Connection", "keep-alive")
            .body(McpBody::Stream(rx))
            .unwrap();
        return Ok(resp);
    }

    // Streamable HTTP session close: DELETE /mcp
    if method == Method::DELETE && path == "/mcp" {
        if let Err(resp) = verify_request_auth(&server, req.headers(), query_token.as_deref()) {
            return Ok(resp);
        }
        return Ok(empty_response(StatusCode::OK));
    }

    // Legacy SSE message post: POST /messages?sessionId=...
    if method == Method::POST && path == "/messages" {
        if let Err(resp) = verify_request_auth(&server, req.headers(), query_token.as_deref()) {
            return Ok(resp);
        }
        let session_id = parse_query_param(query.as_deref(), "sessionId");
        let body_bytes = match req.into_body().collect().await {
            Ok(c) => c.to_bytes(),
            Err(_) => return Ok(empty_response(StatusCode::BAD_REQUEST)),
        };
        let payload: Value = match serde_json::from_slice(&body_bytes) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32700, "message": format!("Parse error: {}", e) }
                });
                return Ok(json_response(StatusCode::BAD_REQUEST, &err, None));
            }
        };

        let response_opt = dispatch_jsonrpc(&payload, &server.proxy).await;
        if let Some(sid) = session_id {
            if let Some(resp_val) = response_opt {
                if let Some(tx) = server.sse_sessions.get(&sid) {
                    if let Ok(line) = serde_json::to_string(&resp_val) {
                        let sse_msg = format!("event: message\ndata: {}\n\n", line);
                        let _ = tx.send(Bytes::from(sse_msg));
                    }
                }
            }
            return Ok(empty_response(StatusCode::ACCEPTED));
        }

        return match response_opt {
            Some(v) => Ok(json_response(StatusCode::OK, &v, None)),
            None => Ok(empty_response(StatusCode::ACCEPTED)),
        };
    }

    // Streamable HTTP primary endpoint: POST /mcp
    if method == Method::POST && (path == "/mcp" || path == "/") {
        if let Err(resp) = verify_request_auth(&server, req.headers(), query_token.as_deref()) {
            return Ok(resp);
        }
        let incoming_sid = req
            .headers()
            .get("mcp-session-id")
            .and_then(|v| v.to_str().ok())
            .map(String::from);
        let body_bytes = match req.into_body().collect().await {
            Ok(c) => c.to_bytes(),
            Err(_) => return Ok(empty_response(StatusCode::BAD_REQUEST)),
        };
        let payload: Value = match serde_json::from_slice(&body_bytes) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32700, "message": format!("Parse error: {}", e) }
                });
                return Ok(json_response(StatusCode::BAD_REQUEST, &err, None));
            }
        };

        // Support JSON-RPC batch arrays as well as single objects
        if let Some(arr) = payload.as_array() {
            let mut results = Vec::new();
            for item in arr {
                if let Some(res) = dispatch_jsonrpc(item, &server.proxy).await {
                    results.push(res);
                }
            }
            if results.is_empty() {
                return Ok(empty_response(StatusCode::ACCEPTED));
            }
            return Ok(json_response(
                StatusCode::OK,
                &Value::Array(results),
                incoming_sid.as_deref(),
            ));
        }

        let is_init = payload
            .get("method")
            .and_then(Value::as_str)
            .map(|m| m == "initialize")
            .unwrap_or(false);
        let sid = if is_init {
            Some(uuid::Uuid::new_v4().simple().to_string())
        } else {
            incoming_sid
        };

        return match dispatch_jsonrpc(&payload, &server.proxy).await {
            Some(v) => Ok(json_response(StatusCode::OK, &v, sid.as_deref())),
            None => Ok(empty_response(StatusCode::ACCEPTED)),
        };
    }

    Ok(empty_response(StatusCode::NOT_FOUND))
}

async fn dispatch_jsonrpc(req: &Value, proxy: &Arc<ProxyRuntime>) -> Option<Value> {
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifications (no id) require no JSON-RPC response
    if id.is_none() || method.starts_with("notifications/") {
        return None;
    }
    let req_id = id.unwrap();

    match method {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("2025-03-26");
            let negotiated = match requested {
                "2024-11-05" | "2025-03-26" | "2025-06-18" => requested,
                _ => "2025-03-26",
            };
            Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": negotiated,
                    "capabilities": {
                        "tools": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "relay-mcp",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": "Relay HTTP/HTTPS debugging proxy MCP server. Use relay_status and relay_list_traffic/relay_search_traffic to inspect live in-memory captured traffic, relay_get_packet to inspect full headers/bodies, relay_push_to_workbench to hand off a request to the human operator, and relay_send_request (when enabled in settings) to send replay requests recorded visibly in Relay history. Always provide a concise purpose when calling relay_send_request so the operator can audit why each request was sent."
                }
            }))
        }
        "ping" => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {}
        })),
        "tools/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": { "tools": tool_definitions() }
        })),
        "tools/call" => {
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let (text, is_error) = execute_tool(tool_name, &args, proxy).await;
            Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{ "type": "text", "text": text }],
                    "isError": is_error
                }
            }))
        }
        _ => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {}", method)
            }
        })),
    }
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "relay_status",
            "description": "获取 Relay 代理当前运行状态、监听地址、拦截模式、总抓包数、各 Host 数量统计以及是否允许 AI 主动发包。",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "relay_list_traffic",
            "description": "按条件筛选并列出内存中最新的抓包记录摘要（默认最新在前）。支持按 host、path、method、status、source(proxy/mcp) 筛选。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "host": { "type": "string", "description": "按域名包含匹配，例如 api.example.com" },
                    "path": { "type": "string", "description": "按 URL 路径包含匹配，例如 /api/user" },
                    "method": { "type": "string", "description": "HTTP 方法，例如 GET / POST" },
                    "status": { "type": "integer", "description": "精确匹配响应状态码，例如 200" },
                    "source": { "type": "string", "enum": ["all", "proxy", "mcp"], "description": "来源筛选：all / proxy(浏览器) / mcp(AI发送)" },
                    "limit": { "type": "integer", "description": "返回条数上限，默认 30，最大 200" }
                }
            }
        },
        {
            "name": "relay_search_traffic",
            "description": "在 Relay 内存中的所有抓包记录里全文搜索关键字（覆盖 URL、请求头/请求体、解压解码后的响应头/响应正文），返回命中 ID 与上下文片段。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "要搜索的关键字（不区分大小写）" },
                    "host": { "type": "string", "description": "可选：限定在某个 Host 内搜索" },
                    "limit": { "type": "integer", "description": "最大返回命中条数，默认 30" }
                },
                "required": ["query"]
            }
        },
        {
            "name": "relay_get_packet",
            "description": "读取指定流量 ID 的完整原始 HTTP 请求与解码后的响应报文（支持正文截断上限以节省上下文）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "integer", "description": "流量记录 ID（来自 relay_list_traffic 或 relay_search_traffic）" },
                    "maxBodyChars": { "type": "integer", "description": "请求/响应截断最大字符数，默认 16000" }
                },
                "required": ["id"]
            }
        },
        {
            "name": "relay_push_to_workbench",
            "description": "将构造好的待测试 HTTP 请求直接推送到桌面端 Relay 的「重放 / Fuzz」新标签页，供安全人员审阅后手动发送。支持直接传 rawHttp，或基于 baseRecordId 自动复用原包的 Cookie/Header 再做局部替换。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "新标签页标题，例如 AI-复测越权" },
                    "rawHttp": { "type": "string", "description": "完整原始 HTTP 请求（若提供 baseRecordId 可省略）" },
                    "baseRecordId": { "type": "integer", "description": "可选：基于某条已抓包的 ID 自动继承其全部 Header/Cookie 和目标主机" },
                    "replacePath": { "type": "string", "description": "配合 baseRecordId：替换请求行路径" },
                    "replaceMethod": { "type": "string", "description": "配合 baseRecordId：替换 HTTP 方法" },
                    "replaceBody": { "type": "string", "description": "配合 baseRecordId：替换整个请求体" },
                    "setHeaders": { "type": "object", "description": "配合 baseRecordId：新增或覆盖的 Header 键值对" },
                    "host": { "type": "string", "description": "目标主机（提供 baseRecordId 时自动继承）" },
                    "port": { "type": "integer", "description": "目标端口（默认 HTTPS 443 / HTTP 80）" },
                    "useHttps": { "type": "boolean", "description": "是否使用 HTTPS" },
                    "note": { "type": "string", "description": "建议填写：简短说明推送此包的目的或验证思路，会持续展示在该工作台标签页顶部供操作者审阅" }
                }
            }
        },
        {
            "name": "relay_send_request",
            "description": "通过 Relay 引擎直接发起一次 HTTP/HTTPS 重放请求，并将完整请求与响应自动记录到 Relay 历史流量中（标为 AI 来源并展示发包目的，供用户实时溯源审阅）。需在 Relay 设置中开启「允许 AI 主动发包」。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "purpose": { "type": "string", "description": "必填：用一句简短中文说明本次发包的目的（如「复测越权-替换用户ID」「验证未授权访问」），会直接显示在桌面端历史流量列表中供操作者溯源" },
                    "rawHttp": { "type": "string", "description": "完整原始 HTTP 请求（若提供 baseRecordId 可省略）" },
                    "baseRecordId": { "type": "integer", "description": "可选：基于某条已抓包的 ID 自动复用其全部 Header/Cookie 和目标地址" },
                    "replacePath": { "type": "string", "description": "配合 baseRecordId：替换请求路径" },
                    "replaceMethod": { "type": "string", "description": "配合 baseRecordId：替换 HTTP 方法" },
                    "replaceBody": { "type": "string", "description": "配合 baseRecordId：替换请求体" },
                    "setHeaders": { "type": "object", "description": "配合 baseRecordId：覆盖或新增 Header 键值对" },
                    "host": { "type": "string", "description": "目标主机（提供 baseRecordId 时可省略）" },
                    "port": { "type": "integer", "description": "目标端口" },
                    "useHttps": { "type": "boolean", "description": "是否使用 HTTPS" },
                    "followRedirects": { "type": "boolean", "description": "是否跟随 301/302 重定向，默认 false" },
                    "timeoutMs": { "type": "integer", "description": "超时毫秒数，默认 15000" },
                    "maxBodyChars": { "type": "integer", "description": "返回给 AI 的响应最大字符数，默认 12000" }
                },
                "required": ["purpose"]
            }
        }
    ])
}

fn truncate_str(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let truncated: String = s.chars().take(max_chars).collect();
    format!("{}\n... [已截断，总长度 {} 字符]", truncated, s.chars().count())
}

fn clean_purpose_text(s: &str) -> String {
    let normalized = s
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if normalized.chars().count() <= 200 {
        normalized
    } else {
        let head: String = normalized.chars().take(199).collect();
        format!("{}…", head)
    }
}

fn build_request_from_args(
    args: &Value,
    proxy: &Arc<ProxyRuntime>,
) -> Result<(String, String, u16, bool)> {
    let base_id = args.get("baseRecordId").and_then(Value::as_u64);
    let mut raw_http = args
        .get("rawHttp")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut host = args
        .get("host")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut port = args.get("port").and_then(Value::as_u64).map(|p| p as u16);
    let mut use_https = args.get("useHttps").and_then(Value::as_bool);

    if let Some(id) = base_id {
        let base = proxy
            .get_stored_record(id)
            .ok_or_else(|| anyhow!("未找到 ID 为 {} 的历史记录", id))?;
        if raw_http.trim().is_empty() {
            raw_http = base.request_raw.clone();
        }
        if host.trim().is_empty() {
            host = base.summary.host.clone();
        }
        if port.is_none() {
            port = Some(base.summary.port);
        }
        if use_https.is_none() {
            use_https = Some(base.summary.scheme == "https");
        }
    }

    if raw_http.trim().is_empty() {
        return Err(anyhow!("请提供 rawHttp 或有效的 baseRecordId"));
    }

    // Apply optional structured modifications when provided
    let replace_path = args.get("replacePath").and_then(Value::as_str);
    let replace_method = args.get("replaceMethod").and_then(Value::as_str);
    let replace_body = args.get("replaceBody").and_then(Value::as_str);
    let set_headers = args.get("setHeaders").and_then(Value::as_object);

    if replace_path.is_some()
        || replace_method.is_some()
        || replace_body.is_some()
        || set_headers.is_some()
    {
        let mut parsed = parse_raw_http_request(&raw_http)?;
        if let Some(m) = replace_method {
            parsed.method = m.trim().to_ascii_uppercase();
        }
        if let Some(p) = replace_path {
            parsed.path = p.trim().to_string();
        }
        if let Some(b) = replace_body {
            parsed.body = b.as_bytes().to_vec();
        }
        if let Some(hdrs) = set_headers {
            for (k, v) in hdrs {
                let val_str = v
                    .as_str()
                    .map(String::from)
                    .unwrap_or_else(|| v.to_string());
                if let Some((_, existing)) = parsed
                    .headers
                    .iter_mut()
                    .find(|(ek, _)| ek.eq_ignore_ascii_case(k))
                {
                    *existing = val_str;
                } else {
                    parsed.headers.push((k.clone(), val_str));
                }
            }
        }
        let wire = parsed.to_wire_bytes(true, None);
        raw_http = String::from_utf8_lossy(&wire).into_owned();
    }

    let final_https = use_https.unwrap_or(true);
    if host.trim().is_empty() {
        if let Ok(parsed) = parse_raw_http_request(&raw_http) {
            if let Some(hh) = parsed.host_header() {
                if let Some((h, p)) = hh.rsplit_once(':') {
                    if let Ok(pn) = p.parse::<u16>() {
                        host = h.to_string();
                        if port.is_none() {
                            port = Some(pn);
                        }
                    } else {
                        host = hh;
                    }
                } else {
                    host = hh;
                }
            }
        }
    }

    if host.trim().is_empty() {
        return Err(anyhow!("无法推断目标 host，请传入 host 或在请求中提供 Host 头"));
    }
    let final_port = port.unwrap_or(if final_https { 443 } else { 80 });

    Ok((raw_http, host, final_port, final_https))
}

async fn execute_tool(
    name: &str,
    args: &Value,
    proxy: &Arc<ProxyRuntime>,
) -> (String, bool) {
    match name {
        "relay_status" => {
            let cfg = proxy.config.read().unwrap().clone();
            let stats: Vec<Value> = proxy
                .host_stats()
                .into_iter()
                .take(30)
                .map(|(h, c)| json!({ "host": h, "count": c }))
                .collect();
            let out = json!({
                "proxyRunning": proxy.is_running(),
                "listenAddress": format!("{}:{}", cfg.listen_host, cfg.listen_port),
                "interceptMode": proxy.get_intercept_mode(),
                "pendingIntercepts": proxy.pending_intercepts.len(),
                "totalRecords": proxy.record_count(),
                "upstreamProxy": if cfg.upstream_enabled { cfg.upstream_proxy } else { String::new() },
                "mcpBindHost": cfg.mcp_bind_host,
                "mcpPort": cfg.mcp_port,
                "mcpAuthRequired": !is_loopback_host(&cfg.mcp_bind_host),
                "mcpAllowSend": cfg.mcp_allow_send,
                "topHosts": stats
            });
            (serde_json::to_string_pretty(&out).unwrap_or_default(), false)
        }
        "relay_list_traffic" => {
            let host_f = args
                .get("host")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty());
            let path_f = args
                .get("path")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty());
            let method_f = args
                .get("method")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_uppercase())
                .filter(|s| !s.is_empty());
            let status_f = args.get("status").and_then(Value::as_u64).map(|s| s as u16);
            let source_f = args
                .get("source")
                .and_then(Value::as_str)
                .unwrap_or("all");
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(30)
                .clamp(1, 200) as usize;

            let all = proxy.list_summaries();
            let items: Vec<HttpRecordSummary> = all
                .into_iter()
                .rev()
                .filter(|r| {
                    if let Some(ref h) = host_f {
                        if !r.host.to_ascii_lowercase().contains(h) {
                            return false;
                        }
                    }
                    if let Some(ref p) = path_f {
                        if !r.path.to_ascii_lowercase().contains(p) {
                            return false;
                        }
                    }
                    if let Some(ref m) = method_f {
                        if r.method.to_ascii_uppercase() != *m {
                            return false;
                        }
                    }
                    if let Some(st) = status_f {
                        if r.status != Some(st) {
                            return false;
                        }
                    }
                    if source_f != "all" && r.source != source_f {
                        return false;
                    }
                    true
                })
                .take(limit)
                .collect();

            let out = json!({
                "returned": items.len(),
                "totalInMemory": proxy.record_count(),
                "items": items
            });
            (serde_json::to_string_pretty(&out).unwrap_or_default(), false)
        }
        "relay_search_traffic" => {
            let query = args.get("query").and_then(Value::as_str).unwrap_or("");
            if query.trim().is_empty() {
                return ("参数 query 不能为空".to_string(), true);
            }
            let host = args.get("host").and_then(Value::as_str);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(30)
                .clamp(1, 100) as usize;

            let hits = proxy.search_records(query, true, host, limit);
            let enriched: Vec<Value> = hits
                .into_iter()
                .filter_map(|h| {
                    let rec = proxy.get_stored_record(h.id)?;
                    Some(json!({
                        "id": h.id,
                        "method": rec.summary.method,
                        "url": rec.summary.url,
                        "status": rec.summary.status,
                        "resSize": rec.summary.res_size,
                        "source": rec.summary.source,
                        "purpose": rec.summary.purpose,
                        "matchedIn": h.matched_in,
                        "snippet": h.snippet
                    }))
                })
                .collect();
            let out = json!({
                "query": query,
                "matched": enriched.len(),
                "hits": enriched
            });
            (serde_json::to_string_pretty(&out).unwrap_or_default(), false)
        }
        "relay_get_packet" => {
            let id = match args.get("id").and_then(Value::as_u64) {
                Some(v) => v,
                None => return ("缺少必填参数 id".to_string(), true),
            };
            let max_chars = args
                .get("maxBodyChars")
                .and_then(Value::as_u64)
                .unwrap_or(16_000)
                .clamp(500, 200_000) as usize;

            match proxy.get_stored_record(id) {
                Some(rec) => {
                    let out = json!({
                        "summary": rec.summary,
                        "requestRaw": truncate_str(&rec.request_raw, max_chars),
                        "responseRaw": truncate_str(&rec.response_raw, max_chars)
                    });
                    (serde_json::to_string_pretty(&out).unwrap_or_default(), false)
                }
                None => (format!("未找到 ID 为 {} 的流量记录", id), true),
            }
        }
        "relay_push_to_workbench" => match build_request_from_args(args, proxy) {
            Ok((raw_http, host, port, use_https)) => {
                let first_line = raw_http.lines().next().unwrap_or("AI Request");
                let default_title = format!("AI: {}", first_line.chars().take(24).collect::<String>());
                let title = args
                    .get("title")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(String::from)
                    .unwrap_or(default_title);
                let note = args
                    .get("note")
                    .or_else(|| args.get("purpose"))
                    .and_then(Value::as_str)
                    .map(clean_purpose_text)
                    .filter(|s| !s.is_empty());

                let payload = WorkbenchPushPayload {
                    title: title.clone(),
                    raw_http,
                    host: host.clone(),
                    port,
                    use_https,
                    note,
                };
                proxy.emit_event("relay://workbench-push", payload);
                let out = json!({
                    "ok": true,
                    "message": format!("已将待测请求推送到桌面端 Relay 工作台新标签页「{}」（目标 {}:{}），请操作者审阅后手动发送。", title, host, port)
                });
                (serde_json::to_string_pretty(&out).unwrap_or_default(), false)
            }
            Err(e) => (e.to_string(), true),
        },
        "relay_send_request" => {
            let (allow_send, upstream_enabled, upstream_proxy_str) = {
                let cfg = proxy.config.read().unwrap();
                (
                    cfg.mcp_allow_send,
                    cfg.upstream_enabled,
                    cfg.upstream_proxy.clone(),
                )
            };
            if !allow_send {
                return (
                    "Relay 当前处于「只读协作模式」，未开启「允许 AI 主动发包」。请先在 Relay 设置页开启该开关，或改用 relay_push_to_workbench 将请求推送给操作者手动发送。".to_string(),
                    true,
                );
            }

            let purpose = args
                .get("purpose")
                .or_else(|| args.get("note"))
                .and_then(Value::as_str)
                .map(clean_purpose_text)
                .unwrap_or_default();
            if purpose.is_empty() {
                return (
                    "缺少必填参数 purpose：请用一句简短的话说明本次发包的目的（如「复测越权-替换用户ID」「验证未授权访问」），方便操作者在历史流量中溯源。".to_string(),
                    true,
                );
            }

            let (raw_http, host, port, use_https) = match build_request_from_args(args, proxy) {
                Ok(v) => v,
                Err(e) => return (e.to_string(), true),
            };
            let follow_redirects = args
                .get("followRedirects")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let timeout_ms = args
                .get("timeoutMs")
                .and_then(Value::as_u64)
                .unwrap_or(15_000)
                .clamp(500, 120_000);
            let max_chars = args
                .get("maxBodyChars")
                .and_then(Value::as_u64)
                .unwrap_or(12_000)
                .clamp(500, 200_000) as usize;

            let upstream = if upstream_enabled && !upstream_proxy_str.trim().is_empty() {
                UpstreamProxy::parse(&upstream_proxy_str).ok().flatten()
            } else {
                None
            };

            let resp = send_workbench_http(
                &raw_http,
                &host,
                port,
                use_https,
                true,
                follow_redirects,
                upstream.as_ref(),
                Duration::from_millis(timeout_ms),
            )
            .await;

            // Record every AI-initiated request into Relay's live History Traffic for full human auditability!
            let parsed = parse_raw_http_request(&raw_http).ok();
            let method = parsed
                .as_ref()
                .map(|p| p.method.clone())
                .unwrap_or_else(|| "GET".to_string());
            let path = parsed
                .as_ref()
                .map(|p| p.path.clone())
                .unwrap_or_else(|| "/".to_string());
            let scheme = if use_https { "https" } else { "http" };
            let default_port = if use_https { 443 } else { 80 };
            let url = if port == default_port {
                format!("{}://{}{}", scheme, host, path)
            } else {
                format!("{}://{}:{}{}", scheme, host, port, path)
            };

            let flow_id = proxy.next_flow_id.fetch_add(1, Ordering::Relaxed);
            let timestamp = Local::now().format("%H:%M:%S%.3f").to_string();
            let resp_bytes = base64::engine::general_purpose::STANDARD
                .decode(&resp.raw_b64)
                .unwrap_or_default();

            let summary = HttpRecordSummary {
                id: flow_id,
                timestamp,
                method,
                scheme: scheme.to_string(),
                host: host.clone(),
                port,
                path,
                url: url.clone(),
                status: if resp.error.is_none() {
                    Some(resp.status)
                } else {
                    None
                },
                content_type: resp.content_type.clone(),
                req_size: raw_http.len(),
                res_size: resp.res_size,
                duration_ms: resp.duration_ms,
                intercepted: false,
                source: "mcp".to_string(),
                purpose: Some(purpose.clone()),
                error: resp.error.clone(),
            };

            proxy.push_record(StoredHttpRecord {
                summary: summary.clone(),
                request_raw: raw_http.clone(),
                request_bytes: raw_http.into_bytes(),
                response_raw: resp.raw_text.clone(),
                response_bytes: resp_bytes,
                response_body_text: resp.body_text.clone(),
            });

            if let Some(err) = resp.error {
                let out = json!({
                    "recordId": flow_id,
                    "purpose": purpose,
                    "url": url,
                    "error": err
                });
                return (serde_json::to_string_pretty(&out).unwrap_or_default(), true);
            }

            let out = json!({
                "recordId": flow_id,
                "purpose": purpose,
                "url": url,
                "status": resp.status,
                "statusText": resp.status_text,
                "durationMs": resp.duration_ms,
                "resSize": resp.res_size,
                "contentType": resp.content_type,
                "responseRaw": truncate_str(&resp.raw_text, max_chars)
            });
            (serde_json::to_string_pretty(&out).unwrap_or_default(), false)
        }
        _ => (format!("未知工具: {}", name), true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_purpose_collapses_whitespace_and_caps_length() {
        assert_eq!(clean_purpose_text("  复测越权\n\t替换用户ID  "), "复测越权 替换用户ID");
        assert_eq!(clean_purpose_text("   \n\t  "), "");
        let long = "测".repeat(250);
        let cleaned = clean_purpose_text(&long);
        assert_eq!(cleaned.chars().count(), 200);
        assert!(cleaned.ends_with('…'));
    }

    #[test]
    fn send_request_schema_requires_purpose() {
        let defs = tool_definitions();
        let arr = defs.as_array().expect("tools should be array");
        let send_tool = arr
            .iter()
            .find(|t| t.get("name").and_then(Value::as_str) == Some("relay_send_request"))
            .expect("relay_send_request should exist");
        let req = send_tool["inputSchema"]["required"]
            .as_array()
            .expect("required array should exist");
        assert!(req.iter().any(|v| v.as_str() == Some("purpose")));
    }
}
