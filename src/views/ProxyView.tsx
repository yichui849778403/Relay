import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownCircle,
  ArrowRightCircle,
  ArrowUpCircle,
  ArrowUpDown,
  Chrome,
  Code2,
  Copy,
  FileSearch,
  Filter,
  FlaskConical,
  Play,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  FastForward,
} from "lucide-react";
import type {
  AppConfig,
  CaptureFilterConfig,
  HttpRecordDetail,
  HttpRecordSummary,
  InterceptItem,
  InterceptMode,
  InterceptRuleConfig,
  ProxyStatus,
  TrafficSearchHit,
  ViewFilterState,
} from "../types";
import { api } from "../lib/tauri";
import {
  DEFAULT_VIEW_FILTER,
  isViewFilterActive,
  matchesViewFilter,
} from "../lib/filterEngine";
import { buildCurlCommand, formatBytes, tryBeautifyHttp } from "../lib/httpFormat";
import { PacketInspector } from "../components/PacketInspector";
import { HttpEditor } from "../components/HttpEditor";
import { HexViewer } from "../components/HexViewer";
import { FilterModal } from "../components/FilterModal";
import { InterceptRuleModal } from "../components/InterceptRuleModal";
import { ViewFilterPopover } from "../components/ViewFilterPopover";

interface ProxyViewProps {
  config: AppConfig;
  status: ProxyStatus;
  records: HttpRecordSummary[];
  intercepts: InterceptItem[];
  onToggleProxy: () => void;
  onToggleMcp: () => void;
  onOpenMcpConfig: () => void;
  onLaunchChrome: (keepSession: boolean) => void;
  onSetInterceptMode: (mode: InterceptMode) => void;
  onClearRecords: () => void;
  onSaveCaptureFilter: (next: CaptureFilterConfig) => void;
  onSaveInterceptRule: (next: InterceptRuleConfig) => void;
  onSendToWorkbench: (payload: {
    rawHttp: string;
    host: string;
    port: number;
    useHttps: boolean;
    title: string;
    note?: string | null;
  }) => void;
  onToast: (msg: string, tone?: "info" | "error") => void;
}

export const ProxyView: React.FC<ProxyViewProps> = ({
  config,
  status,
  records,
  intercepts,
  onToggleProxy,
  onToggleMcp,
  onOpenMcpConfig,
  onLaunchChrome,
  onSetInterceptMode,
  onClearRecords,
  onSaveCaptureFilter,
  onSaveInterceptRule,
  onSendToWorkbench,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<"history" | "intercept">("history");
  const [quickSearch, setQuickSearch] = useState("");
  const [searchBody, setSearchBody] = useState(false);
  const [bodyHits, setBodyHits] = useState<Map<number, TrafficSearchHit> | null>(null);
  const [searchingBody, setSearchingBody] = useState(false);
  const [viewFilter, setViewFilter] = useState<ViewFilterState>(DEFAULT_VIEW_FILTER);
  const [viewFilterOpen, setViewFilterOpen] = useState(false);
  const [captureFilterOpen, setCaptureFilterOpen] = useState(false);
  const [interceptRuleOpen, setInterceptRuleOpen] = useState(false);
  const [keepChromeSession, setKeepChromeSession] = useState(config.chromeKeepSession);

  // History selection & sorting (default: newest arrival on top!)
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<HttpRecordDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [sortBy, setSortBy] = useState<
    "arrival" | "id" | "method" | "host" | "status" | "resSize" | "durationMs"
  >("arrival");
  const [sortDesc, setSortDesc] = useState(true);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    record: HttpRecordSummary;
  } | null>(null);

  // Intercept queue selection & editable buffer
  const [selectedInterceptId, setSelectedInterceptId] = useState<number | null>(null);
  const [interceptDrafts, setInterceptDrafts] = useState<Record<number, string>>({});
  const [interceptHex, setInterceptHex] = useState(false);

  // Resizable vertical split (%)
  const [splitPercent, setSplitPercent] = useState(46);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    setKeepChromeSession(config.chromeKeepSession);
  }, [config.chromeKeepSession]);

  // Auto-switch to Intercept tab when a new intercepted packet arrives
  const prevInterceptCountRef = useRef(intercepts.length);
  useEffect(() => {
    if (intercepts.length > prevInterceptCountRef.current) {
      setSubTab("intercept");
      if (selectedInterceptId === null || !intercepts.some((i) => i.id === selectedInterceptId)) {
        setSelectedInterceptId(intercepts[0]?.id ?? null);
      }
    } else if (intercepts.length > 0 && !intercepts.some((i) => i.id === selectedInterceptId)) {
      setSelectedInterceptId(intercepts[0].id);
    } else if (intercepts.length === 0) {
      setSelectedInterceptId(null);
    }
    prevInterceptCountRef.current = intercepts.length;
  }, [intercepts, selectedInterceptId]);

  const currentIntercept = useMemo(
    () => intercepts.find((i) => i.id === selectedInterceptId) ?? intercepts[0] ?? null,
    [intercepts, selectedInterceptId]
  );

  const currentInterceptRaw = currentIntercept
    ? interceptDrafts[currentIntercept.id] ?? currentIntercept.rawText
    : "";

  // Load detail when history row selected
  useEffect(() => {
    if (selectedId === null) {
      setSelectedDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    api
      .getTrafficDetail(selectedId)
      .then((d) => {
        if (!cancelled) setSelectedDetail(d);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  // Full-text body search executed in Rust RAM (<2ms across thousands of packets)
  useEffect(() => {
    if (!searchBody || !quickSearch.trim()) {
      setBodyHits(null);
      setSearchingBody(false);
      return;
    }
    let cancelled = false;
    setSearchingBody(true);
    const timer = setTimeout(() => {
      api
        .searchTraffic(quickSearch, true)
        .then((hits) => {
          if (cancelled) return;
          const map = new Map<number, TrafficSearchHit>();
          for (const h of hits) map.set(h.id, h);
          setBodyHits(map);
        })
        .catch(() => {
          if (!cancelled) setBodyHits(new Map());
        })
        .finally(() => {
          if (!cancelled) setSearchingBody(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchBody, quickSearch, records.length]);

  const filteredRecords = useMemo(() => {
    const list = records.filter((r) => {
      if (searchBody && quickSearch.trim()) {
        if (bodyHits && !bodyHits.has(r.id)) return false;
        return matchesViewFilter(r, "", viewFilter);
      }
      return matchesViewFilter(r, quickSearch, viewFilter);
    });
    if (sortBy === "arrival") {
      return sortDesc ? [...list].reverse() : list;
    }
    const sorted = [...list].sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case "id":
          cmp = a.id - b.id;
          break;
        case "method":
          cmp = a.method.localeCompare(b.method);
          break;
        case "host":
          cmp = a.host.localeCompare(b.host);
          break;
        case "status":
          cmp = (a.status ?? -1) - (b.status ?? -1);
          break;
        case "resSize":
          cmp = a.resSize - b.resSize;
          break;
        case "durationMs":
          cmp = a.durationMs - b.durationMs;
          break;
      }
      return sortDesc ? -cmp : cmp;
    });
    return sorted;
  }, [records, quickSearch, searchBody, bodyHits, viewFilter, sortBy, sortDesc]);

  const toggleHistorySort = (
    col: "arrival" | "id" | "method" | "host" | "status" | "resSize" | "durationMs"
  ) => {
    if (sortBy === col) {
      setSortDesc((d) => !d);
    } else {
      setSortBy(col);
      setSortDesc(true);
    }
  };

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [contextMenu]);

  const viewFilterActive = isViewFilterActive(viewFilter);

  const resolveCurrentIntercept = async (action: "forward" | "interceptResponse" | "drop") => {
    if (!currentIntercept) return;
    const edited = interceptDrafts[currentIntercept.id];
    const modifiedRaw =
      edited !== undefined && edited !== currentIntercept.rawText ? edited : null;
    try {
      await api.resolveIntercept({
        id: currentIntercept.id,
        action,
        modifiedRaw,
      });
      setInterceptDrafts((prev) => {
        const next = { ...prev };
        delete next[currentIntercept.id];
        return next;
      });
    } catch (e) {
      onToast(`操作失败: ${String(e)}`, "error");
    }
  };

  // Keyboard shortcuts when viewing Intercept Queue (Ctrl+Right / Ctrl+Up / Ctrl+Down)
  useEffect(() => {
    if (subTab !== "intercept" || !currentIntercept) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        resolveCurrentIntercept("forward");
      } else if (e.key === "ArrowUp" && currentIntercept.phase === "request") {
        e.preventDefault();
        resolveCurrentIntercept("interceptResponse");
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        resolveCurrentIntercept("drop");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab, currentIntercept, interceptDrafts]);

  // Split drag handler
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const pct = ((e.clientY - rect.top) / rect.height) * 100;
      setSplitPercent(Math.max(20, Math.min(78, pct)));
    };
    const onUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const methodBadgeColor = (m: string) => {
    switch (m.toUpperCase()) {
      case "GET":
        return "text-sky-600 dark:text-sky-400";
      case "POST":
        return "text-emerald-600 dark:text-emerald-400";
      case "PUT":
      case "PATCH":
        return "text-amber-600 dark:text-amber-400";
      case "DELETE":
        return "text-rose-600 dark:text-rose-400";
      default:
        return "text-slate-500";
    }
  };

  const statusBadgeColor = (code: number | null) => {
    if (code === null) return "text-rose-500";
    if (code >= 200 && code < 300) return "text-emerald-600 dark:text-emerald-400";
    if (code >= 300 && code < 400) return "text-amber-600 dark:text-amber-400";
    return "text-rose-600 dark:text-rose-400";
  };

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Compact Modern Top Bar */}
      <header
        className="h-12 px-3.5 border-b flex items-center justify-between gap-3 shrink-0 select-none"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-subtle)",
        }}
      >
        {/* Left: Clean Proxy Start/Stop Button + One-click Zero-Config Chrome */}
        <div className="flex items-center gap-2">
          <button
            onClick={onToggleProxy}
            className="h-8 px-3 rounded-lg text-xs leading-none font-medium inline-flex items-center gap-2 border transition-all cursor-pointer active:scale-[0.98]"
            style={{
              backgroundColor: status.running ? "rgba(16, 185, 129, 0.1)" : "var(--bg-surface)",
              borderColor: status.running ? "rgba(16, 185, 129, 0.4)" : "var(--border-strong)",
              color: status.running ? "#059669" : "var(--text-primary)",
            }}
            title={status.running ? "代理监听中，点击停止监听" : "点击启动本地代理监听"}
          >
            {status.running ? (
              <Square className="w-2.5 h-2.5 fill-current shrink-0" />
            ) : (
              <Play className="w-3 h-3 fill-current shrink-0 text-blue-600 dark:text-blue-400" />
            )}
            <span>{status.running ? "监听中" : "启动监听"}</span>
            <span
              className="w-px h-3.5 shrink-0"
              style={{
                backgroundColor: status.running
                  ? "rgba(16, 185, 129, 0.3)"
                  : "var(--border-strong)",
              }}
            />
            <span
              className="tabular-nums text-xs font-normal"
              style={{
                color: status.running ? "#059669" : "var(--text-secondary)",
              }}
            >
              {status.listenHost}:{status.listenPort}
            </span>
          </button>

          <button
            onClick={() => onLaunchChrome(keepChromeSession)}
            className="h-8 px-3 rounded-lg text-xs leading-none font-medium inline-flex items-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90 active:scale-[0.98]"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
            title="自动开启代理并拉起独立隔离的免证书 Chrome（不污染日常浏览器）"
          >
            <Chrome className="w-3.5 h-3.5 shrink-0" />
            <span>免配置 Chrome</span>
          </button>

          <button
            type="button"
            onClick={() => setKeepChromeSession((v) => !v)}
            className="h-8 px-2.5 rounded-lg text-xs leading-none font-medium inline-flex items-center gap-1.5 border cursor-pointer transition-colors"
            style={{
              backgroundColor: keepChromeSession ? "var(--accent-soft)" : "var(--bg-subtle)",
              borderColor: keepChromeSession
                ? "rgba(59, 130, 246, 0.35)"
                : "var(--border-subtle)",
              color: keepChromeSession ? "var(--accent)" : "var(--text-secondary)",
            }}
            title="开启后保留测试浏览器的 Cookie/登录态；关闭则每次全新启动并在退出时自动清理"
          >
            <span
              className={`w-2 h-2 rounded-full shrink-0 transition-colors ${
                keepChromeSession ? "bg-blue-500" : "bg-slate-400/50"
              }`}
            />
            <span>保留登录态</span>
          </button>
        </div>

        {/* Center: Intercept Mode Segmented Control */}
        <div className="flex items-center gap-1.5">
          <div
            className="inline-flex p-0.5 rounded-lg border"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
            }}
          >
            {(
              [
                { id: "pass", label: "自动放行" },
                { id: "conditional", label: "条件劫持" },
                { id: "manual", label: "手动劫持" },
              ] as { id: InterceptMode; label: string }[]
            ).map((m) => {
              const active = status.interceptMode === m.id;
              const isIntercept = m.id !== "pass";
              return (
                <button
                  key={m.id}
                  onClick={() => onSetInterceptMode(m.id)}
                  className="h-7 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active
                      ? isIntercept
                        ? "rgba(245, 158, 11, 0.16)"
                        : "var(--bg-surface)"
                      : "transparent",
                    color: active
                      ? isIntercept
                        ? "#d97706"
                        : "var(--text-primary)"
                      : "var(--text-secondary)",
                  }}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <button
            onClick={() => setInterceptRuleOpen(true)}
            className="h-8 px-2.5 rounded-lg text-xs inline-flex items-center gap-1 border cursor-pointer hover:opacity-90"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
            title="设置条件劫持的域名/路径/方法规则"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            劫持条件
          </button>
        </div>

        {/* Right: Capture Filter + Clear */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setCaptureFilterOpen(true)}
            className="h-8 px-2.5 rounded-lg text-xs inline-flex items-center gap-1.5 border cursor-pointer hover:opacity-90"
            style={{
              backgroundColor: config.captureFilter.enabled
                ? "var(--accent-soft)"
                : "var(--bg-subtle)",
              borderColor: config.captureFilter.enabled
                ? "rgba(59, 130, 246, 0.3)"
                : "var(--border-subtle)",
              color: config.captureFilter.enabled ? "var(--accent)" : "var(--text-secondary)",
            }}
            title="采集过滤器：决定哪些流量压根不抓（直接放行不占内存）"
          >
            <Filter className="w-3.5 h-3.5" />
            采集过滤
          </button>

          <button
            onClick={() => {
              onClearRecords();
              setSelectedId(null);
              setSelectedDetail(null);
            }}
            className="h-8 px-2.5 rounded-lg text-xs inline-flex items-center gap-1 border cursor-pointer hover:opacity-90"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
            title="清空内存中的历史抓包记录"
          >
            <Trash2 className="w-3.5 h-3.5" />
            清空
          </button>
        </div>
      </header>

      {/* Secondary Sub-tab & Filter Bar */}
      <div
        className="h-10 px-3.5 border-b flex items-center justify-between gap-3 shrink-0"
        style={{
          backgroundColor: "var(--bg-canvas)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-1">
          <button
            onClick={() => setSubTab("history")}
            className="h-7 px-3 rounded-md text-xs leading-none font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            style={{
              backgroundColor: subTab === "history" ? "var(--bg-surface)" : "transparent",
              color: subTab === "history" ? "var(--text-primary)" : "var(--text-secondary)",
              border:
                subTab === "history" ? "1px solid var(--border-subtle)" : "1px solid transparent",
            }}
          >
            <span>历史流量</span>
            <span
              className="text-[11px] leading-none tabular-nums px-1.5 py-0.5 rounded-full"
              style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-muted)" }}
            >
              {filteredRecords.length === records.length
                ? records.length
                : `${filteredRecords.length}/${records.length}`}
            </span>
          </button>

          <button
            onClick={() => setSubTab("intercept")}
            className="h-7 px-3 rounded-md text-xs leading-none font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            style={{
              backgroundColor: subTab === "intercept" ? "var(--bg-surface)" : "transparent",
              color: subTab === "intercept" ? "var(--text-primary)" : "var(--text-secondary)",
              border:
                subTab === "intercept" ? "1px solid var(--border-subtle)" : "1px solid transparent",
            }}
          >
            <span>劫持队列</span>
            {intercepts.length > 0 && (
              <span className="text-[10.5px] leading-none tabular-nums font-semibold px-1.5 py-0.5 rounded-full bg-amber-500 text-white">
                {intercepts.length}
              </span>
            )}
          </button>
        </div>

        {/* Center: Compact MCP Status Capsule (Local / LAN + Quick Client Config) */}
        <div
          className="inline-flex items-center overflow-hidden rounded-full border shrink-0 select-none"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: status.mcpRunning
              ? status.mcpAuthRequired
                ? "rgba(245, 158, 11, 0.35)"
                : "rgba(16, 185, 129, 0.35)"
              : "var(--border-strong)",
          }}
        >
          <button
            type="button"
            onClick={onToggleMcp}
            className={`h-7 px-2.5 inline-flex items-center gap-1.5 text-[11.5px] font-medium whitespace-nowrap cursor-pointer transition-colors hover:opacity-90 ${
              status.mcpRunning
                ? "text-emerald-700 dark:text-emerald-300"
                : ""
            }`}
            style={{
              background: status.mcpRunning
                ? "linear-gradient(to right, rgba(16, 185, 129, 0.12), rgba(59, 130, 246, 0.12))"
                : "transparent",
              color: status.mcpRunning ? undefined : "var(--text-secondary)",
            }}
            title={
              status.mcpRunning
                ? status.mcpAuthRequired
                  ? `MCP 局域网监听中 (${status.mcpBindHost}:${status.mcpPort}，已启用 Token 鉴权)，点击停止`
                  : `MCP 本地运行中 (${status.mcpBindHost}:${status.mcpPort})，点击停止`
                : status.mcpAuthRequired
                  ? `点击启动 MCP 服务（局域网监听 ${status.mcpBindHost}:${status.mcpPort}，已启用 Token 鉴权）`
                  : `点击启动本地 MCP 服务（${status.mcpBindHost}:${status.mcpPort}）`
            }
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                status.mcpRunning
                  ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.75)]"
                  : "bg-slate-400"
              }`}
            />
            <span>{status.mcpRunning ? "MCP 运行中" : "启动 MCP"}</span>
            <span className="font-mono-code text-[11px] opacity-80">
              {status.mcpBindHost}:{status.mcpPort}
            </span>
            {status.mcpAuthRequired && (
              <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[9.5px] font-semibold leading-none text-amber-700 dark:text-amber-300">
                LAN
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={onOpenMcpConfig}
            title="查看并一键复制 MCP 客户端配置（HTTP / SSE / 防火墙命令）"
            className="h-7 px-2 inline-flex items-center border-l cursor-pointer transition-colors hover:opacity-80"
            style={{
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <Copy className="w-3 h-3" />
          </button>
        </div>

        {subTab === "history" ? (
          <div className="flex items-center gap-2 relative">
            <div
              className="h-7 w-72 pl-2.5 pr-1 rounded-md border flex items-center gap-1.5"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: searchBody ? "rgba(59, 130, 246, 0.45)" : "var(--border-strong)",
              }}
            >
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
              <input
                value={quickSearch}
                onChange={(e) => setQuickSearch(e.target.value)}
                placeholder={
                  searchBody
                    ? "全文搜索请求体、响应正文与 AI 目的..."
                    : "搜索 Host / 路径 / 状态码 / AI 目的..."
                }
                className="flex-1 min-w-0 bg-transparent outline-none text-xs"
                style={{ color: "var(--text-primary)" }}
              />
              <button
                type="button"
                onClick={() => setSearchBody((b) => !b)}
                className="h-5 px-1.5 rounded text-[10.5px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0 transition-colors"
                style={{
                  backgroundColor: searchBody ? "var(--accent-soft)" : "var(--bg-subtle)",
                  color: searchBody ? "var(--accent)" : "var(--text-secondary)",
                }}
                title="开启后在内存中全文检索请求头/请求体与解码后的响应正文"
              >
                <FileSearch className="w-3 h-3" />
                {searchingBody ? "检索中" : "搜正文"}
              </button>
            </div>

            <div className="relative">
              <button
                onClick={() => setViewFilterOpen((v) => !v)}
                className="h-7 px-2.5 rounded-md border text-xs inline-flex items-center gap-1.5 cursor-pointer"
                style={{
                  backgroundColor: viewFilterActive ? "var(--accent-soft)" : "var(--bg-surface)",
                  borderColor: viewFilterActive
                    ? "rgba(59, 130, 246, 0.35)"
                    : "var(--border-strong)",
                  color: viewFilterActive ? "var(--accent)" : "var(--text-secondary)",
                }}
                title="展示筛选器：已抓下来的包临时只展示/屏蔽，不删除原数据"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                展示筛选
                {viewFilterActive && (
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                )}
              </button>

              <ViewFilterPopover
                open={viewFilterOpen}
                value={viewFilter}
                onChange={setViewFilter}
                onClose={() => setViewFilterOpen(false)}
              />
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            {intercepts.length > 0 && (
              <>
                <button
                  onClick={() => api.forwardAllIntercepts()}
                  className="h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1 border cursor-pointer hover:opacity-90"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-strong)",
                    color: "var(--text-primary)",
                  }}
                >
                  <FastForward className="w-3.5 h-3.5" />
                  全部放行 ({intercepts.length})
                </button>
                <button
                  onClick={() => api.dropAllIntercepts()}
                  className="h-7 px-2.5 rounded-md text-xs inline-flex items-center gap-1 border cursor-pointer text-rose-500 hover:opacity-90"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-strong)",
                  }}
                >
                  全部丢弃
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Main Resizable Split Area */}
      <div ref={containerRef} className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {subTab === "history" ? (
          <>
            {/* Top Pane: History Table */}
            <div
              className="overflow-auto shrink-0"
              style={{ height: `${splitPercent}%`, backgroundColor: "var(--bg-surface)" }}
            >
              {filteredRecords.length === 0 ? (
                <div
                  className="h-full flex flex-col items-center justify-center gap-2 text-xs select-none"
                  style={{ color: "var(--text-muted)" }}
                >
                  <div>
                    {records.length === 0
                      ? "暂无抓包流量 — 点击顶部「免配置 Chrome」即可一键监听并开始抓包"
                      : "当前展示筛选条件没有匹配到记录"}
                  </div>
                  {config.upstreamEnabled && config.upstreamProxy && (
                    <div className="text-[11px] font-mono-code">
                      转发代理已启用：{config.upstreamProxy}
                    </div>
                  )}
                </div>
              ) : (
                <table className="w-full border-collapse text-xs table-fixed">
                  <thead
                    className="sticky top-0 z-10 text-[11px] select-none border-b"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <tr>
                      <th
                        onClick={() => toggleHistorySort("id")}
                        className="w-14 py-1.5 px-2.5 text-left font-medium cursor-pointer hover:opacity-80"
                        title="点击切换序号升序/降序"
                      >
                        <span className="inline-flex items-center gap-0.5">
                          # <ArrowUpDown className="w-3 h-3 opacity-50" />
                        </span>
                      </th>
                      <th
                        onClick={() => toggleHistorySort("method")}
                        className="w-16 py-1.5 px-2 text-left font-medium cursor-pointer hover:opacity-80"
                      >
                        方法
                      </th>
                      <th
                        onClick={() => toggleHistorySort("host")}
                        className="w-52 py-1.5 px-2 text-left font-medium cursor-pointer hover:opacity-80"
                      >
                        Host
                      </th>
                      <th className="py-1.5 px-2 text-left font-medium">路径</th>
                      <th
                        onClick={() => toggleHistorySort("status")}
                        className="w-16 py-1.5 px-2 text-left font-medium cursor-pointer hover:opacity-80"
                      >
                        <span className="inline-flex items-center gap-0.5">
                          状态 <ArrowUpDown className="w-3 h-3 opacity-50" />
                        </span>
                      </th>
                      <th className="w-28 py-1.5 px-2 text-left font-medium">类型</th>
                      <th
                        onClick={() => toggleHistorySort("resSize")}
                        className="w-20 py-1.5 px-2 text-right font-medium cursor-pointer hover:opacity-80"
                      >
                        大小
                      </th>
                      <th
                        onClick={() => toggleHistorySort("durationMs")}
                        className="w-16 py-1.5 px-2 text-right font-medium cursor-pointer hover:opacity-80"
                      >
                        耗时
                      </th>
                      <th
                        onClick={() => toggleHistorySort("arrival")}
                        className="w-24 py-1.5 px-2.5 text-right font-medium cursor-pointer hover:opacity-80"
                        title="点击按最新到达时间升序/降序"
                      >
                        <span className="inline-flex items-center gap-0.5 justify-end">
                          时间 <ArrowUpDown className="w-3 h-3 opacity-50" />
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRecords.map((r) => {
                      const active = r.id === selectedId;
                      return (
                        <tr
                          key={r.id}
                          onClick={() => setSelectedId(r.id)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setSelectedId(r.id);
                            setContextMenu({ x: e.clientX, y: e.clientY, record: r });
                          }}
                          onDoubleClick={async () => {
                            const detail = await api.getTrafficDetail(r.id);
                            if (detail) {
                              onSendToWorkbench({
                                rawHttp: detail.requestRaw,
                                host: r.host,
                                port: r.port,
                                useHttps: r.scheme === "https",
                                title: `${r.method} ${r.path.split("?")[0].slice(0, 22)}`,
                                note: r.purpose ?? null,
                              });
                            }
                          }}
                          className="border-b cursor-pointer transition-colors"
                          style={{
                            borderColor: "var(--border-subtle)",
                            backgroundColor: active ? "var(--accent-soft)" : "transparent",
                          }}
                        >
                          <td
                            className="py-1.5 px-2.5 font-mono-code text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            <span className="inline-flex items-center gap-1">
                              {r.id}
                              {r.source === "mcp" && (
                                <span
                                  className="px-1 py-0.2 rounded text-[9.5px] font-sans font-semibold bg-violet-500/15 text-violet-600 dark:text-violet-400"
                                  title="由 AI 通过内置 MCP 发送并记录"
                                >
                                  AI
                                </span>
                              )}
                            </span>
                          </td>
                          <td
                            className={`py-1.5 px-2 font-mono-code font-semibold text-[11.5px] ${methodBadgeColor(
                              r.method
                            )}`}
                          >
                            {r.method}
                          </td>
                          <td className="py-1.5 px-2 truncate font-mono-code text-[12px]">
                            {r.host}
                          </td>
                          <td
                            className="py-1.5 px-2"
                            style={{ color: "var(--text-secondary)" }}
                            title={
                              [
                                r.purpose ? `AI 发包目的：${r.purpose}` : null,
                                r.url,
                                bodyHits?.get(r.id)
                                  ? `命中 [${bodyHits.get(r.id)?.matchedIn}]: ${bodyHits.get(r.id)?.snippet}`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join("\n")
                            }
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              {r.purpose && (
                                <span
                                  className="shrink-0 max-w-[220px] truncate px-1.5 py-0.5 rounded text-[10.5px] leading-none font-sans font-medium bg-violet-500/12 text-violet-600 dark:text-violet-400"
                                  title={`AI 发包目的：${r.purpose}`}
                                >
                                  {r.purpose}
                                </span>
                              )}
                              <span className="truncate font-mono-code text-[12px]">
                                {r.path}
                              </span>
                              {bodyHits?.get(r.id) && (
                                <span className="shrink-0 max-w-[240px] truncate text-[10.5px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:text-blue-400">
                                  {bodyHits.get(r.id)?.snippet.slice(0, 48)}
                                </span>
                              )}
                            </div>
                          </td>
                          <td
                            className={`py-1.5 px-2 font-mono-code font-semibold ${statusBadgeColor(
                              r.status
                            )}`}
                          >
                            {r.status ?? "ERR"}
                          </td>
                          <td
                            className="py-1.5 px-2 truncate text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {r.contentType.split(";")[0]}
                          </td>
                          <td
                            className="py-1.5 px-2 text-right font-mono-code text-[11px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {formatBytes(r.resSize)}
                          </td>
                          <td
                            className="py-1.5 px-2 text-right font-mono-code text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {r.durationMs}ms
                          </td>
                          <td
                            className="py-1.5 px-2.5 text-right font-mono-code text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {r.timestamp}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Drag Divider */}
            <div
              onMouseDown={() => {
                draggingRef.current = true;
              }}
              className="h-1 shrink-0 cursor-row-resize hover:bg-blue-500/40 transition-colors border-y"
              style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-canvas)" }}
            />

            {/* Bottom Pane: Packet Inspector */}
            <div className="flex-1 min-h-0 overflow-hidden">
              <PacketInspector
                detail={selectedDetail}
                loading={loadingDetail}
                onSendToWorkbench={onSendToWorkbench}
              />
            </div>
          </>
        ) : (
          /* Intercept Queue View */
          <>
            <div
              className="overflow-auto shrink-0"
              style={{ height: "30%", backgroundColor: "var(--bg-surface)" }}
            >
              {intercepts.length === 0 ? (
                <div
                  className="h-full flex flex-col items-center justify-center gap-1.5 text-xs select-none"
                  style={{ color: "var(--text-muted)" }}
                >
                  <div>当前没有待放行的劫持包</div>
                  <div className="text-[11px]">
                    将顶部模式切到「条件劫持」或「手动劫持」，命中的请求会在这里暂停等待改包放行
                  </div>
                </div>
              ) : (
                <table className="w-full border-collapse text-xs table-fixed">
                  <thead
                    className="sticky top-0 z-10 text-[11px] select-none border-b"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <tr>
                      <th className="w-16 py-1.5 px-3 text-left font-medium">顺序</th>
                      <th className="w-28 py-1.5 px-2 text-left font-medium">阶段</th>
                      <th className="w-20 py-1.5 px-2 text-left font-medium">方法</th>
                      <th className="py-1.5 px-2 text-left font-medium">URL</th>
                    </tr>
                  </thead>
                  <tbody>
                    {intercepts.map((item) => {
                      const active = currentIntercept?.id === item.id;
                      return (
                        <tr
                          key={item.id}
                          onClick={() => setSelectedInterceptId(item.id)}
                          className="border-b cursor-pointer"
                          style={{
                            borderColor: "var(--border-subtle)",
                            backgroundColor: active ? "var(--accent-soft)" : "transparent",
                          }}
                        >
                          <td className="py-1.5 px-3 font-mono-code">{item.order}</td>
                          <td className="py-1.5 px-2">
                            <span
                              className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium ${
                                item.phase === "request"
                                  ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                  : "bg-sky-500/15 text-sky-600 dark:text-sky-400"
                              }`}
                            >
                              {item.phase === "request" ? "劫持请求 →" : "劫持响应 ←"}
                            </span>
                          </td>
                          <td
                            className={`py-1.5 px-2 font-mono-code font-semibold ${methodBadgeColor(
                              item.method
                            )}`}
                          >
                            {item.method}
                          </td>
                          <td className="py-1.5 px-2 truncate font-mono-code">{item.url}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div
              className="h-1 shrink-0 border-y"
              style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-canvas)" }}
            />

            {/* Intercept Editor & Action Bar */}
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
              <div
                className="h-10 px-3.5 border-b flex items-center justify-between gap-2 shrink-0"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {currentIntercept ? (
                    <>
                      <span className="text-xs font-semibold">
                        {currentIntercept.phase === "request" ? "编辑请求报文" : "编辑响应报文"}
                      </span>
                      <span
                        className="text-[11px] font-mono-code px-1.5 py-0.5 rounded"
                        style={{
                          backgroundColor: "var(--bg-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        #{currentIntercept.order} · {currentIntercept.host}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs" style={{ color: "var(--text-muted)" }}>
                      等待劫持数据包...
                    </span>
                  )}
                </div>

                {currentIntercept && (
                  <div className="flex items-center gap-1.5">
                    {currentIntercept.phase === "request" && (
                      <button
                        onClick={() => resolveCurrentIntercept("interceptResponse")}
                        className="h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1 border cursor-pointer hover:opacity-90"
                        style={{
                          backgroundColor: "var(--bg-subtle)",
                          borderColor: "var(--border-strong)",
                          color: "var(--text-primary)",
                        }}
                        title="放行请求并在服务器返回响应时再次拦截 (Ctrl+↑)"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5 text-sky-500" />
                        劫持响应
                        <span className="text-[10px] opacity-60">Ctrl+↑</span>
                      </button>
                    )}

                    <button
                      onClick={() => resolveCurrentIntercept("drop")}
                      className="h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1 border cursor-pointer text-rose-500 hover:opacity-90"
                      style={{
                        backgroundColor: "var(--bg-subtle)",
                        borderColor: "var(--border-strong)",
                      }}
                      title="丢弃该数据包并断开连接 (Ctrl+↓)"
                    >
                      <ArrowDownCircle className="w-3.5 h-3.5" />
                      丢弃
                      <span className="text-[10px] opacity-60">Ctrl+↓</span>
                    </button>

                    <button
                      onClick={() => resolveCurrentIntercept("forward")}
                      className="h-7 px-3 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-90"
                      style={{
                        backgroundColor: "var(--accent)",
                        color: "var(--accent-fg)",
                      }}
                      title="放行当前数据包 (Ctrl+→)"
                    >
                      <ArrowRightCircle className="w-3.5 h-3.5" />
                      放行
                      <span className="text-[10px] opacity-80">Ctrl+→</span>
                    </button>

                    <div
                      className="w-px h-4 mx-0.5"
                      style={{ backgroundColor: "var(--border-strong)" }}
                    />

                    <button
                      onClick={() => {
                        const formatted = tryBeautifyHttp(currentInterceptRaw);
                        setInterceptDrafts((prev) => ({
                          ...prev,
                          [currentIntercept.id]: formatted,
                        }));
                      }}
                      className="h-7 px-2 rounded-md text-xs inline-flex items-center gap-1 cursor-pointer"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      美化
                    </button>

                    <button
                      onClick={() => setInterceptHex((h) => !h)}
                      className="h-7 px-2 rounded-md text-xs inline-flex items-center gap-1 cursor-pointer"
                      style={{
                        backgroundColor: interceptHex ? "var(--accent-soft)" : "transparent",
                        color: interceptHex ? "var(--accent)" : "var(--text-secondary)",
                      }}
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      HEX
                    </button>

                    {currentIntercept.phase === "request" && (
                      <button
                        onClick={() =>
                          onSendToWorkbench({
                            rawHttp: currentInterceptRaw,
                            host: currentIntercept.host,
                            port: currentIntercept.port,
                            useHttps: currentIntercept.scheme === "https",
                            title: `${currentIntercept.method} ${currentIntercept.host}`,
                          })
                        }
                        className="h-7 px-2.5 rounded-md text-xs font-medium inline-flex items-center gap-1 border cursor-pointer"
                        style={{
                          backgroundColor: "rgba(245, 158, 11, 0.14)",
                          borderColor: "rgba(245, 158, 11, 0.35)",
                          color: "#d97706",
                        }}
                        title="把当前劫持包一键发送到重放 / Fuzz 工作台"
                      >
                        <FlaskConical className="w-3.5 h-3.5" />
                        Fuzz
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-hidden">
                {currentIntercept ? (
                  interceptHex ? (
                    <HexViewer
                      base64={currentIntercept.rawB64}
                      fallbackText={currentInterceptRaw}
                    />
                  ) : (
                    <HttpEditor
                      value={currentInterceptRaw}
                      onChange={(next) =>
                        setInterceptDrafts((prev) => ({
                          ...prev,
                          [currentIntercept.id]: next,
                        }))
                      }
                    />
                  )
                ) : (
                  <div
                    className="h-full flex items-center justify-center text-xs select-none"
                    style={{ color: "var(--text-muted)", backgroundColor: "var(--code-bg)" }}
                  >
                    暂无待处理的劫持包
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Modals */}
      <FilterModal
        open={captureFilterOpen}
        config={config.captureFilter}
        onClose={() => setCaptureFilterOpen(false)}
        onSave={onSaveCaptureFilter}
      />

      <InterceptRuleModal
        open={interceptRuleOpen}
        rule={config.interceptRule}
        onClose={() => setInterceptRuleOpen(false)}
        onSave={onSaveInterceptRule}
      />

      {/* Quick Row Context Menu */}
      {contextMenu && (
        <div
          className="fixed z-50 w-52 rounded-xl border shadow-xl py-1.5 text-xs select-none"
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 220),
            top: Math.min(contextMenu.y, window.innerHeight - 210),
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-strong)",
          }}
        >
          <button
            onClick={async () => {
              const r = contextMenu.record;
              const detail = await api.getTrafficDetail(r.id);
              if (detail) {
                onSendToWorkbench({
                  rawHttp: detail.requestRaw,
                  host: r.host,
                  port: r.port,
                  useHttps: r.scheme === "https",
                  title: `${r.method} ${r.path.split("?")[0].slice(0, 22)}`,
                  note: r.purpose ?? null,
                });
              }
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            <FlaskConical className="w-3.5 h-3.5 text-blue-500" />
            发送到重放 / Fuzz
          </button>
          <button
            onClick={async () => {
              const r = contextMenu.record;
              const detail = await api.getTrafficDetail(r.id);
              if (detail) {
                navigator.clipboard
                  .writeText(buildCurlCommand(detail.requestRaw, r.scheme, r.host, r.port))
                  .catch(() => {});
                onToast("已复制 cURL 命令");
              }
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" style={{ color: "var(--text-secondary)" }} />
            复制为 cURL
          </button>
          <div className="my-1 border-t" style={{ borderColor: "var(--border-subtle)" }} />
          <button
            onClick={() => {
              const h = contextMenu.record.host;
              setViewFilter({ ...DEFAULT_VIEW_FILTER, mode: "onlyShow", host: h });
              onToast(`当前仅展示 ${h}`);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" style={{ color: "var(--text-secondary)" }} />
            展示筛选：只看此 Host
          </button>
          <button
            onClick={() => {
              const h = contextMenu.record.host;
              const cur = viewFilter.mode === "hide" && viewFilter.host ? `${viewFilter.host}, ${h}` : h;
              setViewFilter({ ...viewFilter, mode: "hide", host: cur });
              onToast(`已临时隐藏 ${h}`);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" style={{ color: "var(--text-secondary)" }} />
            展示筛选：隐藏此 Host
          </button>
          <button
            onClick={() => {
              const h = contextMenu.record.host;
              if (!config.captureFilter.excludeHosts.includes(h)) {
                onSaveCaptureFilter({
                  ...config.captureFilter,
                  enabled: true,
                  excludeHosts: [...config.captureFilter.excludeHosts, h],
                });
              }
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-rose-500 hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
          >
            <Filter className="w-3.5 h-3.5" />
            采集过滤：以后不再抓此 Host
          </button>
        </div>
      )}
    </div>
  );
};
