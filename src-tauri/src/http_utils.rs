use std::io::Read;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use base64::Engine;
use flate2::read::{DeflateDecoder, GzDecoder};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, SignatureScheme};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_socks::tcp::Socks5Stream;
use url::Url;

use crate::models::{ProxyTestResult, WorkbenchResponse};

#[derive(Debug)]
struct NoCertificateVerification;

impl ServerCertVerifier for NoCertificateVerification {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    #[allow(deprecated)]
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

#[allow(deprecated)]
pub fn insecure_tls_client_config() -> Arc<ClientConfig> {
    static CONFIG: OnceLock<Arc<ClientConfig>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let mut cfg = ClientConfig::builder_with_provider(Arc::new(
                rustls::crypto::ring::default_provider(),
            ))
            .with_safe_default_protocol_versions()
            .expect("valid tls protocol versions")
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(NoCertificateVerification))
            .with_no_client_auth();
            cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
            Arc::new(cfg)
        })
        .clone()
}

#[derive(Debug, Clone)]
pub enum UpstreamProxy {
    Http {
        host: String,
        port: u16,
        auth_header: Option<String>,
    },
    Socks5 {
        host: String,
        port: u16,
        username: Option<String>,
        password: Option<String>,
    },
}

impl UpstreamProxy {
    pub fn parse(raw: &str) -> Result<Option<Self>> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let with_scheme = if trimmed.contains("://") {
            trimmed.to_string()
        } else {
            format!("http://{}", trimmed)
        };
        let url = Url::parse(&with_scheme).context("无效的转发代理地址格式")?;
        let scheme = url.scheme().to_ascii_lowercase();
        let host = url
            .host_str()
            .ok_or_else(|| anyhow!("代理地址缺少主机名"))?
            .to_string();
        let port = url
            .port_or_known_default()
            .ok_or_else(|| anyhow!("代理地址缺少端口"))?;

        match scheme.as_str() {
            "http" | "https" => {
                let auth_header = if !url.username().is_empty() {
                    let user = url.username();
                    let pass = url.password().unwrap_or("");
                    let creds =
                        base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", user, pass));
                    Some(format!("Basic {}", creds))
                } else {
                    None
                };
                Ok(Some(UpstreamProxy::Http {
                    host,
                    port,
                    auth_header,
                }))
            }
            "socks5" | "socks5h" => {
                let username = if !url.username().is_empty() {
                    Some(url.username().to_string())
                } else {
                    None
                };
                let password = url.password().map(String::from);
                Ok(Some(UpstreamProxy::Socks5 {
                    host,
                    port,
                    username,
                    password,
                }))
            }
            _ => Err(anyhow!("仅支持 http:// 或 socks5:// 转发代理")),
        }
    }
}

/// Connect a TCP stream to `(target_host, target_port)` directly or via upstream HTTP/SOCKS5 proxy.
/// When `use_http_proxy_direct_forward` is true and upstream is HTTP proxy, returns the raw proxy TCP stream
/// (caller should use absolute-URI HTTP request); otherwise establishes a CONNECT tunnel for HTTP proxy.
pub async fn connect_tcp_stream(
    target_host: &str,
    target_port: u16,
    upstream: Option<&UpstreamProxy>,
    tunnel_via_connect: bool,
    timeout: Duration,
) -> Result<(TcpStream, bool)> {
    let fut = async {
        match upstream {
            None => {
                let stream = TcpStream::connect((target_host, target_port))
                    .await
                    .with_context(|| format!("连接目标 {}:{} 失败", target_host, target_port))?;
                let _ = stream.set_nodelay(true);
                Ok((stream, false))
            }
            Some(UpstreamProxy::Socks5 {
                host,
                port,
                username,
                password,
            }) => {
                let proxy_addr = (host.as_str(), *port);
                let target_addr = (target_host, target_port);
                let stream = match (username, password) {
                    (Some(u), Some(p)) => {
                        Socks5Stream::connect_with_password(proxy_addr, target_addr, u, p)
                            .await
                            .context("SOCKS5 代理认证连接失败")?
                            .into_inner()
                    }
                    _ => Socks5Stream::connect(proxy_addr, target_addr)
                        .await
                        .context("SOCKS5 代理连接失败")?
                        .into_inner(),
                };
                let _ = stream.set_nodelay(true);
                Ok((stream, false))
            }
            Some(UpstreamProxy::Http {
                host,
                port,
                auth_header,
            }) => {
                let mut stream = TcpStream::connect((host.as_str(), *port))
                    .await
                    .with_context(|| format!("连接转发代理 {}:{} 失败", host, port))?;
                let _ = stream.set_nodelay(true);

                if !tunnel_via_connect {
                    // Caller will send absolute-URI HTTP request directly to HTTP proxy
                    return Ok((stream, true));
                }

                let mut req = format!(
                    "CONNECT {}:{} HTTP/1.1\r\nHost: {}:{}\r\nProxy-Connection: keep-alive\r\n",
                    target_host, target_port, target_host, target_port
                );
                if let Some(auth) = auth_header {
                    req.push_str(&format!("Proxy-Authorization: {}\r\n", auth));
                }
                req.push_str("\r\n");

                stream.write_all(req.as_bytes()).await?;
                stream.flush().await?;

                let mut resp_buf = Vec::with_capacity(512);
                let mut byte = [0u8; 1];
                while resp_buf.len() < 8192 {
                    let n = stream.read(&mut byte).await?;
                    if n == 0 {
                        return Err(anyhow!("转发代理意外断开 CONNECT 隧道"));
                    }
                    resp_buf.push(byte[0]);
                    if resp_buf.ends_with(b"\r\n\r\n") {
                        break;
                    }
                }
                let header_str = String::from_utf8_lossy(&resp_buf);
                let status_line = header_str.lines().next().unwrap_or("");
                if !status_line.contains(" 200") {
                    return Err(anyhow!("转发代理拒绝 CONNECT 隧道: {}", status_line));
                }
                Ok((stream, false))
            }
        }
    };

    tokio::time::timeout(timeout, fut)
        .await
        .map_err(|_| anyhow!("连接超时 ({}ms)", timeout.as_millis()))?
}

pub async fn test_upstream_proxy(raw_proxy: &str) -> ProxyTestResult {
    let start = Instant::now();
    let parsed = match UpstreamProxy::parse(raw_proxy) {
        Ok(Some(p)) => p,
        Ok(None) => {
            return ProxyTestResult {
                ok: false,
                latency_ms: 0,
                message: "请先输入代理地址，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7890"
                    .to_string(),
            };
        }
        Err(e) => {
            return ProxyTestResult {
                ok: false,
                latency_ms: 0,
                message: e.to_string(),
            };
        }
    };

    let (host, port, kind) = match &parsed {
        UpstreamProxy::Http { host, port, .. } => (host.clone(), *port, "HTTP"),
        UpstreamProxy::Socks5 { host, port, .. } => (host.clone(), *port, "SOCKS5"),
    };

    match tokio::time::timeout(Duration::from_secs(5), TcpStream::connect((host.as_str(), port)))
        .await
    {
        Ok(Ok(_stream)) => ProxyTestResult {
            ok: true,
            latency_ms: start.elapsed().as_millis() as u64,
            message: format!("{} 转发代理 {}:{} 连通正常", kind, host, port),
        },
        Ok(Err(e)) => ProxyTestResult {
            ok: false,
            latency_ms: start.elapsed().as_millis() as u64,
            message: format!("无法连接到 {}:{} ({})", host, port, e),
        },
        Err(_) => ProxyTestResult {
            ok: false,
            latency_ms: start.elapsed().as_millis() as u64,
            message: format!("连接 {}:{} 超时", host, port),
        },
    }
}

pub fn decompress_body(raw: &[u8], content_encoding: &str) -> Vec<u8> {
    let enc = content_encoding.trim().to_ascii_lowercase();
    if raw.is_empty() || enc.is_empty() || enc == "identity" {
        return raw.to_vec();
    }
    if enc.contains("gzip") {
        let mut decoder = GzDecoder::new(raw);
        let mut out = Vec::new();
        if decoder.read_to_end(&mut out).is_ok() {
            return out;
        }
    } else if enc.contains("deflate") {
        let mut decoder = DeflateDecoder::new(raw);
        let mut out = Vec::new();
        if decoder.read_to_end(&mut out).is_ok() {
            return out;
        }
    } else if enc.contains("br") {
        let mut decoder = brotli::Decompressor::new(raw, 4096);
        let mut out = Vec::new();
        if decoder.read_to_end(&mut out).is_ok() {
            return out;
        }
    }
    raw.to_vec()
}

pub fn decode_bytes_for_text(bytes: &[u8], content_type: &str) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let ct_lower = content_type.to_ascii_lowercase();
    if ct_lower.contains("gbk") || ct_lower.contains("gb2312") || ct_lower.contains("gb18030") {
        let (cow, _, _) = encoding_rs::GB18030.decode(bytes);
        return cow.into_owned();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    // Try GB18030 if mostly non-binary bytes
    let nul_count = bytes.iter().take(512).filter(|&&b| b == 0).count();
    if nul_count == 0 {
        let (cow, _, had_errors) = encoding_rs::GB18030.decode(bytes);
        if !had_errors {
            return cow.into_owned();
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

pub fn decode_body_for_display(raw: &[u8], content_encoding: &str, content_type: &str) -> String {
    let decompressed = decompress_body(raw, content_encoding);
    decode_bytes_for_text(&decompressed, content_type)
}

#[derive(Debug, Clone)]
pub struct ParsedHttpRequest {
    pub method: String,
    pub path: String,
    pub version: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl ParsedHttpRequest {
    pub fn to_wire_bytes(
        &self,
        auto_fix_content_length: bool,
        proxy_target_origin: Option<(&str, u16, Option<&str>)>,
    ) -> Vec<u8> {
        let request_target = if let Some((host, port, _)) = proxy_target_origin {
            if self.path.starts_with("http://") || self.path.starts_with("https://") {
                self.path.clone()
            } else {
                let p = if self.path.starts_with('/') {
                    self.path.as_str()
                } else {
                    "/"
                };
                if port == 80 {
                    format!("http://{}{}", host, p)
                } else {
                    format!("http://{}:{}{}", host, port, p)
                }
            }
        } else {
            self.path.clone()
        };

        let mut out = Vec::with_capacity(self.body.len() + 512);
        out.extend_from_slice(
            format!("{} {} {}\r\n", self.method, request_target, self.version).as_bytes(),
        );

        let mut has_cl = false;
        let mut has_connection = false;
        for (name, val) in &self.headers {
            let lower = name.to_ascii_lowercase();
            if lower == "proxy-connection" {
                continue;
            }
            if lower == "connection" {
                has_connection = true;
                out.extend_from_slice(b"Connection: close\r\n");
                continue;
            }
            if auto_fix_content_length && lower == "transfer-encoding" {
                continue;
            }
            if auto_fix_content_length && lower == "content-length" {
                has_cl = true;
                if !self.body.is_empty()
                    || matches!(self.method.as_str(), "POST" | "PUT" | "PATCH")
                {
                    out.extend_from_slice(
                        format!("{}: {}\r\n", name, self.body.len()).as_bytes(),
                    );
                }
                continue;
            }
            out.extend_from_slice(format!("{}: {}\r\n", name, val).as_bytes());
        }

        if !has_connection {
            out.extend_from_slice(b"Connection: close\r\n");
        }

        if auto_fix_content_length
            && !has_cl
            && (!self.body.is_empty() || matches!(self.method.as_str(), "POST" | "PUT" | "PATCH"))
        {
            out.extend_from_slice(format!("Content-Length: {}\r\n", self.body.len()).as_bytes());
        }

        if let Some((_, _, Some(proxy_auth))) = proxy_target_origin {
            out.extend_from_slice(format!("Proxy-Authorization: {}\r\n", proxy_auth).as_bytes());
        }

        out.extend_from_slice(b"\r\n");
        out.extend_from_slice(&self.body);
        out
    }

    #[allow(dead_code)]
    pub fn host_header(&self) -> Option<String> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("host"))
            .map(|(_, v)| v.trim().to_string())
    }
}

pub fn parse_raw_http_request(raw: &str) -> Result<ParsedHttpRequest> {
    // Split header & body preserving body exact line endings where possible, normalizing header CRLF
    let (header_part, body_part) = if let Some(idx) = raw.find("\r\n\r\n") {
        (&raw[..idx], &raw[idx + 4..])
    } else if let Some(idx) = raw.find("\n\n") {
        (&raw[..idx], &raw[idx + 2..])
    } else {
        (raw, "")
    };

    let mut lines = header_part.split('\n').map(|l| l.trim_end_matches('\r'));
    let first_line = lines
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("请求报文为空"))?;

    let mut parts = first_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| anyhow!("缺少 HTTP 方法"))?
        .to_string();
    let path = parts
        .next()
        .ok_or_else(|| anyhow!("缺少请求路径"))?
        .to_string();
    let version = parts.next().unwrap_or("HTTP/1.1").to_string();

    let mut headers = Vec::new();
    for line in lines {
        if line.trim().is_empty() {
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_string(), v.trim().to_string()));
        }
    }

    Ok(ParsedHttpRequest {
        method,
        path,
        version,
        headers,
        body: body_part.as_bytes().to_vec(),
    })
}

#[derive(Debug, Clone)]
pub struct RawHttpResponse {
    pub version: String,
    pub status: u16,
    pub reason: String,
    pub headers: Vec<(String, String)>,
    pub raw_body: Vec<u8>,
    pub raw_wire_bytes: Vec<u8>,
}

impl RawHttpResponse {
    pub fn header_value(&self, name: &str) -> String {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    }

    pub fn display_body(&self) -> String {
        let ce = self.header_value("content-encoding");
        let ct = self.header_value("content-type");
        decode_body_for_display(&self.raw_body, &ce, &ct)
    }

    pub fn format_display_raw(&self) -> String {
        let mut s = format!("{} {} {}\r\n", self.version, self.status, self.reason);
        for (k, v) in &self.headers {
            s.push_str(&format!("{}: {}\r\n", k, v));
        }
        s.push_str("\r\n");
        s.push_str(&self.display_body());
        s
    }

    pub fn format_editable_decoded_raw(&self) -> String {
        let body = self.display_body();
        let mut s = format!("{} {} {}\r\n", self.version, self.status, self.reason);
        for (k, v) in &self.headers {
            let lower = k.to_ascii_lowercase();
            if lower == "content-encoding" || lower == "transfer-encoding" {
                continue;
            }
            if lower == "content-length" {
                s.push_str(&format!("Content-Length: {}\r\n", body.len()));
                continue;
            }
            s.push_str(&format!("{}: {}\r\n", k, v));
        }
        s.push_str("\r\n");
        s.push_str(&body);
        s
    }
}

pub fn parse_raw_http_response(raw: &str) -> Result<RawHttpResponse> {
    let (header_part, body_part) = if let Some(idx) = raw.find("\r\n\r\n") {
        (&raw[..idx], &raw[idx + 4..])
    } else if let Some(idx) = raw.find("\n\n") {
        (&raw[..idx], &raw[idx + 2..])
    } else {
        (raw, "")
    };

    let mut lines = header_part.split('\n').map(|l| l.trim_end_matches('\r'));
    let first_line = lines
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("响应报文为空"))?;

    let mut parts = first_line.splitn(3, ' ');
    let version = parts.next().unwrap_or("HTTP/1.1").to_string();
    let status = parts
        .next()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(200);
    let reason = parts.next().unwrap_or("OK").to_string();

    let body = body_part.as_bytes().to_vec();
    let mut headers = Vec::new();
    let mut has_cl = false;
    for line in lines {
        if line.trim().is_empty() {
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            let lower = key.to_ascii_lowercase();
            if lower == "transfer-encoding" || lower == "content-encoding" {
                continue;
            }
            if lower == "content-length" {
                has_cl = true;
                headers.push(("Content-Length".to_string(), body.len().to_string()));
                continue;
            }
            headers.push((key.to_string(), v.trim().to_string()));
        }
    }
    if !has_cl {
        headers.push(("Content-Length".to_string(), body.len().to_string()));
    }

    let mut wire = format!("{} {} {}\r\n", version, status, reason).into_bytes();
    for (k, v) in &headers {
        wire.extend_from_slice(format!("{}: {}\r\n", k, v).as_bytes());
    }
    wire.extend_from_slice(b"\r\n");
    wire.extend_from_slice(&body);

    Ok(RawHttpResponse {
        version,
        status,
        reason,
        headers,
        raw_body: body,
        raw_wire_bytes: wire,
    })
}

async fn read_line_crlf<R: AsyncRead + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    pos: &mut usize,
) -> Result<String> {
    loop {
        if let Some(rel) = buf[*pos..].windows(2).position(|w| w == b"\r\n") {
            let line = String::from_utf8_lossy(&buf[*pos..*pos + rel]).into_owned();
            *pos += rel + 2;
            return Ok(line);
        }
        let mut tmp = [0u8; 4096];
        let n = reader.read(&mut tmp).await?;
        if n == 0 {
            if *pos < buf.len() {
                let line = String::from_utf8_lossy(&buf[*pos..]).into_owned();
                *pos = buf.len();
                return Ok(line);
            }
            return Err(anyhow!("读取响应时连接提前关闭"));
        }
        buf.extend_from_slice(&tmp[..n]);
    }
}

async fn read_exact_buffered<R: AsyncRead + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    pos: &mut usize,
    len: usize,
) -> Result<Vec<u8>> {
    while buf.len() - *pos < len {
        let mut tmp = [0u8; 8192];
        let n = reader.read(&mut tmp).await?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let avail = (buf.len() - *pos).min(len);
    let out = buf[*pos..*pos + avail].to_vec();
    *pos += avail;
    Ok(out)
}

pub async fn read_http1_response<R: AsyncRead + Unpin>(
    reader: &mut R,
    request_method: &str,
) -> Result<RawHttpResponse> {
    let mut buf = Vec::with_capacity(8192);
    let header_end;
    loop {
        if let Some(idx) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = idx;
            break;
        }
        if buf.len() > 256 * 1024 {
            return Err(anyhow!("响应头过大 (>256KB)"));
        }
        let mut tmp = [0u8; 4096];
        let n = reader.read(&mut tmp).await?;
        if n == 0 {
            return Err(anyhow!("服务器未返回完整 HTTP 响应头"));
        }
        buf.extend_from_slice(&tmp[..n]);
    }

    let header_bytes = &buf[..header_end];
    let header_str = String::from_utf8_lossy(header_bytes);
    let mut lines = header_str.split("\r\n");
    let status_line = lines.next().unwrap_or("HTTP/1.1 200 OK");
    let mut sp = status_line.splitn(3, ' ');
    let version = sp.next().unwrap_or("HTTP/1.1").to_string();
    let status = sp
        .next()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(200);
    let reason = sp.next().unwrap_or("").to_string();

    let mut headers = Vec::new();
    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;

    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            if key.eq_ignore_ascii_case("content-length") {
                if let Ok(len) = val.parse::<usize>() {
                    content_length = Some(len);
                }
            } else if key.eq_ignore_ascii_case("transfer-encoding")
                && val.to_ascii_lowercase().contains("chunked")
            {
                is_chunked = true;
            }
            headers.push((key.to_string(), val.to_string()));
        }
    }

    let mut pos = header_end + 4;
    let no_body = request_method.eq_ignore_ascii_case("HEAD")
        || (100..200).contains(&status)
        || status == 204
        || status == 304;

    let max_body = 20 * 1024 * 1024; // 20MB safety cap
    let raw_body = if no_body {
        Vec::new()
    } else if is_chunked {
        let mut decoded = Vec::new();
        loop {
            let size_line = read_line_crlf(reader, &mut buf, &mut pos).await?;
            let size_hex = size_line.split(';').next().unwrap_or("").trim();
            let chunk_size = usize::from_str_radix(size_hex, 16).unwrap_or(0);
            if chunk_size == 0 {
                // Consume trailing headers until empty line
                let _ = read_line_crlf(reader, &mut buf, &mut pos).await;
                break;
            }
            let chunk = read_exact_buffered(reader, &mut buf, &mut pos, chunk_size).await?;
            decoded.extend_from_slice(&chunk);
            // Consume CRLF after chunk
            let _ = read_exact_buffered(reader, &mut buf, &mut pos, 2).await;
            if decoded.len() >= max_body {
                break;
            }
        }
        decoded
    } else if let Some(cl) = content_length {
        let target_len = cl.min(max_body);
        read_exact_buffered(reader, &mut buf, &mut pos, target_len).await?
    } else {
        // Read until EOF
        let mut out = buf[pos..].to_vec();
        let mut tmp = [0u8; 8192];
        while out.len() < max_body {
            match reader.read(&mut tmp).await {
                Ok(0) => break,
                Ok(n) => out.extend_from_slice(&tmp[..n]),
                Err(_) => break,
            }
        }
        out
    };

    let mut wire = Vec::with_capacity(header_end + 4 + raw_body.len());
    wire.extend_from_slice(&buf[..header_end + 4]);
    wire.extend_from_slice(&raw_body);

    Ok(RawHttpResponse {
        version,
        status,
        reason,
        headers,
        raw_body,
        raw_wire_bytes: wire,
    })
}

pub async fn execute_http_wire_request(
    parsed: &ParsedHttpRequest,
    host: &str,
    port: u16,
    use_https: bool,
    auto_fix_cl: bool,
    upstream: Option<&UpstreamProxy>,
    timeout: Duration,
) -> Result<RawHttpResponse> {
    let tunnel_via_connect = use_https;
    let (tcp, is_direct_http_proxy) =
        connect_tcp_stream(host, port, upstream, tunnel_via_connect, timeout).await?;

    let proxy_auth = match upstream {
        Some(UpstreamProxy::Http { auth_header, .. }) if is_direct_http_proxy => {
            auth_header.as_deref()
        }
        _ => None,
    };

    let wire_req = if is_direct_http_proxy {
        parsed.to_wire_bytes(auto_fix_cl, Some((host, port, proxy_auth)))
    } else {
        parsed.to_wire_bytes(auto_fix_cl, None)
    };

    // Force Connection: close if not explicitly set, or read accurately via Content-Length/chunked
    let send_and_recv = async {
        if use_https {
            let connector = TlsConnector::from(insecure_tls_client_config());
            let clean_host = host.trim_start_matches('[').trim_end_matches(']');
            let server_name = ServerName::try_from(clean_host.to_string())
                .unwrap_or_else(|_| ServerName::try_from("localhost".to_string()).unwrap());
            let mut tls = connector
                .connect(server_name, tcp)
                .await
                .with_context(|| format!("TLS 握手失败 ({}:{})", host, port))?;
            tls.write_all(&wire_req).await?;
            tls.flush().await?;
            read_http1_response(&mut tls, &parsed.method).await
        } else {
            let mut tcp = tcp;
            tcp.write_all(&wire_req).await?;
            tcp.flush().await?;
            read_http1_response(&mut tcp, &parsed.method).await
        }
    };

    tokio::time::timeout(timeout, send_and_recv)
        .await
        .map_err(|_| anyhow!("请求响应超时 ({}ms)", timeout.as_millis()))?
}

pub async fn send_workbench_http(
    raw_http: &str,
    host: &str,
    port: u16,
    use_https: bool,
    auto_fix_cl: bool,
    follow_redirects: bool,
    upstream: Option<&UpstreamProxy>,
    timeout: Duration,
) -> WorkbenchResponse {
    let start = Instant::now();
    let mut parsed = match parse_raw_http_request(raw_http) {
        Ok(p) => p,
        Err(e) => {
            return WorkbenchResponse {
                status: 0,
                status_text: "Error".to_string(),
                duration_ms: 0,
                res_size: 0,
                content_type: String::new(),
                raw_text: String::new(),
                raw_b64: String::new(),
                body_text: String::new(),
                error: Some(e.to_string()),
            };
        }
    };

    // Ensure Connection: close so servers without Content-Length flush promptly
    if !parsed
        .headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("connection"))
    {
        parsed
            .headers
            .push(("Connection".to_string(), "close".to_string()));
    }

    let mut cur_host = host.to_string();
    let mut cur_port = port;
    let mut cur_https = use_https;
    let mut redirects_left = if follow_redirects { 5 } else { 0 };

    loop {
        match execute_http_wire_request(
            &parsed,
            &cur_host,
            cur_port,
            cur_https,
            auto_fix_cl,
            upstream,
            timeout,
        )
        .await
        {
            Ok(resp) => {
                if redirects_left > 0
                    && matches!(resp.status, 301 | 302 | 303 | 307 | 308)
                {
                    let loc = resp.header_value("location");
                    if !loc.is_empty() {
                        redirects_left -= 1;
                        if let Ok(next_url) = Url::parse(&loc).or_else(|_| {
                            let scheme = if cur_https { "https" } else { "http" };
                            let base = format!("{}://{}:{}{}", scheme, cur_host, cur_port, parsed.path);
                            Url::parse(&base).and_then(|b| b.join(&loc))
                        }) {
                            cur_https = next_url.scheme() == "https";
                            if let Some(h) = next_url.host_str() {
                                cur_host = h.to_string();
                            }
                            cur_port = next_url
                                .port_or_known_default()
                                .unwrap_or(if cur_https { 443 } else { 80 });
                            let mut new_path = next_url.path().to_string();
                            if let Some(q) = next_url.query() {
                                new_path.push('?');
                                new_path.push_str(q);
                            }
                            if resp.status == 303 {
                                parsed.method = "GET".to_string();
                                parsed.body.clear();
                            }
                            parsed.path = new_path;
                            let host_val = if (cur_https && cur_port == 443)
                                || (!cur_https && cur_port == 80)
                            {
                                cur_host.clone()
                            } else {
                                format!("{}:{}", cur_host, cur_port)
                            };
                            if let Some((_, v)) = parsed
                                .headers
                                .iter_mut()
                                .find(|(k, _)| k.eq_ignore_ascii_case("host"))
                            {
                                *v = host_val;
                            }
                            continue;
                        }
                    }
                }

                let duration_ms = start.elapsed().as_millis() as u64;
                let ct = resp.header_value("content-type");
                let body_text = resp.display_body();
                let raw_text = resp.format_display_raw();
                let raw_b64 = base64::engine::general_purpose::STANDARD.encode(&resp.raw_wire_bytes);
                return WorkbenchResponse {
                    status: resp.status,
                    status_text: resp.reason,
                    duration_ms,
                    res_size: resp.raw_body.len(),
                    content_type: ct,
                    raw_text,
                    raw_b64,
                    body_text,
                    error: None,
                };
            }
            Err(e) => {
                return WorkbenchResponse {
                    status: 0,
                    status_text: "Error".to_string(),
                    duration_ms: start.elapsed().as_millis() as u64,
                    res_size: 0,
                    content_type: String::new(),
                    raw_text: String::new(),
                    raw_b64: String::new(),
                    body_text: String::new(),
                    error: Some(e.to_string()),
                };
            }
        }
    }
}

pub fn format_request_raw_display(
    method: &str,
    path: &str,
    version: &str,
    headers: &[(String, String)],
    body: &[u8],
) -> (String, Vec<u8>) {
    let mut bytes = Vec::with_capacity(body.len() + 256);
    bytes.extend_from_slice(format!("{} {} {}\r\n", method, path, version).as_bytes());
    let mut ct = String::new();
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("content-type") {
            ct = v.clone();
        }
        bytes.extend_from_slice(format!("{}: {}\r\n", k, v).as_bytes());
    }
    bytes.extend_from_slice(b"\r\n");

    let header_text = String::from_utf8_lossy(&bytes).into_owned();
    bytes.extend_from_slice(body);
    let body_text = decode_bytes_for_text(body, &ct);
    (format!("{}{}", header_text, body_text), bytes)
}
