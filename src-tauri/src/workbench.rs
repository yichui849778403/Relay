use std::fs;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Result};
use dashmap::DashMap;
use tauri::{AppHandle, Emitter};
use tokio::sync::Semaphore;

use crate::http_utils::{send_workbench_http, UpstreamProxy};
use crate::models::{
    FuzzPayloadSpec, FuzzProgressEvent, FuzzResultItem, FuzzRunRequest, WorkbenchResponse,
    WorkbenchSendRequest,
};

pub struct FuzzManager {
    cancel_flags: DashMap<String, Arc<AtomicBool>>,
}

impl FuzzManager {
    pub fn new() -> Self {
        Self {
            cancel_flags: DashMap::new(),
        }
    }

    pub fn cancel_task(&self, task_id: &str) {
        if let Some(flag) = self.cancel_flags.get(task_id) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    pub fn register_task(&self, task_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.cancel_flags.insert(task_id.to_string(), flag.clone());
        flag
    }

    pub fn remove_task(&self, task_id: &str) {
        self.cancel_flags.remove(task_id);
    }
}

pub fn resolve_upstream(
    proxy_override: &Option<String>,
    global_enabled: bool,
    global_proxy: &str,
) -> Option<UpstreamProxy> {
    match proxy_override {
        Some(s) if s.trim().is_empty() => None, // Explicit direct
        Some(s) => UpstreamProxy::parse(s).ok().flatten(),
        None => {
            if global_enabled && !global_proxy.trim().is_empty() {
                UpstreamProxy::parse(global_proxy).ok().flatten()
            } else {
                None
            }
        }
    }
}

pub async fn run_single_send(
    req: WorkbenchSendRequest,
    global_upstream_enabled: bool,
    global_upstream_proxy: &str,
) -> WorkbenchResponse {
    let upstream = resolve_upstream(
        &req.proxy_override,
        global_upstream_enabled,
        global_upstream_proxy,
    );
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 120_000));
    send_workbench_http(
        &req.raw_http,
        &req.host,
        req.port,
        req.use_https,
        req.auto_fix_content_length,
        req.follow_redirects,
        upstream.as_ref(),
        timeout,
    )
    .await
}

/// Split template by `§...§` markers into alternating static segments (len = N+1) for N markers.
fn parse_fuzz_template(template: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut rest = template;
    while let Some(start) = rest.find('§') {
        segments.push(rest[..start].to_string());
        let after_start = &rest[start + '§'.len_utf8()..];
        if let Some(end) = after_start.find('§') {
            rest = &after_start[end + '§'.len_utf8()..];
        } else {
            // Unclosed marker: treat remainder as literal
            let last = segments.pop().unwrap_or_default();
            segments.push(format!("{}§{}", last, after_start));
            return segments;
        }
    }
    segments.push(rest.to_string());
    segments
}

fn expand_payload_spec(spec: &FuzzPayloadSpec) -> Result<Vec<String>> {
    match spec.kind.as_str() {
        "numbers" => {
            let step = spec.step.max(1);
            let mut out = Vec::new();
            let mut cur = spec.start;
            let cap = 200_000usize;
            if spec.start <= spec.end {
                while cur <= spec.end && out.len() < cap {
                    if spec.pad_width > 0 {
                        out.push(format!("{:0width$}", cur, width = spec.pad_width));
                    } else {
                        out.push(cur.to_string());
                    }
                    cur = cur.saturating_add(step);
                }
            } else {
                while cur >= spec.end && out.len() < cap {
                    if spec.pad_width > 0 {
                        out.push(format!("{:0width$}", cur, width = spec.pad_width));
                    } else {
                        out.push(cur.to_string());
                    }
                    cur = cur.saturating_sub(step);
                }
            }
            Ok(out)
        }
        "file" => {
            let path = spec
                .file_path
                .as_deref()
                .filter(|p| !p.trim().is_empty())
                .ok_or_else(|| anyhow!("请选择字典文件路径"))?;
            let content = fs::read_to_string(path)
                .map_err(|e| anyhow!("读取字典文件失败 ({}): {}", path, e))?;
            let items: Vec<String> = content
                .lines()
                .map(|l| l.trim_end_matches('\r').to_string())
                .filter(|l| !l.is_empty())
                .collect();
            Ok(items)
        }
        _ => {
            let items: Vec<String> = spec
                .items
                .iter()
                .map(|s| s.trim_end_matches('\r').to_string())
                .filter(|s| !s.is_empty())
                .collect();
            Ok(items)
        }
    }
}

fn build_combinations(lists: &[Vec<String>], mode: &str) -> Vec<Vec<String>> {
    if lists.is_empty() || lists.iter().any(|l| l.is_empty()) {
        return Vec::new();
    }
    if mode == "pitchfork" {
        let len = lists.iter().map(|l| l.len()).min().unwrap_or(0);
        (0..len)
            .map(|i| lists.iter().map(|l| l[i].clone()).collect())
            .collect()
    } else {
        // Cluster bomb (Cartesian product)
        let mut acc: Vec<Vec<String>> = vec![vec![]];
        for list in lists {
            let mut next = Vec::with_capacity(acc.len().saturating_mul(list.len()).min(200_000));
            for prefix in &acc {
                for item in list {
                    if next.len() >= 200_000 {
                        return next;
                    }
                    let mut combo = prefix.clone();
                    combo.push(item.clone());
                    next.push(combo);
                }
            }
            acc = next;
        }
        acc
    }
}

pub async fn start_fuzz_task(
    req: FuzzRunRequest,
    app: AppHandle,
    fuzz_manager: Arc<FuzzManager>,
    global_upstream_enabled: bool,
    global_upstream_proxy: String,
) -> Result<usize> {
    let segments = parse_fuzz_template(&req.raw_template);
    let marker_count = segments.len().saturating_sub(1);
    if marker_count == 0 {
        return Err(anyhow!("未检测到任何 §payload§ 标记，请先选中文本插入 Fuzz 标记"));
    }

    let mut payload_lists = Vec::with_capacity(marker_count);
    for idx in 0..marker_count {
        let spec = req
            .payloads
            .get(idx)
            .or_else(|| req.payloads.first())
            .ok_or_else(|| anyhow!("请配置第 {} 个标记的 Payload", idx + 1))?;
        let expanded = expand_payload_spec(spec)?;
        if expanded.is_empty() {
            return Err(anyhow!("第 {} 个标记的 Payload 列表为空", idx + 1));
        }
        payload_lists.push(expanded);
    }

    let combos = build_combinations(&payload_lists, &req.mode);
    let total = combos.len();
    if total == 0 {
        return Err(anyhow!("生成的 Payload 组合数为 0"));
    }

    let task_id = req.task_id.clone();
    let cancel_flag = fuzz_manager.register_task(&task_id);
    let concurrency = req.concurrency.clamp(1, 512);
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 120_000));
    let upstream = Arc::new(resolve_upstream(
        &req.proxy_override,
        global_upstream_enabled,
        &global_upstream_proxy,
    ));
    let segments = Arc::new(segments);
    let sem = Arc::new(Semaphore::new(concurrency));
    let completed = Arc::new(AtomicUsize::new(0));

    let _ = app.emit(
        "relay://fuzz-progress",
        FuzzProgressEvent {
            task_id: task_id.clone(),
            completed: 0,
            total,
            done: false,
            cancelled: false,
        },
    );

    tokio::spawn(async move {
        let mut handles = Vec::with_capacity(total);
        for (idx, combo) in combos.into_iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                break;
            }
            let permit = match sem.clone().acquire_owned().await {
                Ok(p) => p,
                Err(_) => break,
            };
            if cancel_flag.load(Ordering::SeqCst) {
                drop(permit);
                break;
            }

            let segs = Arc::clone(&segments);
            let up = Arc::clone(&upstream);
            let app_c = app.clone();
            let tid = task_id.clone();
            let host = req.host.clone();
            let port = req.port;
            let use_https = req.use_https;
            let auto_fix = req.auto_fix_content_length;
            let follow_redirects = req.follow_redirects;
            let done_counter = Arc::clone(&completed);
            let cancel_c = Arc::clone(&cancel_flag);

            handles.push(tokio::spawn(async move {
                let _permit = permit;
                if cancel_c.load(Ordering::SeqCst) {
                    return;
                }
                let mut rendered = String::with_capacity(segs[0].len() + 256);
                for (i, seg) in segs.iter().enumerate() {
                    rendered.push_str(seg);
                    if let Some(val) = combo.get(i) {
                        rendered.push_str(val);
                    }
                }

                let resp = send_workbench_http(
                    &rendered,
                    &host,
                    port,
                    use_https,
                    auto_fix,
                    follow_redirects,
                    up.as_ref().as_ref(),
                    timeout,
                )
                .await;

                let item = FuzzResultItem {
                    task_id: tid.clone(),
                    index: idx + 1,
                    payloads: combo,
                    status: resp.status,
                    res_size: resp.res_size,
                    duration_ms: resp.duration_ms,
                    content_type: resp.content_type,
                    request_raw: rendered,
                    response_raw: resp.raw_text,
                    response_body_text: resp.body_text,
                    error: resp.error,
                };
                let _ = app_c.emit("relay://fuzz-result", item);

                let cur = done_counter.fetch_add(1, Ordering::Relaxed) + 1;
                if cur % 2 == 0 || cur == total {
                    let _ = app_c.emit(
                        "relay://fuzz-progress",
                        FuzzProgressEvent {
                            task_id: tid,
                            completed: cur,
                            total,
                            done: false,
                            cancelled: cancel_c.load(Ordering::SeqCst),
                        },
                    );
                }
            }));
        }

        for h in handles {
            let _ = h.await;
        }

        let cancelled = cancel_flag.load(Ordering::SeqCst);
        let final_done = completed.load(Ordering::Relaxed);
        fuzz_manager.remove_task(&task_id);
        let _ = app.emit(
            "relay://fuzz-progress",
            FuzzProgressEvent {
                task_id,
                completed: final_done,
                total,
                done: true,
                cancelled,
            },
        );
    });

    Ok(total)
}
